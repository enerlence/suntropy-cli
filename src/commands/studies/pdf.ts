/**
 * `studies pdf`: the PDF of a saved solar study rendered with a template of
 * the account, as the app exports it. The server queues a job and renders it
 * in the background (15–75 s); this command creates it, waits and downloads.
 *
 * v1 (user session): `<server>/templates/pdf-jobs`; the job is read with the
 * `accessToken` its creation returns. v2 (API key): `/api/v2/pdf-jobs`, read
 * with the key itself. Every v2 request is billed, so v2 waits inside a single
 * `POST /pdf-jobs/sync` instead of polling; v1 is free and polls.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Command, InvalidArgumentError } from 'commander';
import type { AxiosInstance } from 'axios';
import { assertStudyObjectId, CliError, createApiClient, handleApiError, type ApiRoutes } from '../../client.js';
import { V2_PREFIX, type GlobalOptions } from '../../api/core.js';
import { output, outputError, type OutputOptions } from '../../output.js';

const ROUTES: ApiRoutes = { v1: { service: 'templates' }, v2: { prefix: V2_PREFIX } };
const QUALITIES = [1, 1.5, 2, 3];
const FINAL = ['ready', 'failed'];
/** Longest wait `POST /pdf-jobs/sync` accepts, in seconds. */
const SYNC_MAX_SECONDS = 300;
const V1_POLL_MS = 3000;
/** Only reached in v2 when --timeout is longer than the synchronous wait. */
const V2_POLL_MS = 30000;

export interface PdfJob {
  jobId: string;
  state: string;
  documentId?: number;
  memoryMib?: number;
  expiresAt?: string;
  error?: string;
  /** Only when the server chose the template. */
  templateId?: string;
  templateName?: string;
  templateSelection?: 'user' | 'conditional' | 'account' | 'first';
  /**
   * What each HTML page of the template reported while rendering: whether it
   * finished, its JavaScript errors and console output. Only for templates
   * with HTML pages, once the job settles.
   */
  pageDiagnostics?: PageDiagnostics[];
}

/** As sharing returns it (`src/pdf-jobs/page-diagnostics.ts`). */
export interface PageDiagnostics {
  pageUuid: string;
  pageIndex?: number;
  ready: boolean;
  errors: { type: string; message: string; line?: number; column?: number }[];
  logs: { level: string; message: string }[];
  externalScripts: { url: string; loaded: boolean }[];
}

export interface PdfRun extends PdfJob {
  seconds: number;
  file?: string;
  bytes?: number;
}

/**
 * v1 only lets a job be read with the token its creation returned. It is kept
 * in a private file so `studies pdf-job` can pick the job up after the command
 * that created it was cut (Alexandria's sandbox stops a command at 110 s).
 */
const jobTokenFile = (id: string) => join(homedir(), '.suntropy', 'pdf-jobs', `${id}.json`);

function saveJobToken(id: string, accessToken: string): void {
  try {
    mkdirSync(join(homedir(), '.suntropy', 'pdf-jobs'), { recursive: true, mode: 0o700 });
    writeFileSync(jobTokenFile(id), JSON.stringify({ accessToken }), { mode: 0o600 });
  } catch {
    // Without the file the job still works in this run; it only cannot be resumed.
  }
}

const dropJobToken = (id: string) => rmSync(jobTokenFile(id), { force: true });

function loadJobToken(id: string): string {
  try {
    if (/^[a-f0-9]{32}$/.test(id)) return JSON.parse(readFileSync(jobTokenFile(id), 'utf8')).accessToken;
  } catch {
    // Reported below.
  }
  throw new CliError('This job was not created from this machine: with a user session only the machine that created a PDF job can read it.', 'PDF_JOB_UNKNOWN');
}

/** Reads a job (and its file) with the credential each API version asks for. */
function reader(api: 'v1' | 'v2', http: AxiosInstance, accessToken?: string) {
  const headers = api === 'v1' && accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined;
  const unwrap = (data: any): PdfJob => (api === 'v2' ? data.data : data);
  return {
    status: async (id: string) => unwrap((await http.get(`/pdf-jobs/${id}`, { headers })).data),
    file: async (id: string) =>
      Buffer.from((await http.get(`/pdf-jobs/${id}/file`, { headers, responseType: 'arraybuffer', timeout: 120000 })).data),
  };
}

