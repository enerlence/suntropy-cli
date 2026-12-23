import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, profileWith, runCli, tempHome, type RecordedRequest } from './helpers.js';
import { JWT, V2_KEY } from './parity-helpers.js';
import { classifyPath } from '../src/access.js';
import { parseWeekdays } from '../src/commands/scheduled-tasks/index.js';

const BASE = '/solar/api/alexandria-scheduled-tasks';
const TASK = { id: 4, name: 'Resumen', status: 'ACTIVE', nextRunAt: '2026-12-28T07:00:00.000Z' };

async function run(args: string[], reply: { status?: number; body?: unknown } = { body: TASK }, token = JWT) {
  const server = await fakeServer(() => reply as any);
  try {
    const result = await runCli(['--server', `${server.url}/`, 'scheduled-tasks', ...args], {
      HOME: tempHome(profileWith(token, 'https://api.enerlence.com')),
      SUNTROPY_GATEWAY_URL: server.url,
    });
    return { ...result, requests: server.requests as RecordedRequest[] };
  } finally {
    await server.close();
  }
}

test('create sends the schedule as the API expects it', async () => {
  const r = await run(['create', '--name', 'Resumen', '--instructions', 'Haz un resumen', '--frequency', 'weekly', '--every', '2',
    '--weekdays', 'mon, FRI', '--time', '08:00', '--timezone', 'Europe/Madrid']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.requests.length, 1);
  assert.equal(`${r.requests[0].method} ${r.requests[0].url}`, `POST ${BASE}`);
  assert.deepEqual(r.requests[0].body, {
    name: 'Resumen', instructions: 'Haz un resumen', frequency: 'WEEKLY', interval: 2, time: '08:00', weekdays: [1, 5], timezone: 'Europe/Madrid',
  });
  assert.deepEqual(JSON.parse(r.stdout), TASK);
});

test('create does not guess the time zone: the sandbox is not where the user is', async () => {
  const r = await run(['create', '--name', 'X', '--instructions', 'Y', '--frequency', 'monthly', '--month-day', '31', '--time', '18:00']);
  assert.deepEqual(r.requests[0].body, { name: 'X', instructions: 'Y', frequency: 'MONTHLY', monthDay: 31, time: '18:00' });
});

test('update sends only the flags passed', async () => {
  const r = await run(['update', '4', '--time', '09:30']);
  assert.equal(`${r.requests[0].method} ${r.requests[0].url}`, `PUT ${BASE}/4`);
  assert.deepEqual(r.requests[0].body, { time: '09:30' });
});

test('the rest of the commands and their routes', async () => {
  for (const [args, expected] of [
    [['list'], `GET ${BASE}`],
    [['get', '4'], `GET ${BASE}/4`],
    [['pause', '4'], `POST ${BASE}/4/pause`],
    [['resume', '4'], `POST ${BASE}/4/resume`],
    [['run', '4'], `POST ${BASE}/4/run`],
    [['runs', '4', '--limit', '5'], `GET ${BASE}/4/runs?limit=5`],
  ] as const) {
    const r = await run([...args]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(`${r.requests[0].method} ${r.requests[0].url}`, expected);
  }
  const deleted = await run(['delete', '4'], { status: 204 });
  assert.equal(`${deleted.requests[0].method} ${deleted.requests[0].url}`, `DELETE ${BASE}/4`);
  assert.deepEqual(JSON.parse(deleted.stdout), { deleted: true, id: 4 });
});

test('wrong input fails before any request', async () => {
  const schedule = ['--frequency', 'daily', '--time', '08:00'];
  for (const args of [
    ['get', 'abc'],
    ['update', '4'],
    ['create', '--name', 'X', ...schedule],
    ['create', '--name', 'X', '--instructions', 'a', '--instructions-file', 'b', ...schedule],
    ['create', '--name', 'X', '--instructions', 'a', '--frequency', 'yearly', '--time', '08:00'],
    ['update', '4', '--weekdays', 'lunes'],
    ['update', '4', '--every', '1.5'],
  ]) {
    const r = await run(args);
    assert.notEqual(r.code, 0, args.join(' '));
    assert.equal(r.requests.length, 0, args.join(' '));
  }
});

test('an API v2 key is refused: a task runs as a person', async () => {
  const r = await run(['list'], undefined, V2_KEY);
  assert.equal(r.code, 1);
  assert.equal(JSON.parse(r.stderr.trim()).code, 'V2_KEY_NOT_SUPPORTED');
  assert.equal(r.requests.length, 0);
});

test('weekdays and access tiers', () => {
  assert.deepEqual(parseWeekdays('1,sun'), [1, 7]);
  assert.throws(() => parseWeekdays('8'));
  assert.throws(() => parseWeekdays(''));
  for (const [verb, tier] of Object.entries({
    list: 'read', get: 'read', runs: 'read', create: 'write', update: 'write', pause: 'write', resume: 'write', run: 'write', delete: 'delete',
  })) {
    assert.equal(classifyPath(['scheduled-tasks', verb]), tier, verb);
  }
});
