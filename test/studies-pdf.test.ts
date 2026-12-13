import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPdfJob } from '../src/commands/studies/pdf.js';
import { fakeServer, runCli, tempHome } from './helpers.js';

const STUDY = '64f0c0ffee0000000000abcd';
const TEMPLATE = '6601a0b7c2d3e4f5a6b7c8d9';
const JOB = 'a'.repeat(32);

function stub(api: 'v1' | 'v2', states: string[]) {
  const calls: Array<{ method: string; url: string; body?: unknown; headers?: any; params?: any }> = [];
  const wrap = (data: unknown) => ({ data: api === 'v2' ? { data } : data });
  const http: any = {
    post: async (url: string, body: unknown, config: any = {}) => {
      calls.push({ method: 'POST', url, body, ...(config.params ? { params: config.params } : {}) });
      if (url.endsWith('/sync')) {
        const state = states.shift() ?? 'ready';
        return wrap({ jobId: JOB, state, ...(state === 'ready' ? { documentId: 7, memoryMib: 512 } : {}) });
      }
      return wrap({ jobId: JOB, state: 'queued', accessToken: api === 'v1' ? 'read-token' : undefined });
    },
    get: async (url: string, config: any = {}) => {
      calls.push({ method: 'GET', url, headers: config.headers });
      if (url.endsWith('/file')) return { data: Buffer.from('%PDF-1.7') };
      const state = states.shift() ?? 'ready';
      return wrap({ jobId: JOB, state, ...(state === 'ready' ? { documentId: 7, memoryMib: 512 } : {}), ...(state === 'failed' ? { error: 'boom' } : {}) });
    },
  };
  return { http, calls };
}

const INPUT = { studyId: STUDY, templateId: TEMPLATE, quality: 2, output: '/tmp/x.pdf' };
function clocked() {
  let clock = 0;
  const written: Array<[string, Buffer]> = [];
  const tokens: string[] = [];
  return {
    written,
    tokens,
    deps: { tokens: { save: (id: string, token: string) => { tokens.push(`save ${id} ${token}`); }, drop: (id: string) => { tokens.push(`drop ${id}`); } }, sleep: async (ms: number) => { clock += ms; }, now: () => clock, write: (path: string, data: Buffer) => { written.push([path, data]); } },
  };
}

test('studies pdf: a user session (v1) polls with the job token and saves the file', async () => {
  const { http, calls } = stub('v1', ['running', 'ready']);
  const { written, tokens, deps } = clocked();
  const run = await runPdfJob('v1', http, INPUT, deps);
  assert.deepEqual(tokens, [`save ${JOB} read-token`, `drop ${JOB}`]);
  assert.deepEqual(calls[0], { method: 'POST', url: '/pdf-jobs', body: { studyId: STUDY, templateId: TEMPLATE, quality: 2 } });
  assert.deepEqual(calls.slice(1).map((c) => c.url), [`/pdf-jobs/${JOB}`, `/pdf-jobs/${JOB}`, `/pdf-jobs/${JOB}/file`]);
  assert.deepEqual(calls[1].headers, { Authorization: 'Bearer read-token' });
  assert.deepEqual(run, { jobId: JOB, state: 'ready', documentId: 7, memoryMib: 512, seconds: 6, file: '/tmp/x.pdf', bytes: 8 });
  assert.equal(written[0][1].toString(), '%PDF-1.7');
  assert.equal(JSON.stringify(run).includes('read-token'), false);
});

test('studies pdf: an API key (v2, billed per request) waits in one request and downloads: two requests in total', async () => {
  const { http, calls } = stub('v2', ['ready']);
  const { written, deps } = clocked();
  const run = await runPdfJob('v2', http, INPUT, deps);
  assert.deepEqual(calls, [
    { method: 'POST', url: '/pdf-jobs/sync', body: { studyId: STUDY, templateId: TEMPLATE, quality: 2 }, params: { timeout: 300 } },
    { method: 'GET', url: `/pdf-jobs/${JOB}/file`, headers: undefined },
  ]);
  assert.equal(run.state, 'ready');
  assert.equal(written.length, 1);
});

