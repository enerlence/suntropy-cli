import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, profileWith, runCli, tempHome } from './helpers.js';
import { JWT, V2_KEY } from './parity-helpers.js';
import { assertTextLimits, INVENTORY_TEXT_LIMITS } from '../src/api/inventory-limits.js';
import { allOperations } from '../src/api/ops/index.js';

const x = (n: number) => 'x'.repeat(n);

async function run(token: string, args: string[], reply: { status?: number; body?: unknown } = { body: {} }) {
  const srv = await fakeServer(() => reply);
  try {
    const r = await runCli(['--server', `${srv.url}/`, ...args], {
      HOME: tempHome(profileWith(token)),
      SUNTROPY_GATEWAY_URL: srv.url,
    });
    return { ...r, requests: [...srv.requests] };
  } finally {
    await srv.close();
  }
}

/** The panel Alexandria could not create on 2026-12-18. */
const panel = (description: string) =>
  JSON.stringify({ name: x(40), peakPower: 470, efficiency: 23.5, manufacturer: { idManufacturer: 15782 }, description });

for (const [api, token] of [['v1', JWT], ['v2', V2_KEY]]) {
  for (const length of [320, 261]) {
    test(`panels create with a ${length}-character description fails before any request (${api})`, async () => {
      const r = await run(token, ['inventory', 'panels', 'create', '--data', panel(x(length))]);
      assert.equal(r.code, 1);
      assert.equal(r.requests.length, 0);
      assert.equal(r.stdout, '');
      assert.deepEqual(JSON.parse(r.stderr), {
        error: true,
        status: 400,
        code: 'VALUE_TOO_LONG',
        message: `description is ${length} characters; the maximum is 255. Shorten it: put technical data in its own fields or in the technical sheet.`,
      });
    });
  }

  test(`a 255-character description is sent as is (${api})`, async () => {
    const r = await run(token, ['inventory', 'panels', 'create', '--data', panel(x(255))]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.requests[0].body.description, x(255));
  });
}

const long = JSON.stringify({ name: x(256), identifier: x(256), label: x(256) });
const writes: [string, string[], string][] = [
  ...['panels', 'inverters', 'batteries', 'chargers'].map((r): [string, string[], string] => [r, [r], 'name']),
  ...['heatpumps', 'charger-kits', 'heatpump-kits'].map((r): [string, string[], string] => [r, [r], 'identifier']),
  ...['custom-assets', 'custom-asset-types', 'custom-fields'].map((r): [string, string[], string] => [r, [r], 'label']),
  ...['panels', 'inverters'].map((r): [string, string[], string] => [`kits ${r}`, ['kits', r], 'name']),
];
const commands: [string, string[], string][] = [
  ...writes.flatMap(([name, path, field]): [string, string[], string][] => [
    [`${name} create`, [...path, 'create', '--data', long], field],
    [`${name} update`, [...path, 'update', '1', '--data', long], field],
  ]),
  ['kits update', ['kits', 'update', '1', '--data', long], 'identifier'],
  ['kits assemble', ['kits', 'assemble', '--name', x(256), '--price', '1'], 'identifier'],
  ['kits batteries create', ['kits', 'batteries', 'create', '--data', long], 'name'],
  ['manufacturers create', ['manufacturers', 'create', '--data', long], 'name'],
];
for (const [name, args, field] of commands) {
  test(`inventory ${name} checks the length of its texts`, async () => {
    const r = await run(JWT, ['inventory', ...args]);
    assert.equal(r.code, 1);
    assert.equal(r.requests.length, 0);
    assert.match(JSON.parse(r.stderr).message, new RegExp(`(^| )${field} is 256 characters; the maximum is 255\\.`));
  });
}

test('every inventory create, update and assemble has a case above', () => {
  const ids = allOperations().map((o) => o.id).filter((id) => /^inventory\..*\.(create|update|assemble)$/.test(id));
  const covered = new Set(commands.map(([name]) => `inventory.${name.replaceAll(' ', '.')}`));
  // `kits batteries` has the operation but no `update` command.
  assert.deepEqual(ids.filter((id) => !covered.has(id)), ['inventory.kits.batteries.update']);
});

test('all the fields that do not fit are named, also in nested lists', () => {
  assert.throws(
    () =>
      assertTextLimits(
        { label: x(300), image: 'i', customFields: [{ label: 'ok' }, { label: 'o', customFieldOptions: [{ label: 'a', value: x(256) }] }] },
        INVENTORY_TEXT_LIMITS['custom-asset-types'],
      ),
    (err: any) =>
      err.message ===
      'label is 300 characters; the maximum is 255. Shorten it. ' +
        'customFields[1].customFieldOptions[0].value is 256 characters; the maximum is 255. Shorten it.',
  );
});

test('lengths are counted in characters, like MySQL', () => {
  const limits = INVENTORY_TEXT_LIMITS.panels;
  assert.doesNotThrow(() => assertTextLimits({ description: '🔋'.repeat(255) }, limits));
  assert.throws(() => assertTextLimits({ description: 'ñ'.repeat(256) }, limits), /is 256 characters/);
});

test('battery descriptions have no limit, and other values are left to the server', () => {
  assert.doesNotThrow(() => assertTextLimits({ name: 'B', description: x(5000) }, INVENTORY_TEXT_LIMITS.batteries));
  assert.doesNotThrow(() => assertTextLimits({ name: null, description: 5, referenceId: undefined }, INVENTORY_TEXT_LIMITS.panels));
  assert.doesNotThrow(() => assertTextLimits(undefined, INVENTORY_TEXT_LIMITS.panels));
});

const v1Error = { statusCode: 500, message: 'Internal server error' };
test('a 500 in a create suggests checking the long texts and keeps the answer of the server (v1)', async () => {
  const r = await run(JWT, ['inventory', 'panels', 'create', '--data', panel('ok')], { status: 500, body: v1Error });
  const err = JSON.parse(r.stderr);
  assert.equal(r.code, 1);
  assert.equal(err.error, true);
  assert.equal(err.status, 500);
  assert.match(err.message, /^Internal Server Error\. The server did not give the cause\..*long text fields/);
  assert.deepEqual(err.details, v1Error);
});

test('a 500 in an update suggests checking the long texts (v2)', async () => {
  const body = { error: { code: 'INTERNAL_ERROR', message: 'Unexpected error.' }, requestId: 'r' };
  const r = await run(V2_KEY, ['inventory', 'panels', 'update', '1', '--data', '{"name":"a"}'], { status: 500, body });
  const err = JSON.parse(r.stderr);
  assert.equal(err.code, 'INTERNAL_ERROR');
  assert.match(err.message, /^Unexpected error\. The server did not give the cause\./);
});

test('other errors, and a 500 in a read, carry no hint', async () => {
  const bad = await run(JWT, ['inventory', 'panels', 'create', '--data', panel('ok')], { status: 400, body: { message: 'x' } });
  assert.equal(JSON.parse(bad.stderr).message, 'Bad Request');
  const read = await run(JWT, ['inventory', 'panels', 'get', '1'], { status: 500, body: v1Error });
  assert.equal(JSON.parse(read.stderr).message, 'Internal Server Error');
});
