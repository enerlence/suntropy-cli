Estudios de almacenamiento (baterías) desde la CLI: consumidores con o sin fotovoltaica, con las curvas reales de su contador (Datadis) o de su planta monitorizada (Suntropy Connect), la simulación de la batería con todos los modos de gestión y el optimizador que elige la batería. Mismo motor que la app.

Requiere `@enerlence/suntropy-cli` 0.31.0 o posterior (`suntropy battery-studies --help` debe listar `set-tariff` y `set-prices`). Funciona con la sesión o clave v1 (`auth set-key`) y con claves `sun_` (API v2). Toda la salida es JSON.

> **Si hay un estudio solar, la batería va dentro de él** con `suntropy studies batteries set <studyId> --battery-id <n>` (ver «Baterías en un estudio solar» en [[solar-study]]). No crees un estudio de baterías aparte ni hagas simulaciones a mano: para comparar baterías sobre ese estudio usa `battery-studies simulate|optimize --solar-study <studyId>`. Esta skill es para consumidores **sin** estudio solar en Suntropy.

Al crear o actualizar un estudio de baterías con la API V2 se aplican las peticiones de uso completadas con HTTP 2xx. El guardado consume cero soles. El primer desbloqueo para editarlo en la aplicación cuesta **1 sol** para toda la cuenta.

## Cuándo usar esta skill

- El usuario quiere saber si le compensa una batería, cuál y de qué capacidad («quiero hacer un estudio de baterías para esta planta»).
- Tiene placas (con o sin monitorización) **sin estudio solar en Suntropy** y quiere añadir batería, o no tiene placas y quiere aprovechar las horas baratas.
- Hay que meter en un estudio el consumo real de Datadis o de una planta monitorizada.

## Modelo mental

- **Estudio de baterías** (`battery-studies`): su id es el `batteryStudyId` (24 hex, el `_id` de Mongo), no el `idBatteryStudyMetadata` numérico.
- **Con o sin FV** (`hasSolarInstallation`). Sin FV el estudio no tiene paso de instalación y la batería sólo puede hacer arbitraje (cargar barato, descargar caro).
- **Modos de gestión** (estrategias): `selfConsumption` (guarda el excedente solar; necesita FV), `timeOfUse` (franjas: carga en horas baratas de la red), `solarTimeOfUse` (sol + franjas), `peakShaving` (recorta los picos para bajar la potencia contratada) y `optimal`, una **cota teórica** que conoce el futuro: nunca la propongas como modo real.
- Sin **tarifa y zona** (`set-tariff`) no hay periodos: sólo se puede calcular `selfConsumption`. `tariffPeriods: false` en la salida lo avisa. `peakShaving` necesita además potencia contratada y precios de potencia.
- **Todo se hace con comandos de `battery-studies`**: nunca escribas el JSON del estudio a mano ni uses `studies set …` (son de estudios solares en fichero y fallan con un estudio de baterías).
- Las curvas son `PowerCurve`: `{days:[{date:'YYYY-MM-DD', valuesList:{'1'..'24': kWh}}]}`, hora 1 = de 00:00 a 01:00. Nunca las leas ni las imprimas: van a fichero y de fichero al estudio.

## Receta: estudio de baterías de una planta monitorizada o de un suministro de Datadis

Sigue los pasos en orden. No termines hasta el paso 7.

### 1. Curvas reales (en segundo plano)

**Planta monitorizada** (el `plantId` sale de `suntropy connect plants`). Un año son ~13 lecturas al fabricante y tarda **de 1 a 4 minutos**: más que el límite de un comando del sandbox. **Lánzala siempre en segundo plano y sondea el log; nunca en primer plano:**

```bash
mkdir -p curvas
nohup suntropy consumption plant-curves <plantId> --from 2025-12-01 --to 2026-11-30 --out-dir curvas/ > curvas/plant-curves.log 2>&1 &
# mientras tanto, el paso 2. Después, cada 20-30 s:
tail -n 3 curvas/plant-curves.log
```

- En el log salen líneas `{"progress":"plant-curves","status":"started|working|done",…}`; la **última línea** es el resultado (JSON con `curves.consumption.file`, `curves.pv_yield.file`, `missingHours`…). Si es `{"error":true,…}`, ha fallado: dilo y no sigas con esas curvas.
- No la relances mientras siga `working`: gasta cupo del fabricante. Si la cortas, al relanzarla aprovecha lo ya leído (`daysFromCache`).
- Detalles de cada marca, cupos y `--fill synthetic`: «Curvas: detalles» más abajo.

**Suministro de Datadis** (sin planta, o planta sin medidor de consumo):