test('studies pdf: without a template the server chooses and the output says which and why', async () => {
  const chosen = { templateId: TEMPLATE, templateName: 'Mine', templateSelection: 'user' };
  for (const api of ['v1', 'v2'] as const) {
    const { http, calls } = stub(api, ['ready']);
    const post = http.post;
    http.post = async (...args: any[]) => {
      const { data } = await post(...args);
      return { data: api === 'v2' ? { data: { ...data.data, ...chosen } } : { ...data, ...chosen } };
    };
    const run = await runPdfJob(api, http, { studyId: STUDY }, clocked().deps);
    assert.deepEqual(calls[0].body, { studyId: STUDY });
    assert.equal(run.state, 'ready');
    assert.equal(run.templateName, 'Mine');
    assert.equal(run.templateSelection, 'user');
  }
});

test('studies pdf: v2 waits beyond 300 s by polling every 30 s', async () => {
  const { http, calls } = stub('v2', ['running', 'running', 'ready']);
  const { deps } = clocked();
  const run = await runPdfJob('v2', http, { ...INPUT, timeout: 600 }, deps);
  assert.deepEqual(calls[0].params, { timeout: 300 });
  assert.equal(calls.length, 4);
  assert.equal(run.seconds, 60);
});

test('studies pdf: a lost or truncated synchronous wait says the job may still be running', async () => {
  const lost: any = { post: async () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); } };
  const cut: any = { post: async () => ({ data: '   ' }) };
  for (const http of [lost, cut]) await assert.rejects(runPdfJob('v2', http, INPUT), { code: 'PDF_WAIT_INTERRUPTED' });
});

test('studies pdf: a job still running when the wait ends is returned without a file; --no-wait does not wait', async () => {
  const slow = stub('v1', Array(50).fill('running'));
  const { deps, written } = clocked();
  const run = await runPdfJob('v1', slow.http, { studyId: STUDY, templateId: TEMPLATE, timeout: 10 }, deps);
  assert.equal(run.state, 'running');
  assert.equal(run.file, undefined);
  assert.equal(written.length, 0);
  const none = stub('v2', []);
  const queued = await runPdfJob('v2', none.http, { studyId: STUDY, templateId: TEMPLATE, wait: false });
  assert.equal(queued.state, 'queued');
  assert.deepEqual(none.calls.map((c) => c.url), ['/pdf-jobs']);
});

test('studies pdf: the account limit comes out as PDF_JOBS_LIMIT with exit code 1', async () => {
  const server = await fakeServer(() => ({ status: 429, body: { error: { code: 'PDF_JOBS_LIMIT', message: 'This account already has 5 PDF jobs in progress.' }, requestId: 'r' } }));
  try {
    const r = await runCli(['studies', 'pdf', STUDY, '--template', TEMPLATE, '--format', 'json'], { HOME: tempHome(), SUNTROPY_API_KEY: 'sun_test', SUNTROPY_GATEWAY_URL: server.url });
    assert.equal(r.code, 1);
    assert.match(r.stdout + r.stderr, /PDF_JOBS_LIMIT/);
    assert.match(server.requests[0].url, /^\/api\/v2\/pdf-jobs\/sync/);
  } finally {
    await server.close();
  }
});

test('studies pdf: with a user session, pdf-job resumes a job left running by a previous command', async () => {
  const states = ['running', 'running', 'ready'];
  const server = await fakeServer((req: any) => {
    if (req.method === 'POST') return { status: 202, body: { jobId: JOB, state: 'queued', accessToken: 'read-token' } };
    return { status: 200, body: { jobId: JOB, state: states.shift() ?? 'ready' } };
  });
  const env = { HOME: tempHome(), SUNTROPY_API_KEY: 'user.session.jwt' };
  try {
    const created = await runCli(['--server', `${server.url}/`, 'studies', 'pdf', STUDY, '--template', TEMPLATE, '--no-wait', '--format', 'json'], env);
    assert.equal(created.code, 0, created.stdout + created.stderr);
    assert.doesNotMatch(created.stdout, /read-token/);
    const job = await runCli(['--server', `${server.url}/`, 'studies', 'pdf-job', JOB, '--format', 'json'], env);
    assert.equal(job.code, 0, job.stderr);
    assert.match(job.stdout, /running/);
    assert.equal(server.requests[1].headers.authorization, 'Bearer read-token');
    const other = await runCli(['--server', `${server.url}/`, 'studies', 'pdf-job', 'b'.repeat(32), '--format', 'json'], env);
    assert.equal(other.code, 1);
    assert.match(other.stdout + other.stderr, /PDF_JOB_UNKNOWN/);
  } finally {
    await server.close();
  }
});
