/**
 * HTML templates: create and edit templates made of HTML pages, and read the
 * catalogue of what a page can print.
 *
 * v2 (API key): `/api/v2/templates…`, served by sharing, which builds the
 * pages and validates them. v1 (user session): the raw template routes of
 * sharing (`<server>/templates/templates/*`); the pages are built and the
 * answers shaped here (`src/templates/html.ts`) so both print the same JSON.
 * The catalogue has no v1 route: a session reads the snapshot bundled with
 * the CLI.
 */
import { CliError } from '../../client.js';
import { custom, operation, send, v2, type Ctx } from '../core.js';
import { tenantOf } from '../translate.js';
import {
  buildHtmlPage,
  bundledCategories,
  cleanContent,
  pageView,
  searchFormulas,
  templateView,
  type FormulaCategory,
  type FormulaEntry,
  type HtmlContent,
  type PageView,
  type TemplateView,
} from '../../templates/html.js';
import { HTML_PAGE_RUNTIME } from '../../templates/runtime.js';

export interface TemplateMeta {
  templateName?: string;
  templateDescription?: string;
  landscape?: boolean;
  language?: string;
}

export interface CreateTemplateInput extends TemplateMeta {
  templateName: string;
  templateIdentifier: string;
  pages: HtmlContent[];
}

const notFound = () => new CliError('Template not found in this account.', 'TEMPLATE_NOT_FOUND', 404);

/** v1: the raw document, only if it belongs to the session's account (the route itself is public). */
async function loadV1(ctx: Ctx, id: string): Promise<any> {
  const template = await send(ctx, 'get', `/templates/findTemplate/${encodeURIComponent(id)}`);
  const tenant = tenantOf(ctx);
  if (!template || typeof template !== 'object' || !template._id || (tenant && template.clientUID !== tenant)) throw notFound();
  return template;
}

/** v1: writes the whole list of pages, the way the editor saves them. */
async function savePagesV1(ctx: Ctx, id: string, pages: any[]): Promise<any> {
  const saved = await send(ctx, 'put', `/templates/content/${encodeURIComponent(id)}`, { body: pages });
  if (!saved || !saved._id) throw notFound();
  return saved;
}

const pagesOf = (template: any): any[] => (Array.isArray(template?.templatePages) ? template.templatePages : []);

function pageIndex(pages: any[], uuid: string): number {
  const index = pages.findIndex((page) => page?.uuid === uuid);
  if (index < 0) throw new CliError(`Page ${uuid} not found in this template.`, 'PAGE_NOT_FOUND', 404);
  return index;
}

const nameTaken = () =>
  new CliError('There is already a template with this name and type. Choose another name or update that one.', 'TEMPLATE_NAME_TAKEN', 409);

