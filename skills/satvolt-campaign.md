Crea, configura y explota una campaña de Satvolt (captación de leads B2B desde Google Maps con un pipeline de enriquecimiento) usando `suntropy satvolt`. La CLI habla con la API pública de Satvolt con la credencial de `suntropy auth` (ver «Conexión» en `satvolt-cli`).

Cada acción del pipeline gasta créditos por lead. Habla siempre en créditos, nunca en euros: el precio del crédito depende de cada cliente y no lo conoces. Antes de arrancar o reanudar una campaña, enseña al usuario el coste estimado y pide confirmación.

Toda campaña nueva nace con un techo de **100.000 créditos**: al alcanzarlo se pausa sola en vez de seguir gastando. Dilo al crearla y al ampliarla, y mira `campaigns get` → `credits` para saber cuánto queda. Ver [Techo de créditos](#techo-de-créditos-de-la-campaña).

Las campañas nuevas de Maps van **por sectores**: buscan un sector, terminan sus leads y pasan al siguiente, del centro del área hacia fuera. Si se paran, dejan leads terminados y no cientos a medias. Ver [Entrega por sectores](#entrega-por-sectores-y-barrido-completo). Si el usuario expresa su meta en leads, kWh o m², ponle un **objetivo**: la campaña se cierra sola al alcanzarlo. Ver [Objetivos](#objetivos-de-campaña).

> **¿Parcelas en vez de empresas?** Si el brief habla de parcelas, viviendas, solares, piscinas o edificaciones («piscinas no declaradas en esta urbanización», «construcciones que no están en el Catastro», «solares de más de 2.000 m²»), cada lead es una parcela catastral y no un negocio: ver [Campaña por parcelas catastrales](#campaña-por-parcelas-catastrales-un-lead-por-parcela). Para piscinas o construcciones no declaradas y la revisión de lo declarado, la receta completa es `satvolt-catastro`.
>
> **¿Empresas concretas en vez de una zona?** Si el usuario da nombres de empresas (de 1 a 10: un lead inbound, «analiza Geesol», «¿estas tres naves tienen paneles?») y no un área, un radio o un municipio, este no es tu flujo: sigue `satvolt-named-leads`, que crea la campaña solo con esas empresas y ejecuta los pasos uno a uno.

## Clústeres de uso industrial o comercial

Consulta `suntropy satvolt catalog parcel-clusters` y confirma el territorio, la edición y el uso cubiertos. Guarda la selección en un JSON, por ejemplo `{"leadSource":"parcel_clusters","parcelClusters":{"dataset":"<id publicado>","use":"industrial","layers":[]}}`. Usa `campaigns estimate --data @seleccion.json`. Explica candidatas, celdas ocupadas y créditos de descubrimiento. Crea el borrador con `campaigns create --data @seleccion.json --name "Inventario" --steps '[]'` y los límites acordados.

En el inventario cada parcela cuenta como un lead. En la búsqueda de empresas el contador de leads refleja las fichas únicas asignadas y el avance de las parcelas se mide por separado. Si pide identificar empresas, añade `FIND_LEAD_IN_PARCEL` y presupuesta también `businessMatchMaxCredits` por parcela. Las capas ordenan la exploración por densidad. Una tabla con `--row-mode leads` muestra las parcelas. Con el paso habilitado, `--row-mode google_places` muestra una fila por ficha asignada, con `lead.commercialName`, `lead.googlePlacesID`, `lead.referenceId` y `fullData.parcelBusiness.match` (interior o cercana). El mapa de la campaña muestra sus sectores. La creación se realiza desde Alexandria o la API.

## Parámetros de entrada

| Parámetro | Obligatorio | Default |
|-----------|-------------|---------|
| Nombre de la campaña | Sí | - |
| Área dibujada o territorio y edición del catálogo para clústeres | Sí | - |
| Consulta de texto (en vez de búsqueda por cercanía) | No | - |
| Máximo de leads | No | sin límite |
| Techo de gasto en créditos | No | 100.000 créditos |
| Objetivos (`completedLeads`, `annualKwh`, `roofAreaM2`) | No | ninguno |
| Modo de ejecución (`sectors` o `full`) y sectores a la vez | No | `sectors`, 2 a la vez |
| Grupos de negocio | No | `businesses` |
| Origen de los leads: negocios de Maps o parcelas catastrales (con sus filtros) | No | negocios de Maps |
| Plantilla o campaña base (pasos, grupos, límite) | No | - |
| Pasos del pipeline (acciones y su config) | No | los de la base; sin base, ninguno (solo descubre leads) |
| Arrancar al crear | No | no (queda en cola) |

## Antes de nada: comprueba que la cuenta tiene LeadGen

LeadGen (Satvolt) no está activo en todas las cuentas: desde el 20 de octubre de 2026 se activa bajo solicitud. Compruébalo **antes de pedir zona o criterios**, para que el usuario no conteste a tus preguntas y acabe oyendo que no puede usarlo:

```bash
suntropy satvolt templates list --format human
```

Si responde `SATVOLT_NOT_ENABLED` (401, «This client does not have Satvolt enabled»), la cuenta no tiene LeadGen. Cualquier otro error no significa eso: trátalo como un fallo normal (ver «Errores»).

**Si no lo tiene:**
- **Para ahí.** No lances más comandos `satvolt`.
- **Díselo en un único mensaje:**
  - Que su cuenta todavía no tiene LeadGen activado y que se activa bajo solicitud.
  - Que lo pida en https://www.suntropy.ai/leadgen/#acceso con el email de su cuenta de Suntropy.
  - Que la activación trae 2.000 créditos de LeadGen de regalo.
  - Qué podrá sacar de lo que ha pedido en cuanto esté activo.
- **El usuario aprueba siempre el alta y el acceso.** No completes un alta ni concedas permisos en su nombre sin preguntarle, y nunca le pidas ni escribas su contraseña o sus códigos de verificación.
- **Si te lo permite, puedes enviar tú la solicitud** con su email y su teléfono. Pídele antes los dos datos y su permiso:

  ```bash
  curl -s -X POST https://www.suntropy.ai/api/leadgen-acceso -H 'Content-Type: application/json' \
    -d '{"email":"<email de la cuenta>","phone":"<teléfono>","utm_source":"ia-agente","utm_medium":"ia"}'
  ```
- **No prometas plazos:** lo activa una persona de Suntropy.
- **Cuando diga que ya lo tiene**, repite `templates list` antes de seguir.

## Ejecución

### Paso 0: Catálogo

```bash
suntropy satvolt catalog actions            # acciones, créditos por lead, dependencias y JSON Schema de config
suntropy satvolt catalog business-groups
suntropy satvolt catalog ai-agents          # ids válidos para AI_AGENT config.agentId y sus créditos
```

Reglas del catálogo:
- `configSchema.required` son obligatorios en pasos activos; los `default` se rellenan solos.
- Solo las acciones con `multiple: true` (QUALIFY, AI_AGENT, CUSTOM_WEBHOOK) pueden repetirse.
- Si falta una dependencia (p. ej. ESTIMATE_CONSUMPTION necesita FIND_ROOFTOP), el backend la añade y lo avisa en `warnings`.

### Paso 0b: Tipo de campaña, barrido por categoría o búsqueda por texto

Decídelo con el primer mensaje del usuario, antes de proponer la zona: cambia la zona, cómo se estima y qué cuesta.

| | **Barrido de zona por categoría** | **Búsqueda por actividad (texto)** |
|---|---|---|
| Qué pide el usuario | Un perfil amplio en una zona acotada: «naves industriales en el polígono de Guarnizo», «industria y logística en Getafe», «hoteles en Benidorm» | Todas las empresas de **una actividad concreta**, en una zona que puede ser grande: «todas las gestorías de Madrid», «instaladores de climatización en Sevilla» |
| Cómo busca | Por tipos de Google (`--business-groups`) | Por texto (`--search-query "<actividad>"`), como quien lo escribe en Google Maps |
| Zona típica | Polígono, municipio o comarca: círculo de 1-10 km | Municipio, provincia o comunidad: rectángulo |
| Qué cuesta la búsqueda | Por **área**: hay que peinar cada km² aunque esté vacío | Por **resultados**: crece con lo que encuentra, no con el área |
| Dónde falla | Zonas grandes: barrer una provincia por cercanía es carísimo | Términos genéricos («industria», «empresa», «manufactura»): Google casa por nombre y actividad, no por sector |

- **Texto:** una actividad o profesión que un cliente escribiría en Google Maps (gestoría, taller de chapa, clínica dental), «todas las…», una provincia o más, o un nombre o una marca («Mercadona»).
- **Barrido:** un sector amplio o un rasgo físico (industria, logística, naves, grandes cubiertas, polígono), o una zona pequeña.
- **Dudoso** (actividad concreta en zona pequeña): estima las dos variantes y quédate con la muestra más limpia. Al usuario le preguntas qué busca; el tipo lo decides tú y le dices por qué en una frase.
- **Una campaña lleva una sola consulta.** Si dos términos cubren negocios distintos, propón una segunda campaña.
- **En una zona grande, una búsqueda por texto puede traer miles de leads:** la búsqueda sale barata, pero cada lead paga el pipeline. Calcula el máximo, acuerda límites y pon los pasos caros detrás de QUALIFY.

### Paso 1: Pasos del pipeline

Si ya hay una plantilla o una campaña con el pipeline que se quiere, úsala como base y sáltate este paso (`templates list`, `--template` o `--from-campaign` en el paso 2). Si el pipeline es nuevo y se va a repetir, guárdalo como plantilla: `templates create --name ... --steps @steps.json`.

Escribe los pasos LEAD en orden en un fichero. SECTORIZE, FIND_LEADS y COMPLETE los pone el backend:

```bash
cat > steps.json <<'EOF'
[
  { "action": "FIND_ROOFTOP" },
  { "action": "QUALIFY", "config": { "qualificationDefinition": "Nave industrial con cubierta > 1000 m2 y actividad con consumo diurno" } },
  { "action": "AI_AGENT", "config": { "customName": "Buscador de CIF y Facturacion", "agentId": "<id>", "outputKey": "cif",
      "messageTemplate": "companyName: {{lead.commercialName}}\nwebsite: {{lead.url}}\naddress: {{lead.address}}" } },
  { "action": "ESTIMATE_CONSUMPTION", "config": { "tariffTemplate": "3.0TD", "cnaeTemplate": "{{fullData.cif.response.extras.cnae}}" } }
]
EOF
```

ESTIMATE_CONSUMPTION usa la superficie construida del Catastro, el código postal y, si se le pasa, el CNAE. Sin CNAE la confianza no pasa de "media" y la estimación anual de los fabricantes sale muy por debajo. Colócalo después del paso que obtiene el CNAE y referencia su salida en `cnaeTemplate`.

#### El país de la zona decide los pasos

- **España:** los pasos de esta skill. No uses los `FR_…`: fuera de Francia no encuentran nada.
- **Francia** (coordenadas o dirección en Francia, código postal francés, o piden SIRET, SIREN, NAF o APE): la empresa sale de `FR_COMPANY_REGISTRY` y el consumo de `FR_ELECTRICITY_CONSUMPTION`. No uses el agente de CIF, `ESTIMATE_CONSUMPTION`, `CHECK_GRID_ACCESS`, `ROOFTOP_LIDAR` ni `GET_FINANCIAL_DATA`, ni los objetivos `annualKwh` y `roofAreaM2`. El detalle está en `satvolt-france`.
- **Otros países:** no hay pasos de empresa ni de consumo. Antes de crear nada, di qué se puede sacar (negocios de Google y agentes) y qué no.
- **Una campaña, un país.** Si la zona mezcla dos, propón una por país.

**Para la cubierta, `FIND_ROOFTOP`, nunca `ROOFTOP_LIDAR`.** El LiDAR no está disponible, aunque `catalog actions` lo liste. Si una plantilla o una campaña base lo trae, quítalo con `steps remove` y comprueba que `FIND_ROOFTOP` sigue en el pipeline.

#### AI_AGENT: el agente solo sabe lo que le manda la plantilla

Cada `AI_AGENT` recibe un mensaje por lead: su `messageTemplate`. El nombre, la web y la dirección son columnas del lead, no claves de `fullData`, así que si la plantilla no los nombra el agente no sabe qué empresa investigar. Pasó en una campaña de prueba: sin plantilla, los agentes de CIF y de LinkedIn respondieron "entrada inválida" en todos los leads, y el de decisores, con una plantilla de texto fijo, buscó sin empresa y guardó directivos de otras compañías.

- **Datos del lead:** `{{lead.commercialName}}`, `{{lead.url}}`, `{{lead.address}}`, `{{lead.phone}}`, `{{lead.country}}`, `{{lead.coordinates}}`, `{{lead.googlePlacesType}}`.
- **Resultados de pasos anteriores:** `{{fullData.<clave>.<ruta>}}`; de otro agente, `{{fullData.<outputKey>.response.<campo>}}`. Un objeto se inserta como JSON. El paso que lee la salida de otro va **detrás** de él.
- **Plantilla sin variables:** todos los leads reciben el mismo texto. Nunca pongas solo instrucciones ("identifica decisores…"): añade siempre los datos del lead.
- **Sin plantilla:** el agente recibe el lead y su `fullData` en crudo. Funciona, pero peor que nombrar lo que necesita.
- **`skipIfEmpty`** en el paso que depende de otro, apuntando al dato que necesita: si no llegó, el paso se salta y no se cobra.
- **`warnings`:** `campaigns create`, `steps add|set` y `config update` avisan de un agente sin plantilla, con plantilla sin variables o con una variable que no existe o que ningún paso anterior escribe. Léelos y corrígelos antes de lanzar.

La descripción de cada agente en `catalog ai-agents` dice qué entrada espera. Plantillas probadas para la cadena CIF → LinkedIn de empresa → decisores:

```json
[
  { "action": "AI_AGENT", "config": {
      "customName": "CIF y CNAE", "agentId": "<id de Buscador de CIF y Facturacion>", "outputKey": "cif",
      "messageTemplate": "companyName: {{lead.commercialName}}\nwebsite: {{lead.url}}\naddress: {{lead.address}}" } },
  { "action": "AI_AGENT", "config": {
      "customName": "LinkedIn de empresa", "agentId": "<id de Buscador de Perfiles Línkedin Compañia>", "outputKey": "companyLinkedin",
      "messageTemplate": "Razón social: {{lead.commercialName}}\nWeb: {{lead.url}}\nDirección: {{lead.address}}" } },
  { "action": "AI_AGENT", "config": {
      "customName": "Decisores LinkedIn", "agentId": "<id de Buscador decisores Linkedin B2B>", "outputKey": "decisoresLinkedin",
      "messageTemplate": "Empresa LinkedIn URL: {{fullData.companyLinkedin.response.linkedinUrl}}\nEmpresa: {{lead.commercialName}}\nProducto/Servicio a ofrecer: <lo que vende el usuario>\nMáximo perfiles relevantes adicionales: 3",
      "skipIfEmpty": "fullData.companyLinkedin.response.linkedinUrl" } }
]
```

| Agente | Lo que devuelve (bajo `fullData.<outputKey>.response`) |
|---|---|
| Buscador de CIF y Facturacion | `cif`, `revenue.value`, `employees.value`, `extras.cnae` |
| Buscador de Perfiles Línkedin Compañia | `linkedinUrl` (o `null`), `confidence` |
| Buscador decisores Linkedin B2B | `mainDecisionMaker.name`, `.title`, `.email`, `.profileUrl`, y `relevantProfiles` |

### Paso 2: Crear la campaña

```bash
# Círculo (100 m – 50 km)
suntropy satvolt campaigns create --name "<nombre>" \
  --circle <lat>,<lng> --radius <metros> \
  --max-leads 300 --steps @steps.json

# Rectángulo
suntropy satvolt campaigns create --name "<nombre>" --bounds <nwLat>,<nwLng>,<seLat>,<seLng> --steps @steps.json

# Polígono ([[lat,lng],...] o GeoJSON). Se busca en su rectángulo envolvente: avisa al usuario.
suntropy satvolt campaigns create --name "<nombre>" --polygon @area.geojson --steps @steps.json

# Desde una plantilla o copiando otra campaña (los flags explícitos tienen prioridad)
suntropy satvolt campaigns create --name "<nombre>" --template "<plantilla>" --circle <lat>,<lng> --radius <m>
suntropy satvolt campaigns create --name "<nombre>" --from-campaign <id> --bounds <nwLat>,<nwLng>,<seLat>,<seLng> --max-leads 100

# Con objetivos (repetible) y otro ritmo de entrega
suntropy satvolt campaigns create --name "<nombre>" --template "<plantilla>" --circle <lat>,<lng> --radius <m> \
  --limit completedLeads=200 --limit annualKwh=50000000 --sectors-in-flight 3
```

La respuesta trae `campaign.idCampaign`, `estimatedCreditsPerLead` y `warnings`. La campaña queda en `queued`.

Sale en modo `sectors` (entrega por sectores, 2 a la vez) salvo que se pase `--execution-mode full`. Díselo al usuario al crearla: la tabla irá creciendo sector a sector, empezando por el centro del área. Ver [Entrega por sectores](#entrega-por-sectores-y-barrido-completo).

Coste estimado, antes de arrancar:
- **Máximo:** `estimatedCreditsPerLead × maxLeads` (sin contar FIND_LEADS), como si todos los leads pasaran todos los pasos.
- **Realista:** si hay una campaña anterior con la misma configuración, `campaigns usage <id>` → `avgCreditsPerLead × maxLeads`. Los filtros (QUALIFY) hacen que la mayoría de leads no pague los pasos caros.

Enséñale al usuario el rango y pide confirmación. Las ejecuciones fallidas o saltadas no cobran.

### Comprobar la zona y los filtros antes de crear (`estimate`)

Cuánto encontraría FIND_LEADS sobre un área con unos grupos de negocio, sin crear nada ni gastar créditos:

```bash
suntropy satvolt campaigns estimate --circle <lat>,<lng> --radius <m> --business-groups businesses --sample 30 --format human
suntropy satvolt campaigns estimate --bounds <nwLat>,<nwLng>,<seLat>,<seLng> --template "<plantilla>"
```

Devuelve `places.atLeast` (un **mínimo**: `exhaustive:false` = zonas densas sin explorar), `byType` (tipos que dominan) y `sample` (nombres y direcciones, paginable con `--sample` y `--offset`). Itera `--business-groups` hasta que la muestra sea lo que busca el usuario, y solo entonces `create`. Si `atLeast` es 0, no crees la campaña.

- **`--search-query` casa por nombre, no por categoría**: `manufactura` solo encuentra negocios llamados "Manufacturas …". Para una categoría, grupos de negocio sin consulta; el texto es para marcas o nombres.
- `industrial_logistics` no incluye `manufacturer`: para fábricas y naves usa `businesses` (y que QUALIFY descarte) o añade tipos sueltos de Google (`manufacturer`, `warehouse`) a los grupos.
- La estimación se cachea 7 días por zona, grupos y consulta.

### Desde la pantalla "Nueva campaña" del front

Si `front_get_path_context` devuelve `view: "new-campaign"`, el usuario está en `/alexandria/leadgen/new` y dispones de tools propios de esa pantalla. **Sigue la skill de workflow `alexandria-leadgen-campaign`** (repo `alexandria-skills`): zona confirmada en el mapa con `leadgen_propose_area` antes de crear, estimación de negocios, `leadgen_show_campaign` nada más crear, tabla de exportación siempre y lanzamiento solo con el coste en créditos confirmado. En resumen:

- `leadgen_propose_area` bloquea el turno hasta que el usuario confirma o ajusta la zona; crea la campaña con los flags `cli` que devuelve, tal cual.
- Crea **sin `--start`** y llama a `leadgen_show_campaign` con el `idCampaign`: el panel la pinta y la sigue solo. No describas la configuración entera en el chat.
- Crea siempre una tabla de exportación: es la vista por defecto de la campaña en el front.
- Di el coste máximo **en créditos** y espera confirmación explícita antes de `campaigns start`.

### Paso 3: Arrancar y seguir

```bash
suntropy satvolt campaigns start <campaignId>
suntropy satvolt campaigns logs <campaignId> --follow --format human   # termina solo al acabar la campaña
suntropy satvolt campaigns funnel <campaignId> --format human           # alcanzados/success/failure/processing por paso
suntropy satvolt campaigns funnel <campaignId> --mode success           # en cuántos leads el paso trajo el dato
suntropy satvolt campaigns get <campaignId> --format human              # "Sector delivery: …" y el avance de cada objetivo
```

En modo `sectors`, `campaigns get` da `sectorProgress`: sectores terminados, en curso y esperando turno. Revisa los leads del primer sector antes de que avance mucho: hace de canario, y un agente mal configurado se ve en unos pocos leads en lugar de en cientos.

**Si la sesión caduca mientras sigues una campaña** (401 `TOKEN_EXPIRED`), la campaña no se ha parado: sigue en Satvolt. Renueva el token (`suntropy auth refresh`, o `auth login` si ya no se puede renovar), repite `campaigns get` y continúa. Con una clave de `auth login --web` o una API key de cuenta (`auth set-key`) no pasa: no caduca en el día. Si una clave `sun_` responde 401 `INVALID_KEY`, el usuario la ha revocado: pídele que apruebe un `suntropy auth login --web` nuevo.

Un paso asíncrono (QUALIFY, AI_AGENT, CUSTOM_WEBHOOK…) que no recibe su webhook caduca: a las 2 h en AI_AGENT y QUALIFY, a las 24 h en el resto (2 h todos en modo `sectors`), o a los `asyncTimeoutMinutes` de su `config`. El lead pasa a `failed` y el paso no se cobra. Ver `satvolt-lead-troubleshooting`.

**Ejecutar ≠ acertar.** Un agente puede terminar sin error respondiendo que no encontró
nada: el paso cuenta como `success` y la columna se queda vacía. Para medirlo, cada paso
admite dos claves de config comunes:

| Clave | Qué hace |
|---|---|
| `successIf` | Rutas que el paso debe rellenar para contar como útil. Relativas a lo que escribe el paso (en un agente, a su respuesta: `response.linkedinUrl`) o absolutas con `fullData.`/`lead.`. Al ser relativas, sobreviven a copiar la campaña o guardarla como plantilla. |
| `maxRetries` | 0-5. Repite el paso mientras no se cumpla `successIf`. Para pasos no deterministas (agentes, identificación de paneles). Los créditos se cobran una vez por paso, no por intento; agotados los intentos el lead continúa al paso siguiente. |

```bash
suntropy satvolt steps set <campaignId> <stepUid> \
  --config '{"successIf":["response.linkedinUrl"],"maxRetries":2}'
```

El criterio se evalúa sobre los datos actuales del lead, así que se puede cambiar y volver
a medir una campaña ya terminada sin re-ejecutar nada.

**Saltar pasos caros.** Todo paso admite además condiciones para saltarse en un lead (sin
coste): `skipIfEmpty`, `skipIfPlaceTypeIn`, `skipIfValueIn` y los umbrales
`skipIfValueBelow: { path, min }` / `skipIfValueAbove: { path, max }`. Lista completa y
ejemplos: `suntropy satvolt catalog step-options`. Un umbral sobre un dato que falta no
salta: añade `skipIfEmpty` con la misma ruta. Saltar un paso no corta el pipeline (el lead
sigue con el siguiente), así que la condición va en cada paso que se quiera ahorrar. Receta
en [Completar una sonda solo con los grandes consumidores](#completar-una-sonda-solo-con-los-grandes-consumidores).

### Paso 4: Revisar leads

```bash
suntropy satvolt leads list <campaignId> --limit 50 --format human
suntropy satvolt leads list <campaignId> --name "logística"
suntropy satvolt leads list <campaignId> --step QUALIFY --step-status failure   # uid del paso si la acción se repite
suntropy satvolt leads list <campaignId> --step <uid> --step-status pending
suntropy satvolt leads get <campaignId> <leadId> --full-data consumptionEstimate,qualification_<uid>
suntropy satvolt leads full-data <campaignId> <leadId> --path cif.response.extras.cnae
```

`--step-status`: `reached` (por defecto), `success`, `unsatisfied` (el agente terminó sin su dato y cobró la tarifa reducida), `failure`, `skipped`, `processing` o `pending`.

### Paso 5: Tabla de exportación

Descubre qué campos hay y en qué ruta de `fullData` los deja cada paso. Funciona antes de lanzar la campaña: cada paso lista los campos que declara, y los de un agente se deducen de otra campaña con el mismo agente si esta aún no tiene respuestas.

```bash
suntropy satvolt export-tables fields <campaignId> --format human                # todos, agrupados por paso
suntropy satvolt export-tables fields <campaignId> --step <uid|ACCIÓN> --format human
suntropy satvolt export-tables fields <campaignId> --search cnae --format human   # dónde está un dato
```

Columnas que salen: `group` (paso), `path` (ruta para la columna), `label`, `type`, `source` (`catalog`, `observed`, `otherCampaign`, `dynamic`), `coverage` (leads de la muestra con el dato) y `example`.

```bash
suntropy satvolt export-tables create <campaignId> --name "CRM" \
  --columns "Empresa=lead.commercialName;Teléfono=lead.phone;Web=lead.url;Consumo anual kWh=fullData.consumptionEstimate.annualKwh;Maps=synthetic.googleMapsUrl"

# Ajustar columnas sueltas (por id o etiqueta; posiciones desde 0)
suntropy satvolt export-tables columns add <tableId> --label CIF --path fullData.cif.response.cif --after Empresa
suntropy satvolt export-tables columns set <tableId> "Consumo anual kWh" --label "Consumo (kWh/año)"
suntropy satvolt export-tables columns move <tableId> Maps --position 0
suntropy satvolt export-tables columns remove <tableId> Teléfono
suntropy satvolt export-tables columns list <tableId> --format human

suntropy satvolt export-tables data <tableId> --limit 20 --format human
suntropy satvolt export-tables export <tableId> --file-format xlsx --out campaña.xlsx
suntropy satvolt export-tables export <tableId> --file-format csv --out campaña.csv
```

- **Tipos de columna:** `string`, `number`, `boolean`, `date`, `url`. Sin tipo, se usa el que declara el paso para esa ruta.
- **Personas: apunta al objeto, no a su nombre.** Una columna a
  `fullData.<clave decisores>.response.mainDecisionMaker` (y `relevantProfiles` para la
  lista) llega a la tabla con nombre, cargo, foto y perfil, y la interfaz la pinta como
  ficha con su avatar. Apuntando a `…mainDecisionMaker.name` solo viaja el texto del
  nombre: la foto y el cargo no llegan y ya no se pueden recuperar en la tabla. En el
  Excel y el CSV esa columna sale como "Nombre — Cargo (perfil)".
- **Formato de columna** (`--format`, opcional y aditivo): `phone`, `email`, `linkedin`,
  `website`, `address`, `coordinates`, `energy`, `money`, `percent`, `cnae`,
  `qualification`, `image`, `person`, `people`. Dice qué SIGNIFICA el valor; el `type`
  sigue gobernando el orden y el casting.
- **`warnings` con `UNKNOWN_FULLDATA_KEY`:** ningún paso de la campaña escribe esa clave; revisa la ruta con `export-tables fields`.

### Paso 6: Cambiar el pipeline

```bash
suntropy satvolt steps list <campaignId> --format human
suntropy satvolt steps set <campaignId> <uid> --config '{"enableWebSearch": true}'   # fusiona; null devuelve la clave a su valor por defecto
suntropy satvolt steps add <campaignId> --action AI_AGENT --config @agent.json
suntropy satvolt steps remove <campaignId> <uid>

# JSON completo
suntropy satvolt config get <campaignId> --save pipeline.json
suntropy satvolt config update <campaignId> --data @pipeline.json
```

### Paso 7: Reanudar con un paso nuevo

Para añadir una acción a una campaña terminada sin reprocesarla, usa `resume`. Añade el paso al final y lo lanza sobre los leads que llegaron al paso anterior:

```bash
suntropy satvolt catalog ai-agents --format human     # id, nombre, descripción y créditos de cada agente
suntropy satvolt campaigns funnel <campaignId>         # leads que llegaron al último paso: los que pagarán el nuevo
suntropy satvolt campaigns resume <campaignId> --action AI_AGENT \
  --config '{"customName":"Web corporativa","agentId":"<id>","outputKey":"web","messageTemplate":"Empresa: {{lead.commercialName}}\nWeb: {{lead.url}}\nDirección: {{lead.address}}"}'
```

`--config` es solo el objeto de configuración del paso (el `configSchema` de `catalog actions`), no `{ action, config }`. Coste ≈ leads que llegaron al último paso × `creditCost` de la acción (en AI_AGENT, el del agente; los leads en que no encuentre su dato pagan `unsatisfiedCreditCost`).

Si el `agentId` sale de una variable de shell, no lo metas entre comillas simples (no se expande); usa un fichero:

```bash
cat > agent.json <<EOF
{ "customName": "Web corporativa", "agentId": "$AGENT_ID", "outputKey": "web",
  "messageTemplate": "Empresa: {{lead.commercialName}}\nWeb: {{lead.url}}\nDirección: {{lead.address}}" }
EOF
suntropy satvolt campaigns resume <campaignId> --action AI_AGENT --config @agent.json
```

Para guardar el pipeline con el paso nuevo en una plantilla, haz `templates create --from-campaign` después del `resume`: la plantilla copia la configuración que tenga la campaña en ese momento, y también sus tablas de exportación (las campañas que se creen desde ella nacen con esas tablas). Para cambiarlas después: `templates tables list|from-campaign|add|set|remove|replace` (ver [Tablas de exportación en la plantilla](#tablas-de-exportación-en-la-plantilla)).

Si se añadió antes un paso con `steps add` y nunca se ejecutó, `steps list` lo marca con `runnable: true`. Se lanza con:

```bash
suntropy satvolt steps run <campaignId> <uid>
```

Para repetir un paso en leads concretos (p. ej. tras un fallo) usa `leads run-step <campaignId> <leadId> <uid|ACCIÓN>`: solo ese paso, o `--continue` para seguir el pipeline. La skill `satvolt-lead-troubleshooting` detalla cuándo usar cada uno.

### Completar una sonda solo con los grandes consumidores

Una sonda (FIND_ROOFTOP → AI_AGENT CIF/CNAE → ESTIMATE_CONSUMPTION) ya terminó y solo
interesa seguir con los leads de consumo atribuible ≥ 100.000 kWh/año: cualificarlos,
buscar su LinkedIn y su decisor y enriquecer el contacto. Se añaden los cuatro pasos al
final, **cada uno con el mismo umbral**, y se lanza el primero:

```bash
C=<campaignId>
GATE='"skipIfValueBelow":{"path":"fullData.consumptionEstimate.attributableKwh","min":100000},"skipIfEmpty":"fullData.consumptionEstimate.attributableKwh"'

suntropy satvolt steps add $C --action QUALIFY --config "{\"qualificationDefinition\":\"…\",$GATE}"
suntropy satvolt steps add $C --action AI_AGENT --config "{\"customName\":\"LinkedIn de empresa\",\"agentId\":\"<id>\",\"outputKey\":\"companyLinkedin\",\"messageTemplate\":\"Razón social: {{lead.commercialName}}\\nWeb: {{lead.url}}\\nDirección: {{lead.address}}\",$GATE}"
suntropy satvolt steps add $C --action AI_AGENT --config @decisores.json     # con el mismo GATE dentro
suntropy satvolt steps add $C --action ENRICH_CONTACTS --config "{$GATE}"
suntropy satvolt steps list $C --format human        # el QUALIFY nuevo sale con runnable: true
suntropy satvolt steps run $C <uidQualify>
```

- `steps run` lanza el QUALIFY sobre los leads que terminaron ESTIMATE_CONSUMPTION, y cada
  lead sigue solo QUALIFY → LinkedIn → decisores → ENRICH_CONTACTS → COMPLETE.
- **La condición tiene que ir en los cuatro pasos.** Un paso saltado no corta el pipeline:
  con el umbral solo en QUALIFY, un lead pequeño se salta QUALIFY y paga los agentes y el
  enriquecimiento. Lo que sí corta es que QUALIFY descarte al lead: esos no pagan lo demás.
- Con `skipIfEmpty` también se saltan los leads sin estimación de consumo (sin parcela, por
  ejemplo). Sin él, el umbral no salta sobre un dato que falta y esos leads pagarían.
- Algunos leads traen `annualKwh` pero no `attributableKwh` (sin referencia catastral, o
  estimados antes del reparto por parcela). Para usar entonces el anual: `"path":["fullData.consumptionEstimate.attributableKwh","fullData.consumptionEstimate.annualKwh"]`
  (y `skipIfEmpty` sobre `fullData.consumptionEstimate.annualKwh`).
- Coste: `campaigns funnel` (leads `skipped` frente a `success` por paso) y `campaigns usage`.
- Para repetir la receta en otras sondas, guarda la campaña completa como plantilla
  (`templates create --from-campaign`), con sus tablas.

### Tablas de exportación en la plantilla

Una plantilla puede llevar sus tablas de exportación; una campaña creada desde ella nace con
esas. Sin tablas propias, copia las de la campaña de la que salió la plantilla
(`exportTablesSource: sourceCampaign`). `templates create --from-campaign` ya copia las de la
campaña.

```bash
suntropy satvolt templates tables list "<plantilla>"                         # tablas y exportTablesSource
suntropy satvolt templates tables from-campaign "<plantilla>" <campaignId>   # sustituye por las de esa campaña
suntropy satvolt templates tables add "<plantilla>" --name CRM \
  --columns "Empresa=lead.commercialName;Consumo kWh=fullData.consumptionEstimate.attributableKwh:number"
suntropy satvolt templates tables set "<plantilla>" CRM --columns @columnas.json   # lista completa de columnas
suntropy satvolt templates tables remove "<plantilla>" CRM
```

Columnas con las mismas reglas que `export-tables create`; las internas se rechazan. Si una
columna apunta a una clave que no escribe ningún paso de la plantilla, sale en `warnings`.

### Ampliar una campaña con más leads

Para sacar más leads de una campaña de Maps ya terminada (típico tras una sonda) usa `extend`, no `reset`. `reset` borra los leads y vuelve a pagarlos todos. `extend` sube el límite, o lo quita con `--no-limit`, y vuelve a buscar solo en los sectores que se quedaron a medias. Los leads que ya existen no se reprocesan; solo los nuevos pasan por el pipeline.

```bash
suntropy satvolt campaigns get <campaignId>                  # sectorSearch: incomplete + unknown > 0 → quedan leads por buscar
suntropy satvolt campaigns extend <campaignId> --max-leads 500
suntropy satvolt campaigns extend <campaignId> --no-limit     # barre entero cada sector pendiente
```

- El nuevo límite tiene que ser mayor que los leads actuales. La campaña no puede estar en ejecución (409 `CAMPAIGN_RUNNING`) ni sin arrancar (409 `CAMPAIGN_NOT_STARTED`).
- Coste ≈ leads nuevos × créditos por lead de la campaña (míralo con `campaigns usage`). Enséñaselo al usuario y pide confirmación antes de ampliar.
- Comprueba que el techo de créditos da para la ampliación (`campaigns get` → `credits.remaining`): si ya está alcanzado, `extend` responde 409 `CREDIT_LIMIT_REACHED`, y si se queda corto la campaña se pausará sola a mitad.
- En las campañas creadas antes de esta función, los sectores salen como `unknown` y cuentan como pendientes: se repiten sus primeras peticiones a Places, pero los duplicados no se crean.
- Mientras queden sectores en cola o esperando turno (`sectorProgress.waiting > 0`), `extend` responde 409 `CAMPAIGN_RUNNING`. En modo `sectors`, los sectores que se vuelven a buscar al ampliar esperan su turno como los demás.
- Con un objetivo alcanzado, `extend` responde 409 `LIMIT_REACHED`: sube o quita el objetivo antes. Ver [Objetivos](#objetivos-de-campaña).

### Techo de créditos de la campaña

Cada campaña tiene un techo de gasto en créditos. Al crearla vale **100.000 créditos** si no se dice otra cosa; al alcanzarlo la campaña se **pausa sola** en vez de seguir gastando, y queda como cualquier otra pausa: lo hecho se conserva y se reanuda cuando se sube el techo.

```bash
suntropy satvolt campaigns get <campaignId> --format human    # credits: gastado, reservado, techo y lo que queda
suntropy satvolt campaigns credit-limit <campaignId> 150000   # subir (o bajar) el techo
suntropy satvolt campaigns credit-limit <campaignId> --off --yes   # quitarlo: solo si el usuario lo pide explícitamente
suntropy satvolt campaigns create ... --credit-limit 30000     # otro techo al crear
suntropy satvolt campaigns create ... --no-credit-limit        # crear sin techo
```

- **Qué cuenta:** los créditos ya cobrados (`credits.spent`) **más los reservados** (`credits.reserved`), que son los de los pasos asíncronos que ya se lanzaron y todavía esperan su webhook. Un paso asíncrono se cobra cuando vuelve, así que sin esa reserva el techo se saltaría por miles de créditos ya comprometidos.
- **Es un techo blando:** los pasos que ya estaban ejecutándose terminan y se cobran, así que el total puede quedar un poco por encima. Lo que no ocurre es que siga lanzando trabajo nuevo.
- **Subir el techo no reanuda:** después hay que hacer `campaigns unpause <id>`.
- Mientras el techo esté alcanzado, `unpause`, `extend` y `leads run-step` responden 409 `CREDIT_LIMIT_REACHED` con `details` (techo, gastado y reservado).
- Una campaña pausada por el techo se distingue en `campaigns get`: `pauseReason: credit_limit` (una pausa a mano es `manual`).
- Quitar el techo (`--off --yes`) deja a la campaña gastar sin tope: no lo hagas por iniciativa propia; pide confirmación explícita al usuario y ofrécele antes subirlo a una cifra concreta.
- Las campañas creadas antes de esta función no tienen techo (`creditLimit: null`) hasta que se les ponga uno.

### Entrega por sectores y barrido completo

El área se divide en sectores. El campo `executionMode` de la campaña decide cómo se recorren:

| Modo | Qué hace | Cuándo |
|---|---|---|
| `sectors` (de serie en las campañas nuevas de Maps) | Busca un sector, termina sus leads y pasa al siguiente, del centro del área hacia fuera, con `sectorsInFlight` sectores a la vez (2 de serie, de 1 a 20). Dentro de cada sector, los leads entran en el pipeline por tandas de `leadBatchSize` (25 de serie, de 1 a 500): la siguiente tanda entra cuando termina la anterior. La tabla crece por tandas de leads que avanzan juntos. | Casi siempre |
| `full` (barrido completo) | Busca todos los sectores a la vez y pone todos los leads en vuelo juntos. Es el comportamiento de antes. | El usuario quiere estudiar el área entera o el embudo completo cuanto antes |

```bash
suntropy satvolt campaigns create ... --execution-mode sectors --sectors-in-flight 3 --lead-batch-size 20
suntropy satvolt campaigns create ... --execution-mode full
suntropy satvolt campaigns get <campaignId> --format human    # Sector delivery: 12 of 40 sectors done · 2 in progress · 26 waiting (2 at a time)
suntropy satvolt campaigns pace <campaignId> --sectors-in-flight 8   # más sectores a la vez, sin parar la campaña
suntropy satvolt campaigns full-sweep <campaignId> --yes      # pasar a barrido completo (irreversible)
```

- **Por qué `sectors`:** si la campaña se para (a mano, por el techo de créditos o por un objetivo), deja leads terminados en lugar de cientos a medias. Y el primer sector hace de canario: si un agente está mal configurado, se ve en unos pocos leads.
- **`sectorProgress`** en `campaigns get`: `total`, `settled` (búsqueda hecha y todos sus leads terminados), `inFlight`, `waiting` (esperando turno), `skipped` (cerrados sin llegar a buscarse, por `maxLeads`, por un objetivo o por cancelación) y `leadsWaiting` (leads ya encontrados que esperan su tanda dentro de un sector). En modo `full`, `sectorsInFlight` y `leadBatchSize` son `null`.
- **Qué va siempre en `full`:** las campañas creadas antes de esta función, las de Excel y las copiadas de otra campaña.
- **Los leads se reparten muy desigual entre sectores.** En una campaña de 92 sectores, 8 tenían dos tercios de los leads y el mayor tenía 415. Por eso existen las tandas: con 25 por tanda y 2 sectores a la vez, nunca hay más de 50 leads en vuelo, aunque un sector tenga cientos. Un sector denso tarda más en asentarse (va tanda a tanda). `full-sweep` suelta también los leads que esperaban tanda.

**Cambiar el ritmo sin parar la campaña (`pace`).** `campaigns pace <id> --sectors-in-flight <1-20> [--lead-batch-size <1-500>]` cambia cuántos sectores van a la vez y cuántos leads entran por tanda; `default` vuelve al valor de serie. No cambia lo que se cobra ni el techo de créditos: solo cuánto trabajo va en paralelo. Con 2 sectores, los workers pasan buena parte del tiempo parados mientras los últimos leads de una tanda esperan a sus agentes (la 93 de Greenvolt, con 18 sectores esperando, iba a tardar 3 horas; con 8 en vuelo, menos de una). En marcha ocupa el hueco en el acto; en una pausada lo usa `unpause`. Es reversible, así que es la primera opción para acelerar antes que `full-sweep`.

- Responde `{ campaignId, executionMode, sectorsInFlight, leadBatchSize, admittedSectors, admittedLeads, sectorProgress }`.
- 409 `INVALID_EXECUTION_MODE` en una campaña en `full`; 409 `INVALID_CAMPAIGN_STATE` en una terminada o cancelada.

**Pasar a barrido completo (`full-sweep`).** Se puede pasar de `sectors` a `full` en cualquier momento; al revés no. Libera a la vez todos los sectores que esperaban turno: su búsqueda se paga ya y sus leads entran todos en vuelo. Propónlo solo si el usuario quiere el área o el embudo completo cuanto antes y acepta ese gasto; antes, dile cuántos sectores esperan (`sectorProgress.waiting`) y pide confirmación explícita. Sin `--yes`, el comando lo explica y sale sin hacer nada.

- Responde `{ campaignId, executionMode: 'full', sectorsReleased, dispatched }`.
- Si la campaña está pausada, los sectores quedan en cola y los despacha `unpause`.
- Errores: 409 `INVALID_EXECUTION_MODE` (ya está en `full`), 409 `INVALID_CAMPAIGN_STATE` (no está en curso ni pausada), 409 `CREDIT_LIMIT_REACHED` o `LIMIT_REACHED` (tiene el techo o un objetivo alcanzado).

### Objetivos de campaña

Además del techo de créditos, una campaña puede tener **objetivos** (`limits`): al alcanzar cualquiera, deja de buscar. Solo cuentan los leads `completed`: un lead descartado, fallido o a medias no suma.

| Objetivo | Qué cuenta |
|---|---|
| `completedLeads` | Leads completados al 100 % (entero) |
| `annualKwh` | Consumo anual estimado. Usa la parte imputable cuando varios negocios comparten parcela, así una parcela compartida no se cuenta dos veces |
| `roofAreaM2` | Superficie de cubierta, una vez por parcela catastral |

La lista sale del catálogo y puede crecer: una métrica nueva se usa igual.

```bash
suntropy satvolt catalog campaign-limits                                   # métricas disponibles: key, unit, description, integer
suntropy satvolt campaigns create ... --limit completedLeads=200 --limit annualKwh=50000000
suntropy satvolt campaigns limits <campaignId>                             # verlos, con lo que llevan
suntropy satvolt campaigns limits <campaignId> completedLeads=300 annualKwh=off   # fijar uno y quitar otro
suntropy satvolt campaigns unpause <campaignId>                            # subir o quitar un objetivo NO reanuda
```

- **Al alcanzarlo:** en `sectors` deja de admitir sectores (los que esperaban se cierran como `skippedByLimit`), los que están en vuelo terminan y la campaña se cierra sola. En `full` se pausa con `pauseReason: limit_reached`.
- **Es blando:** se pasa por lo que tengan en vuelo, igual que el techo de créditos.
- `campaigns get` da `limits: [{ key, unit, value, current, reached }]`, con el techo de créditos incluido como `key: 'credits'`. En `--format human`: "Goal completedLeads: 120 of 200 leads (60%)".
- Con un objetivo alcanzado, `unpause`, `extend` y `full-sweep` responden 409 `LIMIT_REACHED` con `details.limits`. Para seguir, súbelo o quítalo con `campaigns limits` y después `unpause`.
- Ofrécelos cuando el usuario diga su meta en esos términos: "quiero 200 leads" es `completedLeads=200`; "busca 50 GWh de consumo" es `annualKwh=50000000`. No confundir con `--max-leads`, que limita los leads encontrados, no los completados.

### Pausar, reanudar y cancelar una campaña en marcha

```bash
suntropy satvolt campaigns pause <campaignId>          # deja de gastar: lo pendiente se retira, lo que está en vuelo termina
suntropy satvolt campaigns unpause <campaignId>        # sigue por donde iba; no repite ni vuelve a cobrar pasos hechos
suntropy satvolt campaigns cancel <campaignId> --yes   # DEFINITIVO; conserva leads y datos. Pide confirmación explícita al usuario
```

- Si el usuario quiere "parar" una campaña, pregunta si es temporal (`pause`) o definitivo (`cancel`). Pausar no pierde nada: los webhooks de pasos asíncronos que lleguen mientras tanto guardan su resultado, y `unpause` continúa.
- `unpause` no es `resume`: `resume` añade un paso NUEVO a una campaña terminada.
- Una campaña cancelada no se puede reanudar ni arrancar; lo único que queda es `reset` (que borra los leads) o crear otra. Lo ya ejecutado está cobrado.
- Estados: `pause` solo desde una campaña en marcha; `unpause` solo desde `paused`; `cancel` desde en marcha, `paused` o `queued`. Si no, 409 `INVALID_CAMPAIGN_STATE`.
- Una campaña se puede haber pausado sola al llegar a su techo de créditos (`pauseReason: credit_limit`): antes de reanudarla hay que subirlo, o `unpause` responde 409 `CREDIT_LIMIT_REACHED`. Ver [Techo de créditos](#techo-de-créditos-de-la-campaña).
- En modo `full`, también al alcanzar un objetivo (`pauseReason: limit_reached`): súbelo o quítalo con `campaigns limits` antes de `unpause`, o responde 409 `LIMIT_REACHED`.

### Consumo, reinicio y borrado

```bash
suntropy satvolt campaigns usage <campaignId> --format human   # créditos de la campaña: totales, por lead y por paso
suntropy satvolt usage [--month 2026-08] --format human        # créditos de TODA la cuenta en el mes, por campaña y por paso
suntropy satvolt campaigns reset <campaignId> --yes [--start]  # BORRA leads y resultados; pide confirmación explícita al usuario
suntropy satvolt campaigns delete <campaignId> --yes           # borra la campaña entera; pide confirmación explícita al usuario
```

`satvolt usage` suma todo lo cobrado en el mes, búsqueda en Maps incluida; `campaigns usage` reconstruye el coste de una campaña y no la cuenta. Si el usuario pregunta "cuánto llevamos gastado este mes", es el primero.

Para sacar más leads de una campaña ya terminada, usa `extend` (sección anterior), nunca `reset`.

### Campaña por parcelas catastrales (un lead por parcela)

En vez de negocios de Google Maps, **cada lead es una parcela catastral** del área que pasa unos filtros: clase de suelo, superficie, uso de la edificación declarada, si tiene edificación o piscina declaradas. Los pasos siguientes trabajan sobre la parcela.

**Cuándo usarlo:** el brief habla de parcelas, viviendas, solares o lo que hay dentro de ellas, no de empresas:

| Brief | Planteamiento |
|---|---|
| «Piscinas no declaradas», «construcciones o ampliaciones no declaradas», «revisa lo declarado en el Catastro», «piscinas en desuso», «¿cuándo se construyó?» | **Sigue `satvolt-catastro`:** chalets + tres `GEO_LAYER` (piscinas, edificación, revisión) y, después, el histórico solo en las parcelas con aviso |
| «Solares», «suelo libre de más de 2.000 m²», «parcelas sin edificar» | `--parcel-building without` y superficie mínima; con o sin pasos detrás |
| «Naves de más de 1.000 m² construidos», «todas las parcelas industriales del polígono» | `--parcel-uses industrial` y superficie construida mínima, aunque no tengan ficha en Google Maps |

**No lo uses** si el usuario quiere empresas para venderles algo (nombre, web, teléfono, decisor): una parcela no tiene nombre comercial, web ni teléfono, así que QUALIFY, los `AI_AGENT` de empresa y los decisores no tienen con qué trabajar. Eso es una campaña de Maps.

**Filtros** (todos opcionales; sin ninguno, todas las parcelas del área son leads):

| Flag | JSON (`--parcels`) | Qué hace |
|---|---|---|
| `--parcel-classes urban,rustic` | `classes` | Clase de suelo, por la forma de la referencia estatal. Los catastros forales, Francia e Italia no la tienen: no pasan este filtro |
| `--parcel-min-area`, `--parcel-max-area` | `minAreaM2`, `maxAreaM2` | Superficie de la parcela, en m² |
| `--parcel-uses residential,industrial,…` | `uses` | Uso de la edificación declarada: `residential`, `agriculture`, `industrial`, `office`, `retail`, `publicServices`. Una parcela sin edificio no tiene uso y no pasa |
| `--parcel-building with\|without` | `building` | Con edificación declarada, o sin ella (solares, rústicas sin construir) |
| `--parcel-min-built-area`, `--parcel-max-built-area` | `minBuiltAreaM2`, `maxBuiltAreaM2` | Superficie construida oficial |
| `--parcel-pools with\|without` | `pools` | Con alguna piscina declarada, o sin ninguna |
| `--parcel-tile <m>` | `tileM` | Lado de cada petición al Catastro, de 100 a 1.000 m (500 por defecto). Rara vez hace falta |
| `--no-parcel-declared` | `declared: false` | No pide edificios ni piscinas: más rápido, pero incompatible con los filtros de uso, edificación y piscinas |

Cualquier `--parcel-*` o `--parcels '<json>'|@fichero` implica `--lead-source cadastral_parcels`; los flags pisan las claves del JSON. Los filtros de uso, edificación y piscinas **solo funcionan con el Catastro estatal**: en Navarra, el País Vasco, Francia e Italia la parcela no trae esos datos y queda fuera. Sin esos filtros, sus parcelas entran igual.

**1. Estima antes de crear** (no crea nada ni cobra). Tarda **20–60 s**: el Catastro es lento.

```bash
suntropy satvolt campaigns estimate --circle 40.5150,-3.8930 --radius 800 \
  --parcel-classes urban --parcel-uses residential --parcel-min-area 300 --format human
```

- `parcels.estimated`: parcelas que serían leads; `inAreaEstimated`: todas las del área. Cuenta las parcelas de verdad en hasta 8 teselas de 250 m repartidas por el área y extrapola; `exact: true` si las midió todas.
- `parcels.sampled.rejected`: por qué se quedaron fuera las de la muestra (`use`, `area`, `class`, `noDeclaredData`…). Si casi todo es `noDeclaredData`, la zona no es del Catastro estatal: quita los filtros de uso, edificación y piscinas.
- `estimatedSweepCredits`: lo que cobra el barrido. `sample`: referencias, uso, superficie, construido y piscinas declaradas, para enseñar cinco o diez al usuario.
- En un área que mezcla casco y campo la extrapolación es gruesa: sirve para el orden de magnitud.
- `--template` y `--from-campaign` no aportan aquí los filtros de parcelas: pásalos.

**2. Crea la campaña** con los mismos filtros y los pasos que trabajan sobre la parcela:

```bash
suntropy satvolt campaigns create --name "Piscinas · Las Rozas" --circle 40.5150,-3.8930 --radius 800 \
  --parcel-classes urban --parcel-uses residential --parcel-min-area 300 \
  --max-leads 200 --steps @geo-piscinas.json
```

No admite `--search-query`, y `--business-groups` no se usa. **Comprueba en la respuesta que `configuration.leadSource` es `cadastral_parcels`:** un backend sin este modo ignora los filtros y crea una campaña de Maps (la CLI lo avisa por stderr). Si pasa, bórrala con `campaigns delete <id> --yes` y dile al usuario que ese entorno aún no tiene campañas por parcelas.

Lo demás funciona igual que en una campaña de Maps: sectores de ~1 km, `--max-leads`, objetivos, entrega por sectores, pausa, `extend` y techo de créditos. Una plantilla guarda el modo y los filtros (`templates create … --parcel-*` o `--from-campaign`), y una campaña creada desde ella o desde otra campaña por parcelas los hereda salvo que pases otros.

**3. Cambiar el modo o los filtros** solo con la campaña en cola (`409 CAMPAIGN_STARTED` si ya empezó):

```bash
suntropy satvolt config patch <id> --parcel-min-area 500          # cambia filtros, sigue en parcelas
suntropy satvolt config patch <id> --no-parcels                   # quita los filtros
suntropy satvolt config patch <id> --lead-source google_places    # vuelve a negocios de Maps
```

**El lead:**

| Campo | Valor |
|---|---|
| `commercialName` | `Parcela 0112601VK4601S (industrial)` o `Parcela rústica 28079A01200034` |
| `referenceId` | La referencia catastral |
| `coordinates` | Un punto interior de la parcela |
| `fullData.catastralParcel` | La parcela con su polígono, como la deja FIND_ROOFTOP: no hace falta añadir ese paso |
| `fullData.parcel` | Lo declarado: `areaM2`, `parcelClass`, `declared.building.use`, `.grossFloorAreaM2`, `.footprintM2`, `.year`, `declared.builtFraction`, `declared.pools.count`, `.areaM2` |

Úsalos en columnas de la tabla (`lead.referenceId`, `fullData.parcel.declared.building.use`…) y en `skipIfEmpty`/`successIf`.

**Créditos:** el barrido cobra **1 crédito por cada 10 parcelas** convertidas en lead. Lo caro son los pasos que vienen después, por parcela: un `GEO_LAYER` con SAM 3 (`vision`) cuesta unos **7 créditos por parcela** (5 por la llamada al modelo, 1 de base y 1 por el mapa), y el de revisión sin imágenes, 1–2. Piscinas + edificación + revisión: unos 15–16 por parcela. Coste máximo = `estimatedSweepCredits` + `estimatedCreditsPerLead × maxLeads`. Acota con `--max-leads` y filtros antes de lanzar: un barrido residencial puede dar miles de parcelas.

**Tiempo:** en zonas densas el barrido es lento. En una urbanización de Las Rozas, una tesela de 500 m (424 parcelas) tardó más de un minuto entre parcelas, edificios y piscinas, y un sector de 1 km, unos 4 minutos. En un polígono industrial, segundos por tesela.

#### Revisión del Catastro (piscinas y edificación): `satvolt-catastro`

La receta completa (filtros para chalets, los tres `GEO_LAYER` con sus `outputKey` obligatorios, la tabla, cómo leer los avisos, el histórico del PNOA, lo medido en Somosaguas y sus límites) está en la skill **`satvolt-catastro`**. Lo esencial:

- **Filtros para chalets:** `--parcel-classes urban --parcel-uses residential --parcel-min-area 600 --parcel-max-area 5000 --parcel-max-built-area 900 --parcel-tile 350` y `--max-leads`. Sin `--parcel-max-built-area` entran bloques de pisos con piscina comunitaria.
- **Pipeline:** «Piscinas (SAM 3)» `piscinas` → «Edificación (SAM 3)» `edificacion` → «Revisión catastro» `revision`; unos 15–16 créditos por parcela. El histórico (50–70) solo sobre las parcelas con aviso, lead a lead.
- **`GEO_LAYER`** no aparece en `catalog actions` (está oculto), pero se añade igual con `--steps` o `steps add`. Con el candidato `lead_parcel` mide dentro del polígono de la parcela y compara por posición con lo declarado (`fullData.parcel.declared.pools.polygons`, `.building.footprints`).

### Campaña desde un Excel (listado propio de empresas)

Cuando el usuario ya tiene las empresas (un CRM, un listado de un polígono, una feria), la campaña no busca en Maps: importa las filas del Excel como leads y les pasa el pipeline. Una fila = un lead. Se lee la **primera hoja** y las cabeceras van en la **fila 1**.

**1. Mira qué columnas hay** (no crea nada):

```bash
suntropy satvolt campaigns excel-preview empresas.xlsx --sample 10 --format human
```

Devuelve `headers`, `sampleRows` y `totalRows`. Identifica la columna del nombre comercial (obligatoria) y cómo localizar cada empresa: o una columna con coordenadas `"lat,lng"`, o las columnas que forman la dirección (calle, CP, municipio).

**2. Sin coordenadas, prueba la geocodificación** antes de pagar por todos los leads (cuesta una petición a Google por fila probada):

```bash
suntropy satvolt campaigns excel-geocode-test empresas.xlsx --columns "Dirección,CP,Municipio" --region Cantabria --sample 5 --format human
```

Cada fila sale con `query`, `success`, `coordinates` y `formattedAddress`. Si fallan varias, cambia el orden o añade columnas (municipio, provincia) o `--region`. No sigas con una muestra que no resuelve.

**3. Crea la campaña** con el pipeline de siempre (plantilla, campaña base o `--steps`):

```bash
suntropy satvolt campaigns create-from-excel empresas.xlsx --name "Clientes CRM · Cantabria" \
  --name-column Empresa --geocode-columns "Dirección,CP,Municipio" --region Cantabria \
  --phone-column Teléfono --url-column Web --email-column Email \
  --template "Industria" --max-leads 100
```

- Mapeo por flags (`--name-column`, `--coordinates-column`, `--geocode-columns`, `--address-columns`, `--phone-column`, `--url-column`, `--email-column`, `--type-column`, `--country`) o entero con `--mapping @mapping.json` (`{ "commercialName": {"column":"Empresa"}, "address": [{"column":"Calle"},{"literal":"Cantabria"}], ... }`).
- `--max-leads` importa solo las primeras N filas.
- La respuesta trae `leads` (filas importadas), `configuration`, `estimatedCreditsPerLead` y `warnings`. Queda en `queued`; `leadgen_show_campaign` y la tabla de exportación funcionan igual que en una campaña de Maps.

**Qué cambia respecto a una campaña de Maps:**

| | Maps | Excel |
|---|---|---|
| Pasos de entrada | SECTORIZE + FIND_LEADS | IMPORT_LEADS (gratis) y, con `--geocode-columns`, GEOCODE_ADDRESS (10 créditos por lead: resuelve la empresa a un sitio de Google Maps por nombre y dirección) |
| Área | Obligatoria | No hay; `--region` solo orienta la geocodificación |
| `extend` | Sí | No (`400 UNSUPPORTED_SOURCE`): los leads quedan fijados al crearla |
| Grupos de negocio | Filtran la búsqueda | No aplican |
| Email del Excel | — | `fullData.importMetadata.email`, usable en columnas y plantillas (`{{fullData.importMetadata.email}}`) |

Coste máximo = `estimatedCreditsPerLead × leads` (más 10 por lead si geocodifica). Enséñaselo al usuario en créditos y pide confirmación antes de `campaigns start`.

## Errores

Los errores salen por stderr como `{ error, status, message, details }`:

| status / código | Significado |
|---|---|
| 422 `VALIDATION_ERROR` | pasos o config inválidos. `details` lista `index`, `uid`, `action`, `field` y `message` de cada problema. |
| 400 `INVALID_AREA` | área mal formada o fuera de límites. |
| 400 `VALIDATION_ERROR` | `--execution-mode`, `--sectors-in-flight` (1–20) o un objetivo no válidos: clave desconocida o valor no positivo. |
| 400 `INVALID_EXCEL` | el Excel no tiene filas, o falta el nombre comercial o la forma de localizar cada fila (coordenadas o columnas a geocodificar). |
| 409 `CAMPAIGN_STARTED` | `config patch` con `--lead-source`, `--parcels` o `--parcel-*` sobre una campaña que ya empezó: el modo y los filtros de parcelas solo cambian en cola. |
| 400 `UNSUPPORTED_SOURCE` | `extend` sobre una campaña de Excel o copiada de otra: sus leads no se amplían. |
| 409 `INVALID_CAMPAIGN_STATE` | `start` sobre una campaña que no está en cola (hay que hacer `reset` antes); `pause` sobre una que no está en marcha; `unpause` sobre una que no está `paused`; `full-sweep` sobre una que no está en curso ni pausada; `pace` sobre una terminada o cancelada. |
| 409 `CREDIT_LIMIT_REACHED` | la campaña llegó a su techo de créditos: `unpause`, `extend`, `full-sweep` y `leads run-step` no se ejecutan hasta subirlo o quitarlo con `campaigns credit-limit`. `details` trae el techo, lo gastado y lo reservado. |
| 409 `LIMIT_REACHED` | la campaña alcanzó un objetivo: `unpause`, `extend` y `full-sweep` no se ejecutan hasta subirlo o quitarlo con `campaigns limits`. `details.limits` dice cuál. |
| 409 `INVALID_EXECUTION_MODE` | `full-sweep` o `pace` sobre una campaña que ya está en barrido completo. |
| 409 `PENDING_STEP`, `STEP_NOT_RUNNABLE` | no se puede reanudar; `message` explica por qué. |
| 409 `INSUFFICIENT_CREDITS` | la empresa no tiene saldo (`details.available`). Enséñale al usuario `suntropy satvolt credits packs`, dale la URL de `credits checkout <packId>` del pack que elija **para que pague él** (nunca pagues tú) y, cuando confirme, comprueba `credits balance` y repite el comando. |
| 409 `MONTHLY_SPEND_LIMIT_REACHED` | la empresa llegó a su límite de gasto mensual: lo sube el usuario desde la web. |
| 401 `TOKEN_EXPIRED` | renueva el token con `suntropy auth refresh`. |
| 401 `INVALID_KEY` | la clave `sun_` está revocada o caducada: pídele al usuario que apruebe un `suntropy auth login --web` nuevo. |
