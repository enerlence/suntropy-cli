# @enerlence/suntropy-cli

Agent-first CLI for the Suntropy solar platform. JSON output by default, optimized for programmatic manipulation by AI agents and automation pipelines.

## Installation

```bash
npm install -g @enerlence/suntropy-cli
```

Or run directly:

```bash
npx @enerlence/suntropy-cli <command>
```

## Authentication

```bash
# Browser login (recommended, also for agents): prints a URL and a code; the
# user approves it in the Suntropy app and the CLI stores an API v2 key (sun_…)
suntropy auth login --web
suntropy auth login --web --device-name "Alexandria sandbox" --scopes leadgen:read,credits:read

# API key: an API v2 key (sun_…) or a legacy JWT API key
suntropy auth set-key --key sun_xxxxxxxx
suntropy auth set-key --key <jwt-api-key>

# Target a specific server / profile (global options — see "Global Options")
suntropy --server https://api-dev.example.cloud --profile dev auth set-key --key <jwt>
suntropy --profile dev auth status

# Email/password login
suntropy auth login --email user@co.com --password pass

# Check status
suntropy auth status
```

> `--server`, `--profile` and `--token` are **global** options: pass them on the
> root command (e.g. `suntropy --profile dev auth status`). They apply to every
> subcommand, including `auth`.

### Two kinds of credential, one command line

| Credential | From | Goes to |
|---|---|---|
| **API v2 key** (`sun_…`) | `auth login --web`, `auth set-key sun_…`, or the API v2 panel in Configuration | the API gateway, `<gateway>/api/v2/…` |
| **JWT** (user session or legacy API key) | `auth login --email --password`, `auth set-key <jwt>` | the internal routes, `<server>/<service>/…` |

Every command declares the route it uses in each API version, and the CLI
picks one per request from the credential: a `sun_` key goes to the v2, a JWT
or a legacy key to the v1. The JSON a command prints (`--format json`) is the
same in both: the CLI unwraps `data`, turns the v2 pagination into the usual
`{ data, total, limit, offset, hasMore }`, walks the pages where the v1 returns
the whole collection, and prints deletes as `{ "success": true, "deleted": … }`.
The only differences are the ones the contract allows: who appears as author
of what a key creates (`api-key:gateway-<id>`), no password hash in shareables,
no `client` record in the theme, no private projects of people with a key, and
`--credit-amount` ignored with a key (the licence decides the credits).

- These commands stay on v1 and stop with `V2_KEY_NOT_SUPPORTED` when run with a
  `sun_` key: `config solarform advanced init-default` (superadmin, acts on
  another account), `solarform statistics --create|--update` (anonymous
  widget telemetry) and `scheduled-tasks` (a task runs as a person, and a key is
  not one).
- A v2 error is printed on stderr with the gateway's `code`, `message` and
  `status` (e.g. `{"error":true,"code":"INSUFFICIENT_SCOPE",…}`); stdout stays
  empty, as with v1.
- `auth login --web` asks for the 17 scopes the CLI uses (studies, inventory,
  calculations, documents, reference, settings, notifications, projects,
  leadgen and `credits:read`); `--scopes a,b` asks for fewer.
- `config theme get|edit`: `--client-uid` is optional (your account by
  default). With a key it can only be the key's own account
  (`CLIENT_UID_MISMATCH`).

The route of every command in each version is in
[`docs/v2-gaps.md`](docs/v2-gaps.md); the code lives in `src/api/` (`core.ts`
picks the version, `translate.ts` holds the translations, `ops/*.ts` the
routes). `npm run parity` compares both versions against a real backend
([`scripts/parity/README.md`](scripts/parity/README.md)).

- `auth status` shows `credential: "sun_"` or `"jwt"`; for a `sun_` key it asks
  the gateway (`GET /api/v2/me`) for its `label`, `scopes`, `clientUID` and
  `expiresAt`. A revoked key shows `authenticated: false` and `INVALID_KEY`.
- `auth refresh` only applies to JWTs. `auth logout` clears either kind.

### Browser login (`auth login --web`)

OAuth device authorization grant (RFC 8628) against the API gateway:

1. The CLI asks the gateway for a code (`POST /api-gateway/device/code`).
2. It prints the URL (`https://app.suntropy.ai/cli?code=XXXX-XXXX`) and the code,
   and opens the browser only when there is one (interactive terminal on macOS or
   Windows, or Linux with `DISPLAY`/`WAYLAND_DISPLAY`; never with `CI=true`;
   `--no-browser` to skip it).
3. A user **admin** of the account approves it with their own session.
4. The CLI polls `POST /api-gateway/device/token` (respecting `interval`, +5 s on
   `slow_down`) and stores the key in the active profile (or `--profile`).

With `--format json` (the default) the output is one JSON object per line, so
an agent can hand the URL to the user before the command ends:

```json
{"verification_uri":"https://app.suntropy.ai/cli","verification_uri_complete":"https://app.suntropy.ai/cli?code=BCDF-GHJK","user_code":"BCDF-GHJK","expires_in":600}
{"status":"approved","label":"CLI · my-laptop · 2026-10-28","clientUID":"…","scopes":["leadgen:read","leadgen:write","credits:read"]}
```

On failure the second line is `{"status":"denied"|"expired"|"error","message":"…"}`
and the exit code is 1. Agents never ask for or type passwords or codes: they
give the URL and the code to the user and wait.

### Gateway origin

The API v2 gateway is resolved in this order:

