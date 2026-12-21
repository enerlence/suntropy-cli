import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHtmlPage, resolvePath, searchFormulas, summarize, templateView, validatePages } from '../src/templates/html.js';
import { initTemplateDir, planPush, readTemplateDir, writeTemplateDir } from '../src/templates/workdir.js';
import { runPdfJob } from '../src/commands/studies/pdf.js';
import { env, parity, V2_KEY } from './parity-helpers.js';
import { fakeServer, profileWith, runCli, tempHome } from './helpers.js';

const ID = '6601a0b7c2d3e4f5a6b7c8d9';
const STUDY = '64f0c0ffee0000000000abcd';
const tmp = () => mkdtempSync(join(tmpdir(), 'suntropy-tpl-'));

/** A template as sharing stores it: one HTML page and one built in the editor. */
const RAW = {
  _id: ID,
  clientUID: 'client-1',
  templateName: 'Propuesta HTML',
  templateIdentifier: 'solarStudy',
  landscape: false,
  language: 'es',
  templatePages: [
    { uuid: 'p-html', isHtml: true, isLayout: true, layout: [], htmlContent: { html: '<h1>${clientDetails.identifier}</h1>', css: 'h1{color:var(--primary)}' } },
    { uuid: 'p-layout', isLayout: true, layout: [{ i: 'a' }, { i: 'b' }], shapesLayout: [] },
  ],
};

// ─── Checks ───────────────────────────────────────────────────────────────

test('validate: unknown formulas are errors; catalogue, custom fields, abbreviations and [n] paths pass', () => {
  const issues = validatePages('solarStudy', [
    {
      html: '&{PEAK_POWER} &{TSAVE} ${customFieldsValues.obra.ref} ${pageNumber} ${solarInverters[0].name} &{NOPE}',
      js: "suntropy.formula('PEAK_POWER'); suntropy.formula('NOPE2');",
    },
  ]);
  assert.deepEqual(
    issues.map((i) => [i.level, i.part, i.message.split(':')[0]]),
    [
      ['error', 'html', '&{NOPE} is not a formula of solarStudy'],
      ['error', 'js', "suntropy.formula('NOPE2')"],
    ],
  );
});

test('validate: tokens in js are not checked as tokens; broken js, http scripts and figures by hand are', () => {
  const issues = validatePages('solarStudy', [{ html: '<p>Ahorro: 1.250 €</p>', js: 'var s = "&{NOPE}"; if (', externalScripts: ['http://cdn.x/chart.js'] }]);
  assert.deepEqual(issues.map((i) => `${i.level}:${i.part}`).sort(), ['error:externalScripts', 'error:js', 'warning:html']);
});

test('validate: a parameter outside the catalogue warns, and size limits are errors', () => {
  const [warning] = validatePages('solarStudy', [{ html: '${made.up.field}' }]);
  assert.equal(warning.level, 'warning');
  const [error] = validatePages('solarStudy', [{ html: 'x'.repeat(512 * 1024 + 1) }]);
  assert.match(error.message, /limit is 524288/);
});

test('catalogue search puts the phrase in the label first', () => {
  assert.equal(searchFormulas('solarStudy', { search: 'potencia pico' })[0].token, '&{PEAK_POWER}');
  assert.ok(searchFormulas('solarStudy', { kind: 'function', category: 'Económico' }).every((f) => f.kind === 'function' && f.category === 'Economic'));
  assert.deepEqual(searchFormulas('noSuchType'), []);
});

test('catalogue search: words in the label, installer synonyms, no repeated tokens', () => {
  const top = (q: string, n = 3) => searchFormulas('solarStudy', { search: q }).slice(0, n).map((f) => f.token);
  assert.ok(top('ahorro anual').includes('&{ANNUAL_ECONOMIC_SAVING}'));
  assert.equal(top('inversión presupuesto')[0], '&{TOTAL_PVPO_COST}');
  assert.ok(top('retorno inversión').includes('&{ROUNDED_VALUE_ROI}'));
  for (const q of ['co2', 'árboles', 'tarifa']) {
    const tokens = searchFormulas('solarStudy', { search: q }).map((f) => f.token);
    assert.equal(new Set(tokens).size, tokens.length, q);
  }
});