```bash
suntropy consumption datadis supplies [--authorized-nif <NIF del cliente>]
suntropy consumption datadis contract --supply <id>                 # tarifa y potencias contratadas: úsalas en el paso 4
suntropy consumption datadis curve --supply <id> --out curvas/consumption.json
```

### 2. Pedir al usuario lo que falte, en UN solo formulario

Mientras se leen las curvas, pide de una vez **sólo** lo que no sepas ya (no lo preguntes dato a dato ni inventes valores):

- Nombre del cliente (y NIF si lo quiere en el estudio).
- Tarifa de acceso (2.0TD, 3.0TD, 6.1TD…) y zona (península, Canarias, Baleares…). Con Datadis vienen en `contract`.
- Precios de la energía por periodo, en €/kWh sin impuestos (P1-P3 en 2.0TD, P1-P6 en 3.0TD/6.xTD).
- Compensación de excedentes (si tiene FV): modo (`gridSelling` = compensación simplificada, `virtualBattery`, `noInjection`) y precio en €/MWh (0,06 €/kWh = 60).
- Potencia contratada y precios de potencia (€/kW·día) sólo si quiere valorar `peakShaving`.
- Marca preferida de batería y presupuesto o precio, si los tiene.

### 3. Crear el estudio con el cliente y las curvas

```bash
suntropy battery-studies create --client-name "Nombre del cliente" [--tax-id B12345678] \
  --consumption curvas/consumption.json --production curvas/pv_yield.json    # sin FV: --no-solar
```

- Gasta un crédito. Devuelve el `batteryStudyId` y `missing` (lo que falta).
- Deja el consumo como **curva importada** en la app y el título «Estudio para <cliente> <fecha>», como la app.
- Si el estudio ya existe: `set-curves <id> --consumption … [--production … | --no-solar]` y `set-client <id> --client-name …`.

### 4. Tarifa, zona y precios

```bash
suntropy battery-studies set-tariff <id> --tariff 3.0TD --zone peninsula [--contracted '{"p1":15,"p2":15,"p3":15,"p4":15,"p5":15,"p6":20}']
suntropy battery-studies set-prices <id> --energy '{"p1":0.18,"p2":0.15,"p3":0.12,"p4":0.11,"p5":0.10,"p6":0.08}' \
  --excesses-mode gridSelling --excesses-price 60 [--power '{"p1":0.07,…}'] [--taxes 21]
```

- `set-tariff` primero: dice cuántos periodos hay y quita los precios de periodos que la tarifa no tiene. Tarifa y zona por nombre o id (13=2.0TD, 14=3.0TD; zona 1=Península).
- `set-prices` guarda la energía en `energyPrices` (€/kWh), la potencia en `powerPrices` (€/kW·día) y el excedente en `economicResults.excessesBuyPrice` (€/MWh), que es lo que leen el motor y la app. Rechaza precios en €/MWh donde van €/kWh y al revés.
- Las dos salidas traen `missing` si falta algo imprescindible: complétalo antes de optimizar. `forPeakShaving` (potencia contratada y precios de potencia) sólo hace falta para valorar `peakShaving`.

### 5. Optimizar, una vez

```bash
suntropy battery-studies optimize --study <id>      # --criterion payback si el usuario prioriza el retorno
```

- **Siempre `--study <id>`**, no `--file`: el estudio guardado ya tiene curvas, tarifa y precios.
- Tarda **10-20 s o más** (un año hora a hora por cada capacidad). Si el sandbox corta, lánzalo con `nohup … > optimize.log 2>&1 &` y sondea, como en el paso 1. **No lo repitas en bucle**: es pesado en el servidor.
- Salida: `optimal.capacity` (kWh), `optimal.strategy` y `optimal.value` (€/año con `annualSavings`), `inventory[]` (baterías del inventario de esa capacidad, −10 %/+25 %) y, si no hay, `catalog[]` (tres sugerencias del catálogo con `item.catalogId`).

### 6. Elegir la batería

1. **Marca preferida**: búscala en el catálogo; `inInventory`/`inventoryId` dicen si ya está en el inventario (también las importadas antes):
   ```bash
   suntropy inventory catalog search batteries --brand sigenergy --min-power <0,6×óptima> --max-power <1,5×óptima>
   ```
   Si no hay marca preferida, usa `inventory[]` del paso 5 o, si está vacío, una de `catalog[]`.
2. Si la elegida no está en el inventario, impórtala: `suntropy inventory catalog import batteries <catalogId>` → su id es `item.batteryId`.
3. Simula cada candidata (2-3 como mucho) con su id del inventario:
   ```bash
   suntropy battery-studies simulate --study <id> --battery-id <batteryId> [--capacity <kWh si es modular>] [--cost <€>]
   ```
   Si una devuelve 404 «Battery not found in the inventory», ver «Errores frecuentes».