1. `SUNTROPY_GATEWAY_URL` environment variable;
2. `gatewayUrl` of the profile (`suntropy config set gatewayUrl http://localhost:8087`);
3. derived from the profile server: `api.enerlence.com` (prod) → `https://api.suntropy.ai`;
   `api-dev.enerlence.com` (dev) → `https://api-dev.enerlence.com`.

Any other server (localhost, a custom host) needs 1 or 2.

### Token resolution order

The auth token is resolved in this order (first non-empty wins):

1. `--token <jwt>` global flag
2. `SUNTROPY_API_KEY` environment variable
3. `token` stored in the active profile (`~/.suntropy/config.json`, written by
   `auth set-key` / `auth login`)

The `SUNTROPY_API_KEY` fallback (available since `0.11.3`) lets a host runtime
inject a just-in-time credential without a prior `auth login` / `auth set-key`:

```bash
SUNTROPY_API_KEY=<jwt> suntropy studies list
```

> ⚠️ The value must be a **JWT** or an **API v2 key** (`sun_…`), i.e. what you'd
> pass to `auth set-key --key`; the CLI sends it as `Authorization: Bearer <token>`.
> Every command works with both; see "Two kinds of credential".

## Global Options

| Option | Default | Description |
|--------|---------|-------------|
| `--format json\|human\|csv` | `json` | Output format |
| `--fields f1,f2,...` | all | Select specific fields |
| `--server <url>` | config | Override API server URL |
| `--token <jwt>` | `SUNTROPY_API_KEY` env / config | Override auth token (see "Token resolution order") |
| `--profile <name>` | default | Config profile |
| `--verbose` | false | Show HTTP details on stderr |
| `--quiet` | false | Suppress non-data output |
| `--save <file>` | - | Save output to file |

## Commands

### `suntropy studies` - Solar Studies

Progressive exploration and full study lifecycle management.

```bash
# Explore existing studies
suntropy studies list --limit 20 --state "En curso"
suntropy studies metadata <id>
suntropy studies get <studyId>
suntropy studies get <studyId> --expand surfaces,results
suntropy studies get <studyId> --expand all
suntropy studies curves <studyId> consumption --stats
suntropy studies curves <studyId> production --monthly

# Calculate production/optimization
suntropy studies calculate-production --lat 37.39 --lon -5.99 --power 5000
suntropy studies optimize-surfaces --lat 37.39 --lon -5.99
```

#### Study Builder (create/edit studies)

Build solar studies progressively in a local JSON file, with automatic step validation replicating the frontend's 6-step system.

```bash
# Initialize or pull existing study
suntropy studies init --file study.json --name "Residencial 5kW"
suntropy studies pull <studyId> --file study.json

# Configure step by step
suntropy studies set tariff --file study.json --tariff-id 13 --zone-id 1
suntropy studies set prices --file study.json --energy-p1 0.25 --energy-p2 0.17 --energy-p3 0.13
suntropy studies set client --file study.json --name "Juan Garcia" --email j@co.com
suntropy studies set consumption --file study.json --annual 4000 --pattern Domestic
suntropy studies set kit --file study.json --kit-id 2260
suntropy studies add surface --file study.json --lat 37.39 --lon -5.99 --angle 30 --azimuth 180 --power 6000

# Calculate production and results (SolarResultCalculator)
suntropy studies calculate production --file study.json --all-surfaces
suntropy studies calculate-results --file study.json

# Economics, validate, save
suntropy studies set economics --file study.json --margin 15 --total-cost 3990
suntropy studies validate --file study.json
suntropy studies save --file study.json

# Comments
suntropy studies add-comment --file study.json --content "Reviewed by agent"
suntropy studies comment <studyId> --content "Updated via CLI"
```

**Consumption modes:**
- `--annual 4000 --pattern Domestic` - Annual kWh + pattern (Balance, Nightly, Morning, Afternoon, Domestic, Commercial)
- `--by-period '{"p1":2500,"p2":1000,"p3":500}'` - Consumption per tariff period
- `--monthly '{"1":350,"2":320,...,"12":340}'` - Monthly consumption
- `--from-file /path/to/curve.json` - Raw PowerCurve JSON

**Equipment modes:**
- `suntropy studies set kit --kit-id <id>` - Solar kit (sets `peakPowerIntroductionMode: solarKit`)
- `suntropy studies set panel --panel-id <id> --panels-count 12` - Individual panel (sets `peakPowerIntroductionMode: solarPanel`)
- `suntropy studies set inverter --inverter-id <id>` - Inverter (panel mode)

**Battery integrated in the solar study** (never a separate battery study when there is a solar study):
- `suntropy studies batteries set <studyId> --battery-id <id> [--capacity <kWh>|--modules 5:2] [--cost <€>] [--strategy timeOfUse]` - Saved study: the server stores the battery, recalculates the results with it and saves a revision (`get` / `remove` too)
- `suntropy studies set batteries --file study.json --battery-id <id> ...` - Local file: writes the app model (no results with battery until `studies batteries set` after `studies save`)
- `suntropy battery-studies simulate|optimize --solar-study <studyId>` - Compare batteries on a solar study

**Battery study** (consumer without a solar study; saved study, no JSON by hand, never `studies set …`):
- `suntropy battery-studies create --client-name <name> --consumption c.json (--production pv.json | --no-solar)` - Client and real curves
- `suntropy battery-studies set-tariff <id> --tariff 3.0TD --zone peninsula [--contracted '{"p1":15,...}']` - Tariff periods
- `suntropy battery-studies set-prices <id> --energy '{"p1":0.18,...}' [--power '{...}'] [--excesses-mode gridSelling --excesses-price 60]` - Prices (€/kWh, €/kW·day, €/MWh)
- `suntropy battery-studies optimize --study <id>` → `set-battery <id> --battery-id <n> --strategy timeOfUse [--cost <€>]` → `get <id> --summary`