test('data: paths resolve like the renderer, curves are summarised', () => {
  const study = { clientDetails: { identifier: 'Ana' }, surfaces: [{ peakPower: 3 }, { peakPower: 4 }], production: { days: Array(365).fill({}) } };
  assert.equal(resolvePath(study, 'clientDetails.identifier'), 'Ana');
  assert.equal(resolvePath(study, 'surfaces.[1].peakPower'), 4);
  assert.equal(resolvePath(study, 'surfaces[0].peakPower'), 3);
  assert.deepEqual(resolvePath(study, 'surfaces[*].peakPower'), [3, 4]);
  assert.equal(resolvePath(study, 'nope.deeper'), undefined);
  assert.equal((summarize(study) as any).production.type, 'curve');
});

// ─── Folder and push plan ─────────────────────────────────────────────────

test('init writes a folder that passes the checks', () => {
  const dir = join(tmp(), 'tpl');
  initTemplateDir(dir, { templateName: 'Nueva', templateIdentifier: 'solarStudy' });
  const local = readTemplateDir(dir);
  assert.equal(local.pages.length, 1);
  assert.deepEqual(validatePages('solarStudy', [local.pages[0].content!]), []);
});

test('pull + push plan: replace what changed, add pages without uuid, keep editor pages, reorder', () => {
  const dir = join(tmp(), 'tpl');
  const remote = templateView(RAW, true);
  const manifest = writeTemplateDir(dir, remote);
  assert.deepEqual(manifest.pages[1], { uuid: 'p-layout', kind: 'layout', note: 'Built in the template editor: kept in its place, not editable here.' });
  // Unchanged folder: nothing to do.
  assert.deepEqual(planPush(readTemplateDir(dir), remote), { actions: [], warnings: [] });

  const pageDir = (manifest.pages[0] as any).dir;
  writeFileSync(join(dir, pageDir, 'page.html'), '<h1>&{PEAK_POWER}</h1>');
  mkdirSync(join(dir, 'pages/03-new'), { recursive: true });
  writeFileSync(join(dir, 'pages/03-new/page.html'), '<p>nueva</p>');
  const edited = { ...manifest, templateName: 'Otra', pages: [{ dir: 'pages/03-new' }, manifest.pages[1], manifest.pages[0]] };
  writeFileSync(join(dir, 'template.json'), JSON.stringify(edited));
  const plan = planPush(readTemplateDir(dir), remote);
  assert.deepEqual(plan.actions, [
    { action: 'update-template', changes: { templateName: 'Otra' } },
    { action: 'add-page', dir: 'pages/03-new', localIndex: 0 },
    { action: 'replace-page', uuid: 'p-html', dir: pageDir },
    { action: 'reorder' },
  ]);
});

test('push plan: a page appended at the end needs no reorder; one in the middle does', () => {
  const dir = join(tmp(), 'tpl');
  const remote = templateView(RAW, true);
  const manifest = writeTemplateDir(dir, remote);
  mkdirSync(join(dir, 'pages/new'), { recursive: true });
  writeFileSync(join(dir, 'pages/new/page.html'), '<p>x</p>');
  writeFileSync(join(dir, 'template.json'), JSON.stringify({ ...manifest, pages: [...manifest.pages, { dir: 'pages/new' }] }));
  assert.deepEqual(planPush(readTemplateDir(dir), remote).actions, [{ action: 'add-page', dir: 'pages/new', localIndex: 2 }]);
  writeFileSync(join(dir, 'template.json'), JSON.stringify({ ...manifest, pages: [manifest.pages[0], { dir: 'pages/new' }, manifest.pages[1]] }));
  assert.deepEqual(planPush(readTemplateDir(dir), remote).actions.map((a) => a.action), ['add-page', 'reorder']);
});

