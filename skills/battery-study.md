Estudios de almacenamiento (baterías) desde la CLI: consumidores con o sin fotovoltaica, con las curvas reales de su contador (Datadis) o de su planta monitorizada (Suntropy Connect), la simulación de la batería con todos los modos de gestión y el optimizador que elige la batería. Mismo motor que la app.

Requiere `@enerlence/suntropy-cli` con `battery-studies` (`suntropy battery-studies --help`). Funciona con la sesión o clave v1 (`auth set-key`) y con claves `sun_` (API v2). Toda la salida es JSON.

> **Si hay un estudio solar, la batería va dentro de él** con `suntropy studies batteries set <studyId> --battery-id <n>` (ver «Baterías en un estudio solar» en [[solar-study]]). No crees un estudio de baterías aparte ni hagas simulaciones a mano: para comparar baterías sobre ese estudio usa `battery-studies simulate|optimize --solar-study <studyId>`. Esta skill es para consumidores **sin** estudio solar en Suntropy.


Al crear o actualizar un estudio de baterías con la API V2 se aplican las peticiones de uso completadas con HTTP 2xx. El guardado consume cero soles. El primer desbloqueo para editarlo en la aplicación cuesta **1 sol** para toda la cuenta.

## Cuándo usar esta skill

- El usuario quiere saber si le compensa una batería, cuál y de qué capacidad.
- Tiene placas (con o sin monitorización) **sin estudio solar en Suntropy** y quiere añadir batería, o no tiene placas y quiere aprovechar las horas baratas.
- Hay que meter en un estudio el consumo real de Datadis o de una planta monitorizada.

## Modelo mental

- **Estudio de baterías** (`battery-studies`): su id es el `batteryStudyId` (24 hex, el `_id` de Mongo), no el `idBatteryStudyMetadata` numérico.
- **Con o sin FV** (`hasSolarInstallation`). Sin FV el estudio no tiene paso de instalación y la batería sólo puede hacer arbitraje (cargar barato, descargar caro).
- **Modos de gestión** (estrategias): `selfConsumption` (guarda el excedente solar; necesita FV), `timeOfUse` (franjas: carga en horas baratas de la red), `solarTimeOfUse` (sol + franjas), `peakShaving` (recorta los picos para bajar la potencia contratada) y `optimal`, una **cota teórica** que conoce el futuro: nunca la propongas como modo real.
- Sin **tarifa y zona** en el estudio (`atrTariff` + `geographicalZone`, del paso 1 de la app) no hay periodos: sólo se puede calcular `selfConsumption`. `tariffPeriods: false` en la salida lo avisa.
- Las curvas son `PowerCurve`: `{days:[{date:'YYYY-MM-DD', valuesList:{'1'..'24': kWh}}]}`, hora 1 = de 00:00 a 01:00. Nunca las leas ni las imprimas: van a fichero y de fichero al estudio.

## 1. Curvas reales

### Consumo del contador (Datadis)

```bash
suntropy consumption datadis supplies                               # suministros de la cuenta
suntropy consumption datadis supplies --authorized-nif 12345678Z    # los de un cliente que ha autorizado
suntropy consumption datadis contract --supply <id>                 # tarifa y potencias contratadas
suntropy consumption datadis curve --supply <id> --out consumo.json # el último año por horas
```

- `--from/--to` (hasta 400 días). Por defecto, el último año.
- `--measure consumption` (por defecto) es lo que consume la casa: lo comprado a la red **más el autoconsumo** si la distribuidora lo da. Si la salida trae una nota de que hay excedentes sin autoconsumo, la curva es sólo la red: díselo al usuario (el consumo real es mayor).
- Mira `missingHours`: muchas horas sin dato significan que la distribuidora no ha publicado; avísalo.
- Si no aparece el suministro de un cliente: tiene que autorizar el NIF de la cuenta en datadis.es > Autorizaciones, y hay que pasar su NIF en `--authorized-nif`.

### Consumo y producción de una planta monitorizada (Suntropy Connect)

```bash
suntropy consumption plant-curves <plantId> --from 2025-01-01 --to 2025-12-31 --out-dir curvas/
# → curvas/consumption.json y curvas/pv_yield.json (+ las que pidas en --metrics)
```

- El `plantId` sale de `suntropy connect plants`.
- Lee el fabricante de mes en mes (~13 lecturas por año, mismos cupos que `connect energy`).
- Si una métrica sale `available: false`, la planta no la mide (p. ej. sin medidor de consumo): usa Datadis para el consumo.
- Huawei (FusionSolar) da las horas de un día por llamada (un año son ~365 lecturas y su cupo diario es pequeño) y sus horas de planta no traen consumo (sólo producción, vertido y autoconsumo; el consumo por horas está en el contador de red). Para el consumo de una planta Huawei, mejor Datadis; si no hay Datadis, usa `--fill synthetic`.
- Si se acaba el cupo, la salida trae `partial: true`, `daysFromCache` y `missingDays` (a 0 en la curva) y `retryAfterSeconds`: no la uses como un año completo.

