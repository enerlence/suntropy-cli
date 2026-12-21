Referencia de `suntropy satvolt`, los comandos de la CLI de Suntropy para las campañas de captación de leads de Satvolt. Úsala para saber qué comando hace qué, con qué opciones y qué devuelve. Para procesos completos, usa las skills de workflow: `satvolt-campaign`, `satvolt-probe-to-full-campaign` y `satvolt-lead-troubleshooting`.

## Conexión

`suntropy satvolt` llama a la API pública de Satvolt. Adónde va depende de la credencial:

| Credencial | URL a la que llama |
|---|---|
| Clave de la API v2 (`sun_…`, de `auth login --web` o creada en Configuración) | `https://api.suntropy.ai/api/v2/leadgen` (dev: `https://api-dev.enerlence.com/api/v2/leadgen`; `SUNTROPY_GATEWAY_URL` la cambia) |
| Sesión (`auth login`) o API key antigua (JWT) | `https://api.enerlence.com/satvolt/api/v1` |
| Local | `http://localhost:8099/api/v1` (el puerto del servidor se ignora; `SUNTROPY_SATVOLT_URL` la cambia) |

```bash
suntropy auth login --web --format json      # el usuario aprueba en el navegador; la CLI guarda una clave sun_
suntropy auth set-key --key <clave>          # o SUNTROPY_API_KEY=<clave>, o --token <clave>
suntropy satvolt campaigns list
```

- **Login por navegador** (CLI 0.22.0+): la primera línea de `--format json` es `{ verification_uri, verification_uri_complete, user_code, expires_in }`. Pásale al usuario la URL y el código en ese momento: la CLI espera (10 min como mucho) a que lo apruebe. Sólo puede aprobar un administrador de su equipo. La última línea es `{ status: "approved", label, clientUID, scopes }`, o `denied`, `expired` o `error`, con código de salida ≠ 0. Nunca pidas ni escribas la contraseña del usuario.
- **Clave `sun_`:** no caduca en el día y el usuario la revoca desde Configuración. Por defecto `--web` pide 17 permisos (todos salvo analítica, LiDAR y monitorización), entre ellos `leadgen:read`, `leadgen:write` y `credits:read`; `--scopes a,b` los acota. `auth status` dice su nombre y sus permisos. Desde la CLI 0.22.0 funciona con todos los comandos, no sólo con `satvolt`.
- **Sesión o clave antigua:** el token es un JWT con `clientUID`. Con `401 TOKEN_EXPIRED` hay que renovarlo.

Todo queda acotado a la empresa de la credencial.

La entrega por sectores (`--execution-mode`, `--sectors-in-flight`, `campaigns full-sweep`) y los objetivos (`--limit`, `campaigns limits`, `catalog campaign-limits`) necesitan la CLI 0.16.0 o posterior.

## Opciones globales y formato

| Opción | Uso |
|---|---|
| `--format json\|human\|csv` | `json` por defecto (lo mejor para agentes); `human` imprime tablas y resúmenes |
| `--fields a,b` | Selecciona campos del resultado |
| `--save <fichero>` | Guarda la salida (útil con `config get`, `templates get`, `export-tables get`) |
| `--server`, `--profile`, `--token` | Destino y credenciales |

- **Argumentos JSON** (`--steps`, `--config`, `--data`, `--columns`, `--polygon`): aceptan JSON en línea, `@fichero.json` o `-` para leer de stdin.
- **Errores:** salen por stderr como `{"error":true,"message","status","code","details"}` y el comando termina con código ≠ 0. Decide qué hacer según el `code`, no según el texto.
- **Permisos:** la CLI puede estar limitada a un nivel (`SUNTROPY_COMMAND_PROFILE`). En `read` no aparecen los comandos que cambian datos. `write` añade `create`, `update`, `patch`, `set`, `add`, `remove`, `start`, `pause`, `unpause`, `cancel`, `resume`, `run`, `run-step`, `extend`, `full-sweep`, `limits` (con pares) y `duplicate`. `delete` añade `delete` y `reset`.

## Conceptos que hay que tener claros