4. Guarda la elegida con capacidad, estrategia (la `selectedStrategy` de su simulación) y coste si se conoce:
   ```bash
   suntropy battery-studies set-battery <id> --battery-id <batteryId> [--capacity <kWh>] --strategy timeOfUse [--cost 6200]
   ```

### 7. Verificar antes de terminar

```bash
suntropy battery-studies get <id> --summary
```

Tiene que salir `complete: true` (nombre del cliente, curvas, tarifa, zona, precios de la energía, batería, capacidad y estrategia). Si sale `missing`, complétalo. **Nunca dejes el estudio sin batería, capacidad y estrategia.**

### 8. Qué decir al usuario

- El **ahorro anual del modo recomendado** (`selectedStrategy` de la simulación de la batería elegida), en euros, con la batería y su capacidad. Compáralo con uno o dos modos más. El `optimal`, si lo nombras, como «máximo teórico», nunca como ahorro esperado.
- Con FV, que el ahorro de guardar excedente es la diferencia entre lo que cuesta la energía de la red y lo que ya le pagaban por ese excedente: la batería no ahorra el precio entero de cada kWh guardado.
- Sin FV, explica el arbitraje: la batería se carga en horas baratas y se usa en las caras. Si `chargeFromGridKwh` es alto, es lo esperado.
- Si el precio es estimado (`estimatedPrice: true`, 500 €/kWh por defecto), dilo al dar el retorno y pide el precio real para afinarlo (`set-battery --cost`).
- Si las curvas tienen horas estimadas o faltan días (`missingHours`, `partial`, `synthetic`), dilo.
- Que el estudio está guardado y se puede abrir en la app (el nombre del estudio).

## Comandos del estudio

```bash
suntropy battery-studies list
suntropy battery-studies get <id> --summary                # resumen: lo guardado y lo que falta (missing)
suntropy battery-studies get <id> --out estudio.json       # el documento completo, a fichero
suntropy battery-studies create --client-name … --consumption … (--production … | --no-solar)
suntropy battery-studies set-client <id> --client-name … [--tax-id …] [--email …] [--phone …] [--cups …]
suntropy battery-studies set-tariff <id> --tariff 2.0TD --zone peninsula [--contracted '{"p1":5.75,"p2":5.75}']
suntropy battery-studies set-prices <id> --energy '{…}' [--power '{…}'] [--excesses-mode …] [--excesses-price <€/MWh>] [--taxes 21]
suntropy battery-studies set-curves <id> --consumption consumo.json [--production curvas/pv_yield.json | --no-solar]
suntropy battery-studies set-battery <id> --battery-id <n> [--capacity <kWh>] [--strategy timeOfUse] [--cost <€>]
suntropy battery-studies save <id> --file estudio.json     # el documento entero (sólo si no hay comando para el cambio)
```

Los `set-*` leen el estudio guardado, cambian sólo eso, borran los resultados (los recalcula la app al abrirlo) y guardan.

## Simular y optimizar: detalles

```bash
suntropy battery-studies simulate --study <id> --capacity 10                    # batería teórica
suntropy battery-studies simulate --study <id> --battery-id 5 --cost 4500
suntropy battery-studies simulate --solar-study <solarStudyId> --battery-id 5   # sobre un estudio solar (luego studies batteries set)
suntropy battery-studies optimize --study <id> --criterion payback              # el retorno más corto
suntropy battery-studies optimize --study <id> --criterion annualSavings --goal meet --threshold 300
suntropy battery-studies optimize --study <id> --mode inventory                 # ordena las baterías del inventario
```

- `simulate` devuelve `annualSavingsByStrategy`, `selectedStrategy` (la que usaría la app) y las cifras clave del modo elegido; `unavailable` dice por qué falta un modo (`noProduction`, `noTariff`, `noContractedPower`).
- `optimize --mode capacity` (por defecto) prueba capacidades desde 2,5 kWh y elige la mejor (con `maximize`, la más pequeña que llega al 98 % del mejor valor; en el retorno, el más corto).
- Criterios: `annualSavings`, `payback` (necesita precio: el del inventario o 500 €/kWh estimado, marcado `estimatedPrice`), `selfConsumptionPercentage`, `selfConsumptionDays`, `excessTotal` (los tres últimos sólo con FV).

## Curvas: detalles

### Datadis