export const HTML_TEMPLATES = {
  get: operation<{ id: string; full: boolean }, TemplateView>('templates.get', {
    v1: custom(async (ctx, i) => templateView(await loadV1(ctx, i.id), i.full), 'templates'),
    v2: v2('get', (i) => `/templates/${encodeURIComponent(i.id)}`, { query: (i) => (i.full ? undefined : { pages: 'summary' }) }),
  }),

  create: operation<CreateTemplateInput, TemplateView>('templates.create', {
    v1: custom(async (ctx, i) => {
      const saved = await send(ctx, 'post', '/templates/saveTemplate', {
        body: {
          templateName: i.templateName,
          templateIdentifier: i.templateIdentifier,
          ...(i.templateDescription !== undefined ? { templateDescription: i.templateDescription } : {}),
          landscape: !!i.landscape,
          ...(i.language ? { language: i.language } : {}),
          templatePages: i.pages.map((page) => buildHtmlPage(page)),
        },
      });
      // sharing answers 200 `{ error: 'Existing template name' }` on a repeated name.
      if (!saved?._id) throw nameTaken();
      return templateView(saved, false);
    }, 'templates'),
    v2: v2('post', '/templates', {
      body: (i) => ({ ...i, pages: i.pages.map(cleanContent) }),
    }),
  }),

  update: operation<{ id: string } & TemplateMeta, TemplateView>('templates.update', {
    v1: custom(async (ctx, { id, ...patch }) => {
      await loadV1(ctx, id);
      const saved = await send(ctx, 'put', `/templates/updateTemplate/${encodeURIComponent(id)}`, { body: patch });
      if (saved?.error) throw nameTaken();
      if (!saved?._id) throw notFound();
      return templateView(saved, false);
    }, 'templates'),
    v2: v2('patch', (i) => `/templates/${encodeURIComponent(i.id)}`, { body: ({ id, ...patch }) => patch }),
  }),

  remove: operation<{ id: string }, { _id: string; deleted: boolean }>('templates.delete', {
    v1: custom(async (ctx, i) => {
      await loadV1(ctx, i.id);
      const result = await send(ctx, 'delete', `/templates/${encodeURIComponent(i.id)}`);
      if (!result?.affected) throw notFound();
      return { _id: i.id, deleted: true };
    }, 'templates'),
    v2: v2('delete', (i) => `/templates/${encodeURIComponent(i.id)}`),
  }),

  addPage: operation<{ id: string; page: HtmlContent; position?: number }, PageView>('templates.pages.add', {
    v1: custom(async (ctx, i) => {
      const pages = [...pagesOf(await loadV1(ctx, i.id))];
      const position = Math.min(i.position ?? pages.length, pages.length);
      const page = buildHtmlPage(i.page);
      pages.splice(position, 0, page);
      await savePagesV1(ctx, i.id, pages);
      return pageView(page, position, false);
    }, 'templates'),
    v2: v2('post', (i) => `/templates/${encodeURIComponent(i.id)}/pages`, {
      body: (i) => ({ ...cleanContent(i.page), ...(i.position !== undefined ? { position: i.position } : {}) }),
    }),
  }),

  replacePage: operation<{ id: string; uuid: string; page: HtmlContent; convert?: boolean }, PageView>('templates.pages.replace', {
    v1: custom(async (ctx, i) => {
      const pages = [...pagesOf(await loadV1(ctx, i.id))];
      const index = pageIndex(pages, i.uuid);
      if (!pages[index].isHtml && !i.convert)
        throw new CliError(
          'This page was built with components in the editor. Pass --convert to turn it into an HTML page (its components are kept, hidden).',
          'PAGE_NOT_HTML',
          409,
        );
      pages[index] = { ...pages[index], isHtml: true, htmlContent: cleanContent(i.page) };
      await savePagesV1(ctx, i.id, pages);
      return pageView(pages[index], index, false);
    }, 'templates'),
    v2: v2('put', (i) => `/templates/${encodeURIComponent(i.id)}/pages/${encodeURIComponent(i.uuid)}`, {
      body: (i) => ({ ...cleanContent(i.page), ...(i.convert ? { convert: true } : {}) }),
    }),
  }),

  removePage: operation<{ id: string; uuid: string }, { uuid: string; deleted: boolean }>('templates.pages.remove', {
    v1: custom(async (ctx, i) => {
      const pages = pagesOf(await loadV1(ctx, i.id));
      pageIndex(pages, i.uuid);
      if (pages.length === 1)
        throw new CliError('A template needs at least one page. Delete the template instead.', 'LAST_PAGE', 409);
      await savePagesV1(ctx, i.id, pages.filter((page) => page?.uuid !== i.uuid));
      return { uuid: i.uuid, deleted: true };
    }, 'templates'),
    v2: v2('delete', (i) => `/templates/${encodeURIComponent(i.id)}/pages/${encodeURIComponent(i.uuid)}`),
  }),

  reorder: operation<{ id: string; order: string[] }, PageView[]>('templates.pages.reorder', {
    v1: custom(async (ctx, i) => {
      const pages = pagesOf(await loadV1(ctx, i.id));
      const uuids = pages.map((page) => page?.uuid);
      if (i.order.length !== uuids.length || new Set(i.order).size !== i.order.length || !i.order.every((uuid) => uuids.includes(uuid)))
        throw new CliError('The order must list every page uuid of the template exactly once.', 'INVALID_PARAMETER', 400);
      const saved = await savePagesV1(ctx, i.id, i.order.map((uuid) => pages.find((page) => page?.uuid === uuid)));
      return templateView(saved, false).pages;
    }, 'templates'),
    v2: v2('put', (i) => `/templates/${encodeURIComponent(i.id)}/pages`, { body: (i) => ({ order: i.order }) }),
  }),

  categories: operation<{ templateIdentifier: string }, FormulaCategory[]>('templates.catalog.categories', {
    v1: custom(async (_ctx, i) => bundledCategories(i.templateIdentifier), 'templates'),
    v2: v2('get', '/templates/catalog/categories', { query: (i) => ({ templateIdentifier: i.templateIdentifier }) }),
  }),

  formulas: operation<{ templateIdentifier: string; category?: string; search?: string; kind?: string }, FormulaEntry[]>('templates.catalog.formulas', {
    v1: custom(async (_ctx, { templateIdentifier, ...filters }) => searchFormulas(templateIdentifier, filters), 'templates'),
    v2: v2('get', '/templates/catalog/formulas', {
      query: (i) => ({ templateIdentifier: i.templateIdentifier, category: i.category, search: i.search, kind: i.kind }),
    }),
  }),

  runtime: operation<Record<string, never>, unknown>('templates.catalog.runtime', {
    v1: custom(async () => HTML_PAGE_RUNTIME, 'templates'),
    v2: v2('get', '/templates/catalog/runtime'),
  }),
};