- **Pasos del pipeline:**
  - Solo se definen los pasos LEAD. SECTORIZE, FIND_LEADS y COMPLETE los pone el backend; en `config get` salen con `structural: true`.
  - Cada paso tiene un `uid`, que es su identidad: los parches, `steps set`, `leads run-step` y las claves de fullData (`qualification_<uid>`, `aiAgent_<uid>`) lo usan.
  - Donde se pide un paso (`--step`, `leads run-step`) vale el uid, la acción si aparece una sola vez, el nombre del paso (`"Buscador de CIF"`, sin distinguir mayúsculas ni tildes) o la clave de fullData donde deja sus datos (`cif`, `qualification_<uid>`). Si hay varias coincidencias, el error es `AMBIGUOUS_STEP` y lista los uids.
  - `catalog actions` da de cada acción los créditos por lead, las dependencias, si admite repetirse (`multiple`) y el JSON Schema de su `config`.
  - Los valores `default` se rellenan solos. Las dependencias que falten se añaden y se avisa en `warnings`.
- **Créditos:** la unidad de gasto es el crédito. No conviertas créditos a euros: el precio del crédito depende de cada cliente y Alexandria no lo conoce.
  - Cada acción cobra un precio fijo por lead (`creditCost` en `catalog actions` o `steps list`).
  - AI_AGENT cobra según el agente: cada uno trae su `creditCost` en `catalog ai-agents`, y `steps list` muestra el del agente configurado. El `creditCost` de AI_AGENT en `catalog actions` es el de un agente sin precio propio.
  - Las ejecuciones fallidas o saltadas (`skipped`) no cobran.
  - Un agente que termina sin el dato que se paga (sin URL de LinkedIn, sin CIF, sin decisor) queda como `unsatisfied` («completado sin resultado») y cobra su tarifa reducida (`unsatisfiedCreditCost` en `catalog ai-agents`; hoy 30→5, 20→5 y 40→10). El lead sigue el pipeline, y el paso cuenta como resuelto. Qué dato decide el éxito lo fija el servidor por agente, no el `successIf` del paso.
  - `estimatedCreditsPerLead` al crear es el máximo, como si todos los leads pasaran todos los pasos; los filtros (QUALIFY) lo reducen. El consumo real por lead lo da `campaigns usage` (`avgCreditsPerLead`); para estimar una campaña nueva, usa el de una campaña anterior con la misma configuración.
  - **Techo por campaña:** toda campaña nueva se limita a 100.000 créditos y se pausa sola al llegar (`pauseReason: credit_limit`). Se consulta en `campaigns get` (`credits`) y se cambia con `campaigns credit-limit`. Cuenta lo cobrado más lo reservado por pasos asíncronos en vuelo.
- **Objetivos:** además del techo, una campaña puede tener objetivos en `limits` (`completedLeads`, `annualKwh`, `roofAreaM2`; la lista la da `catalog campaign-limits` y puede crecer). Solo cuentan los leads `completed`. Al alcanzar uno, en modo `sectors` deja de admitir sectores y se cierra sola; en `full` se pausa (`pauseReason: limit_reached`). Se fijan con `--limit key=valor` al crear o con `campaigns limits`.
- **Entrega por sectores (`executionMode`):** las campañas nuevas de Maps van en `sectors`: un sector, sus leads terminados, y el siguiente, del centro hacia fuera, con `sectorsInFlight` a la vez (2 de serie, 1–20), y los leads de cada sector en tandas de `leadBatchSize` (25 de serie, 1–500). `full` es el barrido completo de antes: todos los sectores y todos los leads a la vez; lo conservan las campañas anteriores y lo usan siempre las de Excel y las copiadas de otra campaña. Se pasa de `sectors` a `full` con `campaigns full-sweep`; al revés no.
- **Pasos asíncronos:** si no llega su webhook, caducan a las 2 h (AI_AGENT, QUALIFY) o a las 24 h (el resto; en modo `sectors`, también 2 h), o a los `asyncTimeoutMinutes` de su `config`. El lead pasa a `failed` sin cobrar el paso.
- **Estados:** consulta `catalog states`.
  - Campaña: `queued` → `inProgress` → `completed`, `failed`, `paused` o `canceled`. `paused` se reanuda con `unpause` (sigue por donde iba); `canceled` es definitivo pero conserva los leads. La pausa puede ser manual, del techo de créditos o de un objetivo alcanzado (`pauseReason`: `manual`, `credit_limit`, `limit_reached`).
  - Lead: `pending` → estados intermedios (`rooftopFound`, `qualified`, `consumptionEstimated`…) → `completed`, `unQualified` o `failed`.
