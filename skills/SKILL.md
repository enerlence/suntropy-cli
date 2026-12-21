---
name: suntropy-cli
description: "@enerlence/suntropy-cli — agent-first CLI for the Suntropy solar platform. Use when creating solar studies or battery (storage) studies, managing inventory, calculating production, running Satvolt lead-generation campaigns, analysing specific companies by name with Satvolt (an inbound lead, 1-10 named companies), monitoring PV plants and inverter alarms with Suntropy Connect (passwordless signup/login, connecting manufacturer accounts, adding the Connect MCP to Claude Code, Codex, Cursor, Claude or ChatGPT), or automating solar energy workflows via command line."
---

# @enerlence/suntropy-cli

Agent-first CLI for the Suntropy solar platform. JSON output by default, optimized for programmatic manipulation by AI agents.

These skills are distributed from [`enerlence/suntropy-cli-skills`](https://github.com/enerlence/suntropy-cli-skills) and give AI coding agents (Claude Code, OpenCode, Codex, etc.) knowledge of the CLI commands and workflows to automate solar energy operations.

This repository is the **single source** of the skills. The npm package `@enerlence/suntropy-cli` ships a copy taken from here at publish time (its `skills/` folder), and its CI fails if a `suntropy satvolt` command is missing from `satvolt-cli`. For the latest version, use this repository rather than the copy in an older package.

## Installation

Install the CLI itself:

```bash
npm install -g @enerlence/suntropy-cli
```

Get the latest skills from this repository (or use the copy in the package: `$(npm root -g)/@enerlence/suntropy-cli/skills`) and drop them into the target agent's skills directory:

```bash
git clone --depth 1 https://github.com/enerlence/suntropy-cli-skills /tmp/suntropy-cli-skills && cd /tmp/suntropy-cli-skills

# Claude Code (project-level, recommended)
cp -r skills .claude/skills/suntropy-cli

# Claude Code (user-level, available in all projects)
cp -r skills ~/.claude/skills/suntropy-cli

# Other agents (.agents/, .opencode/, .github/, .codex/)
cp -r skills .agents/skills/suntropy-cli
```

## Authentication

```bash
suntropy auth login --web --format json   # agents: hand verification_uri_complete + user_code to the user, who approves in the browser
suntropy auth status                      # with a v2 key: label, scopes, clientUID
suntropy auth set-key --key <key>         # alternative: a key the user created in Settings (sun_… for API v2, or a legacy JWT key)
```

`auth login --web` (CLI 0.22.0+) is a device login: the CLI prints a URL and a code, the user opens it with their Suntropy session and approves (only an admin of the team can), and the CLI receives an API v2 key (`sun_…`) named `CLI · <device> · <date>`, revocable from Settings. It works in sandboxes and CI: nothing listens locally. With `--format json` the first line is `{ verification_uri, verification_uri_complete, user_code, expires_in }` (give it to the user right away) and the last one `{ status: "approved" | "denied" | "expired" | "error", … }`.

Since CLI 0.22.0 a `sun_` key works with every command (studies, inventory, calculations, documents, projects, settings, LeadGen and credits): the CLI sends it to the API v2 and prints the same JSON as with a session. By default `--web` asks for 17 scopes (all but analytics, LiDAR and monitoring); `--scopes a,b` narrows them. Only three superadmin/telemetry commands stay on v1 and answer `V2_KEY_NOT_SUPPORTED` with a `sun_` key: `config solarform advanced init-default` and `solarform statistics --create|--update`. A command that only exists in v2 answers `V1_AUTH_NOT_SUPPORTED` with a session token.

Each metered public API V2 request that completes with HTTP 2xx costs €0.005 (€5 per 1,000). Redirects, errors and interrupted responses cost €0. All keys on an account share €5 per UTC calendar month with Suntropy Connect. Local file edits make no request. On `402 PAYMENT_REQUIRED`, report the reason and direct the user to Billing. Check the study after a write timeout before retrying. [Usage and billing](https://docs.suntropy.ai/usage)

With a V2 key, creating, reading and updating a study uses zero study credits (soles). A locked study is still accessible in full via the API. The editor shows the originating API key ID. Confirming the unlock costs 1 sol per study for the whole account, across all plans and study types. See [the solar study workflow](solar-study.md).

**Credentials are the user's.** Ask the user before completing a signup, requesting access or granting permissions on their behalf, and never ask for, type or store their password or verification codes. Agents authenticate with `suntropy auth login --web` (the user approves in their browser) or with an API key the user creates for them (`suntropy auth set-key`, or `SUNTROPY_API_KEY`); `auth login` with email and password is for people at their own terminal.

Suntropy Connect (inverter monitoring) has its own passwordless session, separate from `auth`: `suntropy connect login --email <email>` then `suntropy connect login --code <6 digits>`. See [[connect-monitoring]].

## Workflows

This skill includes detailed guides for the main workflows:

- [[solar-study]] — Create or edit a complete solar study using the study builder. Covers tariff, consumption, equipment, production, SolarResultCalculator results, economics, comments, and saving to backend. **Also covers querying an existing study's economic/energy KPIs** (annual/monthly savings, excesses, coverage) in a single command — read its "Consulta rapida de un estudio existente" section before answering a tagged comment or email that asks for a study figure, instead of exploring the JSON by hand. **Also covers the battery integrated in a solar study** (`studies batteries get|set|remove`, section "Baterias en un estudio solar").
- [[inventory-create]] — Create inventory items: solar panels, inverters, batteries, EV chargers, heat pumps, custom assets, and manufacturers.
- [[inventory-catalog]] — Search Suntropy's equipment catalogue (manufacturer panels, inverters and batteries by brand, model and power) and import a device into the inventory with its full, checked datasheet. Prefer it over creating a commercial device by hand.
- [[inventory-create-kit]] — Create and assemble solar kits, EV charger kits, and heat pump kits with components and custom assets.
- [[config-tenant]] — Configure the client tenant: theme (branding/logo) via security service, and SolarForm + SolarForm Advanced (the 10 admin-panel sections) via solar service.
- [[template-html]] — **Custom document templates written as code**: create and edit the PDF templates of the account as HTML pages (html, css and js per page) with `suntropy templates init|validate|create|pull|push|preview`. Find what a page can print with `templates catalog formulas --search …` (the same catalogue as the template editor and Alexandria), check values with `templates data --study`, and read the per-page JavaScript errors that `templates preview` returns before calling a template done.
- [[satvolt-named-leads]] — **Read it first whenever the user names specific companies (1-10, e.g. an inbound lead or "analyse Geesol in Camas: does it have panels?") instead of an area, radius or municipality.** Creates a campaign with just those companies and runs the steps one by one on each lead, reading each result before the next; never launches the whole campaign.
- [[satvolt-campaign]] — Create, configure, follow and export Satvolt lead-generation campaigns over an area (Google Maps + enrichment pipeline). For specific named companies, use [[satvolt-named-leads]] instead.
- [[satvolt-catastro]] — Review what the Spanish Cadastre declares on houses with a cadastral-parcel campaign: undeclared pools and buildings, declared pools that are gone or unused, and when they appeared (SAM 3 on the PNOA orthophoto, Gemini checks, historical flights). Step by step, with the four GEO_LAYER configurations.
- [[satvolt-probe-to-full-campaign]] — Launch a probe campaign from a template, validate its data, fix the pipeline without relaunching and extend it to the whole area.
- [[satvolt-lead-troubleshooting]] — Find failing or stuck pipeline steps and re-run them on single leads or on the whole campaign.
- [[satvolt-cli]] — Reference of every `suntropy satvolt` command (campaigns, templates, pipeline, leads, export tables, catalog).
- [[satvolt-api]] — Reference of the Satvolt public HTTP API (`/satvolt/api/v1`) used by those commands.
- [[satvolt-france]] — Campaigns in France: SIRET/NAF from the official registry and real site consumption instead of the Spanish steps.
- [[curve-forecast]] — **Forecast any curve** (production, consumption…) with TimesFM 3.0: next days/hours with a p10-p90 band, or a backtest that compares the last days with what was expected and flags possible anomalies (a plant producing less than it should). Works straight from `suntropy connect energy`.
- [[battery-study]] — **Battery (storage) studies**, as a step-by-step recipe for a monitored plant or a Datadis supply ("quiero hacer un estudio de baterías para esta planta"): `plant-curves` always in the background, one form for the missing data, `battery-studies create --client-name … --consumption … --production …`, `set-tariff`, `set-prices`, `optimize --study`, `set-battery` with capacity and strategy, and `get --summary` before finishing (never `studies set …` on a battery study). Real hourly consumption from Datadis or from a monitored plant (Suntropy Connect) into the study (`consumption datadis curve`, `consumption plant-curves`, with `--fill synthetic` to rebuild the hours a brand cannot give from the real daily totals, `battery-studies set-curves`), simulation of a battery with every management strategy, and the optimizer that picks the capacity and the battery (inventory or catalogue). Same engine as the app. **If there is a solar study, the battery goes inside it** (`studies batteries set`, see [[solar-study]]), never in a separate battery study.
- [[connect-monitoring]] — **Suntropy Connect from the CLI**: sign the user up or in without a password (6-digit code by email, or link), read plants, energy, devices and inverter alarms of every connected brand, switch alarm watching on, connect manufacturer accounts (one-time link by default, so the agent never sees credentials) and add the Connect MCP to Claude Code, Codex, Cursor, Claude or ChatGPT (`suntropy mcp add`).

## Global Options

| Option | Default | Description |
|--------|---------|-------------|
| `--format json\|human\|csv` | `json` | Output format |
| `--fields f1,f2,...` | all | Select specific fields |
| `--server <url>` | config | Override API server URL |
| `--token <jwt>` | config | Override auth token |
| `--profile <name>` | default | Config profile |
| `--verbose` | false | Show HTTP details on stderr |
| `--save <file>` | - | Save output to file |

## Commands Reference

### Studies (`suntropy studies`)

Progressive exploration and full study lifecycle.

```bash
# Explore
suntropy studies list [--limit 20] [--state <state>] [--client-name <name>] [--integration-provider <id>] [--reference-id <id>]
suntropy studies metadata <id> [--by-study-id]
suntropy studies get <studyId> [--expand surfaces,results,economics,batteries,consumption,equipment,client,location|all]
suntropy studies curves <studyId> <consumption|production|net-consumption|excesses> [--stats|--monthly|--daily|--raw|--total]

# Battery integrated in a saved solar study (recalculates and saves a revision)
suntropy studies batteries get|remove <studyId>
suntropy studies batteries set <studyId> --battery-id <n> [--capacity <kWh>|--modules 5:2] [--cost <€>] [--strategy <name>]

# Calculate
suntropy studies calculate-production --lat <n> --lon <n> --power <w> [--angle 30] [--azimuth 180] [--losses 14]
suntropy studies optimize-surfaces --lat <n> --lon <n>
```

> **Geocoding:** if you only have a postal address, resolve it to `lat`/`lng` first with `suntropy geocode resolve` (see the Geocode section) and set the study `mapCenter` — [[solar-study]] covers this as its first data step.

**Study Builder** — see [[solar-study]] for the full workflow:

```bash
suntropy studies init [--file <path>] [--name <name>] [--market es]
suntropy studies pull <studyId> [--file <path>]
suntropy studies set tariff --tariff-id <n> [--zone-id 1]
suntropy studies set prices --energy-p1 <n> --energy-p2 <n> ...
suntropy studies set client --name <n> --email <e>
suntropy studies set consumption --annual <kWh> --pattern <name>
suntropy studies set kit --kit-id <n>
suntropy studies add surface --lat <n> --lon <n> --angle 30 --azimuth 180 --power <w>
suntropy studies calculate production --all-surfaces
suntropy studies calculate-results
suntropy studies set economics --margin <n> --total-cost <n>
suntropy studies validate
suntropy studies save
suntropy studies add-comment --content "<text>"
suntropy studies comment <studyId> --content "<text>"
```

**Auto-validation:** Every command returns completion status with 6 steps: clientDetails, consumption, surfacesSelector, production, results, economicBalance.

### Inventory (`suntropy inventory`)

See [[inventory-create]] and [[inventory-create-kit]] for detailed guides.

```bash
suntropy inventory <type> list [--limit 20] [--active-only]
suntropy inventory <type> get <id>
suntropy inventory <type> create --data '<json>'
suntropy inventory <type> update <id> --data '<json>'   # partial; e.g. '{"technicalSheetDocumentURL":"<url>"}' — datasheet: see [[inventory-create]] «Ficha técnica de un equipo»
suntropy inventory <type> delete <id>
```

Types: `panels`, `inverters`, `batteries`, `chargers`, `heatpumps`, `custom-assets`, `custom-asset-types`, `custom-fields`, `kits`, `charger-kits`, `heatpump-kits`, `manufacturers`

### Curves (`suntropy curves`)

Pipe-friendly PowerCurve operations (8760 hourly values/year).

```bash
suntropy curves stats --input <file>
suntropy curves total --input <file>
suntropy curves multiply <factor> --input <file>
suntropy curves aggregate --a <file> --b <file>
suntropy curves subtract --a <file> --b <file>
suntropy curves filter-positive --input <file>
suntropy curves filter-negative --input <file>
suntropy curves by-period --input <file> --periods <file>
suntropy curves filter-dates --start <date> --end <date> --input <file>
suntropy curves forecast --input <file> [--mode forecast|backtest] [--granularity day|hour] [--horizon <n>] [--lat <lat> --lon <lon>] [--output full|points|metrics|median|lower|upper]
```

`curves forecast` predicts any curve (or a `suntropy connect energy` series) with TimesFM 3.0, or backtests it to spot production drops — see [[curve-forecast]].

All commands accept `--input -` for stdin and `--save <file>`. Pipe-chainable.

### Consumption (`suntropy consumption`)

```bash
suntropy consumption estimate --annual <kWh> --pattern <name> [--tariff 3.0TD] [--market es]
suntropy consumption periods --tariff-id <n> --zone-id <n> [--save <file>]
suntropy consumption ree-profiles --start <date> --end <date> --tariff <code>
```

Patterns: Balance, Nightly, Morning, Afternoon, Domestic, Commercial

### Solar Form (`suntropy solarform`)

```bash
suntropy solarform simple --region <r> --sub-region <sr> --consumption <kWh> [--pattern <p>] [--save]
suntropy solarform calculate --data '<json>' [--save]
suntropy solarform config
```

### PPA (`suntropy ppa`) — since 0.5.0

PPA (Power Purchase Agreement) analysis: read PPA templates and run PPA simulations on a study.

```bash
# Read-only PPA templates (client-scoped)
suntropy ppa templates list [--fields _id,name,mode,ppaPrice,useInSolarForm]
suntropy ppa templates get <ppaTemplateId>

# Run PPA simulations on a study (read-only; does NOT persist)
suntropy ppa calculate --study <studyId> [--template <ppaTemplateId>] [--raw] [--save-file <file>]
suntropy ppa calculate --data <json|->            # full SolarStudy via flag/stdin
```

- `--study <id>` downloads the study (`/solar-study/findById/:id`); `--data <json>|-` passes a full SolarStudy.
- `--template <ppaTemplateId>` runs against that single template; without it the backend uses the client templates flagged `useInSolarForm`.
- Response is the study with `economicResults.ppaAnalysis` populated — `simulationResults[].profitabilityResults` holds `irr` and `paybackYears`. PowerCurves are summarized unless `--raw`.
- Backed by `POST /solar-study/calculate-ppa-on-study` (solar service).

### Study PDF (`suntropy studies pdf`) — since 0.27.1, `--template` optional since 0.28.0

The PDF of a **saved** solar study rendered with a template of the account, as the app exports it. Server-side job (15–75 s); the command waits and downloads. Works with a user session and with an API v2 key.

```bash
suntropy templates list --fields _id,templateName
suntropy studies pdf <studyId> [--template <templateId>] [--quality 1|1.5|2|3] [--output file.pdf] [--timeout 300] [--no-wait]
suntropy studies pdf-job <jobId> [--output file.pdf]   # pick up a job left running
suntropy studies pdf-jobs                              # API v2 key
```

- Output: `jobId`, `state` (`ready`, `failed`, or still `queued|running|saving` if the wait ran out), `documentId`, `file`, `bytes`, `seconds`.
- Without `--template` the server uses the one the app would open the study with: the user's default, the account conditions, the account default, or the first one (an API v2 key has no user default). The output adds `templateId`, `templateName` and `templateSelection` (`user`, `conditional`, `account`, `first`). Do not look for a default template in the SolarForm config: that one is for the public form.
- 5 unfinished jobs per account at most (`PDF_JOBS_LIMIT`). Jobs expire after 30 minutes.
- Full headless flow (build the study, save it, then the PDF): see [the solar study workflow](solar-study.md#pdf-del-estudio-headless-sin-abrir-la-app).

### Shareables (`suntropy shareables`) — since 0.5.0

Create shareable links for studies (sharing service, exposed under `/templates`). The backend fills `uid`, `url`, `clientUID` and `idShareable` from the token.

```bash
suntropy shareables create --element-id <studyId> \
  [--element-type solarStudy|colectiveSolarStudy|veChargerStudy|heatpumpStudy|billing] \
  [--shareable-type TEMPLATE|CONTRACT] [--privacy PUBLIC|PRIVATE] \
  [--template-id <id>] [--name <n>] [--password <pwd>] \
  [--expiration-date <date>] [--activation-date <date>] \
  [--email-list "a@x.com;b@y.com"] [--reply-to <e>] \
  [--custom-layout] [--read-only] [--link-params "k=v&k2=v2"] [--data '<json>'|-]
```

- Defaults: `--element-type solarStudy`, `--shareable-type TEMPLATE`, `--privacy PUBLIC`. `--password` forces `PRIVATE`.
- `--link-params` appends query params to the generated link; `--data` merges extra `ShareableDto` fields last.
- Response includes the public `url` and `uid`. Backed by `POST /shareable` (sharing service).

### Geocode (`suntropy geocode`) — since 0.6.0

Resolve an address into coordinates and vice versa. Proxies the Google Geocoding API server-side through the solar public API — no API key on the client, and every call is logged as a `PublicApiCall`.

```bash
# Address -> coordinates (best match by default; --all returns every candidate)
suntropy geocode resolve --address "Calle Mayor 1, Madrid" [--country es] [--all]

# Coordinates -> address (reverse geocoding)
suntropy geocode reverse --lat 40.4168 --lng -3.7038 [--all]
```

- `resolve` returns the best match `{ formattedAddress, lat, lng, locationType, placeId, types, addressComponents }`. With `--all` it returns the full candidate array; with no match it returns `{ found: false }`.
- `--country <iso>` biases results to a country (e.g. `es`, `pt`, `it`); quote addresses that contain spaces/commas.
- Typical use: geocode the client address to obtain `lat`/`lng`, then set the study `mapCenter` before building surfaces — see [[solar-study]].
- Backed by `GET /api/geocode` and `GET /api/reverse-geocode` (solar service). Requires the Geocoding API enabled in GCP on the server key.

### Notifications (`suntropy notifications`) — since 0.11.6

Send an in-app (and email) notification to a user. Use it to proactively tell a user that a task is finished: a **direct execution** (Alexandria task modal) or an **email**-triggered run leaves no study comment, so — unlike a comment-tag mention — no notification is generated automatically and the user won't know the work is done unless they go looking.

```bash
# Notify a user as Alexandria that a task is done (signs it as Alexandria)
suntropy notifications send --to-user <userUID> --as-alexandria \
  --message "He terminado el estudio de la Nave Industrial. Revisa los resultados."

# Link it to the study so the notification is click-through, and ping as a mention
suntropy notifications send --to-user <userUID> --as-alexandria --mention \
  --title "Estudio listo" --message "Resultados calculados." --study <solarStudyId>
```

- `--to-user <userUID>` (required): recipient. `--message <text>` (required, Markdown): body.
- `--as-alexandria`: signs the notification as Alexandria (name + avatar in the app) instead of the acting user — **always pass it when notifying on Alexandria's behalf**, otherwise it looks like the user notified themselves.
- `--mention`: send as `new_mention` (a ping, gated by the user's mention setting) instead of `new_comment` (an update).
- `--study <solarStudyId>`: makes the notification click through to that study (must be the 24-hex `solarStudyId`, not a UUID — see [[solar-study]]).
- `--severity info|warning|urgent` (default `info`); `--title <text>`; `--link <url>` (email CTA); `--from-user <userUID>` (overrides the sender).
- Backed by `POST /notifications` (notifications service). The recipient's client must have notifications enabled and the type not disabled in its config.

### Automations and integrations (`suntropy automations`, `suntropy integrations`) — since 0.27.0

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

# Scripts and execution history (since 0.29.0)
suntropy automations webhooks set-script <id> --file script.js      # --clear removes it
suntropy automations webhooks executions <id> [--status error]      # why a run failed: error, console, steps
suntropy automations webhooks execution <id> <executionId>

# Inbound rules, the same for every platform (since 0.30.0)
suntropy integrations rules capabilities --provider odoo|hubspot   # what each platform can listen to
suntropy integrations rules list [--provider odoo] | get <id> | delete <id>
suntropy integrations rules create --file rule.json [--script-file script.js]
suntropy integrations rules update <id> --body '{"enabled":true}'
suntropy integrations rules run <id> --object-id <recordId> | executions <id>
# (`integrations hubspot rules …` and the `flows` switches still work: they are the same rules)

# Studies that came from another system
suntropy studies list --integration-provider hubspot --reference-id <contactId>
```

- Webhook fields: `label`, `description`, `eventType`, `httpVerb`, `url`, `bodyFormat: "json"`, `bodyJson` (a JSON **string**), `enabled`, `webhookConfig`.
- **Never put tokens or API keys in the headers.** To call HubSpot or Odoo set `"webhookConfig": { "useIntegrationConnection": "hubspot" | "odoo" }`: Suntropy adds the account's stored credentials. Connecting an account is done in the Suntropy app.
- `hubspot flows`, switching `odoo flows` (creates/removes the rule in Odoo; each study created is billed API usage), `odoo rules set|delete` and writes through `request` need an account admin. `hubspot request` only allows `/crm/…` and `/files/…` paths and prints `{ status, result }`; `odoo request` prints `{ result }`. In the `read` command profile only reads go through (GET, `POST …/search`, Odoo `search_read`, `read`, `search_count`…).

- **Scripts** (0.29.0): a webhook or HubSpot rule can carry JavaScript (`module.exports = async (input) => …`) run in a no-network sandbox. It never calls APIs itself: it returns `{ skip }`, `{ body }` or `{ steps: [...] }` (`hubspot`, `odoo`, `study.create`, `hubspot.file`, `link` — and since 0.30.0 `request`, `inventory`, `file`; up to 20, later steps can use `{{steps.<id>.<path>}}`) and Suntropy runs them with the stored connections. Webhook input: `{ eventType, data, hasPdf, webhook, body }` (`body` = `bodyJson` already filled). Check `executions` after any change.

- **Inbound rules** (0.30.0): one shape for every platform. `provider` (`hubspot`, `odoo`), `objectType` (HubSpot `contacts`/`deals`; Odoo any model: `product.product`, `crm.lead`, `res.partner`…), `trigger` (`created`, `updated`, `createdOrUpdated`), `watchFields` (required for updated), optional `value` (fires only when the single watched field changes to it), `filter` (Odoo domain, e.g. `[["categ_id.name","ilike","Paneles"]]`), `readFields`, `related` (HubSpot associations) and `script` — or `preset: "study-from-record"` (a new contact or lead opens a solar study; that is what the `flows` switches turn on). In Odoo, Suntropy creates the automation rule inside the account's Odoo; what rules and webhooks write there does not fire rules again (your own `odoo request` writes do). Odoo only notifies stored fields: watch a product's cost (`standard_price`) on `product.product`, its name on `product.template`. Rule input: `{ trigger: { provider, objectType, objectId, kind, field, value }, record, links, rule }`; `links` are the Suntropy records already linked to that record, so update instead of creating twice. Steps: `request` (+ `provider`), `study.create`, `inventory` (`action` `create` | `update` with `itemId` | `upsert` with `match` on 1-3 exact fields; `kind` `panels`, `inverters`, `batteries`, `kits`, `chargers`, `charger-kits`, `custom-assets`; output `{ id, action }`. Creating a panel, inverter or battery without its required data — panel: manufacturer, `peakPower`, `width` and `heigth` in mm; inverter: manufacturer, `efficiency`, `nominalPower`; battery: manufacturer, `capacity` — creates nothing and says what is missing; `catalog: { model, brand? }` fills the gaps from the datasheet of that exact model in Suntropy's catalogue, and `data.manufacturer` takes a name), `file` (the event PDF to HubSpot, or attached to an Odoo `model`/`recordId`) and `link`. Example, Odoo product → inventory panel:

```js
module.exports = async ({ record, links }) => {
  const ref = (record.default_code || '').trim();
  if (!ref) return { skip: 'No internal reference' };
  const data = { name: record.name, costPerUnit: Number(record.standard_price) || 0, referenceId: ref };
  const linked = links.find((l) => l.entityType === 'solar-panel');
  if (linked) return { steps: [{ type: 'inventory', action: 'update', kind: 'panels', itemId: linked.entityId, data }] };
  return { steps: [
    { id: 'panel', type: 'inventory', action: 'upsert', kind: 'panels', match: { referenceId: ref }, catalog: { model: ref }, data },
    { type: 'link', provider: 'odoo', entityType: 'solar-panel', entityId: '{{steps.panel.id}}',
      externalModel: 'product.product', externalId: String(record.id), externalLabel: record.name },
  ] };
};
```

### Satvolt (`suntropy satvolt`)

Lead-generation campaigns of Satvolt: B2B leads discovered on Google Maps inside an area and enriched by a configurable pipeline (rooftop, consumption estimate, qualification, AI agents). With a session token or legacy key it calls `<server>/satvolt/api/v1` (`localhost:8099` locally); with a `sun_` key, the API v2 gateway (`https://api.suntropy.ai/api/v2/leadgen`). Every pipeline step spends credits per lead (talk in credits, never in euros: the credit price depends on the client): show the estimate and ask before `start`, `extend`, `steps run` or `leads run-step` (with [[satvolt-named-leads]], one confirmation of the whole plan covers its `run-step` calls).

```bash
suntropy satvolt templates create --name "Industria" --from-campaign 62
suntropy satvolt campaigns estimate --circle 37.35,-6.27 --radius 5000 --business-groups businesses   # how many businesses, before spending
suntropy satvolt campaigns estimate --circle 40.515,-3.893 --radius 800 --parcel-uses residential   # cadastral parcels as leads (pools, built vs declared, plots); 20-60 s
suntropy satvolt campaigns create --name "Sonda" --template "Industria" --circle 37.35,-6.27 --radius 5000 --max-leads 50
suntropy satvolt campaigns start <id> && suntropy satvolt campaigns funnel <id> --format human
suntropy satvolt campaigns create-from-excel empresas.xlsx --name "CRM" --name-column Empresa --geocode-columns "Dirección,Municipio" --template "Industria"   # own list instead of Maps
suntropy satvolt leads list <id> --step QUALIFY --step-status failure
suntropy satvolt leads run-step <id> <leadId> ESTIMATE_CONSUMPTION
suntropy satvolt campaigns extend <id> --max-leads 500        # more leads without relaunching
suntropy satvolt campaigns usage <id> --format human            # credits consumed
suntropy satvolt credits balance                                # credits available
suntropy satvolt credits checkout <packId>                      # Stripe Checkout URL for the USER to pay; agents never pay
suntropy satvolt export-tables export <tableId> --file-format xlsx --out leads.xlsx
```

See [[satvolt-cli]] for every command, [[satvolt-api]] for the HTTP API and [[satvolt-campaign]] / [[satvolt-probe-to-full-campaign]] / [[satvolt-catastro]] / [[satvolt-lead-troubleshooting]] for workflows.

### Suntropy Connect (`suntropy connect`, `suntropy mcp`) — since 0.19.0

Inverter monitoring through the Suntropy Connect gateway. Own session (not `auth`). See [[connect-monitoring]].

```bash
suntropy connect login --email <email>        # → code by email (signup if new)
suntropy connect login --code <6 digits>      # or: connect login (link) + connect login --continue
suntropy connect status | logout
suntropy connect summary                      # start here
suntropy connect connections | plants [--query] | plant-status <ids…>
suntropy connect energy <plantId> --metric pv_yield --granularity day [--from --to]
suntropy connect power-curve <plantId> --date <YYYY-MM-DD>
suntropy connect forecast <plantId> [--mode backtest|forecast] [--horizon <n>] [--days]   # since 0.20.0: production, consumption, self-consumption, surplus (TimesFM)
suntropy connect analysis <plantId> [--refresh] [--estimate-cause] [--no-curve]   # since 0.21.0: analysis with predictions — production health 0-100, findings, consumption (balance, yearly change, weekly split, daily-curve shape, ESTIMATED cause)
suntropy connect pins [add|remove|set <ids…>]            # plants pinned at the top of Monitoring (10 max)
suntropy connect devices <plantId> | device-realtime <ids…> | device-history <id> --from --to
suntropy connect alarms [--min-severity major] [--unread-only] [--plant <id>]
suntropy connect alarms watch get | set --enabled true|false [--provider all]
suntropy connect add <brand> [--label] [--wait]   # one-time link; --field k=v… for direct
suntropy connect link-status <id> [--wait] | catalog [brand]
suntropy connect tools | call <tool> --args '<json>'
suntropy mcp add --client claude-code|codex|cursor|claude-ai|chatgpt [--print] [--brand <brand>]
```

### Configuration (`suntropy config`) — since 0.4.0

Tenant configuration (theme, SolarForm, SolarForm Advanced). See [[config-tenant]] for the full guide and field-by-field effect documentation.

```bash
# Branding & theme (security service; POST requires admin role)
suntropy config theme get --client-uid <uid>
suntropy config theme set --primary "#0066ff" --logo-url <url> [--set k=v] [--from-file theme.json]
suntropy config theme edit --client-uid <uid>

# SolarForm basic (solar service)
suntropy config solarform get [--with-parameters]
suntropy config solarform create --url <slug> [flags | --set | --from-file]
suntropy config solarform update <id> [flags | --set | --from-file]
suntropy config solarform edit

# SolarForm Advanced — whole payload
suntropy config solarform advanced get
suntropy config solarform advanced update [--set k=v] [--from-file advanced.json]
suntropy config solarform advanced delete
suntropy config solarform advanced init-default --client-uid <uid> [--email <e>] [--url <u>]

# SolarForm Advanced — per-section (each: get | set | edit)
suntropy config solarform advanced general      ...   # branding, language, tracking, base aesthetics
suntropy config solarform advanced cover        ...   # hero / first screen
suntropy config solarform advanced surfaces     ...   # map polygon step
suntropy config solarform advanced consumer     ...   # residential/commercial/community
suntropy config solarform advanced inclination  ...   # flat / inclined / very inclined roof
suntropy config solarform advanced orientation  ...   # azimuth
suntropy config solarform advanced panels       ...   # default panel + kit categories
suntropy config solarform advanced consumption  ...   # kWh vs spending input mode
suntropy config solarform advanced results      ...   # results screen + contact form + engine hooks
suntropy config solarform advanced custom-fields ...  # extra lead fields (plugin-gated)
```

**Merge semantics:** each section's `set` and `edit` GET the current Advanced config, merge the section's subset, then PUT the whole document. You never need to send the full DTO to change a single field. Run `suntropy config solarform advanced <section> set --help` to see every field with a one-line description of what it actually changes in the widget.

## Common Tariff IDs (Spain)

| ID | Name | Periods | Use |
|----|------|---------|-----|
| 13 | 2.0TD | 3 | Residential |
| 14 | 3.0TD | 6 | Commercial/Industrial |
| 15 | 6.1TD | 6 | Large consumers |

Zone IDs: 1=Peninsula, 2=Canarias, 3=Baleares

## Configuration

Config: `~/.suntropy/config.json`. Supports multiple profiles.

Production: `https://api.enerlence.com` (path routing: /solar, /security, /profiles, /periods, /templates)
Local: `http://localhost` (port routing: solar=8086, security=8080, profiles=8085, periods=8084, templates=8090)
