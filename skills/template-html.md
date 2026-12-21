# HTML templates: custom document templates written as code

Create and edit the document templates of a Suntropy account (the PDF a solar study is exported with) as **HTML pages**: you write html, css and js per page; the values of each study are printed with **parameters** `${jsonPath}` and **formulas** `&{FORMULA}` from the catalogue, or read in js with the `suntropy` API. It is the "HTML page" mode of the app's template editor, so the user can open the result there.

> Available from `@enerlence/suntropy-cli@0.32.0`. Works with a user session and with an API v2 key (`documents:read` to read, `documents:write` to write).

## Before writing anything

1. **Read the runtime contract** once: sheet size, where tokens work, CSS variables of the account theme, the `suntropy` API and the rules.
   ```bash
   suntropy templates catalog runtime
   ```
2. **Pick a study to test with** (a saved solar study of the account): `suntropy studies list --fields _id,name --limit 5`. If the account has none, ask the user for one or create one (see [[solar-study]]): you can write, validate and create the template without it, but you cannot check it (`data`, `preview`), so do not call it finished.
3. **Find the values** you need in the catalogue, by meaning (labels are in Spanish):
   ```bash
   suntropy templates catalog categories --format csv
   suntropy templates catalog formulas --search "ahorro anual" --fields token,label,unit
   suntropy templates catalog formulas --search "producción mensual" --kind function --fields token,label,unit
   suntropy templates catalog formulas --category Cliente --kind parameter --fields token,label
   ```
   `kind: parameter` → `${…}` (a field of the study); `kind: function` → `&{…}` (a value the app computes: savings, production, payback, CO₂…). Use `--type colectiveSolarStudy|veChargerStudy|heatpumpStudy|batteryStudy|connectReport` for other template types. `--fields` and `--format` are global options (`suntropy --help`); ask for `--fields token,label,unit,description`, because the description often says what the label does not (taxes, grants, batteries). `--category` takes the key (`Economic`) or the Spanish label (`Económico`). If a search misses, list a whole category (`--category Economic --fields token,label,unit,description --format csv`) and read it.

   Start from the values the existing solar templates use most (they match what the app shows):

   | What | Token | Unit to write |
   |---|---|---|
   | Customer name | `${clientDetails.identifier}` | — |
   | Peak power | `&{PEAK_POWER}` | kWp |
   | Annual production | `&{TOTAL_PRODUCTION}` | kWh |
   | Annual savings: first year of the economic balance (consistent with the accumulated savings below) | `&{1_YEAR_SAVINGS}` | € |
   | Annual savings of the results tab, without batteries | `&{ANNUAL_ECONOMIC_SAVING}` | € |
   | Monthly savings, without batteries | `&{MENSUAL_ECONOMIC_SAVING}` | € |
   | Budget before discounts and grants (total PVP, batteries included) | `&{TOTAL_PVPO_COST}` | € |
   | Discounts and grants | `&{TOT_DISC}` | € |
   | Budget after discounts and grants, batteries included (pairs with the total PVP) | `&{PVPO_COST_DISC_BATTERY}` | € |
   | The same without batteries (what most existing templates print) | `&{PVPO_COST_DISC}` | € |
   | Payback, rounded | `&{ROUNDED_VALUE_ROI}` | años |
   | Savings over the whole economic balance (sum of its years) | `&{TOTAL_ACCUMULATED_SAVINGS}` | € |
   | Years of the economic balance (= installation lifetime, 25 if not set) | `${economicResults.instalationLifeTime}` | años |
   | Self-consumption vs production | `&{RELATION_AUTOCONSUMPTION_PRODUCTION}` | % |
   | CO₂ avoided per year / over the lifetime | `&{CO2_SAVINGS}` / `&{CO2_SAVINGS_UL}` | t CO₂ |
   | Equivalent trees | `&{EQ_TREES_CO2}` | árboles |
   | Page number / total pages | `${pageNumber}` / `${totalPages}` | — |

   The economic balance is not always 25 years: write `${economicResults.instalationLifeTime} años`, never "25 años". Taxes, grants and batteries change from one PVP formula to another (`TOTAL_PVPO_COST_TAX_FREE`, `TOTAL_PVPO_COST_SUB_BAT`…): if the installer asks for a specific one, read the label and description of each `--search pvp` result instead of subtracting figures yourself. Several labels say "sin baterías": for a study with a battery, search `--search "con baterías"` (e.g. `${batteriesResults.totalSavings}`) and check with `preview`.

   **Formulas print the number formatted for the locale and without the unit**: write the unit after the token (`&{PEAK_POWER} kWp`). Variants ending in `_ND` have no decimals.
4. **Check what a parameter prints** for the test study:
   ```bash
   suntropy templates data --study <studyId> --path clientDetails.identifier --path surfaces[0].peakPower
   ```
   Account custom fields are `${customFieldsValues.<group>.<field>}` and are not in the catalogue.
5. **See the account's branding**: `suntropy config theme get` gives the colours (`palette`) and `logoUrl` the template will use.

## Workflow