- **Área:** círculo de 100 m a 50 km, rectángulo o polígono. El polígono se busca en su rectángulo envolvente y devuelve un aviso.

## Catálogo

| Comando | Devuelve |
|---|---|
| `catalog actions` | Acciones LEAD: `creditCost`, `isAsync`, `multiple`, `dependencies`, `resultsPropertyKeys`, `configSchema` |
| `catalog ai-agents` | Agentes válidos para `AI_AGENT.config.agentId`, con sus créditos por ejecución (`creditCost`) y los de una ejecución sin resultado (`unsatisfiedCreditCost`, `null` si no tiene) |
| `catalog business-groups` | Grupos de negocio para `--business-groups` (`businesses` = solo negocios) |
| `catalog states` | Estados de campaña y de lead |
| `catalog campaign-limits` | Métricas que admiten objetivo: `key`, `unit`, `description`, `integer` |

## Plantillas (`templates`)

Una plantilla guarda todo lo que define una campaña salvo el nombre y el área: los pasos con sus uids, los grupos de negocio, la descripción de la configuración, la consulta de texto, el límite de leads, el modo de ejecución (`executionMode`, `sectorsInFlight`), los objetivos (`limits`) y el origen de los leads (`leadSource`, con sus filtros `parcels`). La campaña creada desde ella los hereda; lo que pases en `campaigns create` manda. No guarda el techo de créditos. Se referencian por id o por nombre exacto.

| Comando | Qué hace |
|---|---|
| `templates list [--search t]` | Lista las plantillas |
| `templates get <id\|nombre>` | Detalle con pasos y config |
| `templates create --name N --from-campaign <id> [--description t]` | Guarda como plantilla la configuración de una campaña de Maps (si es por parcelas, con su modo y sus filtros) |
| `templates create --name N --steps @steps.json [--business-groups ids] [--max-leads n] [--search-query t] [--configuration-description t] [--execution-mode sectors\|full] [--sectors-in-flight n] [--lead-batch-size n] [--limit clave=valor ...] [--lead-source s] [--parcels j] [--parcel-* …]` | Crea una plantilla desde JSON |
| `templates update <id\|nombre> --data @t.json` | PUT: la sustituye entera (los pasos son obligatorios) |
| `templates patch <id\|nombre> [--name] [--description] [--steps @parches] [--business-groups ids] [--max-leads n \| --no-max-leads] [--search-query t] [--execution-mode m] [--sectors-in-flight n] [--lead-batch-size n] [--limit clave=valor ... \| --no-limits] [--lead-source s] [--parcels j \| --no-parcels] [--parcel-* …]` | Cambios sueltos; los pasos se modifican con parches por uid. `--limit` sustituye todos los objetivos de la plantilla |
| `templates delete <id\|nombre> --yes` | Borra la plantilla (las campañas creadas desde ella no cambian) |

`TEMPLATE_NAME_TAKEN` (409) significa que ya existe una plantilla con ese nombre.

**Etiquetas.** `templates create/patch --tags sonda,greenvolt` pone etiquetas libres a la plantilla (se guardan en minúsculas, hasta 10 de 30 caracteres; si no, `TAGS_INVALID`). `patch --tags ""` las quita y `update` sin `tags` las conserva. Cada campaña creada desde la plantilla hereda sus etiquetas y guarda el id de la plantilla en `sourceTemplateId`. Si la campaña se crea con `--from-campaign`, hereda las de la campaña de origen. Con `--tags` en `campaigns create`, `create-from-excel` o `create-from-leads` se añaden más.

## Campañas (`campaigns`)