/** v2: creates the job and waits for it in the same (single, billed) request. */
async function createAndWait(http: AxiosInstance, body: object, seconds: number): Promise<PdfJob> {
  const lost = () =>
    new CliError(
      'The connection was lost while waiting for the PDF. The job may still be running: check `suntropy studies pdf-jobs` before creating another one.',
      'PDF_WAIT_INTERRUPTED',
    );
  let data: any;
  try {
    // The server answers when the job settles or `timeout` passes; leave it some margin.
    data = (await http.post('/pdf-jobs/sync', body, { params: { timeout: seconds }, timeout: (seconds + 30) * 1000 })).data;
  } catch (err: any) {
    if (!err?.response && ['ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'ERR_BAD_RESPONSE'].includes(err?.code)) throw lost();
    throw err;
  }
  // A response cut halfway is not valid JSON and axios returns it as text.
  if (!data?.data?.jobId) throw lost();
  return data.data;
}

/**
 * Creates the job and, unless `wait` is false, waits until it settles or
 * `timeout` seconds pass, and saves the PDF. A job still running after the
 * wait is returned as is: it keeps going on the server.
 */
export async function runPdfJob(
  api: 'v1' | 'v2',
  http: AxiosInstance,
  input: { studyId: string; templateId?: string; quality?: number; wait?: boolean; timeout?: number; output?: string },
  deps: { sleep?: (ms: number) => Promise<void>; now?: () => number; write?: (path: string, data: Buffer) => void; tokens?: { save: typeof saveJobToken; drop: typeof dropJobToken } } = {},
): Promise<PdfRun> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const write = deps.write ?? writeFileSync;
  const tokens = deps.tokens ?? { save: saveJobToken, drop: dropJobToken };
  const started = now();
  const body = { studyId: input.studyId, ...(input.templateId ? { templateId: input.templateId } : {}), ...(input.quality ? { quality: input.quality } : {}) };
  const timeout = input.timeout ?? 300;
  let first: PdfJob & { accessToken?: string };
  if (api === 'v2' && input.wait !== false) {
    first = await createAndWait(http, body, Math.min(timeout, SYNC_MAX_SECONDS));
  } else {
    const created = (await http.post('/pdf-jobs', body)).data;
    first = api === 'v2' ? created.data : created;
  }
  if (api === 'v1' && first.accessToken) tokens.save(first.jobId, first.accessToken);
  const read = reader(api, http, first.accessToken);
  const view = (job: PdfJob): PdfJob => ({
    jobId: first.jobId,
    state: job.state,
    ...(job.documentId ? { documentId: job.documentId } : {}),
    ...(job.memoryMib ? { memoryMib: job.memoryMib } : {}),
    ...(job.expiresAt ? { expiresAt: job.expiresAt } : {}),
    ...(job.error ? { error: job.error } : {}),
    ...(job.pageDiagnostics?.length ? { pageDiagnostics: job.pageDiagnostics } : {}),
    ...(first.templateSelection
      ? { templateId: first.templateId, templateName: first.templateName, templateSelection: first.templateSelection }
      : {}),
  });
  let job: PdfJob = first;
  if (input.wait !== false) {
    const deadline = started + timeout * 1000;
    while (!FINAL.includes(job.state) && now() < deadline) {
      await sleep(api === 'v2' ? V2_POLL_MS : V1_POLL_MS);
      job = await read.status(first.jobId);
    }
  }
  const seconds = Math.round((now() - started) / 100) / 10;
  if (job.state !== 'ready' || input.wait === false) return { ...view(job), seconds };
  const data = await read.file(first.jobId);
  const file = resolve(input.output ?? `study-${input.studyId}.pdf`);
  write(file, data);
  if (api === 'v1') tokens.drop(first.jobId);
  return { ...view(job), seconds: Math.round((now() - started) / 100) / 10, file, bytes: data.length };
}

function getGlobalOpts(cmd: Command): GlobalOptions & OutputOptions {
  let root = cmd;
  while (root.parent) root = root.parent;
  return root.opts() as any;
}

function qualityArg(value: string): number {
  const n = Number(String(value).replace(',', '.'));
  if (!QUALITIES.includes(n)) throw new InvalidArgumentError(`--quality must be one of ${QUALITIES.join(', ')}`);
  return n;
}

function timeoutArg(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 10 || n > 1800) throw new InvalidArgumentError('--timeout is a whole number of seconds between 10 and 1800');
  return n;
}

