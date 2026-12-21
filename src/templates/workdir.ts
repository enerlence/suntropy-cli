/**
 * A template as a folder, so an agent can edit HTML, CSS and JS as files:
 *
 *   template.json            name, type, orientation… and the pages in order
 *   pages/01-cover/page.html markup of the page (required)
 *   pages/01-cover/style.css styles (optional)
 *   pages/01-cover/script.js script (optional)
 *
 * In template.json each page is `{ dir, uuid?, externalScripts?, fullBleed? }`
 * for an HTML page, or `{ uuid, kind }` for a page built in the editor, which
 * the folder only keeps in its place. A page without uuid is new.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { CliError } from '../client.js';
import { LANGUAGES, TEMPLATE_TYPES, type HtmlContent, type TemplateView } from './html.js';

export const MANIFEST = 'template.json';
const FILES = { html: 'page.html', css: 'style.css', js: 'script.js' } as const;

export interface HtmlEntry {
  dir: string;
  uuid?: string;
  externalScripts?: string[];
  fullBleed?: boolean;
}
export interface KeptEntry {
  uuid: string;
  kind: string;
  note?: string;
}
export type PageEntry = HtmlEntry | KeptEntry;
export const isHtmlEntry = (entry: PageEntry): entry is HtmlEntry => typeof (entry as HtmlEntry).dir === 'string';

export interface Manifest {
  _id?: string;
  templateName: string;
  templateIdentifier: string;
  templateDescription?: string;
  landscape?: boolean;
  language?: string;
  pages: PageEntry[];
}

export interface LocalPage {
  entry: PageEntry;
  /** Only for HTML pages. */
  content?: HtmlContent;
}

export interface LocalTemplate {
  dir: string;
  manifest: Manifest;
  pages: LocalPage[];
}

const bad = (message: string) => new CliError(message, 'INVALID_TEMPLATE_DIR');

const readIf = (file: string) => (existsSync(file) ? readFileSync(file, 'utf-8') : undefined);

/** Reads and checks a template folder. */
export function readTemplateDir(dir: string): LocalTemplate {
  const root = resolve(dir);
  const file = join(root, MANIFEST);
  if (!existsSync(file)) throw bad(`${file} not found. Start one with \`suntropy templates init --dir ${dir}\` or \`suntropy templates pull <id> --dir ${dir}\`.`);
  let manifest: Manifest;
  try {
    manifest = JSON.parse(readFileSync(file, 'utf-8'));
  } catch (err: any) {
    throw bad(`${MANIFEST} is not valid JSON: ${err.message}`);
  }
  if (!manifest || typeof manifest.templateName !== 'string' || !manifest.templateName.trim()) throw bad(`${MANIFEST}: templateName is required.`);
  if (!(TEMPLATE_TYPES as readonly string[]).includes(manifest.templateIdentifier))
    throw bad(`${MANIFEST}: templateIdentifier must be one of ${TEMPLATE_TYPES.join(', ')}.`);
  if (manifest.language !== undefined && !LANGUAGES.includes(manifest.language)) throw bad(`${MANIFEST}: language must be one of ${LANGUAGES.join(', ')}.`);
  if (!Array.isArray(manifest.pages) || !manifest.pages.length) throw bad(`${MANIFEST}: pages must list at least one page.`);
  const pages = manifest.pages.map((entry, index): LocalPage => {
    const where = `${MANIFEST} pages[${index}]`;
    if (!entry || typeof entry !== 'object') throw bad(`${where} must be an object.`);
    if (!isHtmlEntry(entry)) {
      if (typeof entry.uuid !== 'string') throw bad(`${where} needs "dir" (an HTML page) or "uuid" (a page built in the editor).`);
      return { entry };
    }
    const pageDir = resolve(root, entry.dir);
    if (relative(root, pageDir).startsWith('..')) throw bad(`${where}.dir must be inside the template folder.`);
    const html = readIf(join(pageDir, FILES.html));
    if (html === undefined) throw bad(`${where}: ${join(entry.dir, FILES.html)} not found.`);
    return {
      entry,
      content: {
        html,
        css: readIf(join(pageDir, FILES.css)),
        js: readIf(join(pageDir, FILES.js)),
        ...(entry.externalScripts?.length ? { externalScripts: entry.externalScripts } : {}),
        ...(entry.fullBleed ? { fullBleed: true } : {}),
      },
    };
  });
  return { dir: root, manifest, pages };
}

