/**
 * `studies pdf`: the PDF of a saved solar study rendered with a template of
 * the account, as the app exports it. The server queues a job and renders it
 * in the background (15–75 s); this command creates it, polls and downloads.
 *
 * v1 (user session): `<server>/templates/pdf-jobs`; the job is read with the
 * `accessToken` its creation returns. v2 (API key): `/api/v2/pdf-jobs`, read
 * with the key itself.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Command, InvalidArgumentError } from 'commander';
import type { AxiosInstance } from 'axios';
import { assertStudyObjectId, CliError, createApiClient, handleApiError, type ApiRoutes } from '../../client.js';
import { V2_PREFIX, type GlobalOptions } from '../../api/core.js';
import { output, outputError, type OutputOptions } from '../../output.js';

const ROUTES: ApiRoutes = { v1: { service: 'templates' }, v2: { prefix: V2_PREFIX } };
const QUALITIES = [1, 1.5, 2, 3];
const FINAL = ['ready', 'failed'];

export interface PdfJob {
  jobId: string;
  state: string;
  documentId?: number;
  memoryMib?: number;
  expiresAt?: string;
  error?: string;
}

export interface PdfRun extends PdfJob {
  seconds: number;
  file?: string;
  bytes?: number;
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

/**
 * Creates the job and, unless `wait` is false, polls it until it settles or
 * `timeout` seconds pass, and saves the PDF. A job still running after the
 * wait is returned as is: it keeps going on the server.
 */
export async function runPdfJob(
  api: 'v1' | 'v2',
  http: AxiosInstance,
  input: { studyId: string; templateId: string; quality?: number; wait?: boolean; timeout?: number; output?: string },
  deps: { sleep?: (ms: number) => Promise<void>; now?: () => number; write?: (path: string, data: Buffer) => void } = {},
): Promise<PdfRun> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const write = deps.write ?? writeFileSync;
  const started = now();
  const body = { studyId: input.studyId, templateId: input.templateId, ...(input.quality ? { quality: input.quality } : {}) };
  const created = (await http.post('/pdf-jobs', body)).data;
  const first: PdfJob & { accessToken?: string } = api === 'v2' ? created.data : created;
  const read = reader(api, http, first.accessToken);
  const view = (job: PdfJob): PdfJob => ({
    jobId: first.jobId,
    state: job.state,
    ...(job.documentId ? { documentId: job.documentId } : {}),
    ...(job.memoryMib ? { memoryMib: job.memoryMib } : {}),
    ...(job.expiresAt ? { expiresAt: job.expiresAt } : {}),
    ...(job.error ? { error: job.error } : {}),
  });
  let job: PdfJob = first;
  if (input.wait !== false) {
    const deadline = started + (input.timeout ?? 300) * 1000;
    while (!FINAL.includes(job.state) && now() < deadline) {
      await sleep(3000);
      job = await read.status(first.jobId);
    }
  }
  const seconds = Math.round((now() - started) / 100) / 10;
  if (job.state !== 'ready' || input.wait === false) return { ...view(job), seconds };
  const data = await read.file(first.jobId);
  const file = resolve(input.output ?? `study-${input.studyId}.pdf`);
  write(file, data);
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

const V2_ONLY = 'Needs an API v2 key: with a user session a job can only be read by the `studies pdf` run that created it.';

export function registerStudyPdfCommands(studies: Command): void {
  studies
    .command('pdf <studyId>')
    .summary('Generate the PDF of a saved solar study with a template and download it')
    .description(
      'Generate the PDF of a SAVED solar study with a template of the account (the same document the app exports) and save it to a file. ' +
        'The server renders it in the background, normally in 15–75 s; this command waits and downloads. ' +
        'Get the template id from `suntropy templates list --type solarStudy`. ' +
        'An account can have 5 unfinished PDF jobs at most (error PDF_JOBS_LIMIT: wait for one to finish). ' +
        'If the wait runs out the job keeps going: the output has `state` and `jobId`, and `suntropy studies pdf-job <jobId> --output <file>` picks it up (API v2 key). ' +
        'Example: suntropy studies pdf 64f0c0ffee0000000000abcd --template 6601a0b7c2d3e4f5a6b7c8d9 --output estudio.pdf',
    )
    .requiredOption('--template <templateId>', 'Template _id (suntropy templates list --type solarStudy)')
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
    .summary('State of a PDF job; with --output, download its PDF (API v2 key)')
    .description(`State of a PDF job created with \`studies pdf\`. With --output and a ready job, saves the PDF. Jobs expire 30 minutes after creation. ${V2_ONLY}`)
    .option('--output <file>', 'Save the PDF of a ready job to this file')
    .action(async (jobId: string, opts) => {
      try {
        const global = getGlobalOpts(studies);
        const { client } = createApiClient({ v2: { prefix: V2_PREFIX } }, global);
        const read = reader('v2', client);
        const job = await read.status(jobId);
        if (!opts.output || job.state !== 'ready') return output(job, global);
        const data = await read.file(jobId);
        const file = resolve(opts.output);
        writeFileSync(file, data);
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