| Comando | Qué hace |
|---|---|
| `campaigns list [--state a,b] [--search t] [--source maps\|excel\|campaign] [--tag a,b] [--limit/--offset]` | Lista, las más recientes primero. `--tag` deja las que tienen alguna de esas etiquetas |
| `campaigns tags` | Etiquetas en uso y cuántas campañas tiene cada una |
| `campaigns tag <id> <etiqueta…> \| --clear` | Sustituye las etiquetas de la campaña (p. ej. `campaigns tag 47 completo`) |
| `campaigns get <id>` | Detalle: área, leads por estado, `sectorSearch`, `executionMode`, `sectorProgress`, créditos frente al techo (`credits`, `creditLimit`, `pauseReason`), objetivos (`limits`) y configuración. Con `--format human`: "Sector delivery: N of M sectors done · X in progress · Y waiting (K at a time)" y una línea por objetivo ("Goal completedLeads: 120 of 200 leads (60%)") |
| `campaigns create --name N <área> [base] [opciones]` | Crea una campaña de Maps en cola (`--start` la arranca); con `--lead-source cadastral_parcels` o cualquier `--parcel-*`, un lead por parcela catastral. `--credit-limit <n>` / `--no-credit-limit` cambian su techo de gasto (por defecto 100.000 créditos); `--limit key=valor` (repetible) fija objetivos; `--execution-mode sectors\|full` y `--sectors-in-flight N` el modo de entrega |
| `campaigns estimate <área> [--template t \| --from-campaign id] [--business-groups ids] [--search-query t] [--sample n] [--offset n]` | Cuántos negocios encontraría la campaña (mínimo), tipos dominantes y muestra, sin crear nada ni gastar créditos. Para iterar los filtros antes de `create`. Con los flags de parcelas, cuántas parcelas serían leads (`parcels.estimated`), rechazos de la muestra, `estimatedSweepCredits` y una muestra de parcelas; tarda 20–60 s |
| `campaigns excel-preview <file> [--sample n]` | Cabeceras y primeras filas de un Excel (primera hoja, cabeceras en la fila 1), para decidir el mapeo |
| `campaigns excel-geocode-test <file> --columns h1,h2 [--sample n] [--region t]` | Geocodifica las primeras filas con esas columnas: comprueba que las direcciones resuelven antes de crear (una petición a Google por fila) |
| `campaigns create-from-leads --name N (--company "Nombre \| dirección"… \| --leads @json) [--region t] [base \| --steps] [--no-geocode] [--credit-limit n] [--start]` | Crea una campaña con 1–25 empresas concretas (sin búsqueda en Maps). Sin `--start` queda en `leads_found`, lista para `leads run-step`. Sin coordenadas añade `GEOCODE_ADDRESS`. Ver `satvolt-named-leads` |
| `campaigns create-from-excel <file> --name N --name-column h (--coordinates-column h \| --geocode-columns h1,h2) [--address-columns] [--phone-column] [--url-column] [--email-column] [--type-column] [--country t] [--mapping @json] [base] [--max-leads n] [--region t] [--start]` | Crea una campaña con las filas del Excel como leads (sin búsqueda en Maps); no se puede ampliar después |
| `campaigns start <id>` | Arranca una campaña `queued` (gasta créditos) |
| `campaigns logs <id> [--level error] [--since ts] [--follow]` | Logs de procesamiento (30 días, 5.000 entradas); `--follow` termina solo |
| `campaigns funnel <id>` | Por paso (`steps[]` con `uid`, `action`, `name`, `reached`, `success`, `unsatisfied`, `failure`, `skipped`, `processing`, `pending`), más `leadStates` |
| `campaigns pause <id>` | Pausa una campaña en marcha: retira lo pendiente, lo que está en vuelo termina sin encolar más y deja de gastar |
| `campaigns unpause <id>` | Reanuda una campaña `paused` por donde iba, sin repetir ni volver a cobrar pasos ya ejecutados |
| `campaigns credit-limit <id> <créditos> \| --off --yes` | Fija o quita el techo de gasto de la campaña. Subirlo no reanuda: después, `unpause` |
| `campaigns limits <id> [key=valor\|key=off ...]` | Sin pares, muestra los objetivos con lo que llevan; con pares, los fija (`completedLeads=300`) o los quita (`annualKwh=off`). Subir o quitar un objetivo no reanuda: después, `unpause` |
| `campaigns full-sweep <id> --yes` | Pasa una campaña en `sectors` a barrido completo (irreversible): busca ya todos los sectores que esperaban y pone sus leads en vuelo. Sin `--yes` explica qué hará y sale |
| `campaigns cancel <id> --yes` | Cancela sin vuelta atrás una campaña en marcha, pausada o en cola; conserva leads y datos (exportables) |
| `campaigns usage <id> [--by-lead]` | Créditos cobrados por la campaña, re-ejecuciones incluidas (igual que `credits.spent`); por paso, `reruns` y `unsatisfied`. No cuenta la búsqueda en Maps |
| `usage [--month YYYY-MM]` | Créditos gastados por toda la cuenta en un mes (por defecto el actual): total, mes anterior, por campaña y por paso. Incluye la búsqueda en Maps, así que no tiene por qué cuadrar con `campaigns usage`. Es `satvolt usage`, no `campaigns usage` |
| `campaigns extend <id> --max-leads N \| --no-limit` | Más leads sin relanzar: solo busca en los sectores pendientes |
| `campaigns resume <id> --action A [--config json]` | Añade un paso al final y lo ejecuta sobre los leads existentes |
| `campaigns reset <id> --yes [--start]` | Borra leads y resultados y vuelve a `queued` (se vuelve a pagar todo) |
| `campaigns delete <id> --yes` | Borra la campaña con todo lo que generó |

