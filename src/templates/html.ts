/**
 * HTML template pages: the shape the app stores, the view the API returns,
 * the catalogue of `${…}` / `&{…}` tokens and the checks run before writing.
 *
 * A page in HTML mode is `isHtml: true` + `htmlContent { html, css, js,
 * externalScripts, fullBleed }` (front, `Engine/utils/htmlPage`). The API v2
 * (sharing, `public-api-v2-templates.controller.ts`) builds and returns pages
 * this way; the v1 side of the CLI talks to the raw template documents, so it
 * builds and summarises them here with the same rules.
 */
import { randomUUID } from 'node:crypto';
import catalogJson from './formula-catalog.json';

export const TEMPLATE_TYPES = ['solarStudy', 'colectiveSolarStudy', 'veChargerStudy', 'heatpumpStudy', 'batteryStudy', 'connectReport'] as const;
export const LANGUAGES = ['es', 'en', 'fr', 'it', 'pt', 'cat', 'de'];
/** The sheet a page fills, and what is left inside the default 0.75 cm padding (fullBleed removes it). */
export const SHEET = {
  portrait: { size: '26.5 × 37.49 cm', usable: '25 × 35.99 cm' },
  landscape: { size: '37.49 × 26.5 cm', usable: '35.99 × 25 cm' },
};
export const LIMITS = { pageBytes: 512 * 1024, templateBytes: 8 * 1024 * 1024, pages: 60, externalScripts: 10 };

export interface HtmlContent {
  html: string;
  css?: string;
  js?: string;
  externalScripts?: string[];
  fullBleed?: boolean;
}

export type PageKind = 'html' | 'layout' | 'text' | 'prebuilt';

export interface PageView {
  uuid: string;
  index: number;
  kind: PageKind;
  bytes?: number;
  html?: string;
  css?: string;
  js?: string;
  externalScripts?: string[];
  fullBleed?: boolean;
  components?: number;
  shapes?: number;
  editable?: false;
  note?: string;
}

export interface TemplateView {
  _id: string;
  templateName: string;
  templateIdentifier: string | null;
  templateDescription?: string;
  landscape: boolean;
  landingPage?: boolean;
  language?: string;
  createdAt?: string;
  updatedAt?: string;
  pages: PageView[];
}

export const bytesOf = (...parts: (string | undefined)[]) => parts.reduce((total, part) => total + Buffer.byteLength(part || ''), 0);

/** A new HTML page, as the editor creates one (8 × 22 grid kept for switching back). */
export function buildHtmlPage(content: HtmlContent, uuid: string = randomUUID()) {
  return {
    uuid,
    isEditable: false,
    isLayout: true,
    isHtml: true,
    layout: [],
    allowOverlap: true,
    preventCollision: true,
    customGrid: { colNumber: 8, rowNumber: 22 },
    htmlContent: cleanContent(content),
  };
}

/** Only the fields a page stores, without empty optional ones. */
export function cleanContent(content: HtmlContent): HtmlContent {
  return {
    html: content.html,
    ...(content.css ? { css: content.css } : {}),
    ...(content.js ? { js: content.js } : {}),
    ...(content.externalScripts?.length ? { externalScripts: content.externalScripts } : {}),
    ...(content.fullBleed ? { fullBleed: true } : {}),
  };
}

export function pageKind(page: any): PageKind {
  if (page?.isHtml) return 'html';
  if (page?.isPreBuilt || page?.isPrebuilt) return 'prebuilt';
  if (page?.isEditable && !page?.isLayout) return 'text';
  return 'layout';
}

export function pageView(page: any, index: number, full: boolean): PageView {
  const kind = pageKind(page);
  const base = { uuid: page?.uuid, index, kind };
  if (kind !== 'html') {
    return {
      ...base,
      ...(kind === 'layout'
        ? { components: Array.isArray(page?.layout) ? page.layout.length : 0, shapes: Array.isArray(page?.shapesLayout) ? page.shapesLayout.length : 0 }
        : {}),
      editable: false,
      note: 'Built in the template editor; the API keeps it as it is.',
    };
  }
  const content = page.htmlContent || {};
  const summary: PageView = {
    ...base,
    bytes: bytesOf(content.html, content.css, content.js),
    ...(content.externalScripts?.length ? { externalScripts: content.externalScripts } : {}),
    ...(content.fullBleed ? { fullBleed: true } : {}),
  };
  return full ? { ...summary, html: content.html || '', css: content.css || '', js: content.js || '' } : summary;
}

