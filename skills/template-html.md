# HTML templates: custom document templates written as code

Create and edit the document templates of a Suntropy account (the PDF a solar study is exported with) as **HTML pages**: you write html, css and js per page; the values of each study are printed with **parameters** `${jsonPath}` and **formulas** `&{FORMULA}` from the catalogue, or read in js with the `suntropy` API. It is the "HTML page" mode of the app's template editor, so the user can open the result there.

> Available from `@enerlence/suntropy-cli@0.32.0`. Works with a user session and with an API v2 key (`documents:read` to read, `documents:write` to write).

## Before writing anything

1. **Read the runtime contract** once: sheet size, where tokens work, CSS variables of the account theme, the `suntropy` API and the rules.
   ```bash
   suntropy templates catalog runtime
   ```
2. **Pick a study to test with** (a saved solar study of the account): `suntropy studies list --fields _id,name --limit 5`.
3. **Find the values** you need in the catalogue, by meaning (labels are in Spanish):
   ```bash
   suntropy templates catalog categories --format csv
   suntropy templates catalog formulas --search "ahorro anual" --fields token,label,unit
   suntropy templates catalog formulas --search "producción mensual" --kind function --fields token,label,unit
   suntropy templates catalog formulas --category Cliente --kind parameter --fields token,label
   ```
   `kind: parameter` → `${…}` (a field of the study); `kind: function` → `&{…}` (a value the app computes: savings, production, payback, CO₂…). Use `--type colectiveSolarStudy|veChargerStudy|heatpumpStudy|batteryStudy|connectReport` for other template types.
4. **Check what a parameter prints** for the test study:
   ```bash
   suntropy templates data --study <studyId> --path clientDetails.identifier --path surfaces[0].peakPower
   ```
   Account custom fields are `${customFieldsValues.<group>.<field>}` and are not in the catalogue.

## Workflow

```bash
# 1. Start a folder (or pull an existing template: suntropy templates pull <id> --dir ./propuesta)
suntropy templates init --dir ./propuesta --name "Propuesta solar 2027" --type solarStudy

# 2. Write the pages: pages/NN-name/page.html (+ style.css, script.js), listed in order in template.json

# 3. Check offline (unknown formulas, broken js, http scripts, hand-written figures, sizes)
suntropy templates validate --dir ./propuesta

# 4. Create it (template.json gets the _id and page uuids)
suntropy templates create --dir ./propuesta

# 5. Render a real study and READ THE DIAGNOSTICS
suntropy templates preview <templateId> --study <studyId> --output preview.pdf

# 6. Fix, then send only the changes
suntropy templates push <templateId> --dir ./propuesta --dry-run
suntropy templates push <templateId> --dir ./propuesta
```

`preview` returns `pageDiagnostics`, one entry per HTML page: `ready` (the page finished), `errors` (JavaScript errors with line), `logs` (console output) and `externalScripts` (`loaded: false` = the CDN did not load). **A template is not done until `pagesWithProblems` is 0**, and you have looked at the PDF. Formulas only get their value in the rendered document: the PDF is the only place to see them.

### Folder layout

```
propuesta/
  template.json                 { _id?, templateName, templateIdentifier, landscape, language?, pages: [...] }
  pages/01-cover/page.html      markup (what goes inside <body>), required
  pages/01-cover/style.css      optional
  pages/01-cover/script.js      optional, runs after the html
```

Each entry of `pages` is `{ "dir": "pages/01-cover", "uuid"?, "externalScripts"?: ["https://…"], "fullBleed"?: true }`. An entry without `uuid` is a new page. Pages built with components in the editor appear as `{ "uuid", "kind": "layout" | "text" | "prebuilt" }`: keep them in the list to keep their place; they cannot be edited here. `push` leaves alone pages on the server that the list omits (`--prune` deletes the HTML ones), and only turns an editor page into HTML with `--convert`.

### Single-page commands

```bash
suntropy templates get <id>                              # pages and kinds; --code for the html/css/js
suntropy templates pages add <id> --html p.html --css p.css --js p.js --script https://cdn.jsdelivr.net/npm/chart.js@4 --position 2
suntropy templates pages replace <id> <pageUuid> --html p.html --css p.css
suntropy templates pages move <id> <pageUuid> --to 1
suntropy templates pages remove <id> <pageUuid> --yes
suntropy templates update <id> --name "…" --landscape --language en
suntropy templates delete <id> --yes                     # ask the user first
```

## Writing a page

```html
<!-- page.html -->
<main class="sheet">
  <header><div class="logo"></div><h1>${clientDetails.identifier}</h1></header>
  <section class="kpis">
    <div><span>Potencia</span><strong>&{PEAK_POWER}</strong></div>
    <div><span>Ahorro anual</span><strong>&{ANNUAL_ECONOMIC_SAVING}</strong></div>
  </section>
  <canvas id="production"></canvas>
</main>
```

```css
/* style.css */
.sheet { height: 100%; display: flex; flex-direction: column; gap: 1cm; }
header { color: var(--primary); }
.logo { width: 4cm; height: 2cm; background: var(--logo-url) left center / contain no-repeat; }
#production { width: 100%; height: 9cm; }
```

```js
// script.js (with externalScripts: ["https://cdn.jsdelivr.net/npm/chart.js@4"])
var done = suntropy.hold();
new Chart(document.getElementById('production'), {
  type: 'bar',
  data: { labels: ['E','F','M','A','M','J','J','A','S','O','N','D'],
          datasets: [{ data: suntropy.monthly('production') || [], backgroundColor: suntropy.palette && suntropy.palette.primary }] },
  options: { animation: false },
});
done();
```

## Rules

- **Never write a figure of the study by hand** (`1.250 €`, `4,5 kWp`): every document would show it. Use a token, or `suntropy.get('path')` / `suntropy.formula('NAME')` in js. `validate` warns about numbers with units in html/css.
- **Tokens work in html and css only.** In js they are plain text: use `suntropy.get('clientDetails.identifier')` or `suntropy.formula('PEAK_POWER')`.
- **`suntropy.monthly(id)` returns an array of 12** (one per month), not an object. Curves: `suntropy.curves()` lists ids; `suntropy.series(id, 'month' | 'day' | 'dayAverage')`.
- **Wrap anything asynchronous in `suntropy.hold()`** and call `done()` when it has painted; disable chart animations (`animation: false`). The PDF is captured when every hold is released.
- **One template page is one sheet**: content that does not fit is clipped, never moved to another sheet. Size with `%`/`cm` against the iframe, not fixed pixels; test with the study that has the longest texts.
- **External scripts: https only** (a CDN), at most 10 per page. No `fetch` to other services: the data comes from `suntropy`.
- **Images**: upload them to the account documents and link the URL; do not inline large base64 (a page is at most 512 KB of html + css + js).
- **Theme**: use `var(--primary)`, `var(--btnSecondary)`… and `var(--logo-url)` instead of fixed colours or logos, so the template follows the account branding.
- Formulas that do not exist are printed literally (`&{NOPE}`): `validate`, `create` and `push` refuse them (`--force` skips the check; don't).
- Deleting a template or page cannot be undone: confirm with the user.