**Auto-validation:** Every `set`/`add`/`calculate` command returns the current completion status:

```json
{
  "stepsProgress": {
    "clientDetails": true,
    "consumption": true,
    "surfacesSelector": true,
    "production": true,
    "results": true,
    "economicBalance": false
  },
  "completionPercentage": 83,
  "missing": {
    "economicBalance": "Needs: totalCost (use: studies set economics)"
  }
}
```

### `suntropy inventory` - Inventory Management

CRUD for all equipment types.

```bash
# List, get, create, update, delete — same pattern for all types
suntropy inventory panels list --active-only --fields solarPanelId,name,peakPower
suntropy inventory panels get <id>
suntropy inventory panels create --data '{"name":"JA Solar 450W","peakPower":450}'
suntropy inventory panels update <id> --data '{"peakPower":460}'
suntropy inventory panels delete <id>

# Available resource types:
#   panels, inverters, batteries, chargers, heatpumps,
#   custom-assets, custom-asset-types, custom-fields,
#   kits, charger-kits, heatpump-kits, manufacturers
```

**Equipment catalogue (search manufacturer devices and import them with their datasheet):**

```bash
# Power units: panels W (peak), inverters kW (nominal), batteries kWh (capacity)
suntropy inventory catalog search panels --brand jinko --min-power 430 --max-power 450
suntropy inventory catalog search inverters --brand huawei --model SUN2000 --limit 10 --offset 10
suntropy inventory catalog search batteries --brand byd --fields catalogId,model,capacity,specs

# Import into the inventory (datasheet checked; warnings do not block). Twice is not an error.
suntropy inventory catalog import panels <catalogId>
# Imported devices only accept costPerUnit, active (and price for batteries)
suntropy inventory panels update <inventoryId> --data '{"costPerUnit":95}'
```

**Kit assembly (create kit components first, then assemble):**

```bash
# 1. Create kit-specific panel and inverter
suntropy inventory kits panels create --data '{"name":"Panel Kit 450W","peakPower":450}'
suntropy inventory kits inverters create --data '{"name":"Inversor Kit 5kW","nominalPower":5000}'

# 2. Assemble kit referencing component IDs
suntropy inventory kits assemble \
  --name "Kit Solar 5kW" \
  --panel <kitPanelId> --inverter <kitInverterId> \
  --panels-count 12 --peak-power 5.4 --price 3500
```

### `suntropy curves` - PowerCurve Operations

Pipe-friendly operations on hourly energy curves (8760 values/year).

```bash
# Statistics and totals
suntropy curves stats --input production.json
suntropy curves total --input consumption.json

# Arithmetic
suntropy curves subtract --a production.json --b consumption.json --save net.json
suntropy curves aggregate --a curve1.json --b curve2.json
suntropy curves multiply 0.85 --input production.json

# Filtering
suntropy curves filter-positive --input net.json    # Keep positive values
suntropy curves filter-negative --input net.json    # Keep negative values
suntropy curves filter-dates --start 2024-06-01 --end 2024-08-31 --input curve.json

# Period aggregation
suntropy curves by-period --input consumption.json --periods periods.json

# Piping
suntropy curves subtract --a prod.json --b cons.json \
  | suntropy curves filter-positive --input - --save excesses.json
```

#### `suntropy curves forecast` - Forecast any curve (TimesFM 3.0)

Predicts the next days or hours of any PowerCurve (production, consumption…), or of a
`[period, value]` series such as the output of `suntropy connect energy`, with
a p10-p90 band, or backtests its last points against the real values. Runs on the
Suntropy API (`POST /solar/api/forecast/power-curve`, also `POST /api/v2/forecasts/power-curve`).
It is a read command: nothing is stored on the account, and results are kept 7 days
(`--refresh` recalculates).

```bash
# Production: next 7 days, with the solar irradiance at the plant (Open-Meteo) as covariate
suntropy curves forecast --input production.json --lat 36.72 --lon -4.42 --horizon 7

# Hourly, and only the median as a PowerCurve to keep piping
suntropy curves forecast --input production.json --granularity hour --horizon 48 \
  --lat 36.72 --lon -4.42 --output median | suntropy curves total

# A Suntropy Connect plant, straight from its daily energy (no hourly data from the manufacturer)
suntropy connect energy <plantId> --metric pv_yield --granularity day --from 2025-11-01 --to 2026-11-12 \
  | suntropy curves forecast --mode backtest --horizon 10 --lat 36.66 --lon -4.50 --output metrics

# Consumption (no covariate): backtest the last 72 hours and print the error
suntropy curves forecast --input consumption.json --granularity hour --mode backtest --horizon 72 --output metrics
```

| Option | Values |
|---|---|
| `--mode` | `forecast` (default) · `backtest` |
| `--granularity` | `day` (default, daily totals) · `hour` |
| `--horizon` | days 1-120 (default 7) · hours 1-720 (default 48) · 16 days at most with irradiance in forecast mode |
| `--lat` / `--lon` | turn on the irradiance covariate (production curves) |
| `--covariate` | `irradiance` · `none` |
| `--confidence` | band width, 0.5-0.98 (default 0.8 = p10-p90) |
| `--output` | `full` (default) · `points` · `metrics` (backtest) · `median` / `lower` / `upper` (PowerCurves, hourly only) |