**Opciones de `create`:**

| Grupo | Opciones |
|---|---|
| Área (una) | `--circle lat,lng --radius m`, `--bounds nwLat,nwLng,seLat,seLng` o `--polygon json\|@geojson` |
| Base (opcional, una) | `--template <id\|nombre>` o `--from-campaign <id>`: aporta pasos, grupos, descripción, consulta y límite, y los flags explícitos tienen prioridad |
| Pipeline | `--steps @steps.json`, `--business-groups ids`, `--description t` |
| Búsqueda | `--search-query t` (búsqueda por texto en vez de por cercanía), `--max-leads n` |
| Parcelas catastrales | `--lead-source google_places\|cadastral_parcels`, `--parcels '<json>'\|@fichero`, `--parcel-classes urban,rustic`, `--parcel-uses residential,…`, `--parcel-min-area`/`--parcel-max-area <m²>`, `--parcel-building any\|with\|without`, `--parcel-min-built-area`/`--parcel-max-built-area <m²>`, `--parcel-pools any\|with\|without`, `--parcel-tile <m>`, `--no-parcel-declared`. Cualquier `--parcel-*` implica `cadastral_parcels`; no admite `--search-query` ni usa `--business-groups`. Ver «Campaña por parcelas catastrales» en `satvolt-campaign` |
| Límites | `--credit-limit n` / `--no-credit-limit`, `--limit completedLeads=200 --limit annualKwh=50000000` (repetible) |
| Entrega | `--execution-mode sectors\|full` (por defecto `sectors`), `--sectors-in-flight N` (1–20, 2 por defecto), `--lead-batch-size N` (1–500, 25 por defecto) |
| Otros | `--address t`, `--region t`, `--start`, `--data @body.json` |

La respuesta trae `campaign.idCampaign`, `configuration`, `estimatedCreditsPerLead`, `basedOn` y `warnings`.

**`extend`:**
- La campaña tiene que ser de Maps, estar ya ejecutada y no estar en marcha.
- El nuevo límite tiene que ser mayor que los leads actuales.
- Los sectores agotados no se vuelven a buscar; solo los leads nuevos pasan por el pipeline.
- En `campaigns get`, `sectorSearch.incomplete + unknown > 0` indica que todavía se pueden encontrar más leads.
- No se puede ampliar mientras queden sectores en cola o esperando turno (`CAMPAIGN_RUNNING`). En modo `sectors`, los sectores que se vuelven a buscar esperan su turno.
- Errores: `CAMPAIGN_RUNNING`, `CAMPAIGN_NOT_STARTED`, `UNSUPPORTED_SOURCE`, `VALIDATION_ERROR`, `CREDIT_LIMIT_REACHED`, `LIMIT_REACHED`.