export function writeManifest(dir: string, manifest: Manifest): void {
  writeFileSync(join(resolve(dir), MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
}

const slug = (index: number, uuid: string) => `pages/${String(index + 1).padStart(2, '0')}-${uuid.slice(0, 8)}`;

/** Writes a template (with its code) as a folder. */
export function writeTemplateDir(dir: string, template: TemplateView, opts: { force?: boolean } = {}): Manifest {
  const root = resolve(dir);
  if (existsSync(root) && readdirSync(root).length && !opts.force)
    throw new CliError(`${root} is not empty. Use another --dir or pass --force to overwrite its files.`, 'DIR_NOT_EMPTY');
  mkdirSync(root, { recursive: true });
  const manifest: Manifest = {
    _id: template._id,
    templateName: template.templateName,
    templateIdentifier: template.templateIdentifier ?? 'solarStudy',
    ...(template.templateDescription ? { templateDescription: template.templateDescription } : {}),
    landscape: template.landscape,
    ...(template.language ? { language: template.language } : {}),
    pages: template.pages.map((page): PageEntry => {
      if (page.kind !== 'html') return { uuid: page.uuid, kind: page.kind, note: 'Built in the template editor: kept in its place, not editable here.' };
      const pageDir = slug(page.index, page.uuid);
      mkdirSync(join(root, pageDir), { recursive: true });
      writeFileSync(join(root, pageDir, FILES.html), page.html ?? '');
      if (page.css) writeFileSync(join(root, pageDir, FILES.css), page.css);
      if (page.js) writeFileSync(join(root, pageDir, FILES.js), page.js);
      return {
        dir: pageDir,
        uuid: page.uuid,
        ...(page.externalScripts?.length ? { externalScripts: page.externalScripts } : {}),
        ...(page.fullBleed ? { fullBleed: true } : {}),
      };
    }),
  };
  writeManifest(root, manifest);
  return manifest;
}

/** A new folder with one starter page that already uses the catalogue and the runtime. */
export function initTemplateDir(dir: string, input: { templateName: string; templateIdentifier: string; landscape?: boolean }, opts: { force?: boolean } = {}): Manifest {
  const root = resolve(dir);
  if (existsSync(root) && readdirSync(root).length && !opts.force)
    throw new CliError(`${root} is not empty. Use another --dir or pass --force.`, 'DIR_NOT_EMPTY');
  const pageDir = 'pages/01-cover';
  mkdirSync(join(root, pageDir), { recursive: true });
  writeFileSync(
    join(root, pageDir, FILES.html),
    [
      '<main class="sheet">',
      '  <header><div class="logo"></div><h1>${clientDetails.identifier}</h1></header>',
      '  <section class="kpis">',
      '    <div><span>Potencia</span><strong>&{PEAK_POWER} kWp</strong></div>',
      '    <div><span>Ahorro anual</span><strong>&{ANNUAL_ECONOMIC_SAVING} €</strong></div>',
      '  </section>',
      '  <div class="chart"><canvas id="production"></canvas></div>',
      '  <footer>Página ${pageNumber} de ${totalPages}</footer>',
      '</main>',
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(root, pageDir, FILES.css),
    [
      '.sheet { height: 100%; display: flex; flex-direction: column; gap: 1cm; font-family: inherit; }',
      '/* Account colours: always with a fallback, a colour the account has not set is not declared. */',
      'header { display: flex; align-items: center; gap: 1cm; color: var(--primary, #1f3a5f); }',
      '.logo { width: 4cm; height: 2cm; background: var(--logo-url) left center / contain no-repeat; }',
      '.kpis { display: grid; grid-template-columns: 1fr 1fr; gap: .5cm; }',
      '.kpis div { border-left: 4px solid var(--primary, #1f3a5f); padding: .3cm .5cm; }',
      '.kpis strong { display: block; font-size: 20pt; }',
      '.chart { position: relative; height: 9cm; }',
      'footer { margin-top: auto; font-size: 9pt; color: var(--btnSecondary, #888); }',
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(root, pageDir, FILES.js),
    [
      '// The PDF waits until done() runs.',
      'var done = suntropy.hold();',
      "var months = suntropy.monthly('production') || [];",
      "new Chart(document.getElementById('production'), {",
      "  type: 'bar',",
      "  data: { labels: ['E','F','M','A','M','J','J','A','S','O','N','D'], datasets: [{ label: 'kWh', data: months, backgroundColor: (suntropy.palette && suntropy.palette.primary) || '#1f3a5f' }] },",
      '  options: { animation: false, maintainAspectRatio: false, plugins: { legend: { display: false } } },',
      '});',
      'done();',
      '',
    ].join('\n'),
  );
  const manifest: Manifest = {
    templateName: input.templateName,
    templateIdentifier: input.templateIdentifier,
    landscape: !!input.landscape,
    pages: [{ dir: pageDir, externalScripts: ['https://cdn.jsdelivr.net/npm/chart.js@4'] }],
  };
  writeManifest(root, manifest);
  return manifest;
}

// ─── What `push` has to do ────────────────────────────────────────────────

export type PushAction =
  | { action: 'update-template'; changes: Record<string, unknown> }
  | { action: 'replace-page'; uuid: string; dir: string; convert?: boolean }
  | { action: 'add-page'; dir: string; localIndex: number }
  | { action: 'remove-page'; uuid: string }
  | { action: 'reorder' };

export interface PushPlan {
  actions: PushAction[];
  warnings: string[];
}

const same = (a: HtmlContent, b: { html?: string; css?: string; js?: string; externalScripts?: string[]; fullBleed?: boolean }) =>
  (a.html ?? '') === (b.html ?? '') &&
  (a.css ?? '') === (b.css ?? '') &&
  (a.js ?? '') === (b.js ?? '') &&
  JSON.stringify(a.externalScripts ?? []) === JSON.stringify(b.externalScripts ?? []) &&
  !!a.fullBleed === !!b.fullBleed;

/**
 * Compares the folder with the template on the server (`remote`, read with
 * its code) and lists the requests that make the server match the folder.
 * Pages on the server that the folder does not list stay, unless `prune`.
 */
export function planPush(local: LocalTemplate, remote: TemplateView, opts: { prune?: boolean; convert?: boolean } = {}): PushPlan {
  const actions: PushAction[] = [];
  const warnings: string[] = [];
  const m = local.manifest;
  const changes: Record<string, unknown> = {};
  if (m.templateName !== remote.templateName) changes.templateName = m.templateName;
  if ((m.templateDescription ?? '') !== (remote.templateDescription ?? '') && m.templateDescription !== undefined) changes.templateDescription = m.templateDescription;
  if (m.landscape !== undefined && !!m.landscape !== remote.landscape) changes.landscape = !!m.landscape;
  if (m.language !== undefined && m.language !== remote.language) changes.language = m.language;
  if (m.templateIdentifier !== remote.templateIdentifier)
    warnings.push(`templateIdentifier is ${remote.templateIdentifier} on the server; the type of a template cannot change (create a new one).`);
  if (Object.keys(changes).length) actions.push({ action: 'update-template', changes });

  const byUuid = new Map(remote.pages.map((page) => [page.uuid, page]));
  const listed = new Set<string>();
  local.pages.forEach(({ entry, content }, localIndex) => {
    if (!isHtmlEntry(entry)) {
      if (!byUuid.has(entry.uuid)) throw bad(`${MANIFEST}: page ${entry.uuid} (${entry.kind}) is not on the server any more. Remove it from pages.`);
      listed.add(entry.uuid);
      return;
    }
    const current = entry.uuid ? byUuid.get(entry.uuid) : undefined;
    if (!current) {
      if (entry.uuid) warnings.push(`Page ${entry.uuid} (${entry.dir}) is not on the server: it is added as a new page.`);
      actions.push({ action: 'add-page', dir: entry.dir, localIndex });
      return;
    }
    listed.add(current.uuid);
    if (current.kind !== 'html') {
      if (!opts.convert) throw bad(`${entry.dir} points to page ${current.uuid}, which was built with components in the editor. Pass --convert to turn it into an HTML page.`);
      actions.push({ action: 'replace-page', uuid: current.uuid, dir: entry.dir, convert: true });
      return;
    }
    if (!same(content!, current)) actions.push({ action: 'replace-page', uuid: current.uuid, dir: entry.dir });
  });
  const leftovers = remote.pages.filter((page) => !listed.has(page.uuid));
  for (const page of leftovers) {
    if (opts.prune && page.kind === 'html') actions.push({ action: 'remove-page', uuid: page.uuid });
    else warnings.push(`Page ${page.index + 1} (${page.uuid}, ${page.kind}) is on the server but not in ${MANIFEST}: it stays${page.kind === 'html' ? ' (pass --prune to delete it)' : ''}, after the listed pages.`);
  }
  // The server appends new pages at the end: reorder only if that is not the order of template.json.
  const kept = leftovers.filter((page) => !(opts.prune && page.kind === 'html'));
  const keptIds = new Set(kept.map((page) => page.uuid));
  const key = (entry: PageEntry, index: number) => (entry.uuid && byUuid.has(entry.uuid) ? entry.uuid : `new:${index}`);
  const desired = [...local.pages.map(({ entry }, index) => key(entry, index)), ...kept.map((page) => page.uuid)];
  const afterWrites = [
    ...remote.pages.map((page) => page.uuid).filter((uuid) => listed.has(uuid) || keptIds.has(uuid)),
    ...actions.flatMap((step) => (step.action === 'add-page' ? [`new:${step.localIndex}`] : [])),
  ];
  if (JSON.stringify(desired) !== JSON.stringify(afterWrites)) actions.push({ action: 'reorder' });
  return { actions, warnings };
}