In backtest, a point is a *possible anomaly* when the real value is below the band,
below half the forecast, and at least 10 % of the curve's usual high (p95) was expected.

### `suntropy consumption` - Consumption Curves

Generate consumption curves from patterns, profiles, or files.

```bash
suntropy consumption estimate --annual 5000 --pattern Domestic --save consumption.json
suntropy consumption ree-profiles --start 2024-01-01 --end 2024-12-31 --tariff 3.0TD
suntropy consumption periods --tariff-id 14 --zone-id 1 --save periods.json
suntropy consumption from-file --eredes-zip /path/to/file.zip
```

### `suntropy solarform` - Solar Form API

Quick solar study creation via the simplified Solar Form API.

```bash
# Simple mode (auto-optimized)
suntropy solarform simple \
  --region andalucia --sub-region sevilla \
  --consumption 5000 --pattern Domestic

# Full control
suntropy solarform calculate --data '{"center":{"lat":37.39,"lng":-5.99},...}'

# Get form configuration
suntropy solarform config
```

### `suntropy ppa` - PPA Analysis

Read PPA (Power Purchase Agreement) templates and run PPA simulations on a solar study.

```bash
# Read-only templates
suntropy ppa templates list --fields _id,name,mode,ppaPrice,useInSolarForm
suntropy ppa templates get <ppaTemplateId>

# Run a PPA simulation on a study (read-only, does not persist)
suntropy ppa calculate --study <studyId>                       # uses client useInSolarForm templates
suntropy ppa calculate --study <studyId> --template <ppaTemplateId>   # uses a single template
cat study.json | suntropy ppa calculate --data -               # full SolarStudy via stdin
suntropy ppa calculate --study <studyId> --raw --save-file ppa.json
```

The response is the study with `economicResults.ppaAnalysis` populated
(`simulationResults[].profitabilityResults` → `irr`, `paybackYears`). Heavy
PowerCurve objects are summarized unless `--raw` is passed.

### `suntropy projects` - Alexandria Projects

Alexandria projects group conversations under shared instructions (agent.md style)
and documents. A project is `private` (only its owner) or `client` (everyone in the
account). Another user's private project looks like it does not exist (404).

```bash
suntropy projects list
suntropy projects get <id>                          # instructions + files
suntropy projects create --name "Casa García" --instructions-file ./agent.md --visibility client
suntropy projects update <id> --instructions "Responde siempre con kWh"
suntropy projects delete <id>

# Documents (add takes a link already in the document store: https, *.enerlence.com)
suntropy projects files list <id>
suntropy projects files add <id> --name factura.pdf --url https://documents.enerlence.com/f/<token>/?dl=1
suntropy projects files remove <id> <fileId>

# Pull the files into a local folder (e.g. the sandbox) to read them
suntropy projects files download <id> --all --out ./project-files
suntropy projects files download <id> --file <fileId>
```

Only the owner or an account admin can change a project or its files. `download`
never overwrites: a name already in the folder gets ` (2)`, ` (3)`… and file names
are stripped of any path. Note that an API key acts as its own user (`api-key:<n>`),
so it sees the shared projects and the private ones created with that same key.

### `suntropy scheduled-tasks` - Alexandria Scheduled Tasks

Instructions Alexandria carries out on her own, every so often. Each run opens a
conversation of the user who owns the task, with their identity and their usage. Only
the owner sees and manages a task (at most 20), with a user session: API keys are refused.

```bash
suntropy scheduled-tasks list
suntropy scheduled-tasks get <id>
suntropy scheduled-tasks create --name "Resumen de estudios" \
  --instructions "Resume los estudios creados la última semana" \
  --frequency weekly --weekdays mon --time 08:00 --timezone Europe/Madrid
suntropy scheduled-tasks create --name "Plantas" --instructions-file ./tarea.md --frequency hourly --every 6 --time 08:00
suntropy scheduled-tasks update <id> --time 09:30       # only the flags you pass
suntropy scheduled-tasks pause|resume|delete <id>
suntropy scheduled-tasks run <id>                       # now; the schedule does not change
suntropy scheduled-tasks runs <id> [--limit 20]         # history, with the chatUid of each conversation
```

`--time` is local to `--timezone` and survives clock changes; `nextRunAt` is printed in
UTC. `--month-day 31` runs on the last day of shorter months. With no Alexandria usage
left the run is skipped (`SKIPPED_USAGE`), the owner gets an email and the task stays
active. An unattended run can pause or change tasks, but not create or launch them.

### `suntropy studies pdf` - Study PDF

Generate the PDF of a saved solar study with a template of the account (the document the app exports) and download it. The server renders it in the background; the command waits.

```bash
suntropy templates list --fields _id,templateName
suntropy studies pdf <studyId> --output estudio.pdf                # the template the app would open
suntropy studies pdf <studyId> --template <templateId> --output estudio.pdf
suntropy studies pdf <studyId> --template <templateId> --quality 2 --timeout 600
suntropy studies pdf <studyId> --template <templateId> --no-wait   # returns the jobId
suntropy studies pdf-job <jobId> --output estudio.pdf              # pick up a job left running
suntropy studies pdf-jobs                                          # API v2 key
```

With an API v2 key the command waits in a single request, so a PDF costs two requests (create and download); waiting longer than 300 s adds one every 30 s. With a user session nothing is billed, and `pdf-job` only reads jobs created from the same machine.

