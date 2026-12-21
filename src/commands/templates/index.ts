import { readFileSync } from 'node:fs';
import { Command, InvalidArgumentError } from 'commander';
import { assertStudyObjectId, CliError, createApiClient, handleApiError } from '../../client.js';
import { invoke, V2_PREFIX, type GlobalOptions } from '../../api/core.js';
import { TEMPLATES } from '../../api/ops/settings.js';
import { STUDIES } from '../../api/ops/studies.js';
import { HTML_TEMPLATES } from '../../api/ops/templates.js';
import { output, outputError, type OutputOptions } from '../../output.js';
import { LANGUAGES, SHEET, TEMPLATE_TYPES, resolvePath, summarize, validatePages, type HtmlContent, type Issue, type TemplateView } from '../../templates/html.js';
import { initTemplateDir, isHtmlEntry, planPush, readTemplateDir, writeManifest, writeTemplateDir, type LocalTemplate } from '../../templates/workdir.js';
import { runPdfJob } from '../studies/pdf.js';

function getGlobalOpts(cmd: Command): OutputOptions & Record<string, unknown> {
  let root = cmd;
  while (root.parent) root = root.parent;
  return root.opts() as any;
}

/** Runs a command body and prints its result or its error. */
const run = (cmd: Command, body: (global: OutputOptions & Record<string, unknown>) => Promise<unknown>) => async () => {
  try {
    const global = getGlobalOpts(cmd);
    const result = await body(global);
    if (result !== undefined) output(result, global);
  } catch (err) {
    outputError(handleApiError(err));
  }
};

function typeArg(value: string): string {
  if (!(TEMPLATE_TYPES as readonly string[]).includes(value)) throw new InvalidArgumentError(`one of ${TEMPLATE_TYPES.join(', ')}`);
  return value;
}

function languageArg(value: string): string {
  if (!LANGUAGES.includes(value)) throw new InvalidArgumentError(`one of ${LANGUAGES.join(', ')}`);
  return value;
}

function positiveInt(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new InvalidArgumentError('a whole number from 1');
  return n;
}

const collect = (value: string, previous: string[] = []) => [...previous, value];

const readText = (file: string, what: string) => {
  try {
    return readFileSync(file, 'utf-8');
  } catch (err: any) {
    throw new CliError(`Cannot read the ${what} file ${file}: ${err.code ?? err.message}`, 'FILE_NOT_READABLE');
  }
};

/** A page given as files (`--html`, `--css`, `--js`, `--script`, `--full-bleed`). */
function pageFromOptions(opts: { html?: string; css?: string; js?: string; script?: string[]; fullBleed?: boolean }): HtmlContent {
  if (!opts.html) throw new CliError('Pass --html <file> with the markup of the page.', 'INVALID_PARAMETER');
  return {
    html: readText(opts.html, 'html'),
    ...(opts.css ? { css: readText(opts.css, 'css') } : {}),
    ...(opts.js ? { js: readText(opts.js, 'js') } : {}),
    ...(opts.script?.length ? { externalScripts: opts.script } : {}),
    ...(opts.fullBleed ? { fullBleed: true } : {}),
  };
}

const pageOptions = (cmd: Command) =>
  cmd
    .option('--html <file>', 'Markup of the page (what goes inside <body>)')
    .option('--css <file>', 'Styles of the page')
    .option('--js <file>', 'Script of the page, run after the html with the `suntropy` global')
    .option('--script <url>', 'External script loaded before --js, https only (repeatable)', collect)
    .option('--full-bleed', 'Let the page cover the whole sheet, margins included');