#### Horas que faltan, reconstruidas: `--fill synthetic`

```bash
suntropy consumption plant-curves <plantId> --from 2025-01-01 --to 2025-12-31 --metrics consumption,pv_yield --fill synthetic --out-dir curvas/
# sin coordenadas en la planta: --lat 43.40 --lon -3.87
```

- Lee los **totales diarios reales** (baratos) y las horas que haya; Suntropy reconstruye las horas que faltan de `consumption` y `pv_yield` para que **cada día sume su total medido**. Las horas reales no se tocan.
  - Consumo: con la forma de los días reales por horas y la temperatura. En Huawei, esos días salen del contador de red (12 días de muestra repartidos por el año). Sin contador ni días reales, el perfil de consumo estándar; nunca por debajo del autoconsumo de cada hora si la planta no tiene batería.
  - Producción: con la irradiancia de cada hora en la ubicación.
- En Huawei las horas salen sólo de lo ya leído (no gasta cupo por horas).
- La salida dice qué es estimado: `synthetic: true`, `syntheticNote` y, en cada curva, `synthetic` (`realDays`, `syntheticDays`, `estimated` en tramos, `methods`, `daysWithoutDailyTotal`). Red y batería no se reconstruyen.
- **Avisa siempre al usuario** de que la curva horaria es estimada a partir de los totales diarios reales (qué días y de qué magnitud), con palabras normales: «reparto horario estimado por el modelo de Suntropy». La energía de cada día y del año es real.
- Si sale el aviso «could not be estimated», las curvas sólo tienen las horas reales (las que faltan a 0): no las uses como un año completo.

## 2. El estudio

```bash
suntropy battery-studies list
suntropy battery-studies get <id> --out estudio.json      # resumen por pantalla, completo al fichero
suntropy battery-studies set-curves <id> --consumption consumo.json [--production curvas/pv_yield.json | --no-solar]
suntropy battery-studies set-battery <id> --battery-id <n> [--capacity <kWh>] [--strategy timeOfUse]
suntropy battery-studies create --file estudio.json       # gasta un crédito
suntropy battery-studies save <id> --file estudio.json    # el documento entero
```

`set-curves` y `set-battery` leen el estudio guardado, cambian sólo eso, borran los resultados (los recalcula la app al abrirlo) y guardan.

## 3. Simular y elegir la batería

```bash
suntropy battery-studies simulate --study <id> --capacity 10
suntropy battery-studies simulate --solar-study <solarStudyId> --battery-id 5   # sobre un estudio solar (luego studies batteries set)
suntropy battery-studies simulate --study <id> --battery-id 5 --cost 4500
suntropy battery-studies optimize --study <id>                                  # capacidad óptima por ahorro anual
suntropy battery-studies optimize --study <id> --criterion payback              # el retorno más corto
suntropy battery-studies optimize --study <id> --criterion annualSavings --goal meet --threshold 300
suntropy battery-studies optimize --study <id> --mode inventory                 # ordena las baterías del inventario
```

- `simulate` devuelve `annualSavingsByStrategy`, `selectedStrategy` (la que usaría la app) y las cifras clave del modo elegido; `unavailable` dice por qué falta un modo (`noProduction`, `noTariff`, `noContractedPower`).
- `optimize --mode capacity` (por defecto) prueba capacidades desde 2,5 kWh, elige la mejor (con `maximize`, la más pequeña que llega al 98 % del mejor valor; en el retorno, el más corto) y busca baterías de esa capacidad en el inventario (−10 % / +25 %). Si no hay, sugiere **tres del catálogo** (`catalog[]`, con `catalogId`); se importan con `suntropy inventory catalog import batteries <catalogId>` y después `set-battery`.
- Criterios: `annualSavings`, `payback` (necesita precio: el del inventario o 500 €/kWh estimado, marcado `estimatedPrice`), `selfConsumptionPercentage`, `selfConsumptionDays`, `excessTotal` (los tres últimos sólo con FV).
- Tarda unos segundos por capacidad o batería: no lo lances en bucle.

## Cómo presentar los resultados

- Da el ahorro anual del modo recomendado, en euros, y la capacidad. Compara con uno o dos modos más; el óptimo, si lo nombras, como «máximo teórico».
- Sin FV, explica el arbitraje: la batería se carga en horas baratas y se usa en las caras. Si `chargeFromGridKwh` es alto, es lo esperado.
- Si el precio es estimado (`estimatedPrice: true`), dilo al dar el retorno.