If something may cut the command (a sandbox with a limit per command), use a shorter `--timeout` and pick the job up with `pdf-job`.

An account can have 5 unfinished PDF jobs at most (`PDF_JOBS_LIMIT`). Jobs and their files expire after 30 minutes.

### `suntropy shareables` - Shareable Links

Create shareable links for studies (sharing service, exposed under `/templates`).
The backend fills `uid`, `url`, `clientUID` and `idShareable` from the token.

```bash
# Public shareable for a solar study
suntropy shareables create --element-id <studyId>

# With template, name and expiration
suntropy shareables create --element-id <studyId> \
  --template-id <templateId> --name "Estudio Juan" --expiration-date 2026-12-31

# Private (password) + send to recipients
suntropy shareables create --element-id <studyId> \
  --privacy PRIVATE --password secret --email-list "a@x.com;b@y.com"

# Extra link query params / extra DTO fields
suntropy shareables create --element-id <studyId> --link-params "utm_source=cli"
suntropy shareables create --element-id <studyId> --data '{"customLayout":true}'
```

`--element-type` (default `solarStudy`): `solarStudy | colectiveSolarStudy | veChargerStudy | heatpumpStudy | billing`.
`--shareable-type` (default `TEMPLATE`): `TEMPLATE | CONTRACT`. The response includes the public `url` and `uid`.

### `suntropy templates` - Document Templates

List the client document templates (budget/document templates from the sharing
service), proxied via solar under `GET /api/templates`. Returns only `_id` and
`templateName`.

```bash
# Solar study templates (default --type solarStudy)
suntropy templates list

# Other template types
suntropy templates list --type colectiveSolarStudy
suntropy templates list --type veChargerStudy

# Generic (untyped) templates
suntropy templates list --type generic

# Pick fields / change format
suntropy templates list --fields _id,templateName --format csv
```

`--type` (default `solarStudy`): `solarStudy | colectiveSolarStudy | veChargerStudy | generic`.
`generic` lists the untyped templates (sends no `templateIdentifier` filter).

#### HTML templates (0.32.0)

Create and edit templates made of HTML pages (the "HTML page" mode of the
template editor) from files, so an agent can write a custom document as code.
See the [template-html skill](skills/template-html.md) for the full workflow
and rules.

```bash
suntropy templates catalog runtime                                   # how a page renders: sheet, tokens, CSS variables, `suntropy` API
suntropy templates catalog formulas --search "ahorro anual" --fields token,label,unit
suntropy templates data --study <studyId> --path clientDetails.identifier

suntropy templates init --dir ./propuesta --name "Propuesta 2027"    # template.json + pages/01-cover/{page.html,style.css,script.js}
suntropy templates validate --dir ./propuesta                        # unknown formulas, broken js, http scripts, sizes
suntropy templates create --dir ./propuesta
suntropy templates preview <templateId> --study <studyId> --output preview.pdf   # PDF + per-page JS errors (pageDiagnostics)

suntropy templates pull <templateId> --dir ./propuesta               # edit an existing template as files
suntropy templates push <templateId> --dir ./propuesta [--dry-run] [--prune] [--convert]

suntropy templates get <templateId> [--code]
suntropy templates pages add|replace|move|remove …
suntropy templates update <templateId> --name … | delete <templateId> --yes
```

With an API v2 key the commands use `/api/v2/templates…` (`documents:read` /
`documents:write`). With a user session they use the sharing template routes,
and the catalogue is the copy bundled with the CLI
(`src/templates/formula-catalog.json`, generated in the suntropy front with
`npm run catalog:template-formulas`). Pages built with components in the editor
are listed but never changed, unless `--convert` turns one into HTML.

### `suntropy automations` / `suntropy integrations` - Webhooks and HubSpot/Odoo flows

Build webhooks and HubSpot/Odoo flows. Read the catalog first: events, `${placeholders}` per event and `&{FORMULAS}`.

```bash
suntropy automations catalog
suntropy automations webhooks list | get <id> | delete <id>
suntropy automations webhooks create --file webhook.json        # or --body '<json>'
suntropy automations webhooks update <id> --file webhook.json
suntropy automations webhooks run <id> --study <studyId>         # or --data '<json>' (really calls the URL)

suntropy integrations overview
suntropy integrations links list --entity-type solar-study --ids <a,b>
suntropy integrations links set --provider hubspot --entity-type solar-study --entity-id <id> \
  --external-model deals --external-id <id> [--external-label <text>]
suntropy integrations links delete <id>
suntropy integrations hubspot get | properties --object contacts|companies|deals|products
suntropy integrations hubspot flows --contact-to-study on|off
suntropy integrations odoo get | fields --model crm.lead | rules list
suntropy integrations odoo flows [--partner-to-study on|off] [--lead-to-study on|off]   # no flags = show
suntropy integrations odoo rules set <id> [--active on|off] [--description <text>]
suntropy integrations odoo rules delete <id>

# Call HubSpot / Odoo with the account's stored connection (diagnose and test flows; keep results small)
suntropy integrations hubspot request /crm/v3/objects/contacts/<id> --query properties=email,firstname
suntropy integrations odoo request res.partner search_read \
  --body '{"domain":[["email","=","x@y.z"]],"fields":["name","email"],"limit":5}'

# Studies that came from another system
suntropy studies list --integration-provider hubspot --reference-id <contactId>
```