/** The view the API v2 returns, built from a raw template document (v1). */
export function templateView(template: any, full: boolean): TemplateView {
  const pages: any[] = Array.isArray(template?.templatePages) ? template.templatePages : [];
  return {
    _id: String(template._id),
    templateName: template.templateName,
    templateIdentifier: template.templateIdentifier ?? null,
    ...(template.templateDescription ? { templateDescription: template.templateDescription } : {}),
    landscape: !!template.landscape,
    ...(template.landingPage ? { landingPage: true } : {}),
    ...(template.language ? { language: template.language } : {}),
    ...(template.creationTimestamp ? { createdAt: template.creationTimestamp } : {}),
    ...(template.lastEditTimestamp ? { updatedAt: template.lastEditTimestamp } : {}),
    pages: pages.map((page, index) => pageView(page, index, full)),
  };
}

// ─── Catalogue ────────────────────────────────────────────────────────────

export interface FormulaEntry {
  token: string;
  kind: 'parameter' | 'function';
  label: string;
  description?: string;
  category: string;
  unit?: string;
  type?: string;
  options?: Record<string, string>;
  abbreviation?: string;
}

export interface FormulaCategory {
  category: string;
  label: string;
  formulaCount: number;
  parameterCount: number;
  functionCount: number;
}

interface Catalog {
  version: number;
  templateTypes: Record<string, { categories: FormulaCategory[]; formulas: FormulaEntry[] }>;
}

/**
 * Snapshot of the front catalogue (`scripts/export-template-formula-catalog.mjs`
 * in the suntropy repo), the same one sharing serves. Used by user sessions,
 * which have no API v2 catalogue route, and by `templates validate`.
 */
const catalog = catalogJson as unknown as Catalog;

export function bundledCategories(templateIdentifier: string): FormulaCategory[] {
  return catalog.templateTypes[templateIdentifier]?.categories ?? [];
}

const normalize = (value: string) => value.trim().toLocaleLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const STOP_WORDS = new Set('del las los una con por para que the and sus sin'.split(' '));
/** Words an installer uses that the labels say differently. */
const SYNONYMS: Record<string, string[]> = {
  inversion: ['pvp', 'coste'],
  presupuesto: ['pvp', 'coste'],
  precio: ['pvp'],
  amortizacion: ['retorno', 'roi'],
  payback: ['retorno', 'roi'],
  retorno: ['roi'],
};

/** Same search as `GET /api/v2/templates/catalog/formulas` (and Alexandria's). */
export function searchFormulas(templateIdentifier: string, filters: { category?: string; search?: string; kind?: string } = {}): FormulaEntry[] {
  const type = catalog.templateTypes[templateIdentifier];
  if (!type) return [];
  const labels = new Map(type.categories.map((c) => [c.category, c.label]));
  const category = filters.category ? normalize(filters.category) : undefined;
  const scope = type.formulas.filter((formula) => {
    if (filters.kind && formula.kind !== filters.kind) return false;
    if (!category) return true;
    return normalize(formula.category) === category || normalize(labels.get(formula.category) || '') === category;
  });
  if (!filters.search) return scope;
  const phrase = normalize(filters.search);
  const terms = Array.from(new Set(phrase.split(/[\s,;/|]+/).filter((term) => term.length >= 3 && !STOP_WORDS.has(term))));
  const matches = (text: string, term: string) => text.includes(term) || (SYNONYMS[term] ?? []).some((synonym) => text.includes(synonym));
  const scored = scope
    .map((formula) => {
      const label = normalize(formula.label);
      const haystack = normalize(
        [formula.label, formula.description, formula.token, formula.abbreviation, labels.get(formula.category) || formula.category].filter(Boolean).join(' '),
      );
      const hits = terms.filter((term) => matches(haystack, term)).length;
      const labelHits = terms.filter((term) => matches(label, term)).length;
      // Every word in the label beats the literal phrase anywhere: "ahorro anual" →
      // "Ahorro económico anual" before "Ahorro anual de la batería con…".
      const strength = terms.length && labelHits === terms.length ? 2000 : haystack.includes(phrase) ? 1000 : 0;
      return { formula, hits, score: strength + labelHits * 10 + hits };
    })
    .filter((entry) => entry.score > 0);
  const all = terms.length ? scored.filter((entry) => entry.hits === terms.length || entry.score >= 1000) : scored;
  const seen = new Set<string>();
  return (all.length ? all : scored)
    // Ties: the shorter label is the plain value, the longer ones its variants.
    .sort((a, b) => b.score - a.score || a.formula.label.length - b.formula.label.length || a.formula.label.localeCompare(b.formula.label))
    .map((entry) => entry.formula)
    .filter((formula) => !seen.has(formula.token) && !!seen.add(formula.token));
}