/** Stops before writing when the checks find errors; returns the warnings. */
function checked(templateIdentifier: string, pages: HtmlContent[], force?: boolean): Issue[] {
  const issues = validatePages(templateIdentifier, pages);
  const errors = issues.filter((issue) => issue.level === 'error');
  if (errors.length && !force) {
    const list = errors.map((e) => `  page ${e.page}${e.part ? ` (${e.part})` : ''}: ${e.message}`).join('\n');
    throw new CliError(`The template has ${errors.length} error(s); nothing was written. Fix them (or pass --force):\n${list}`, 'TEMPLATE_INVALID');
  }
  return issues.filter((issue) => issue.level === 'warning');
}

const htmlPagesOf = (local: LocalTemplate) => local.pages.filter((page) => page.content).map((page) => page.content!);

const getFull = (global: Record<string, unknown>, id: string) => invoke(HTML_TEMPLATES.get, global, { id, full: true });

export function registerTemplatesCommands(program: Command): void {
  const templates = program.command('templates').description(
    'Document templates of the account: list them, and create and edit templates made of HTML pages ' +
      '(the same "HTML page" mode as the template editor). An agent writes html, css and js per page, ' +
      'prints values of the study with ${jsonPath} parameters and &{FORMULA} formulas from the catalogue, ' +
      'and checks the result by rendering a study. Start with `suntropy templates catalog runtime`.',
  );

  // --- list ---
  templates
    .command('list')
    .description(
      'List templates returning only _id and templateName (GET /api/templates).\n' +
      'Defaults to the solar study templates (--type solarStudy).\n\n' +
      'Types: solarStudy (default) | colectiveSolarStudy | veChargerStudy.\n' +
      'Use --type generic for the generic (untyped) templates.\n\n' +
      'Examples:\n' +
      '  suntropy templates list\n' +
      '  suntropy templates list --type colectiveSolarStudy\n' +
      '  suntropy templates list --type generic --fields _id,templateName --format csv'
    )
    .option(
      '--type <identifier>',
      'solarStudy (default) | colectiveSolarStudy | veChargerStudy | generic',
      'solarStudy',
    )
    .action(async (opts) => {
      try {
        const global = getGlobalOpts(templates);
        // 'generic' means the untyped templates -> omit the identifier so the
        // backend forwards no filter (sharing returns templateIdentifier: null).
        const templateIdentifier = opts.type && opts.type !== 'generic' ? opts.type : undefined;
        output(await invoke(TEMPLATES.list, global, { templateIdentifier }), global);
      } catch (err) {
        outputError(handleApiError(err));
      }
    });

  // --- get ---
  const get = templates
    .command('get <templateId>')
    .summary('A template and its pages; the code of its HTML pages with --code')
    .description(
      'A template with its pages in order. Each page says its kind: html (editable here), or layout, text and prebuilt ' +
        '(built in the template editor: listed, never changed by these commands). With --code, html pages include html, css and js; ' +
        'to edit them as files use `templates pull` instead.',
    )
    .option('--code', 'Include the html, css and js of the HTML pages');
  get.action((id: string, opts) => run(templates, (global) => invoke(HTML_TEMPLATES.get, global, { id, full: !!opts.code }))());

  // --- init ---
  templates
    .command('init')
    .summary('Start a template folder with one example page')
    .description(
      'Writes a template folder to edit locally: template.json plus pages/01-cover/{page.html,style.css,script.js}, an example page that ' +
        'prints a parameter, two formulas, a monthly chart and the page number. Pass --landscape now if the sheets are landscape (or set "landscape" in template.json). ' +
        'Edit it, add pages (a folder each, any name, listed in template.json), then ' +
        '`templates validate` and `templates create --dir`. Nothing is sent to the server.',
    )
    .requiredOption('--dir <folder>', 'Folder to create')
    .requiredOption('--name <name>', 'Template name (unique per type in the account)')
    .option('--type <identifier>', `Template type: ${TEMPLATE_TYPES.join(' | ')}`, typeArg, 'solarStudy')
    .option('--landscape', 'Landscape sheets (default portrait)')
    .option('--force', 'Write into a folder that is not empty')
    .action((opts) =>
      run(templates, async () => {
        const manifest = initTemplateDir(opts.dir, { templateName: opts.name, templateIdentifier: opts.type, landscape: opts.landscape }, { force: opts.force });
        return { dir: opts.dir, ...manifest };
      })(),
    );

  // --- pull ---
  templates
    .command('pull <templateId>')
    .summary('Download a template as a folder of html, css and js files')
    .description(
      'Writes the template to --dir: template.json (name, type, orientation, language if it has one, and the pages in order) and one folder per HTML page ' +
        'with page.html, style.css and script.js, named pages/NN-<start of the uuid>. Pages built in the editor are listed in template.json by uuid and kind so they keep their place. ' +
        'To check that the server has the files of another folder, use `templates push <templateId> --dir <folder> --dry-run` (0 changes) rather than diff. ' +
        'Edit the files and send them back with `templates push <templateId> --dir <folder>`.',
    )
    .requiredOption('--dir <folder>', 'Folder to write')
    .option('--force', 'Overwrite files in a folder that is not empty')
    .action((id: string, opts) =>
      run(templates, async (global) => {
        const template = await getFull(global, id);
        const manifest = writeTemplateDir(opts.dir, template, { force: opts.force });
        return { dir: opts.dir, _id: template._id, templateName: template.templateName, pages: manifest.pages };
      })(),
    );

  // --- validate ---
  templates
    .command('validate')
    .summary('Check a template folder (or one page) before sending it')
    .description(
      'Checks offline what the renderer would do with the pages: &{FORMULAS} that do not exist for the template type (printed as is), ' +
        '${parameters} outside the catalogue (print only if the study has the field), suntropy.formula() with unknown names, ' +
        'JavaScript that does not parse, numbers with units written by hand, external scripts that are not https, and size limits. ' +
        'Exit code 1 when there are errors. create and push run the same checks.',
    )
    .option('--dir <folder>', 'Template folder (template.json)')
    .option('--type <identifier>', 'Template type, with --html (default solarStudy)', typeArg, 'solarStudy')
    .option('--html <file>', 'Check a single page instead of a folder')
    .option('--css <file>', 'Styles of the single page')
    .option('--js <file>', 'Script of the single page')
    .option('--script <url>', 'External script of the single page (repeatable)', collect)
    .action((opts) =>
      run(templates, async (global) => {
        let type: string = opts.type;
        let pages: HtmlContent[];
        let landscape = false;
        if (opts.dir) {
          const local = readTemplateDir(opts.dir);
          type = local.manifest.templateIdentifier;
          landscape = !!local.manifest.landscape;
          pages = htmlPagesOf(local);
        } else {
          pages = [pageFromOptions(opts)];
        }
        const issues = validatePages(type, pages);
        const errors = issues.filter((issue) => issue.level === 'error').length;
        output(
          {
            templateIdentifier: type,
            orientation: landscape ? 'landscape' : 'portrait',
            sheet: landscape ? SHEET.landscape : SHEET.portrait,
            pages: pages.length,
            valid: errors === 0,
            errors,
            warnings: issues.length - errors,
            issues,
          },
          global,
        );
        if (errors) process.exitCode = 1;
        return undefined;
      })(),
    );

  // --- create ---
  pageOptions(
    templates
      .command('create')
      .summary('Create a template from a folder (or from one HTML page)')
      .description(
        'Creates a new template in the account. With --dir, from a template folder (`templates init` or `templates pull`): every HTML page in order; ' +
          'template.json gets the new _id and page uuids, so `templates push` works on the same folder afterwards. ' +
          'Without --dir, a one-page template from --html/--css/--js and --name/--type. ' +
          'The checks of `templates validate` run first; errors stop it. Example: suntropy templates create --dir ./propuesta',
      )
      .option('--dir <folder>', 'Template folder')
      .option('--name <name>', 'Template name, without --dir (unique per type)')
      .option('--type <identifier>', 'Template type, without --dir', typeArg, 'solarStudy')
      .option('--description <text>', 'Template description')
      .option('--landscape', 'Landscape sheets, without --dir')
      .option('--language <code>', `Language of the template: ${LANGUAGES.join(', ')}`, languageArg)
      .option('--dry-run', 'Run the checks and show what would be created, without creating it')
      .option('--force', 'Create it even if the checks find errors'),
  ).action((opts) =>
    run(templates, async (global) => {
      const local = opts.dir ? readTemplateDir(opts.dir) : undefined;
      if (local && local.pages.some((page) => !page.content))
        throw new CliError('template.json lists pages built in the editor: a new template can only have HTML pages. Remove them or use `templates push` on the original template.', 'INVALID_TEMPLATE_DIR');
      if (local?.manifest._id) throw new CliError(`This folder is already template ${local.manifest._id}: send changes with \`templates push ${local.manifest._id} --dir ${opts.dir}\`, or remove _id from template.json to create a copy.`, 'ALREADY_CREATED');
      if (!local && !opts.name) throw new CliError('Pass --dir <folder>, or --name and --html for a one-page template.', 'INVALID_PARAMETER');
      const input = local
        ? {
            templateName: local.manifest.templateName,
            templateIdentifier: local.manifest.templateIdentifier,
            ...(local.manifest.templateDescription ?? opts.description ? { templateDescription: local.manifest.templateDescription ?? opts.description } : {}),
            landscape: !!local.manifest.landscape,
            ...(local.manifest.language ?? opts.language ? { language: local.manifest.language ?? opts.language } : {}),
            pages: htmlPagesOf(local),
          }
        : {
            templateName: opts.name,
            templateIdentifier: opts.type,
            ...(opts.description ? { templateDescription: opts.description } : {}),
            landscape: !!opts.landscape,
            ...(opts.language ? { language: opts.language } : {}),
            pages: [pageFromOptions(opts)],
          };
      const warnings = checked(input.templateIdentifier, input.pages, opts.force);
      if (opts.dryRun) return { dryRun: true, templateName: input.templateName, templateIdentifier: input.templateIdentifier, pages: input.pages.length, warnings };
      const created = await invoke(HTML_TEMPLATES.create, global, input);
      if (local) {
        writeManifest(local.dir, {
          ...local.manifest,
          _id: created._id,
          pages: local.manifest.pages.map((entry, index) => ({ ...entry, uuid: created.pages[index]?.uuid })),
        });
      }
      return { ...created, ...(warnings.length ? { warnings } : {}) };
    })(),
  );

  // --- push ---
  templates
    .command('push <templateId>')
    .summary('Send the changes of a template folder to the server')
    .description(
      'Compares --dir with the template on the server and sends only what changed: name, description, orientation and language; ' +
        'HTML pages whose files changed (replaced); pages without uuid in template.json (added); the order of the pages. ' +
        'Pages on the server that template.json does not list stay (--prune deletes the HTML ones). A page built in the editor is only turned into ' +
        'HTML with --convert. Runs the checks of `templates validate` first. Use --dry-run to see the plan.',
    )
    .requiredOption('--dir <folder>', 'Template folder')
    .option('--dry-run', 'Show what would change, without changing anything')
    .option('--prune', 'Delete HTML pages on the server that template.json does not list')
    .option('--convert', 'Allow replacing a page built in the editor with an HTML page')
    .option('--force', 'Send it even if the checks find errors')
    .action((id: string, opts) =>
      run(templates, async (global) => {
        const local = readTemplateDir(opts.dir);
        if (local.manifest._id && local.manifest._id !== id)
          throw new CliError(`template.json belongs to template ${local.manifest._id}, not ${id}.`, 'TEMPLATE_MISMATCH');
        const warnings = checked(local.manifest.templateIdentifier, htmlPagesOf(local), opts.force);
        const remote = await getFull(global, id);
        const plan = planPush(local, remote, { prune: opts.prune, convert: opts.convert });
        const summary = plan.actions.map(({ action, ...rest }) => ({ action, ...rest }));
        if (opts.dryRun || !plan.actions.length)
          return { _id: id, dryRun: !!opts.dryRun, changes: summary.length, actions: summary, warnings: [...plan.warnings, ...warnings] };

        const entries = [...local.manifest.pages];
        let template: TemplateView | undefined;
        for (const step of plan.actions) {
          if (step.action === 'update-template') template = await invoke(HTML_TEMPLATES.update, global, { id, ...(step.changes as any) });
          if (step.action === 'replace-page') {
            const page = local.pages.find(({ entry }) => isHtmlEntry(entry) && entry.dir === step.dir)!.content!;
            await invoke(HTML_TEMPLATES.replacePage, global, { id, uuid: step.uuid, page, convert: step.convert });
          }
          if (step.action === 'add-page') {
            const added = await invoke(HTML_TEMPLATES.addPage, global, { id, page: local.pages[step.localIndex].content! });
            entries[step.localIndex] = { ...entries[step.localIndex], uuid: added.uuid } as any;
          }
          if (step.action === 'remove-page') await invoke(HTML_TEMPLATES.removePage, global, { id, uuid: step.uuid });
          if (step.action === 'reorder') {
            const current = await invoke(HTML_TEMPLATES.get, global, { id, full: false });
            const listed = entries.map((entry) => entry.uuid).filter((uuid): uuid is string => !!uuid);
            const order = [...listed, ...current.pages.map((page) => page.uuid).filter((uuid) => !listed.includes(uuid))];
            await invoke(HTML_TEMPLATES.reorder, global, { id, order });
          }
        }
        writeManifest(local.dir, { ...local.manifest, _id: id, pages: entries });
        template = await invoke(HTML_TEMPLATES.get, global, { id, full: false });
        return { ...template, changes: summary.length, actions: summary, ...(plan.warnings.length || warnings.length ? { warnings: [...plan.warnings, ...warnings] } : {}) };
      })(),
    );

  // --- update ---
  templates
    .command('update <templateId>')
    .summary('Change the name, description, orientation or language of a template')
    .option('--name <name>', 'New name (unique per type)')
    .option('--description <text>', 'New description')
    .option('--landscape', 'Landscape sheets')
    .option('--portrait', 'Portrait sheets')
    .option('--language <code>', `Language: ${LANGUAGES.join(', ')}`, languageArg)
    .action((id: string, opts) =>
      run(templates, async (global) => {
        if (opts.landscape && opts.portrait) throw new CliError('Pass --landscape or --portrait, not both.', 'INVALID_PARAMETER');
        const patch = {
          ...(opts.name ? { templateName: opts.name } : {}),
          ...(opts.description !== undefined ? { templateDescription: opts.description } : {}),
          ...(opts.landscape ? { landscape: true } : {}),
          ...(opts.portrait ? { landscape: false } : {}),
          ...(opts.language ? { language: opts.language } : {}),
        };
        if (!Object.keys(patch).length) throw new CliError('Nothing to change: pass --name, --description, --landscape, --portrait or --language.', 'INVALID_PARAMETER');
        return invoke(HTML_TEMPLATES.update, global, { id, ...patch });
      })(),
    );

  // --- delete ---
  templates
    .command('delete <templateId>')
    .summary('Delete a template of the account (asks for --yes)')
    .option('--yes', 'Confirm: the template cannot be recovered')
    .action((id: string, opts) =>
      run(templates, async (global) => {
        if (!opts.yes) throw new CliError('Deleting a template cannot be undone. Repeat with --yes.', 'CONFIRMATION_REQUIRED');
        return invoke(HTML_TEMPLATES.remove, global, { id });
      })(),
    );

  // --- pages ---
  const pages = templates.command('pages').description('Add, replace, remove and move single pages of a template (for whole folders use pull/push)');

  pageOptions(
    pages
      .command('add <templateId>')
      .summary('Add an HTML page to a template')
      .option('--position <n>', 'Place it as page n (1 = first; default: last)', positiveInt)
      .option('--force', 'Add it even if the checks find errors'),
  ).action((id: string, opts) =>
    run(templates, async (global) => {
      const page = pageFromOptions(opts);
      const template = await invoke(HTML_TEMPLATES.get, global, { id, full: false });
      const warnings = checked(template.templateIdentifier ?? 'solarStudy', [page], opts.force);
      const added = await invoke(HTML_TEMPLATES.addPage, global, { id, page, ...(opts.position ? { position: opts.position - 1 } : {}) });
      return { ...added, ...(warnings.length ? { warnings } : {}) };
    })(),
  );

  pageOptions(
    pages
      .command('replace <templateId> <pageUuid>')
      .summary('Replace the code of an HTML page')
      .option('--convert', 'The page was built in the editor: turn it into an HTML page (its components are kept, hidden)')
      .option('--force', 'Replace it even if the checks find errors'),
  ).action((id: string, uuid: string, opts) =>
    run(templates, async (global) => {
      const page = pageFromOptions(opts);
      const template = await invoke(HTML_TEMPLATES.get, global, { id, full: false });
      const warnings = checked(template.templateIdentifier ?? 'solarStudy', [page], opts.force);
      const replaced = await invoke(HTML_TEMPLATES.replacePage, global, { id, uuid, page, convert: opts.convert });
      return { ...replaced, ...(warnings.length ? { warnings } : {}) };
    })(),
  );

  pages
    .command('remove <templateId> <pageUuid>')
    .summary('Remove a page (asks for --yes)')
    .option('--yes', 'Confirm')
    .action((id: string, uuid: string, opts) =>
      run(templates, async (global) => {
        if (!opts.yes) throw new CliError('Removing a page cannot be undone. Repeat with --yes.', 'CONFIRMATION_REQUIRED');
        return invoke(HTML_TEMPLATES.removePage, global, { id, uuid });
      })(),
    );

  pages
    .command('move <templateId> <pageUuid>')
    .summary('Move a page to another position')
    .requiredOption('--to <n>', 'New position (1 = first)', positiveInt)
    .action((id: string, uuid: string, opts) =>
      run(templates, async (global) => {
        const template = await invoke(HTML_TEMPLATES.get, global, { id, full: false });
        const order = template.pages.map((page) => page.uuid);
        const from = order.indexOf(uuid);
        if (from < 0) throw new CliError(`Page ${uuid} not found in this template.`, 'PAGE_NOT_FOUND', 404);
        order.splice(from, 1);
        order.splice(Math.min(opts.to - 1, order.length), 0, uuid);
        return invoke(HTML_TEMPLATES.reorder, global, { id, order });
      })(),
    );

  // --- catalog ---
  const catalog = templates
    .command('catalog')
    .description(
      'What a page can print, per template type: ${jsonPath} parameters (fields of the study) and &{FORMULA} formulas (values the app computes), ' +
        'the same catalogue the template editor and Alexandria use; and the contract of the HTML page runtime.',
    );

  catalog
    .command('categories')
    .summary('Categories of parameters and formulas of a template type')
    .option('--type <identifier>', 'Template type', typeArg, 'solarStudy')
    .action((opts) => run(templates, (global) => invoke(HTML_TEMPLATES.categories, global, { templateIdentifier: opts.type }))());

  catalog
    .command('formulas')
    .summary('Search parameters and formulas by meaning ("ahorro anual", "baterías", "producción mensual")')
    .description(
      'Parameters and formulas of a template type with token, label, description, unit and category. --search ranks by meaning in Spanish ' +
        '(labels are in Spanish), --category filters by category key or label, --kind keeps parameters or functions. ' +
        'Example: suntropy templates catalog formulas --search "ahorro anual" --fields token,label,unit',
    )
    .option('--type <identifier>', 'Template type', typeArg, 'solarStudy')
    .option('--category <category>', 'Category key or label')
    .option('--search <text>', 'Words to look for')
    .option('--kind <kind>', 'parameter | function')
    .option('--limit <n>', 'At most n results', positiveInt)
    .action((opts) =>
      run(templates, async (global) => {
        if (opts.kind && !['parameter', 'function'].includes(opts.kind)) throw new CliError('--kind is parameter or function.', 'INVALID_PARAMETER');
        const all = await invoke(HTML_TEMPLATES.formulas, global, { templateIdentifier: opts.type, category: opts.category, search: opts.search, kind: opts.kind });
        return opts.limit ? all.slice(0, opts.limit) : all;
      })(),
    );

  catalog
    .command('runtime')
    .summary('How an HTML page is rendered: sheet, tokens, CSS variables, the `suntropy` API and rules')
    .action(() => run(templates, (global) => invoke(HTML_TEMPLATES.runtime, global, {}))());

  // --- data ---
  templates
    .command('data')
    .summary('Values of a saved solar study, to see what a parameter prints')
    .description(
      'Reads a saved solar study and shows the values behind ${…} parameters. With --path, the value of each path ' +
        '(e.g. --path clientDetails.identifier --path surfaces[0].peakPower); without it, the study summarised (hourly curves and long lists shortened). ' +
        'Formulas (&{…}) are computed by the app when the document renders: see them with `templates preview`.',
    )
    .requiredOption('--study <studyId>', 'Saved solar study')
    .option('--path <jsonPath>', 'Parameter path, without ${} (repeatable)', collect)
    .action((opts) =>
      run(templates, async (global) => {
        const study = await invoke(STUDIES.get, global, { id: assertStudyObjectId(opts.study) });
        if (!opts.path?.length) return summarize(study);
        return Object.fromEntries(opts.path.map((path: string) => [path, summarize(resolvePath(study, path.replace(/^\$\{|\}$/g, '')) ?? null)]));
      })(),
    );

  // --- preview ---
  templates
    .command('preview <templateId>')
    .summary('Render a study with the template to PDF and report what each HTML page logged')
    .description(
      'Generates the PDF of a saved solar study with this template (like `studies pdf`) and returns, per HTML page, whether it finished ' +
        '(ready), the JavaScript errors and the console output it produced while rendering (pageDiagnostics). Read them before saying a template works. ' +
        'Example: suntropy templates preview 6601a0b7c2d3e4f5a6b7c8d9 --study 64f0c0ffee0000000000abcd --output preview.pdf',
    )
    .requiredOption('--study <studyId>', 'Saved solar study to render')
    .option('--output <file>', 'Where to save the PDF (default: preview-<templateId>.pdf)')
    .option('--timeout <seconds>', 'How long to wait', (v) => Number(v), 300)
    .action((id: string, opts) =>
      run(templates, async (global) => {
        const { client, api } = createApiClient({ v1: { service: 'templates' }, v2: { prefix: V2_PREFIX } }, global as GlobalOptions);
        const result = await runPdfJob(api, client, {
          studyId: assertStudyObjectId(opts.study),
          templateId: id,
          timeout: opts.timeout,
          output: opts.output ?? `preview-${id}.pdf`,
        });
        if (result.state === 'failed') throw new CliError(`The PDF could not be generated: ${result.error ?? 'unknown error'}`, 'PDF_FAILED');
        const pages = result.pageDiagnostics ?? [];
        const withErrors = pages.filter((page) => page.errors.length || !page.ready || page.externalScripts.some((script) => !script.loaded)).length;
        return { ...result, htmlPages: pages.length, pagesWithProblems: withErrors };
      })(),
    );
}