- Webhook fields: `label`, `description`, `eventType`, `httpVerb`, `url`, `bodyFormat: "json"`, `bodyJson` (a JSON **string**), `enabled`, `webhookConfig`.
- **Never put tokens or API keys in the headers.** To call HubSpot or Odoo set `"webhookConfig": { "useIntegrationConnection": "hubspot" | "odoo" }`: Suntropy adds the account's stored credentials. Connecting an account is done in the Suntropy app.
- `hubspot flows`, switching `odoo flows` (creates/removes the rule in Odoo; each study created is billed API usage), `odoo rules set|delete` and writes through `request` need an account admin. `hubspot request` only allows `/crm/…` and `/files/…` paths and prints `{ status, result }`; `odoo request` prints `{ result }`. In the `read` command profile only reads go through (GET, `POST …/search`, Odoo `search_read`, `read`, `search_count`…).

### `suntropy satvolt` - Satvolt Campaigns

Lead-generation campaigns on the Satvolt public API. The route depends on the
credential:

- API v2 key (`sun_…`): `<gateway>/api/v2/leadgen/…` (see "Gateway origin");
- JWT: `<server>/satvolt/api/v1/…`, like any other service (prod
  `https://api.enerlence.com/satvolt`, `localhost:8099` locally).

Satvolt is no longer pinned to the dev cluster: it follows the profile server
like the rest of the CLI. `SUNTROPY_SATVOLT_URL` still overrides the JWT route,
for local development. Every pipeline action spends credits per lead: check
`estimatedCreditsPerLead` before starting.

Error codes reach the output in `code`, with what to do in `message`:
`INVALID_KEY` (revoked or expired key: `auth login --web` again),
`INSUFFICIENT_SCOPE`, `SATVOLT_NOT_ENABLED` (LeadGen not enabled for the
account), `ACCESS_CHECK_UNAVAILABLE`…

```bash
# Reference data
suntropy satvolt catalog actions           # credits, dependencies and config JSON Schema
suntropy satvolt catalog business-groups

# Campaigns
suntropy satvolt campaigns list --state completed
suntropy satvolt campaigns create --name "Cobo Calleja" --circle 40.2597,-3.7545 --radius 1500 \
  --max-leads 300 --steps '[{"action":"FIND_ROOFTOP"},{"action":"SOLAR_ANALYSIS"}]'
suntropy satvolt campaigns create --name "Test" --polygon @area.geojson --steps @steps.json
suntropy satvolt campaigns create --name "Sonda" --template "Industria" --circle 37.35,-6.27 --radius 5000 --max-leads 50
suntropy satvolt campaigns create --name "Copia" --from-campaign 62 --bounds 40.45,-3.70,40.44,-3.68
# Cadastral parcel campaigns: one lead per parcel (pools, built vs declared area, plots)
suntropy satvolt campaigns estimate --circle 40.515,-3.893 --radius 800 \
  --parcel-classes urban --parcel-uses residential --parcel-min-area 300 --format human   # 20-50 s
suntropy satvolt campaigns create --name "Piscinas" --circle 40.515,-3.893 --radius 800 \
  --parcels @parcels.json --max-leads 200 --steps @geo-pools.json
suntropy satvolt campaigns start <id>
suntropy satvolt campaigns logs <id> --follow --format human
suntropy satvolt campaigns funnel <id>
suntropy satvolt campaigns usage <id>
suntropy satvolt campaigns extend <id> --max-leads 500       # more leads without relaunching
suntropy satvolt campaigns extend <id> --no-limit
suntropy satvolt campaigns reset <id> --yes --start
suntropy satvolt campaigns resume <id> --action AI_AGENT --config @agent-step.json
suntropy satvolt campaigns delete <id> --yes

# Campaign templates (pipeline + groups + description + query + lead limit)
suntropy satvolt templates create --name "Industria" --from-campaign 62
suntropy satvolt templates create --name "Solo tejados" --steps '[{"action":"FIND_ROOFTOP"}]'
suntropy satvolt templates list
suntropy satvolt templates patch "Industria" --max-leads 300 --business-groups businesses
suntropy satvolt templates delete "Industria" --yes

# Pipeline configuration (JSON)
suntropy satvolt config get <id> --save pipeline.json
suntropy satvolt config update <id> --data @pipeline.json      # full replace
suntropy satvolt config patch <id> --data @patch.json          # merge by step uid
suntropy satvolt config patch <id> --parcel-min-area 500         # parcel filters, only while queued
suntropy satvolt steps list <id>
suntropy satvolt steps add <id> --action QUALIFY --config '{"qualificationDefinition":"..."}'
suntropy satvolt steps set <id> <uid> --config '{"enableWebSearch":true}'
suntropy satvolt steps remove <id> <uid>
suntropy satvolt steps run <id> <uid>

# Leads
suntropy satvolt leads list <id> --name "logistica" --page 2
suntropy satvolt leads list <id> --step QUALIFY --step-status failure
suntropy satvolt leads get <id> <leadId> --full-data consumptionEstimate
suntropy satvolt leads full-data <id> <leadId> --path cif.response.extras.cnae
suntropy satvolt leads run-step <id> <leadId> ESTIMATE_CONSUMPTION   # only that step
suntropy satvolt leads run-step <id> <leadId> <uid> --continue       # and the rest of the pipeline
suntropy satvolt export-tables fields <id> --format human      # column paths, grouped by pipeline step

# Export tables
suntropy satvolt export-tables create <id> --name "CRM" \
  --columns "Empresa=lead.commercialName;Consumo=fullData.consumptionEstimate.annualKwh:number"
suntropy satvolt export-tables columns add <tableId> --label Teléfono --path lead.phone --after Empresa
suntropy satvolt export-tables columns set <tableId> Consumo --label "Consumo (kWh/año)"
suntropy satvolt export-tables columns move <tableId> Teléfono --position 0
suntropy satvolt export-tables data <tableId> --format csv
suntropy satvolt export-tables export <tableId> --file-format xlsx --out leads.xlsx

# Credits (the agent never pays: it gives the Checkout URL to the user)
suntropy satvolt credits balance                     # balance, held, available, monthly cap
suntropy satvolt credits packs --format human        # id, credits, bonus, price
suntropy satvolt credits checkout credits-10k        # {"url":"https://checkout.stripe.com/…"}
```