```bash
# 1. Start a folder (or pull an existing template: suntropy templates pull <id> --dir ./propuesta)
#    Add --landscape for landscape sheets (or set "landscape": true in template.json later)
suntropy templates init --dir ./propuesta --name "Propuesta solar 2027" --type solarStudy

# 2. Write the pages: pages/NN-name/page.html (+ style.css, script.js), listed in order in template.json

# 3. Check offline (unknown formulas, broken js, http scripts, hand-written figures, sizes);
#    it also prints the orientation and the usable area of the sheet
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

Page folders can have any name: rename one freely and update its `dir` in `template.json`. `pull` names the page folders after their uuid (`pages/01-595dd4bf`), not after the folder you created them from: to compare a pulled copy with your folder, run `templates push <id> --dir <your folder> --dry-run` (0 changes = the server has your files) instead of `diff -r`.

Each entry of `pages` is `{ "dir": "pages/01-cover", "uuid"?, "externalScripts"?: ["https://…"], "fullBleed"?: true }`. An entry without `uuid` is a new page. Pages built with components in the editor appear as `{ "uuid", "kind": "layout" | "text" | "prebuilt" }`: keep them in the list to keep their place; they cannot be edited here. `push` leaves alone pages on the server that the list omits (`--prune` deletes the HTML ones), and only turns an editor page into HTML with `--convert`.

`push --dry-run` lists the requests it would make: `update-template` (name, description, orientation, language), `replace-page` (files changed), `add-page` (entry without uuid; the server appends it at the end), `remove-page` (only with `--prune`) and `reorder` (only when the final order differs from `template.json`, e.g. a new page in the middle).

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
    <div><span>Potencia</span><strong>&{PEAK_POWER} kWp</strong></div>
    <div><span>Ahorro anual</span><strong>&{ANNUAL_ECONOMIC_SAVING} €</strong></div>
  </section>
  <div class="chart"><canvas id="production"></canvas></div>
  <footer>${clientDetails.identifier} · Página ${pageNumber} de ${totalPages}</footer>
</main>
```

```css
/* style.css */
.sheet { height: 100%; display: flex; flex-direction: column; gap: 1cm; }
header { color: var(--primary, #1f3a5f); }
.logo { width: 4cm; height: 2cm; background: var(--logo-url) left center / contain no-repeat; }
.chart { position: relative; height: 9cm; }   /* give the chart a fixed box */
footer { margin-top: auto; font-size: 9pt; color: var(--btnSecondary, #888); }
```

```js
// script.js (with externalScripts: ["https://cdn.jsdelivr.net/npm/chart.js@4"])
var done = suntropy.hold();
new Chart(document.getElementById('production'), {
  type: 'bar',
  data: { labels: ['E','F','M','A','M','J','J','A','S','O','N','D'],
          datasets: [{ data: suntropy.monthly('production') || [],
                       backgroundColor: (suntropy.palette && suntropy.palette.primary) || '#1f3a5f' }] },
  options: { animation: false, maintainAspectRatio: false },
});
done();
```

## Rules

- **Never write a figure of the study by hand** (`1.250 €`, `4,5 kWp`): every document would show it. Use a token, or `suntropy.get('path')` / `suntropy.formula('NAME')` in js. `validate` warns about numbers with units in html/css.
- **Tokens work in html and css only.** In js they are plain text: use `suntropy.get('clientDetails.identifier')` or `suntropy.formula('PEAK_POWER')`.
- **`suntropy.monthly(id)` returns an array of 12** (one per month), not an object. Curves: `suntropy.curves()` lists ids; `suntropy.series(id, 'month' | 'day' | 'dayAverage')`.
- **Wrap anything asynchronous in `suntropy.hold()`** and call `done()` when it has painted; disable chart animations (`animation: false`). The PDF is captured when every hold is released.
- **One template page is one sheet**: content that does not fit is clipped, never moved to another sheet. Usable area inside the default padding: portrait 25 × 35.99 cm, landscape 35.99 × 25 cm (`fullBleed` gives the whole 26.5 × 37.49 cm sheet). Size with `%`/`cm` against the iframe, not fixed pixels; test with the study that has the longest texts.
- **Placeholder text** the installer must replace: mark it visibly (e.g. `[Condiciones de la empresa]`) and say so when you hand the template over; nothing checks it.
- **External scripts: https only** (a CDN), at most 10 per page. No `fetch` to other services: the data comes from `suntropy`.
- **Images**: upload them to the account documents and link the URL; do not inline large base64 (a page is at most 512 KB of html + css + js).
- **Theme**: use the account colours instead of fixed ones, always with a fallback, because a colour the account has not set is not declared: `var(--primary, #1f3a5f)`, `var(--btnPrimary, …)`, `var(--btnSecondary, …)`, `var(--background, …)`, `var(--navbarBackgroundColor, …)` and chart series `var(--graph1, …)` … `var(--graph6, …)`. In js: `suntropy.palette.primary`, `suntropy.palette.graphSeries.graph1`… The logo is `var(--logo-url)` (only set when the account has one).
- **Page numbers**: `${pageNumber}` and `${totalPages}` in html; `suntropy.page.number` / `.total` in js.
- Formulas that do not exist are printed literally (`&{NOPE}`): `validate`, `create` and `push` refuse them (`--force` skips the check; don't).
- Deleting a template or page cannot be undone: confirm with the user.