// ─── Checks before writing ────────────────────────────────────────────────

export interface Issue {
  level: 'error' | 'warning';
  page: number;
  /** Where in the page: html, css, js or the page itself. */
  part?: 'html' | 'css' | 'js' | 'externalScripts' | 'page';
  message: string;
}

/** `${…}` and `&{…}` tokens in html or css, the only places the renderer replaces them. */
export function tokensIn(text: string): string[] {
  return Array.from((text || '').matchAll(/([$&])\{([^}\n]{1,200})\}/g), (m) => `${m[1]}{${m[2]}}`);
}

/** Literal arguments of `suntropy.get('…')` and `suntropy.formula('…')` in js. */
export function runtimeCallsIn(js: string): { fn: 'get' | 'formula'; arg: string }[] {
  return Array.from((js || '').matchAll(/suntropy\s*\.\s*(get|formula)\s*\(\s*(['"])([^'"\n]{1,200})\2\s*\)/g), (m) => ({
    fn: m[1] as 'get' | 'formula',
    arg: m[3],
  }));
}

/** Paths the renderer answers by itself, outside the catalogue. */
const SPECIAL_PARAMETERS = new Set(['pageNumber', 'totalPages', 'shareableExpirationDate']);

/**
 * What would go wrong once the page is rendered: unknown formulas (printed
 * literally, braces included), parameters that are not in the catalogue
 * (they work only if the study has that field), js that does not parse, and
 * limits the API refuses.
 */
export function validatePages(templateIdentifier: string, pages: HtmlContent[]): Issue[] {
  const issues: Issue[] = [];
  const formulas = catalog.templateTypes[templateIdentifier]?.formulas ?? [];
  const known = new Set(formulas.flatMap((f) => [f.token, ...(f.abbreviation ? [f.abbreviation] : [])]));
  const knownParameter = (path: string) =>
    SPECIAL_PARAMETERS.has(path) || path.startsWith('customFieldsValues.') || known.has('${' + path + '}') || known.has('${' + path.replace(/\[(\d+)\]/g, '.[$1]') + '}');
  if (!catalog.templateTypes[templateIdentifier])
    issues.push({ level: 'warning', page: 0, part: 'page', message: `No catalogue for template type ${templateIdentifier}: tokens are not checked.` });
  if (pages.length > LIMITS.pages) issues.push({ level: 'error', page: 0, part: 'page', message: `A template can have at most ${LIMITS.pages} pages.` });
  let total = 0;
  pages.forEach((page, index) => {
    const n = index + 1;
    if (!page.html?.trim()) issues.push({ level: 'error', page: n, part: 'html', message: 'The page has no html.' });
    const size = bytesOf(page.html, page.css, page.js);
    total += size;
    if (size > LIMITS.pageBytes)
      issues.push({ level: 'error', page: n, part: 'page', message: `${size} bytes of html + css + js; the limit is ${LIMITS.pageBytes}. Upload images as documents and link them.` });
    if ((page.externalScripts?.length ?? 0) > LIMITS.externalScripts)
      issues.push({ level: 'error', page: n, part: 'externalScripts', message: `At most ${LIMITS.externalScripts} external scripts.` });
    for (const url of page.externalScripts ?? []) {
      if (!/^https:\/\//i.test(url)) issues.push({ level: 'error', page: n, part: 'externalScripts', message: `${url}: external scripts must be https URLs.` });
    }
    if (catalog.templateTypes[templateIdentifier]) {
      for (const part of ['html', 'css'] as const) {
        for (const token of new Set(tokensIn(page[part] ?? ''))) {
          if (token.startsWith('&{') && !known.has(token))
            issues.push({ level: 'error', page: n, part, message: `${token} is not a formula of ${templateIdentifier}: it would be printed as is. Find the right one with \`suntropy templates catalog formulas --search …\`.` });
          if (token.startsWith('${') && !knownParameter(token.slice(2, -1)))
            issues.push({ level: 'warning', page: n, part, message: `${token} is not in the catalogue: it only prints if the study has that field. Check it with \`suntropy templates data --study <id> --path ${token.slice(2, -1)}\`.` });
        }
      }
      for (const call of runtimeCallsIn(page.js ?? '')) {
        if (call.fn === 'formula' && !known.has('&{' + call.arg + '}'))
          issues.push({ level: 'error', page: n, part: 'js', message: `suntropy.formula('${call.arg}'): not a formula of ${templateIdentifier}; it returns undefined.` });
      }
    }
    for (const part of ['html', 'css'] as const) {
      if (/\d[\d.,]*\s*(kWh|kWp|MWh|€)/.test((page[part] ?? '').replace(/[$&]\{[^}]*\}/g, '')))
        issues.push({ level: 'warning', page: n, part, message: 'A figure with a unit is written by hand. Values of the study must be tokens or come from suntropy.get/formula, or every document will show the same number.' });
    }
    if (page.js) {
      try {
        // Parses only: nothing runs. Pages run as classic scripts, not modules.
        new Function(page.js);
      } catch (err: any) {
        issues.push({ level: 'error', page: n, part: 'js', message: `JavaScript does not parse: ${err?.message ?? err}` });
      }
    }
  });
  if (total > LIMITS.templateBytes) issues.push({ level: 'error', page: 0, part: 'page', message: `The HTML pages add up to ${total} bytes; the limit is ${LIMITS.templateBytes}.` });
  return issues;
}

// ─── Reading values of a study ────────────────────────────────────────────

/**
 * Resolves a catalogue path (`clientDetails.identifier`, `surfaces.[0].orientation`,
 * `surfaces[*].peakPower`) against a study, as the renderer's JSONPath does for
 * these simple forms.
 */
export function resolvePath(data: unknown, path: string): unknown {
  const steps = Array.from(path.replace(/^\$\.?/, '').replace(/\.\[/g, '[').matchAll(/[^.[\]]+|\[(\d+|\*)\]/g), (m) => (m[1] !== undefined ? (m[1] === '*' ? '*' : Number(m[1])) : m[0]));
  let current: unknown[] = [data];
  let spread = false;
  for (const step of steps) {
    const next: unknown[] = [];
    for (const value of current) {
      if (value === null || value === undefined) continue;
      if (step === '*') {
        spread = true;
        if (Array.isArray(value)) next.push(...value);
        else if (typeof value === 'object') next.push(...Object.values(value as object));
      } else {
        next.push((value as any)[step as any]);
      }
    }
    current = next;
  }
  return spread ? current : current[0];
}

/**
 * A value made readable for an agent: hourly curves and long arrays are
 * replaced by a description instead of thousands of numbers.
 */
export function summarize(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) {
    if (value.length > 50) return { type: 'array', length: value.length, first: value.slice(0, 3).map((v) => summarize(v, depth + 1)) };
    return value.map((v) => summarize(v, depth + 1));
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    // A PowerCurve keeps one entry per day (`days`); 365 days × 24 h is not for reading.
    if ('days' in (value as any) && Array.isArray((value as any).days) && (value as any).days.length > 31)
      return { type: 'curve', days: (value as any).days.length, hint: 'Hourly curve: in js read it with suntropy.monthly(id) or suntropy.series(id, resolution).' };
    if (depth >= 3) return { type: 'object', keys: keys.slice(0, 30) };
    return Object.fromEntries(keys.slice(0, 200).map((key) => [key, summarize((value as any)[key], depth + 1)]));
  }
  if (typeof value === 'string' && value.length > 500) return value.slice(0, 500) + `… (${value.length} characters)`;
  return value;
}