`credits checkout` only prints the Stripe Checkout URL; it charges nothing. The
user opens it and pays in Stripe, and then `credits balance` confirms the
credits arrived. Only an admin of the account can buy. With a JWT, `balance`
goes to Satvolt (`<server>/satvolt/api/v1/credits`) and `packs`/`checkout` to
payments (`<server>/payments/payments/satvolt/credit-packs…`).

Parcel campaigns (`--lead-source cadastral_parcels`, implied by `--parcels` or any
`--parcel-*` flag) work in `campaigns create|estimate`, `config patch` and
`templates create|patch`; see `suntropy satvolt campaigns create --help`.

JSON arguments (`--steps`, `--config`, `--data`, `--columns`, `--polygon`, `--parcels`) accept
inline JSON, `@file.json` or `-` for stdin. Errors keep the API `code` and
validation `details` (step index, uid and field). `reset` and `delete` are in the
`delete` permission tier; `start`, `resume`, `run`, `run-step`, `extend`, `patch`
and `duplicate` are `write`. Skills: [`satvolt-cli`](skills/satvolt-cli.md)
(command reference), [`satvolt-api`](skills/satvolt-api.md) (HTTP API) and the
workflows [`satvolt-campaign`](skills/satvolt-campaign.md),
[`satvolt-probe-to-full-campaign`](skills/satvolt-probe-to-full-campaign.md),
[`satvolt-named-leads`](skills/satvolt-named-leads.md) (1-10 specific companies, step
by step) and [`satvolt-lead-troubleshooting`](skills/satvolt-lead-troubleshooting.md).

### `suntropy config` - Configuration

```bash
suntropy config set server https://api.enerlence.com
suntropy config get server
suntropy config list
suntropy config create-profile staging
suntropy config use staging
```

## Suntropy Connect (monitorización de inversores)

`suntropy connect` habla con el gateway de Suntropy Connect
(`https://connect-gateway.suntropy.ai`), no con la API de Suntropy: su sesión es
independiente de `suntropy auth` y se guarda en `profiles.<perfil>.connect` de
`~/.suntropy/config.json` (con permisos 0600). Respeta el `--profile` global.

### Login o alta sin contraseña

```bash
# Por correo (recomendado para agentes): si el correo no tiene cuenta, se crea
suntropy connect login --email ana@instaladora.es --utm-campaign alarmas-growatt
suntropy connect login --code 482913          # el código de 6 dígitos que le ha llegado

# Por enlace: el usuario aprueba en app.suntropy.ai con su sesión
suntropy connect login                         # devuelve verificationUriComplete y userCode
suntropy connect login --continue              # espera la aprobación y guarda la sesión

suntropy connect status                        # sin mostrar tokens
suntropy connect logout
```

Sin terminal (un agente) los comandos no se quedan esperando: devuelven el siguiente paso en
`next`. Con terminal, `login` espera la aprobación o pide el código. Si la cuenta no tiene
licencia de Connect, `--code` responde `licence_inactive` con el enlace para empezar la
prueba de 7 días en el navegador; después, `--continue`. El token se renueva solo (refresh
rotatorio). `SUNTROPY_CONNECT_TOKEN` sustituye a la sesión guardada.

### Lecturas (MCP de monitorización)

```bash
suntropy connect summary                       # empieza aquí
suntropy connect connections
suntropy connect plants --query "Pérez"
suntropy connect plant-status <plantId> <plantId>
suntropy connect energy <plantId> --metric pv_yield --granularity day --from 2026-11-01
suntropy connect power-curve <plantId> --date 2026-11-09
suntropy connect devices <plantId>
suntropy connect device-realtime <deviceId>
suntropy connect device-history <deviceId> --from 2026-11-09T00:00:00+01:00 --to 2026-11-10T00:00:00+01:00
suntropy connect alarms --min-severity major --unread-only
suntropy connect alarms watch get
suntropy connect alarms watch set --enabled true --provider all
suntropy connect tools                         # todas las herramientas
suntropy connect call <herramienta> --args '{"…":"…"}'
```

### Pronóstico de una planta (TimesFM 3.0)

```bash
suntropy connect forecast <plantId>                         # backtest: últimos 30 días predichos sin verlos frente a lo real
suntropy connect forecast <plantId> --mode forecast         # próximos 7 días (hasta 16)
suntropy connect forecast <plantId> --mode forecast --horizon 14 --days   # con el detalle día a día
```

Devuelve, para la ventana:
- `production`: lo esperado por TimesFM con la irradiación de cada día (Open-Meteo), lo real y los días anómalos (backtest), y `lastYear`: irradiación × kWh/MJ de las mismas fechas del año pasado (±10 días), una referencia sin modelo.
- `consumption` (solo con contador): consumo esperado (TimesFM, dos años de consumo diario), la media del mismo periodo del año pasado o del mes anterior, y `balance`: autoconsumo estimado = `overlapFactor` × min(producción, consumo) cada día, con el factor del periodo de referencia; excedente = producción − autoconsumo; comprado a red = consumo − autoconsumo. En backtest, frente al real.

