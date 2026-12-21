// Copy of backend/sharing/src/public-api-v2/catalog/runtime.ts (served by
// GET /api/v2/templates/catalog/runtime), for user sessions without API v2.

export const HTML_PAGE_RUNTIME = {
  version: 1,
  summary:
    'Each HTML page is rendered inside its own iframe that fills one sheet of the document. ' +
    'html goes inside <body>, css inside a <style> in <head>, js runs after the html with the `suntropy` global ready. ' +
    'The study is never copied into the page: read it through `suntropy`.',
  sheet: {
    portrait:
      '26.5 cm × 37.49 cm (A4 scaled ×1.262), 0.75 cm padding unless fullBleed is true',
    landscape: '37.49 cm × 26.5 cm, the same sheet turned: set landscape on the template',
    usable: 'inside the padding: 25 × 35.99 cm portrait, 35.99 × 25 cm landscape; fullBleed gives the whole sheet',
    advice:
      'Size the page to the iframe (width:100%; height:100%) instead of fixed pixels. Content that does not fit is clipped, never moved to a new sheet: one page of the template is one sheet.',
  },
  tokens: {
    where: 'html and css only (not js)',
    parameter:
      '${jsonPath}: a field of the study, e.g. ${clientDetails.identifier}. Paths come from GET /templates/catalog/formulas (kind parameter).',
    formula:
      '&{IDENTIFIER}: a value calculated from the study, e.g. &{PRODUCTION_MWH}. Identifiers come from GET /templates/catalog/formulas (kind function).',
    output:
      'Formulas print the number already formatted for the locale (thousands separator, usually 2 decimals) and WITHOUT the unit: write the unit of the catalogue entry next to it, e.g. &{PEAK_POWER} kWp, &{ANNUAL_ECONOMIC_SAVING} €. Variants ending in _ND print without decimals.',
    pageNumbers:
      '${pageNumber} and ${totalPages} print the number of this sheet and the total in html and css; in js use suntropy.page.number and suntropy.page.total.',
    customFields:
      '${customFieldsValues.<groupApiName>.<fieldApiName>}: custom fields of the account; they are not in the catalogue.',
    rule: 'An unknown token is printed as is, braces included. Never type a figure of the study by hand: write its token.',
  },
  cssVariables: {
    palette:
      'var(--primary), var(--btnPrimary), var(--btnSecondary), var(--background), var(--navbarBackgroundColor) and the chart series var(--graph1) … var(--graph6): the colours of the account theme. A colour the account has not set is not declared: always give a fallback, e.g. var(--graph2, #f5a623). In js the same keys are in suntropy.palette (series under suntropy.palette.graphSeries).',
    logo: 'var(--logo-url), usable as background-image; only declared when the account has a logo, so give the element a size and leave it empty otherwise',
    fonts:
      'the font families of the app are declared in the page and can be used by name',
  },
  api: [
    {
      name: 'suntropy.get(jsonPath)',
      returns:
        'the raw value of a study field (the same path as ${…}, without $)',
    },
    {
      name: 'suntropy.formula(identifier)',
      returns: 'the value of a catalogue formula (the identifier inside &{…})',
    },
    {
      name: 'suntropy.curves()',
      returns:
        'the curves of the study: [{ id, label, kind, unit, … }]. Ids such as "production" (total), one per surface, consumption, balance and batteries',
    },
    {
      name: 'suntropy.monthly(id)',
      returns:
        'an ARRAY of 12 numbers, January to December (0 for months without data)',
    },
    {
      name: 'suntropy.series(id, resolution)',
      returns:
        'a {x, y} series of a curve; resolution "month" (12 values), "day", "dayAverage" (average day) or none for the hourly series',
    },
    { name: 'suntropy.curve(id)', returns: 'the whole curve object' },
    {
      name: 'suntropy.format(value, { decimals, unit, locale })',
      returns:
        'a number formatted in the document language (2 decimals by default)',
    },
    {
      name: 'suntropy.hold()',
      returns:
        'a done() function: the PDF waits until every hold is released. Use it around anything asynchronous (a chart library that animates, an image that loads)',
    },
    {
      name: 'suntropy.ready(callback)',
      returns: 'runs callback once the page has reported itself ready',
    },
    {
      name: 'suntropy.data',
      returns: 'the study itself, read only (large: prefer get/formula/curves)',
    },
    {
      name: 'suntropy.palette / theme / currency / language / templateIdentifier / documentTitle',
      returns: 'context of the document',
    },
    {
      name: 'suntropy.page',
      returns: '{ uuid, index, number, total } of this sheet',
    },
  ],
  externalScripts:
    'https URLs (a CDN) loaded in order before js runs, e.g. https://cdn.jsdelivr.net/npm/chart.js. Disable chart animations: the PDF is captured once the page is ready.',
  diagnostics:
    'Script errors, rejected promises, console output and external scripts that failed to load are recorded per page. A PDF job returns them in pageDiagnostics: render a study with the template and read them.',
  rules: [
    'Never write a number taken from a study: use a token or suntropy.get/formula, so the page works for any study.',
    'monthly(id) is an array of 12 values, never an object.',
    'Check for null/undefined: a study may lack a field (no batteries, no surfaces…).',
    'Keep each page self-contained: pages do not share css or js.',
    'Images: upload them with POST /documents?generateShareLink=true and use the shareLink.',
  ],
  example: {
    html: '<section class="cover"><h1>${clientDetails.identifier}</h1><p>Producción anual: &{PRODUCTION_MWH} MWh</p><canvas id="months"></canvas></section>',
    css: '.cover { padding: 2cm; color: var(--primary); } #months { width: 100%; height: 9cm; }',
    js: "var done = suntropy.hold();\nnew Chart(document.getElementById('months'), { type: 'bar', data: { labels: ['E','F','M','A','M','J','J','A','S','O','N','D'], datasets: [{ data: suntropy.monthly('production') || [], backgroundColor: suntropy.palette && suntropy.palette.primary }] }, options: { animation: false } });\ndone();",
    externalScripts: ['https://cdn.jsdelivr.net/npm/chart.js@4'],
  },
};