**`full-sweep`:**
- Solo sobre una campaña en `sectors`, en curso o pausada. Pausada, los sectores quedan en cola y los despacha `unpause`.
- Responde `{ campaignId, executionMode: 'full', sectorsReleased, dispatched }`.
- Paga ya la búsqueda de todos los sectores que esperaban (`sectorProgress.waiting`) y pone sus leads en vuelo a la vez: dilo y pide confirmación antes.
- Errores: `INVALID_EXECUTION_MODE`, `INVALID_CAMPAIGN_STATE`, `CREDIT_LIMIT_REACHED`, `LIMIT_REACHED`.

## Configuración del pipeline (`config`, `steps`)

| Comando | Qué hace |
|---|---|
| `config get <id> [--save f]` | `{campaignId, source, businessGroups, postalCodePrefixes, leadSource, parcels, description, steps[]}` |
| `config update <id> --data @cfg.json` | PUT: lista completa de pasos editables (se puede reenviar lo que devuelve `config get`) |
| `config patch <id> --data @patch.json` | PATCH por uid: `{uid, config}` fusiona (`null` devuelve la clave a su default), `{uid, remove:true}` borra, `{action, config}` añade, `before`/`after` mueven, `disable` desactiva |
| `config patch <id> [--lead-source s] [--parcels j \| --no-parcels] [--parcel-* …]` | Cambia el origen de los leads y los filtros de parcelas (también se combinan con `--data`). Solo con la campaña en cola: si ya empezó, `409 CAMPAIGN_STARTED` |
| `steps list <id>` | Pasos con créditos, `executedLeads`, `runnable` y `reason` |
| `steps add <id> --action A [--config j] [--before uid \| --after uid] [--disabled]` | Añade un paso (antes de COMPLETE por defecto) |
| `steps set <id> <uid> [--config j] [--replace-config] [--enable\|--disable] [--before\|--after uid]` | Edita o mueve un paso |
| `steps remove <id> <uid>` | Quita un paso |
| `steps run <id> <uid>` | Ejecuta sobre los leads existentes un paso que ningún lead ha ejecutado y continúa el pipeline |

Si la campaña está en marcha, cambiar el orden o quitar pasos devuelve un aviso: los leads que están a mitad podrían quedarse sin paso siguiente.

## Leads (`leads`)

| Comando | Qué hace |
|---|---|
| `leads list <id> [--name t] [--search t] [--state a,b] [--step uid\|ACCIÓN] [--step-status s] [--with-steps] [--limit/--offset/--page]` | Lista paginada con estado, `stateError`, última acción y veredictos de QUALIFY |
| `leads get <id> <leadId> [--full-data [claves]]` | Detalle: estado de cada paso, historial y claves de fullData |
| `leads full-data <id> <leadId> [--keys a,b] [--path a.b.c]` | Solo el fullData, o un valor concreto |
| `leads run-step <id> <leadId> <uid\|ACCIÓN> [--continue] [--force] [--wait [--timeout s]]` | Ejecuta un paso en un lead; con `--wait` espera a que termine y devuelve su estado y lo que escribió en fullData |
| `leads add <id> (--company "Nombre \| dirección"… \| --leads @json)` | Añade 1–25 empresas a una campaña existente (lead inbound) sin lanzar nada |
| `leads fields <id> [--sample n] [--step uid\|ACCIÓN] [--search t]` | Campos para columnas de exportación por paso (igual que `export-tables fields`) |

`--step-status` admite `reached` (por defecto), `success`, `unsatisfied`, `failure`, `skipped`, `processing` o `pending`.

**`run-step`:**
- Pasa por la misma cola que el pipeline y cobra los créditos del paso.
- **Modo por defecto (solo ese paso):** no encola los siguientes. Un lead `completed` o `unQualified` conserva su estado, salvo que el paso cambie el resultado del filtro.
- **`--continue`:** sigue el pipeline desde ese paso, así que vuelve a ejecutar y cobrar los pasos posteriores.
- **Dependencias:** sin `--force`, exige que el lead haya completado las dependencias del paso.
- Errores: `DEPENDENCY_NOT_MET`, `STEP_IN_PROGRESS` (un paso asíncrono aún esperando), `STEP_NOT_RUNNABLE`, `LEAD_NOT_FOUND`, `AMBIGUOUS_STEP`.

