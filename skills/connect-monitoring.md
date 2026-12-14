Monitorización de inversores con Suntropy Connect desde la CLI: dar de alta o iniciar sesión al usuario sin contraseña, conectar sus cuentas de fabricantes (FusionSolar, SEMS, iSolarCloud, Deye Cloud, SolisCloud, Enlighten, Growatt, Fronius Solar.web) y leer plantas, energía, equipos y alarmas de todas las marcas a la vez.

Requiere `@enerlence/suntropy-cli` ≥ 0.19.0 (`npx @enerlence/suntropy-cli …` si no está instalada). Toda la salida es JSON; los errores salen por stderr con un `code` estable y, cuando hay siguiente paso, un campo `next` con el comando exacto.

Las consultas de `suntropy connect` van directamente a Connect. Las plantas y los análisis se facturan según las tarifas de Connect. Si la integración usa la ruta pública `/v2/connect/monitoring/…` con una clave V2, cada petición que termina con HTTP 2xx consume 0,005 € del mismo saldo mensual de 5 €. [Consumo y facturación](https://docs.suntropy.ai/usage)

## Cuándo usar esta skill

- El usuario quiere saber cómo van sus plantas, por qué una no produce, qué alarmas tiene o cuánto ha generado.
- Quiere programar informes de producción y consumo, ajustar destinatarios, cambiar exclusiones por marca o salud, o pausar los envíos.
- Quiere vigilar alarmas de inversores o recibir avisos.
- Quiere conectar su cuenta de un fabricante a Suntropy.
- Quiere usar Suntropy Connect desde Claude Code, Codex, Cursor, Claude o ChatGPT (`suntropy mcp add`).

`suntropy connect` habla con el gateway de Suntropy Connect, no con la API de estudios: su sesión es aparte de `suntropy auth`. No hace falta `auth set-key` para nada de lo de aquí.

## 1. Sesión: alta o login sin contraseña

Comprueba primero si ya hay sesión:

```bash
suntropy connect status
```

Si `authenticated` es `false`, pide al usuario su correo y usa el **código por correo** (lo más cómodo cuando el agente corre en una terminal):

```bash
suntropy connect login --email ana@instaladora.es
# → {"status":"code_sent", "next":"suntropy connect login --code <código>"}
```

- Si el correo no tiene cuenta en Suntropy, se crea sin contraseña (Suntropy Starter + Suntropy AI, con la prueba de 7 días de Connect si es elegible). La respuesta es la misma tenga o no cuenta.
- Dile al usuario: «Te ha llegado un código de 6 dígitos a tu correo; dímelo». Luego:

```bash
suntropy connect login --code 482913
# → {"authenticated":true, "trial":{…}?, "next":"suntropy connect summary"}
```

- El usuario también puede pulsar «Aprobar acceso» en el correo; en ese caso: `suntropy connect login --continue`.
- La contraseña o el acceso con Google los configura después en https://app.suntropy.ai («He olvidado mi contraseña»).

Alternativa sin correo: **enlace y código**.

```bash
suntropy connect login
# → {"status":"pending","verificationUriComplete":"https://app.suntropy.ai/authorize-connector?user_code=…","userCode":"WXYZ-3467"}
```

Da el enlace al usuario y pídele que compruebe que el código coincide y apruebe. Luego `suntropy connect login --continue` (espera unos 2 minutos; si sigue `pending`, vuelve a ejecutarlo). El código vale 30 minutos.

### Errores del login

| `code` | Qué hacer |
|---|---|
| `invalid_code` | Código mal copiado: pídeselo otra vez (`attemptsLeft` dice cuántos intentos quedan). |
| `expired_token` / `too_many_attempts` | El código ya no vale: `suntropy connect login --email <correo>` manda otro (máximo 3 correos por login y por dirección y hora). |
| `rate_limited` | Demasiados correos: espera o usa el enlace (`connect login` sin `--email`). |
| `invalid_email` | Comprueba el correo con el usuario. |
| `licence_inactive` | El código era bueno, pero la cuenta (ya existente) no tiene licencia de Connect. Da al usuario `verificationUriComplete`: allí empieza la prueba de 7 días (`trialEligible: true`) o contrata, y aprueba. Después, `suntropy connect login --continue`. |
| `access_denied` | El usuario denegó el acceso. No insistas sin preguntarle. |

La sesión se renueva sola. Si un comando responde `session_expired`, `unauthorized` o `not_logged_in`, repite el login (el usuario puede haber revocado el acceso en Suntropy).

Nunca pidas al usuario su contraseña de Suntropy ni la de un fabricante para el login.

## 2. Leer la monitorización

Empieza siempre por el resumen: una respuesta por cuenta conectada con plantas sanas, con fallo y desconectadas, kWp y energía de hoy y del mes.

```bash
suntropy connect summary
```

Luego profundiza sólo en lo necesario:

```bash
suntropy connect connections                       # cuentas y por qué falla una
suntropy connect plants --query "Pérez"            # buscar en vez de paginar
suntropy connect plant-status <plantId> <plantId>  # TODAS las que necesites en una llamada (hasta 100)
suntropy connect energy <plantId> --metric pv_yield --granularity day --from 2026-11-01 --to 2026-11-09
suntropy connect power-curve <plantId> --date 2026-11-09
suntropy connect devices <plantId>
suntropy connect device-realtime <deviceId> <deviceId>
suntropy connect device-history <deviceId> --from 2026-11-09T00:00:00+01:00 --to 2026-11-10T00:00:00+01:00
```

Reglas (los fabricantes racionan sus APIs por cuenta):

- **Pide muchas plantas o equipos en una sola llamada**, nunca de uno en uno.
- No repitas la misma pregunta: las respuestas traen `freshness.ageSeconds` y repetir antes devuelve lo mismo.
- Un error de cuota dice cuándo reintentar: no lo repitas en bucle.
- Si una cuenta falla, las demás responden y el fallo viene en `issues`: cuéntaselo al usuario, no concluyas que no tiene plantas.
- `energy` da **una métrica por llamada** (`pv_yield`, `consumption`, `grid_export`, `grid_import`, `self_consumption`, `battery_charge`, `battery_discharge`…). Lo que la planta no mide es `null`, no cero.
- `openUrl` de una planta es su página en el portal del fabricante: dásela tal cual; si es `null`, no construyas una.
- Habla de **paneles**, nunca de «placas».

### ¿Produce lo que debe? ¿Qué va a producir, consumir y verter? (`connect forecast`, desde 0.20.0)

Un solo comando hace todo el pronóstico de una planta con TimesFM 3.0, como la tarjeta «Pronóstico de producción» de Suntropy:

```bash
suntropy connect forecast <plantId>                    # backtest: últimos 30 días predichos sin verlos frente a lo real
suntropy connect forecast <plantId> --mode forecast    # próximos 7 días (--horizon hasta 16)
suntropy connect forecast <plantId> --mode forecast --horizon 14 --days   # + detalle día a día
```

Necesita **las dos sesiones**: la de Connect (datos de la planta) y `suntropy auth` (el modelo corre en la API de Suntropy). Coordenadas: las da el gateway; si no, `--lat/--lon`. Pide 3-4 series diarias de dos años (una llamada por métrica): no lo repitas para la misma planta en el mismo rato.

Cómo leerlo:
- `production.expectedKwh` — TimesFM con la irradiación de cada día (en backtest, sin haber visto la ventana). `realKwh`, `ratio` y `anomalyDays` solo en backtest: `ratio` < 0,85 o días anómalos seguidos = revisar (alarmas, `device-realtime`).
- `production.lastYear` — referencia **sin modelo**: irradiación × kWh/MJ que rindió la planta en las mismas fechas del año pasado. Si TimesFM dice que va bien pero `lastYear.ratio` sale bajo, es una pérdida lenta (suciedad, sombra, un string) que el modelo ha ido dando por buena. En `forecast`, si `expectedKwh` es mucho menor que `lastYear.expectedKwh`, el modelo ha visto una parada reciente: la previsión supone que sigue parada.
- `consumption` (`null` sin contador) — `expected` (TimesFM, dos años de consumo diario), `reference` (media del mismo periodo del año pasado o del mes anterior) y, en backtest, `real` con `vsModel`/`vsReference`. Si TimesFM y la referencia discrepan mucho, fíate más de la referencia del año pasado y dilo.
- `consumption.balance` — autoconsumo estimado = `overlapFactor` × min(producción, consumo) cada día (el factor es lo que se autoconsumió en la referencia: coincidencia con las horas de sol y batería); `surplusKwh` = excedente a red; `gridImportKwh` = comprado a red; `selfConsumptionRate` y `coverage`. En backtest, `real` al lado: autoconsumo real muy por debajo con consumo normal → el consumo se ha ido a la noche, o la batería/limitación de vertido/contador.

Para una curva cualquiera (un estudio, una serie horaria, otra métrica), `suntropy curves forecast`: ver [[curve-forecast]].

### Análisis con predicciones de una planta: `connect analysis` (desde 0.21.0)

El análisis que hace Suntropy en la tarjeta «Pronóstico de producción», en una sola respuesta: se calcula en Suntropy y se guarda una semana. Solo hace falta la sesión de Connect: no hace falta `suntropy auth`.

```bash
suntropy connect analysis <plantId>                    # salud, hallazgos, día a día y, con contador, consumo + curva del día + causa guardada
suntropy connect analysis <plantId> --refresh          # recalcularlo (30-60 s, unos céntimos): solo si piden cifras frescas
suntropy connect analysis <plantId> --estimate-cause   # estimar la causa del cambio de consumo (Huawei: 5 llamadas de su historial; otras, 3)
suntropy connect analysis <plantId> --no-curve         # sin la curva del día (no pide el consumo por horas al fabricante)
suntropy connect pins | pins add|remove|set <ids…>     # plantas fijadas arriba en Monitorización (10 como mucho)
```

`consumption.dailyCurve` y `consumption.cause` solo vienen si la planta tiene contador.

Cómo evaluarlo, en este orden:
1. **¿Me fío de los datos?**
   - `dataRange.daysWithData` y `fullYear`: con menos de un año el 30 % histórico no existe.
   - `health.confidence`; `health.insufficientHistory`, que con menos de 60 días es «no se sabe».
   - `meta.generatedAt` y `meta.cached`: la edad del análisis.
2. **Producción:**
   - `health.score`: bien ≥ 85, revisar 60-84, mal < 60. Topes: 40 si sigue parada y 80 si faltan datos recientes (`health.caps`).
   - `health.recent` bajo con `historical` normal → un problema reciente. `recent` normal con `historical` bajo → pérdida lenta (suciedad, sombra, un string), que el modelo ha ido dando por buena.
   - `findings`: `stop`, `drop`, `no_data` (sin dato no es sin producción) y `degradation`, con los kWh perdidos.
   - En `days`, una anomalía suelta suele ser una nube; dos días seguidos o más, un episodio real. Mira `irradiationMJ` del día.
   - `lastYear.ratio`: la referencia sin modelo.
3. **Consumo** (`consumption`, `null` sin contador):
   - `balance`: diferencia del real frente a lo estimado; ±10 % normal, ±25 % revisar, más es anomalía.
   - El consumo diario de TimesFM sale casi plano: juzga el **total**, no los días.
   - `change.status`, `perDayKwh`, `onset`, `hypothesis`. Con `fit` < 0,15 el consumo es muy irregular: con cautela. `seasonal` son cambios con el frío o el calor que pueden compensarse en el año.
   - `weekly.pattern` es el reparto entre días.
   - Una anomalía reciente (`balance`) con `change.status: no_change` es un cambio reciente que aún no pesa en el año: no son contradictorios.
4. **Curva del día** (`consumption.dailyCurve`): solo cambios de forma (`night_load`, `evening_load`, `base_load_up/down`, `more/less_at_solar_hours`), frente a la misma semana del año pasado. `unavailable` en Huawei, Solis y Fronius.
5. **Causa** (`consumption.cause`):
   - Es una **estimación** por la forma de la curva de 5 minutos. Cada causa trae `confidence` y `evidence`. Cítalas: «bloque estable de 7,2 kW de 1:10 a 3:00 → coche con cargador de 7,4 kW» o «38 ciclos de termostato de 1,3 kW en 18 h + fondo 0,22 → 0,93 kW → calefacción eléctrica».
   - Sin `--estimate-cause` solo trae la guardada; `not_computed` dice cuántas llamadas costaría estimarla.
   - Si sale `partial: true` (el fabricante cortó por cupo), falta la comparación: vuelve a estimarla en un rato.
   - No vuelvas a estimar lo que ya está guardado.

Herramientas que no tienen comando propio: `suntropy connect tools` las lista y `suntropy connect call <herramienta> --args '{…}'` las llama.

## 3. Alarmas

```bash
suntropy connect alarms                                  # abiertas, las más graves primero
suntropy connect alarms --min-severity major --unread-only
suntropy connect alarms --plant <plantId> --state all --from 2026-11-01T00:00:00Z
suntropy connect alarms watch get                        # qué marcas se vigilan
suntropy connect alarms watch set --enabled true --provider all
```

- Sin vigilancia, las alarmas se leen en directo: sólo las abiertas ahora, sin histórico ni leído/no leído. Con vigilancia, Suntropy las lee cada 10-30 min y guarda 30 días de historial.
- **Confirma con el usuario antes de `watch set`**: desactivarla borra las alarmas guardadas de esa marca.
- Cada alarma trae `plantId` y, si se sabe, `deviceId`: úsalos directamente en `plant-status`, `device-realtime` o `device-history`.
- Paginado: pasa `nextCursor` como `--cursor`.

## 4. Conectar una cuenta de un fabricante

Si `summary` o `connections` no muestran la marca que espera el usuario, hay que conectarla.

**Por enlace (recomendado: el agente no ve las credenciales):**

```bash
suntropy connect add huawei --label "Cliente Pérez"
# → {"id":"…","url":"https://app.suntropy.ai/configuration/suntropy-connect/connectors?add=huawei&link=…","expiresAt":"…","next":"suntropy connect link-status <id>"}
```

Da `url` (o `authorizeUrl` si viene: Sungrow y Enlighten se autorizan en la web del fabricante) al usuario. Vale 15 minutos y un solo uso. Después:

```bash
suntropy connect link-status <id> --wait     # pending → done (con connectionId) o expired
```

**Directa (sólo si el usuario te da los datos y prefiere no abrir el enlace):**

```bash
suntropy connect catalog huawei               # campos, cuáles son secretos y dónde se sacan
suntropy connect add huawei --field host=eu5.fusionsolar.huawei.com --field username=api-user --field password
```

- Un `--field` sin valor se pide oculto por la terminal; sin terminal, se lee una línea por secreto de stdin (`printf '%s\n' "$CLAVE" | suntropy connect add …`). **No pongas secretos en la línea de comandos** ni los repitas en tu respuesta.
- `link_only`: la marca sólo admite enlace. `insufficient_scope`: el usuario no dio permiso para altas directas; usa el enlace. `provider_rejected`: el fabricante rechaza las credenciales; revísalas con el usuario (o usa el enlace). `missing_fields`: faltan campos (te dice cuáles).
- Borrar cuentas no se puede desde aquí: sólo el usuario, en Suntropy.

Tras conectar, las plantas aparecen en `suntropy connect plants` (en FusionSolar, el dueño de la planta tiene que aceptar el «acceso API» en su app; pueden tardar unas horas).

## 5. Usar Connect desde un cliente de IA (MCP)

Si el usuario quiere preguntar a su asistente sin la CLI:

```bash
suntropy mcp add --client claude-code   # ejecuta `claude mcp add --transport http …`; luego /mcp → autenticar
suntropy mcp add --client codex         # `codex mcp add … --url …`; luego `codex mcp login suntropy-connect`
suntropy mcp add --client cursor        # escribe ~/.cursor/mcp.json; luego Settings > MCP > login
suntropy mcp add --client claude-ai     # enlace que abre el alta del conector en Claude, ya relleno
suntropy mcp add --client chatgpt       # pasos (modo desarrollador, plan de pago)
```

`--print` devuelve el comando o la configuración sin tocar nada; `--brand huawei` añade el MCP de una sola marca. El cliente pide el login de Suntropy la primera vez que lo usa.

## 6. Informes periódicos de producción y consumo

Se gestionan en **Configuración → Suntropy Connect → Informes periódicos**. Se necesita un administrador o superadministrador de la cuenta y una versión con `suntropy connect reports --help`. Utiliza la sesión de Connect.

```bash
suntropy connect reports list
suntropy connect plants --query "Cubierta"
echo '{"name":"Producción mensual","frequency":"month","day":3}' | suntropy connect reports create --file -
suntropy connect reports get "$ID"
suntropy connect reports preview "$ID" --file cambios.json
suntropy connect reports update "$ID" --revision "$REV" --file cambios.json
suntropy connect reports preview "$ID"
```

Usa el `id` devuelto como `ID` y la última `revision` como `REV`. El archivo contiene únicamente los campos a modificar, sin envoltorio `changes`. También se admite `--file -` por entrada estándar. Ejemplo de `cambios.json` con datos ficticios que debes sustituir por los de la cuenta.

```json
{
  "templateId":"0123456789abcdef01234567",
  "all":false,
  "included":["huawei:cuenta:NE=123"],
  "minimum":70,
  "subject":"Informe de {{planta}}",
  "body":"Adjuntamos el informe de {{periodo}}."
}
```

- `templateId` identifica una plantilla **guardada** de tipo `connectReport`. Usa su ID real, distinto del ID de la programación.
- `frequency` admite `week`, `month`, `quarter` o `year`. `day` va de 1 a 7 de lunes a domingo para semanas y de 1 a 28 para el resto. `time` usa HH:mm y `zone` un huso IANA. Por defecto se envía el día 3 de cada mes a las 09:00 de `Europe/Madrid` y cubre el periodo anterior cerrado.
- `all:true` incluye también futuras plantas. Con `all:false` usa `included`. Las listas `excluded` (plantas) y `brands` (marcas excluidas, campo `provider`) prevalecen. Cada lista enviada sustituye a la anterior.
- `minimum` es un entero de 0 a 100 inclusive. Si se exige una nota y falta, ha caducado o está por debajo del umbral, se omite la planta sin cargo. `null` desactiva el filtro.
- El correo de cada planta se guarda una vez y vale para todos los informes. Consúltalo con `suntropy connect reports contacts` y cámbialo con `suntropy connect reports set-contacts --file correos.json`, que asocia el ID completo de cada planta con su lista de correos, por ejemplo `{"huawei:cuenta:NE=123":["cliente@example.org"]}`. Cada lista sustituye a la anterior, `[]` la vacía y las demás plantas no cambian. Se aplica al momento, también a los informes activos: confirma antes las direcciones con el usuario.
- `contacts` dentro de una programación es solo para excepciones: destinatarios distintos en ese informe. `[]` deja de enviar esa planta en ese informe y `null` vuelve al correo de la planta. `copy` admite una copia interna y `replyTo` una dirección de respuesta. Una planta sin destinatario principal se omite.
- `smtp:false` utiliza las notificaciones de Suntropy y `true` utiliza el SMTP ya configurado en la cuenta. Nunca pidas contraseñas. El correo usa `subject`, `body`, `company`, `accent` en formato `#RRGGBB` y `footer`. El mensaje y el asunto admiten `{{planta}}`, `{{marca}}`, `{{desde}}`, `{{hasta}}` y `{{periodo}}`.
- `language` (`es`, `en`, `fr`, `it`, `pt`, `pt-BR`, `cat` o `de`) fija el idioma de las fechas del correo. Indícalo siempre y escribe `subject` y `body` en ese idioma, que debe ser el del destinatario. El PDF sale en el idioma de su plantilla, así que elige una en el mismo idioma.

Los borradores se crean pausados. La vista previa muestra el periodo, elegibilidad, motivos y `estimatedCents` sin guardar ni enviar. Confirma con el usuario plantas, calendario, destinatarios y coste antes de activar o editar una programación activa. El primer envío aceptado cuesta **0,05 € por planta y periodo** aunque haya varias direcciones. Protege las direcciones devueltas por `get`.

- Para activar tras la confirmación usa `suntropy connect reports activate "$ID" --revision "$REV" --confirm`.
- Para editar una programación ya activa añade `--confirm-active` a `update` tras revisar la simulación.
- Para pausar usa `suntropy connect reports pause "$ID" --revision "$REV"`.
- Actualiza `REV` con cada respuesta. Ante un conflicto, vuelve a leer y compara los cambios. Si `enabled` es falso, la entrega está deshabilitada.

## Referencia rápida

| Comando | Para qué |
|---|---|
| `connect login [--email] [--code] [--continue]` | Alta o login sin contraseña |
| `connect status` · `connect logout` | Sesión (sin tokens) |
| `connect summary` | Resumen por cuenta: empieza aquí |
| `connect connections` | Cuentas conectadas y errores |
| `connect plants [--query] [--provider] [--limit] [--offset]` | Plantas |
| `connect plant-status <ids…>` | Estado en tiempo real |
| `connect energy <id> --metric --granularity [--from --to \| --last-hours]` | Serie de energía |
| `connect power-curve <id> --date` | Curva de potencia de un día |
| `connect forecast <id> [--mode backtest\|forecast] [--horizon] [--days]` | Producción, consumo, autoconsumo y excedente esperados (TimesFM) |
| `connect analysis <id> [--refresh] [--estimate-cause] [--no-curve]` | Análisis con predicciones: salud de la producción, hallazgos, día a día, consumo, curva del día y causa estimada |
| `connect pins [add\|remove\|set <ids…>]` | Plantas fijadas en Monitorización |
| `connect devices <id>` · `device-realtime <ids…>` · `device-history <id> --from --to` | Equipos |
| `connect alarms [filtros]` · `alarms watch get\|set` | Alarmas y vigilancia |
| `connect add <marca> [--label] [--wait] [--field k=v…]` · `link-status <id>` · `catalog [marca]` | Conectar cuentas |
| `connect tools` · `connect call <herramienta> --args` | MCP en crudo |
| `mcp add --client …` | MCP en un cliente de IA |

Opciones globales que aplican: `--profile` (cada perfil tiene su sesión de Connect), `--format`, `--fields`, `--verbose` (sólo método, URL y estado; nunca tokens ni credenciales). `SUNTROPY_CONNECT_TOKEN` sustituye a la sesión guardada; `connect --gateway <url>` o `SUNTROPY_CONNECT_GATEWAY` cambian de gateway.