- `--from/--to` (hasta 400 días). Por defecto, el último año.
- `--measure consumption` (por defecto) es lo que consume la casa: lo comprado a la red **más el autoconsumo** si la distribuidora lo da. Si la salida trae una nota de que hay excedentes sin autoconsumo, la curva es sólo la red: díselo al usuario (el consumo real es mayor).
- Mira `missingHours`: muchas horas sin dato significan que la distribuidora no ha publicado; avísalo.
- Si no aparece el suministro de un cliente: tiene que autorizar el NIF de la cuenta en datadis.es > Autorizaciones, y hay que pasar su NIF en `--authorized-nif`.

### Planta monitorizada

- Lee el fabricante de mes en mes (~13 lecturas por año, mismos cupos que `connect energy`).
- Si una métrica sale `available: false`, la planta no la mide (p. ej. sin medidor de consumo): usa Datadis para el consumo.
- Huawei (FusionSolar) da las horas de un día por llamada (un año son ~365 lecturas y su cupo diario es pequeño) y sus horas de planta no traen consumo (sólo producción, vertido y autoconsumo; el consumo por horas está en el contador de red). Para el consumo de una planta Huawei, mejor Datadis; si no hay Datadis, usa `--fill synthetic`.
- Si se acaba el cupo, la salida trae `partial: true`, `daysFromCache` y `missingDays` (a 0 en la curva) y `retryAfterSeconds`: no la uses como un año completo.

#### Horas que faltan, reconstruidas: `--fill synthetic`

```bash
nohup suntropy consumption plant-curves <plantId> --from 2025-01-01 --to 2025-12-31 --metrics consumption,pv_yield --fill synthetic --out-dir curvas/ > curvas/plant-curves.log 2>&1 &
# sin coordenadas en la planta: --lat 43.40 --lon -3.87
```

- Lee los **totales diarios reales** (baratos) y las horas que haya; Suntropy reconstruye las horas que faltan de `consumption` y `pv_yield` para que **cada día sume su total medido**. Las horas reales no se tocan.
  - Consumo: con la forma de los días reales por horas y la temperatura. En Huawei, esos días salen del contador de red (12 días de muestra repartidos por el año). Sin contador ni días reales, el perfil de consumo estándar; nunca por debajo del autoconsumo de cada hora si la planta no tiene batería.
  - Producción: con la irradiancia de cada hora en la ubicación.
- En Huawei las horas salen sólo de lo ya leído (no gasta cupo por horas).
- La salida dice qué es estimado: `synthetic: true`, `syntheticNote` y, en cada curva, `synthetic` (`realDays`, `syntheticDays`, `estimated` en tramos, `methods`, `daysWithoutDailyTotal`). Red y batería no se reconstruyen.
- **Avisa siempre al usuario** de que la curva horaria es estimada a partir de los totales diarios reales (qué días y de qué magnitud), con palabras normales: «reparto horario estimado por el modelo de Suntropy». La energía de cada día y del año es real.
- Si sale el aviso «could not be estimated», las curvas sólo tienen las horas reales (las que faltan a 0): no las uses como un año completo.

## Errores frecuentes

- **`studies set tariff|prices|economics …` sobre un estudio de baterías**: no aplica (son comandos de ficheros de estudio solar; la CLI lo rechaza con «is a battery study, not a solar study»). Usa `battery-studies set-tariff`, `set-prices`, `set-client` sobre el `batteryStudyId`. No copies `metadata` ni `solarStudyProgress` de un `studies init` para forzarlo.
- **`simulate --battery-id <n>` → 404 «Battery not found in the inventory»**: comprueba que existe y de quién es con `suntropy inventory batteries get <n>`. Si no existe, impórtala del catálogo (`inventory catalog import batteries <catalogId>`) y usa el `item.batteryId` que devuelve. Si existe y es una importada del catálogo, era un fallo del servidor (ya corregido: con el arreglo desplegado las importadas se simulan bien); prueba otra vez tras reimportarla y, si sigue, simula con `--capacity <kWh>` (batería teórica de la misma capacidad), guarda la batería con `set-battery` (que sí la encuentra) y avisa al usuario de que la simulación es con una batería genérica de esa capacidad.
- **Comandos largos cortados por el sandbox** (~110 s): `plant-curves` de un año y, a veces, `optimize`. En segundo plano con `nohup … > log 2>&1 &` y sondeo del log; nunca relances uno que sigue en marcha.
- **`optimize` en bucle o con `--file`**: es pesado en el servidor. Una vez por estudio, con `--study <id>`, después de dejar tarifa y precios; para comparar baterías concretas usa `simulate`.
- **Paso Consumo en «Consumo por periodos» con P1-P6 vacíos en la app**: el estudio se creó sin decir que el consumo es una curva importada. `set-curves <id> --consumption <fichero>` lo deja bien.
- **Precio de excedentes en €/kWh** (0,06) donde van €/MWh (60), o precios de energía en €/MWh: `set-prices` lo rechaza; corrige las unidades.