## Tablas de exportación (`export-tables`)

| Comando | Qué hace |
|---|---|
| `export-tables fields <campaignId> [--step uid\|ACCIÓN] [--search t] [--sample n]` | Campos disponibles para columnas, agrupados por paso: ruta, etiqueta, tipo, origen, cobertura y ejemplo |
| `export-tables list <campaignId>` | Tablas de la campaña |
| `export-tables get <tableId>` | Definición con columnas |
| `export-tables create <campaignId> --name N --columns "Etiqueta=ruta[:tipo];..."` | Crea una tabla. Tipos: `string`, `number`, `boolean`, `date`, `url` |
| `export-tables update <tableId> --data @t.json` | PUT (conserva los `id` de las columnas) |
| `export-tables patch <tableId> [--name] [--description] [--columns]` | Nombre, descripción o lista entera de columnas |
| `export-tables columns list <tableId>` | Columnas en orden, con su posición (desde 0) |
| `export-tables columns add <tableId> --label L --path P [--type T] [--position n\|--before col\|--after col]` | Añade una columna. `--columns "A=ruta;B=ruta"` añade varias |
| `export-tables columns set <tableId> <col> [--label] [--path] [--type] [--position n\|--before\|--after]` | Cambia una columna; lo que no se pasa se queda igual |
| `export-tables columns move <tableId> <col> --position n\|--before col\|--after col` | Mueve una columna |
| `export-tables columns reorder <tableId> <col>...` | Orden completo (todas las columnas, una vez cada una) |
| `export-tables columns remove <tableId> <col>...` | Quita una o varias columnas |
| `export-tables duplicate <tableId> --campaign <id> [--name]` | Copia la tabla a otra campaña |
| `export-tables data <tableId> [--limit ≤500] [--offset] [--search]` | Filas con los valores de las columnas |
| `export-tables export <tableId> --file-format xlsx\|csv [--out f]` | Descarga todas las filas (hasta 100.000) |
| `export-tables delete <tableId>` | Borra la tabla (sin confirmación: pregúntale antes al usuario) |

- **Rutas de columna:** `lead.<columna>`, `synthetic.<clave>` (por ejemplo `synthetic.googleMapsUrl`) y `fullData.<ruta>` (por ejemplo `fullData.consumptionEstimate.annualKwh`). Se descubren con `export-tables fields <campaignId>`.
- **`fields`:** cada paso lista los campos que declara aunque la campaña aún no tenga leads (`source: catalog`), más los vistos en la muestra (`observed`). La respuesta de un AI_AGENT depende del agente: si la campaña aún no tiene respuestas, sus campos se deducen de otra campaña tuya con el mismo agente (`otherCampaign`). Las filas `dynamic` (`fullData.<clave>.response.*`) marcan partes cuya forma depende de la configuración.
- **`<col>`:** id o etiqueta de la columna (la etiqueta no distingue mayúsculas). Si dos columnas tienen la misma etiqueta, usa el id.
- **Tipo por defecto:** sin `:tipo` o `--type`, la columna toma el tipo de la columna del lead o el que declara el paso para esa ruta (`annualKwh` → `number`); si no, `string`.
- **`warnings`:** crear o editar columnas avisa con `UNKNOWN_FULLDATA_KEY` si ningún paso de la campaña escribe esa clave de `fullData` (errata, alias cambiado). La columna se guarda igualmente.
- **Tablas entre campañas:** las campañas de una misma plantilla comparten uids, así que una tabla con `fullData.qualification_<uid>` se puede duplicar entre ellas.
- **Al crear desde una base, las tablas se copian solas.** `campaigns create --template` copia a la nueva campaña las tablas de la campaña de origen de la plantilla, y `--from-campaign` las de esa campaña. Vienen en `exportTables` de la respuesta. Si la plantilla no tiene campaña de origen o esa campaña no tenía tablas, `exportTables` sale vacío y `warnings` lo dice: entonces créala con `export-tables create`. Si pasas `--steps`, revisa las columnas de `fullData.<clave>_<uid>`, que apuntan a los pasos de la base.