Necesita las dos sesiones: `suntropy connect login` (o `SUNTROPY_CONNECT_TOKEN`) para los datos de la planta y `suntropy auth` (o `SUNTROPY_API_KEY`) para el modelo. Si el gateway no da las coordenadas, `--lat`/`--lon`.

### Análisis con predicciones de una planta (`connect analysis`)

El análisis que hace Suntropy en la tarjeta «Pronóstico de producción» de la ficha de planta, en una sola respuesta, calculado en Suntropy y guardado una semana. Solo hace falta `suntropy connect login`.

```bash
suntropy connect analysis <plantId>                    # salud, hallazgos, día a día y, con contador, consumo + curva del día + causa guardada
suntropy connect analysis <plantId> --refresh          # recalcularlo (30-60 s, unos céntimos de BigQuery)
suntropy connect analysis <plantId> --estimate-cause   # estimar la causa del cambio de consumo (Huawei: 5 llamadas de su historial)
suntropy connect analysis <plantId> --no-curve         # sin la curva del día (no pide el consumo por horas al fabricante)
```

- **Producción:**
  - `health` es la nota 0-100: 70 % lo real frente a lo que esperaba TimesFM con la irradiación de cada día; 30 % el rendimiento frente a las mismas semanas del año pasado. Tope 40 con una parada en curso; 80 sin datos recientes.
  - `findings`: hallazgos de tipo `stop`, `drop`, `no_data` o `degradation`, con los kWh perdidos.
  - `days`: real, esperado, rango p10-p90 y anomalía, cada día.
- **Consumo** (`consumption`, `null` sin contador):
  - `balance`: estimado frente a real; más de ±25 % es anomalía.
  - `change`: el último año frente al anterior con la misma temperatura, incluidos los cambios `seasonal` con el frío o el calor.
  - `weekly`: el reparto semanal.
  - `dailyCurve`: cambios de forma de la curva del día; no disponible en Huawei, Solis ni Fronius.
  - `cause`: la causa ESTIMADA (`ev_charging`, `electric_heating`, `air_conditioning`, `always_on_load`), con su confianza y sus pruebas.

### Plantas fijadas

```bash
suntropy connect pins                      # las fijadas arriba en Monitorización (10 como mucho)
suntropy connect pins add <plantId>...     # fijar
suntropy connect pins remove <plantId>...  # quitar
suntropy connect pins set <plantId>...     # sustituir la lista, en orden
```

### Conectar cuentas de fabricantes

```bash
suntropy connect add huawei --label "Cliente Pérez"      # enlace: el agente no ve las credenciales
suntropy connect link-status <id> --wait
suntropy connect catalog huawei                          # campos de la marca, sin valores
suntropy connect add huawei --field host=eu5.fusionsolar.huawei.com --field username=api --field password
# (directa: los secretos sin valor se piden ocultos, o una línea por secreto en stdin)
```

### MCP en clientes de IA

```bash
suntropy mcp add --client claude-code     # ejecuta `claude mcp add --transport http …`
suntropy mcp add --client codex           # `codex mcp add … --url …` y luego `codex mcp login`
suntropy mcp add --client cursor          # escribe ~/.cursor/mcp.json
suntropy mcp add --client claude-ai       # enlace de alta del conector y pasos
suntropy mcp add --client chatgpt         # enlace al plugin oficial y pasos (con --brand, conector personalizado)
# --print para no tocar nada; --brand huawei para el MCP de una sola marca
```

## Configuration

Config stored in `~/.suntropy/config.json`. Supports multiple profiles for different environments.

```json
{
  "activeProfile": "default",
  "profiles": {
    "default": {
      "server": "https://api.enerlence.com",
      "token": "eyJ...",
      "authMethod": "api-key",
      "clientUID": "...",
      "userUID": "..."
    },
    "local": {
      "server": "http://localhost"
    }
  }
}
```

Local development uses port-based routing: solar=8086, security=8080, profiles=8085, periods=8084, templates=8090, satvolt=8099.

## Skills

Agent skills (prompt templates) are available in the [`suntropy-cli-skills`](https://github.com/enerlence/suntropy-cli-skills) repo. Install them in your `.claude/skills/` or `.agents/skills/` directory to give AI agents knowledge of the CLI workflows.

Available skills:
- **suntropy-cli** - Complete CLI reference
- **solar-study** - End-to-end solar study creation workflow
- **inventory-catalog** - Search the equipment catalogue and import panels, inverters and batteries with their datasheet
- **inventory-create** - Create inventory items (panels, inverters, batteries, etc.)
- **inventory-create-kit** - Create kits with components and custom assets
- **satvolt-cli** - `suntropy satvolt` command reference
- **satvolt-api** - Satvolt public HTTP API (`/satvolt/api/v1`)
- **satvolt-campaign** - Create, configure, follow and export Satvolt campaigns
- **satvolt-probe-to-full-campaign** - Probe campaign from a template, validate, fix and extend to the whole area
- **satvolt-named-leads** - Analyse 1-10 specific companies given by name (e.g. an inbound lead), running the steps one by one
- **satvolt-lead-troubleshooting** - Diagnose failing steps and re-run them on leads
- **connect-monitoring** - `suntropy connect`: login sin contraseña, plantas, alarmas y alta de cuentas de fabricantes