test('push plan: pages left out stay unless --prune; editor pages need --convert', () => {
  const dir = join(tmp(), 'tpl');
  const remote = templateView(RAW, true);
  const manifest = writeTemplateDir(dir, remote);
  writeFileSync(join(dir, 'template.json'), JSON.stringify({ ...manifest, pages: [manifest.pages[1]] }));
  assert.match(planPush(readTemplateDir(dir), remote).warnings[0], /stays \(pass --prune/);
  assert.deepEqual(planPush(readTemplateDir(dir), remote, { prune: true }).actions, [{ action: 'remove-page', uuid: 'p-html' }]);

  mkdirSync(join(dir, 'pages/x'), { recursive: true });
  writeFileSync(join(dir, 'pages/x/page.html'), '<p>x</p>');
  writeFileSync(join(dir, 'template.json'), JSON.stringify({ ...manifest, pages: [manifest.pages[0], { dir: 'pages/x', uuid: 'p-layout' }] }));
  assert.throws(() => planPush(readTemplateDir(dir), remote), /--convert/);
  assert.deepEqual(planPush(readTemplateDir(dir), remote, { convert: true }).actions, [{ action: 'replace-page', uuid: 'p-layout', dir: 'pages/x', convert: true }]);
});

// ─── Routes per API version ───────────────────────────────────────────────

const V1 = '/templates/templates';

test('templates get: v1 reads the raw template and shapes it as the v2 does', () =>
  parity({
    name: 'templates get',
    args: ['templates', 'get', ID],
    v1: { [`GET ${V1}/findTemplate/${ID}`]: RAW },
    v2: { [`GET /api/v2/templates/${ID}`]: env(templateView(RAW, false)) },
    expectV1: [{ method: 'GET', path: `${V1}/findTemplate/${ID}` }],
    expectV2: [{ method: 'GET', path: `/api/v2/templates/${ID}`, query: { pages: 'summary' } }],
    check: (out) => assert.deepEqual(out.pages.map((p: any) => p.kind), ['html', 'layout']),
  }));

test('templates get: v1 refuses a template of another account (findTemplate is public)', async () => {
  const { v1 } = await parity({
    name: 'other account',
    args: ['templates', 'get', ID],
    v1: { [`GET ${V1}/findTemplate/${ID}`]: { ...RAW, clientUID: 'someone-else' } },
    v2: { [`GET /api/v2/templates/${ID}`]: { status: 404, body: { error: { code: 'TEMPLATE_NOT_FOUND', message: 'Template not found' } } } },
    expectV1: [{ method: 'GET', path: `${V1}/findTemplate/${ID}` }],
    expectV2: [{ method: 'GET', path: `/api/v2/templates/${ID}` }],
    code: 1,
  });
  assert.match(v1.stdout + v1.stderr, /TEMPLATE_NOT_FOUND/);
});

test('templates create --html: v1 builds the HTML page, v2 sends the code', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'p.html'), '<h1>&{PEAK_POWER}</h1>');
  writeFileSync(join(dir, 'p.css'), 'h1{}');
  const created = { ...RAW, templateName: 'Nueva', templatePages: [RAW.templatePages[0]] };
  const { v1 } = await parity({
    name: 'templates create',
    args: ['templates', 'create', '--name', 'Nueva', '--html', join(dir, 'p.html'), '--css', join(dir, 'p.css'), '--script', 'https://cdn.x/c.js'],
    v1: { [`POST ${V1}/saveTemplate`]: created },
    v2: { 'POST /api/v2/templates': { status: 201, body: env(templateView(created, false)) } },
    expectV1: [{ method: 'POST', path: `${V1}/saveTemplate` }],
    expectV2: [
      {
        method: 'POST',
        path: '/api/v2/templates',
        body: { templateName: 'Nueva', templateIdentifier: 'solarStudy', landscape: false, pages: [{ html: '<h1>&{PEAK_POWER}</h1>', css: 'h1{}', externalScripts: ['https://cdn.x/c.js'] }] },
      },
    ],
  });
  const body = v1.requests[0].body;
  assert.equal(body.templatePages.length, 1);
  const { uuid, ...page } = body.templatePages[0];
  assert.match(uuid, /^[0-9a-f-]{36}$/);
  const { uuid: _u, ...expected } = buildHtmlPage({ html: '<h1>&{PEAK_POWER}</h1>', css: 'h1{}', externalScripts: ['https://cdn.x/c.js'] });
  assert.deepEqual(page, expected);
});

test('templates create: errors of the checks stop it before any request', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'p.html'), '&{NOPE}');
  await parity({
    name: 'create invalid',
    args: ['templates', 'create', '--name', 'X', '--html', join(dir, 'p.html')],
    v1: {},
    v2: {},
    expectV1: [],
    expectV2: [],
    code: 1,
  });
});