const V2_ONLY = 'Needs an API v2 key.';

export function registerStudyPdfCommands(studies: Command): void {
  studies
    .command('pdf <studyId>')
    .summary('Generate the PDF of a saved solar study with a template and download it')
    .description(
      'Generate the PDF of a SAVED solar study with a template of the account (the same document the app exports) and save it to a file. ' +
        'The server renders it in the background, normally in 15–75 s; this command waits and downloads. ' +
        'Without --template the server uses the one the app would open the study with: the default of the user, the account conditions, the default of the account, or the first one ' +
        '(an API v2 key has no user default). The output then says which in `templateName` and why in `templateSelection` (user, conditional, account, first). ' +
        'List them with `suntropy templates list --type solarStudy`. ' +
        'An account can have 5 unfinished PDF jobs at most (error PDF_JOBS_LIMIT: wait for one to finish). ' +
        'If the wait runs out the job keeps going: the output has `state` and `jobId`, and `suntropy studies pdf-job <jobId> --output <file>` picks it up; do that instead of creating another one. ' +
        'Example: suntropy studies pdf 64f0c0ffee0000000000abcd --template 6601a0b7c2d3e4f5a6b7c8d9 --output estudio.pdf',
    )
    .option('--template <templateId>', 'Template _id (suntropy templates list --type solarStudy). Default: the one the app would open')
    .option('--quality <n>', 'Resolution of maps and photos: 1, 1.5, 2 or 3 (text is vector at any quality)', qualityArg)
    .option('--output <file>', 'Where to save the PDF (default: study-<studyId>.pdf)')
    .option('--timeout <seconds>', 'How long to wait for the PDF', timeoutArg, 300)
    .option('--no-wait', 'Create the job and return its id without waiting')
    .action(async (id: string, opts) => {
      try {
        const global = getGlobalOpts(studies);
        const { client, api } = createApiClient(ROUTES, global);
        const run = await runPdfJob(api, client, {
          studyId: assertStudyObjectId(id),
          templateId: opts.template,
          quality: opts.quality,
          wait: opts.wait,
          timeout: opts.timeout,
          output: opts.output,
        });
        if (run.state === 'failed') throw new CliError(`The PDF could not be generated: ${run.error ?? 'unknown error'}`, 'PDF_FAILED');
        output(run, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  studies
    .command('pdf-job <jobId>')
    .summary('State of a PDF job; with --output, download its PDF')
    .description(`State of a PDF job created with \`studies pdf\`. With --output and a ready job, saves the PDF. Jobs expire 30 minutes after creation. With a user session, only jobs created from this machine.`)
    .option('--output <file>', 'Save the PDF of a ready job to this file')
    .action(async (jobId: string, opts) => {
      try {
        const global = getGlobalOpts(studies);
        const { client, api } = createApiClient(ROUTES, global);
        const read = reader(api, client, api === 'v1' ? loadJobToken(jobId) : undefined);
        const job = await read.status(jobId);
        if (!opts.output || job.state !== 'ready') return output(job, global);
        const data = await read.file(jobId);
        const file = resolve(opts.output);
        writeFileSync(file, data);
        if (api === 'v1') dropJobToken(jobId);
        output({ ...job, file, bytes: data.length }, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  studies
    .command('pdf-jobs')
    .summary('PDF jobs of the account that have not expired (API v2 key)')
    .description(`Unexpired PDF jobs of the account, newest first, with their state. ${V2_ONLY}`)
    .action(async () => {
      try {
        const global = getGlobalOpts(studies);
        const { client } = createApiClient({ v2: { prefix: V2_PREFIX } }, global);
        output((await client.get('/pdf-jobs')).data.data, global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });
}
