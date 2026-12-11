import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPdfJob } from '../src/commands/studies/pdf.js';
import { fakeServer, runCli, tempHome } from './helpers.js';

const STUDY = '64f0c0ffee0000000000abcd';
const TEMPLATE = '6601a0b7c2d3e4f5a6b7c8d9';
const JOB = 'a'.repeat(32);

function stub(api: 'v1' | 'v2', states: string[]) {
  const calls: Array<{ method: string; url: string; body?: unknown; headers?: any }> = [];
  const wrap = (data: unknown) => ({ data: api === 'v2' ? { data } : data });
  const http: any = {
    post: async (url: string, body: unknown) => {
      calls.push({ method: 'POST', url, body });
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

test('studies pdf: creates the job, polls until ready and saves the file (v2 with the key, v1 with the job token)', async () => {
  for (const api of ['v1', 'v2'] as const) {
    const { http, calls } = stub(api, ['running', 'ready']);
    const written: Array<[string, Buffer]> = [];
    let clock = 0;
    const run = await runPdfJob(api, http, { studyId: STUDY, templateId: TEMPLATE, quality: 2, output: '/tmp/x.pdf' }, {
      sleep: async (ms) => { clock += ms; },
      now: () => clock,
      write: (path, data) => written.push([path, data]),
    });
    assert.deepEqual(calls[0], { method: 'POST', url: '/pdf-jobs', body: { studyId: STUDY, templateId: TEMPLATE, quality: 2 } });
    assert.deepEqual(calls.slice(1).map((c) => c.url), [`/pdf-jobs/${JOB}`, `/pdf-jobs/${JOB}`, `/pdf-jobs/${JOB}/file`]);
    assert.deepEqual(calls[1].headers, api === 'v1' ? { Authorization: 'Bearer read-token' } : undefined);
    assert.deepEqual(run, { jobId: JOB, state: 'ready', documentId: 7, memoryMib: 512, seconds: 6, file: '/tmp/x.pdf', bytes: 8 });
    assert.equal(written[0][1].toString(), '%PDF-1.7');
    assert.equal(JSON.stringify(run).includes('read-token'), false);
  }
});

test('studies pdf: a job still running when the wait ends is returned without a file; --no-wait does not poll', async () => {
  const slow = stub('v2', Array(50).fill('running'));
  let clock = 0;
  const run = await runPdfJob('v2', slow.http, { studyId: STUDY, templateId: TEMPLATE, timeout: 10 }, { sleep: async (ms) => { clock += ms; }, now: () => clock, write: () => assert.fail('no file') });
  assert.equal(run.state, 'running');
  assert.equal(run.file, undefined);
  const none = stub('v2', []);
  const queued = await runPdfJob('v2', none.http, { studyId: STUDY, templateId: TEMPLATE, wait: false });
  assert.equal(queued.state, 'queued');
  assert.equal(none.calls.length, 1);
});

test('studies pdf: the account limit comes out as PDF_JOBS_LIMIT with exit code 1', async () => {
  const server = await fakeServer(() => ({ status: 429, body: { error: { code: 'PDF_JOBS_LIMIT', message: 'This account already has 5 PDF jobs in progress.' }, requestId: 'r' } }));
  try {
    const r = await runCli(['studies', 'pdf', STUDY, '--template', TEMPLATE, '--format', 'json'], { HOME: tempHome(), SUNTROPY_API_KEY: 'sun_test', SUNTROPY_GATEWAY_URL: server.url });
    assert.equal(r.code, 1);
    assert.match(r.stdout + r.stderr, /PDF_JOBS_LIMIT/);
    assert.equal(server.requests[0].url, '/api/v2/pdf-jobs');
  } finally {
    await server.close();
  }
});