test('templates pages add --position: v1 writes the pages, v2 posts one page', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'p.html'), '<p>${clientDetails.identifier}</p>');
  const { v1 } = await parity({
    name: 'pages add',
    args: ['templates', 'pages', 'add', ID, '--html', join(dir, 'p.html'), '--position', '1'],
    v1: { [`GET ${V1}/findTemplate/${ID}`]: RAW, [`PUT ${V1}/content/${ID}`]: (req: any) => ({ ...RAW, templatePages: req.body }) },
    v2: {
      [`GET /api/v2/templates/${ID}`]: env(templateView(RAW, false)),
      [`POST /api/v2/templates/${ID}/pages`]: (req: any) => ({ status: 201, body: env({ uuid: 'p-new', index: 0, kind: 'html', bytes: Buffer.byteLength(req.body.html) }) }),
    },
    expectV1: [{ method: 'PUT', path: `${V1}/content/${ID}` }],
    expectV2: [{ method: 'POST', path: `/api/v2/templates/${ID}/pages`, body: { html: '<p>${clientDetails.identifier}</p>', position: 0 } }],
    normalize: ({ uuid, ...rest }: any) => rest,
  });
  const pages = v1.requests.find((r) => r.method === 'PUT')!.body;
  assert.deepEqual(pages.map((p: any) => p.uuid).slice(1), ['p-html', 'p-layout']);
  assert.equal(pages[0].isHtml, true);
});

test('templates pages replace: an editor page needs --convert (v1 checks it like the v2)', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'p.html'), '<p>x</p>');
  const args = ['templates', 'pages', 'replace', ID, 'p-layout', '--html', join(dir, 'p.html')];
  const v1 = { [`GET ${V1}/findTemplate/${ID}`]: RAW, [`PUT ${V1}/content/${ID}`]: (req: any) => ({ ...RAW, templatePages: req.body }) };
  const conflict = { status: 409, body: { error: { code: 'PAGE_NOT_HTML', message: 'not html' } } };
  const { v1: refused } = await parity({
    name: 'replace refused',
    args,
    v1,
    v2: { [`GET /api/v2/templates/${ID}`]: env(templateView(RAW, false)), [`PUT /api/v2/templates/${ID}/pages/p-layout`]: conflict },
    expectV1: [],
    expectV2: [{ method: 'PUT', path: `/api/v2/templates/${ID}/pages/p-layout`, body: { html: '<p>x</p>' } }],
    code: 1,
  });
  assert.ok(!refused.requests.some((r) => r.method === 'PUT'));
  assert.match(refused.stdout + refused.stderr, /PAGE_NOT_HTML/);

  const { v1: converted } = await parity({
    name: 'replace --convert',
    args: [...args, '--convert'],
    v1,
    v2: {
      [`GET /api/v2/templates/${ID}`]: env(templateView(RAW, false)),
      [`PUT /api/v2/templates/${ID}/pages/p-layout`]: env({ uuid: 'p-layout', index: 1, kind: 'html', bytes: 8 }),
    },
    expectV1: [{ method: 'PUT', path: `${V1}/content/${ID}` }],
    expectV2: [{ method: 'PUT', path: `/api/v2/templates/${ID}/pages/p-layout`, body: { html: '<p>x</p>', convert: true } }],
  });
  const page = converted.requests.find((r) => r.method === 'PUT')!.body[1];
  assert.equal(page.isHtml, true);
  assert.deepEqual(page.layout, [{ i: 'a' }, { i: 'b' }], 'the components stay, hidden');
});

test('templates pages move and delete', async () => {
  const reordered = { ...RAW, templatePages: [RAW.templatePages[1], RAW.templatePages[0]] };
  await parity({
    name: 'pages move',
    args: ['templates', 'pages', 'move', ID, 'p-layout', '--to', '1'],
    v1: { [`GET ${V1}/findTemplate/${ID}`]: RAW, [`PUT ${V1}/content/${ID}`]: reordered },
    v2: {
      [`GET /api/v2/templates/${ID}`]: env(templateView(RAW, false)),
      [`PUT /api/v2/templates/${ID}/pages`]: env(templateView(reordered, false).pages),
    },
    expectV1: [{ method: 'PUT', path: `${V1}/content/${ID}` }],
    expectV2: [{ method: 'PUT', path: `/api/v2/templates/${ID}/pages`, body: { order: ['p-layout', 'p-html'] } }],
  });
  await parity({
    name: 'delete without --yes',
    args: ['templates', 'delete', ID],
    v1: {},
    v2: {},
    expectV1: [],
    expectV2: [],
    code: 1,
  });
  await parity({
    name: 'delete',
    args: ['templates', 'delete', ID, '--yes'],
    v1: { [`GET ${V1}/findTemplate/${ID}`]: RAW, [`DELETE ${V1}/${ID}`]: { affected: 1 } },
    v2: { [`DELETE /api/v2/templates/${ID}`]: env({ _id: ID, deleted: true }) },
    expectV1: [{ method: 'DELETE', path: `${V1}/${ID}` }],
    expectV2: [{ method: 'DELETE', path: `/api/v2/templates/${ID}` }],
  });
});