## Créditos (`credits`)

| Comando | Hace |
|---|---|
| `credits balance` | Saldo de la empresa: `balance`, `held` (reservado por pasos en vuelo), `available`, `month` y `autoRecharge` |
| `credits packs` | Packs de compra: `id`, `credits`, `bonus`, `totalCredits`, `amount`, `currency`, `eurPerCredit` |
| `credits checkout <packId>` | Devuelve `{ url }`, la página de pago de Stripe Checkout de ese pack. No cobra nada |

- **El agente nunca paga.** Dale la URL de `credits checkout` al usuario: paga él en Stripe. Cuando te diga que ha pagado, comprueba el saldo con `credits balance` (los créditos entran en cuanto Stripe confirma el pago).
- Aquí sí se puede hablar de euros: son los precios del pack que da `credits packs`. En el resto, habla en créditos.
- `credits checkout` está disponible en el nivel de permisos `read`, porque no cobra.

## Códigos de error frecuentes

| Código | Qué hacer |
|---|---|
| `VALIDATION_ERROR` (400/422) | Corrige el cuerpo; `details[]` indica `index`, `uid`, `field` y `message` |
| `INVALID_AREA` | Área mal formada o fuera de límites |
| `CAMPAIGN_NOT_FOUND`, `LEAD_NOT_FOUND`, `TEMPLATE_NOT_FOUND`, `EXPORT_TABLE_NOT_FOUND` | Id inexistente o de otra empresa |
| `INVALID_CAMPAIGN_STATE` | `start` solo funciona sobre campañas `queued`; `pause` solo sobre campañas en marcha; `unpause` solo sobre `paused`; `cancel` sobre en marcha, `paused` o `queued`; `full-sweep` sobre en marcha o `paused` |
| `CAMPAIGN_RUNNING` / `CAMPAIGN_NOT_STARTED` | Espera a que termine (sin sectores en cola ni esperando turno), o arráncala primero |
| `INSUFFICIENT_CREDITS` | La empresa no tiene saldo: `credits packs` y `credits checkout <packId>` para que pague el usuario; después, `credits balance` |
| `CREDIT_LIMIT_REACHED` | La campaña está en su techo de créditos: súbelo con `campaigns credit-limit` y después `unpause` |
| `LIMIT_REACHED` | La campaña alcanzó un objetivo (`details.limits`): súbelo o quítalo con `campaigns limits` y después `unpause` |
| `INVALID_EXECUTION_MODE` | `full-sweep` sobre una campaña que ya está en barrido completo |
| `PENDING_STEP`, `NO_LEADS`, `STEP_NOT_RUNNABLE` | Condiciones de `resume` y `steps run` no cumplidas; lee `message` |
| `AMBIGUOUS_STEP` | Usa uno de los uids de `details` |
| `DEPENDENCY_NOT_MET` | Ejecuta antes la dependencia o usa `--force` |
| `STEP_IN_PROGRESS` | Espera a que llegue el webhook del paso asíncrono |
| `UNSUPPORTED_SOURCE` | La operación solo vale para campañas de Google Maps |
| `CAMPAIGN_STARTED` | El modo y los filtros de parcelas solo cambian con la campaña en cola |
| `TOKEN_EXPIRED`, `INVALID_TOKEN`, `MISSING_TOKEN` | Renueva o configura el token |
| `SATVOLT_NOT_ENABLED` (401) | La cuenta no tiene LeadGen: ver «Antes de nada» en `satvolt-campaign` |
| `INVALID_KEY` (401) | La clave `sun_` está revocada o caducada: vuelve a `suntropy auth login --web` |
| `INSUFFICIENT_SCOPE` (403) | A la clave le falta el permiso que dice `message`: un login nuevo con `--scopes` |
| `V2_KEY_NOT_SUPPORTED` | Ese comando no existe en la API v2 (sólo `config solarform advanced init-default` y `solarform statistics --create\|--update`): necesita `suntropy auth login` |
| `V1_AUTH_NOT_SUPPORTED` | Ese comando sólo existe en la API v2 y no funciona con sesión ni con API key antigua: `suntropy auth login --web` |