test('templates catalog: a session reads the bundled catalogue without requests, a key the API', async () => {
  const formulas = searchFormulas('solarStudy', { search: 'potencia pico' });
  await parity({
    name: 'catalog formulas',
    args: ['templates', 'catalog', 'formulas', '--search', 'potencia pico'],
    v1: {},
    v2: { 'GET /api/v2/templates/catalog/formulas': env(formulas) },
    expectV1: [],
    expectV2: [{ method: 'GET', path: '/api/v2/templates/catalog/formulas', query: { templateIdentifier: 'solarStudy', search: 'potencia pico' } }],
  });
});

test('templates push: sends only what changed and saves the new page uuids in template.json', async () => {
  const dir = join(tmp(), 'tpl');
  const manifest = writeTemplateDir(dir, templateView(RAW, true));
  mkdirSync(join(dir, 'pages/03-new'), { recursive: true });
  writeFileSync(join(dir, 'pages/03-new/page.html'), '<p>${clientDetails.identifier}</p>');
  writeFileSync(join(dir, 'template.json'), JSON.stringify({ ...manifest, pages: [...manifest.pages, { dir: 'pages/03-new' }] }));
  let pages = templateView(RAW, false).pages;
  const srv = await fakeServer((req) => {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === `/api/v2/templates/${ID}`)
      return { body: env(url.searchParams.get('pages') === 'summary' ? { ...templateView(RAW, false), pages } : templateView(RAW, true)) };
    if (req.method === 'POST' && url.pathname === `/api/v2/templates/${ID}/pages`) {
      const page = { uuid: 'p-new', index: pages.length, kind: 'html' as const, bytes: 1 };
      pages = [...pages, page];
      return { status: 201, body: env(page) };
    }
    if (req.method === 'PUT' && url.pathname === `/api/v2/templates/${ID}/pages`) return { body: env(pages) };
    return { status: 404, body: { error: { code: 'NOT_FOUND', message: req.url } } };
  });
  try {
    const home = tempHome(profileWith(V2_KEY));
    const r = await runCli(['templates', 'push', ID, '--dir', dir, '--format', 'json'], { HOME: home, SUNTROPY_GATEWAY_URL: srv.url });
    assert.equal(r.code, 0, r.stderr + r.stdout);
    assert.deepEqual(
      srv.requests.map((q) => `${q.method} ${new URL(q.url, 'http://x').pathname}`),
      // A page added at the end is already in place: no reorder.
      [`GET /api/v2/templates/${ID}`, `POST /api/v2/templates/${ID}/pages`, `GET /api/v2/templates/${ID}`],
    );
    assert.equal(JSON.parse(r.stdout).changes, 1);
    assert.equal(JSON.parse(readFileSync(join(dir, 'template.json'), 'utf-8')).pages[2].uuid, 'p-new');
  } finally {
    await srv.close();
  }
});

// ─── Preview ──────────────────────────────────────────────────────────────

test('runPdfJob keeps what the HTML pages reported while rendering', async () => {
  const diagnostics = [{ pageUuid: 'p-html', pageIndex: 0, ready: false, errors: [{ type: 'error', message: 'Chart is not defined', line: 3 }], logs: [], externalScripts: [] }];
  const http: any = {
    post: async () => ({ data: { data: { jobId: 'a'.repeat(32), state: 'ready', documentId: 1, pageDiagnostics: diagnostics } } }),
    get: async () => ({ data: Buffer.from('%PDF') }),
  };
  const result = await runPdfJob('v2', http, { studyId: STUDY, templateId: ID, output: '/tmp/x.pdf' }, { write: () => {}, now: () => 0 });
  assert.deepEqual(result.pageDiagnostics, diagnostics);
});
