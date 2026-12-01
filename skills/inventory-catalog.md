Busca paneles, inversores y baterías en el catálogo de equipos de Suntropy e impórtalos al inventario con su ficha técnica, en vez de crearlos a mano.

## Cuándo usarlo

- El usuario quiere añadir un equipo comercial concreto («añade el Jinko JKM440N», «mete un Huawei SUN2000 de 6 kW», «busca baterías BYD de unos 10 kWh»).
- Antes de crear a mano un panel, inversor o batería con [[inventory-create]]: si el equipo está en el catálogo, la ficha llega completa (medidas, parámetros eléctricos, garantías y PDF) y comprobada.

Para equipos propios, kits, cargadores o aerotermia, sigue usando [[inventory-create]] y [[inventory-create-kit]].

## Buscar

```bash
suntropy inventory catalog search panels --brand jinko --min-power 430 --max-power 450
suntropy inventory catalog search inverters --brand huawei --model SUN2000 --min-power 5 --max-power 6
suntropy inventory catalog search batteries --brand byd --min-power 9 --max-power 11
```

- Recurso: `panels`, `inverters` o `batteries`.
- Filtros: `--brand`, `--model`, `--min-power`, `--max-power` (al menos uno) y `--country` (ISO de 2 letras, `ES` por defecto; marca `availableInCountry`).
- **Unidades de `--min-power`/`--max-power`:** las del inventario. Paneles en **W** de potencia pico, inversores en **kW** de potencia nominal y baterías en **kWh** de capacidad.
- Paginación: `--limit` (1-50, 20 por defecto) y `--offset`, que debe ser **múltiplo de `--limit`**.

Cada resultado trae:

| Campo | Qué es |
|-------|--------|
| `catalogId` | Lo que pide `import`. **No** es un id del inventario. |
| `manufacturer`, `model` | Fabricante y modelo. |
| `peakPower` / `nominalPower` / `capacity` | La cifra principal del tipo, en las unidades de arriba. |
| `hasDatasheet` | Tiene ficha en PDF; al importar queda enlazada en `technicalSheetDocumentURL`. |
| `inInventory`, `inventoryId` | Si ya está en el inventario del usuario y con qué id. |
| `specs` | Los valores de la ficha tal como quedarán en el inventario (medidas en mm, eficiencia, parámetros eléctricos…). Pídelos con `--fields catalogId,model,specs`. |
| `extra` | Datos de la ficha sin columna en el inventario (tecnología, peso…). |

Por defecto la salida resume los campos principales. Para comparar varios candidatos antes de elegir, pide `--fields catalogId,manufacturer,model,peakPower,specs`.

El catálogo tiene muchas variantes de un mismo modelo (sufijos, versiones regionales, `countries` limitados). Prefiere el que tenga `availableInCountry: true` y `hasDatasheet: true`, y si hay dudas enséñale al usuario los candidatos antes de importar.

## Importar

```bash
suntropy inventory catalog import panels <catalogId>
```

Responde `{ item, added, validation }`:

- `item` es el equipo **ya en el inventario**: su id (`solarPanelId`, `idInverter` o `batteryId`) es el que usan los estudios y kits, y su fabricante es el del usuario (se reutiliza el suyo si ya lo tiene con otro nombre legal; si no, se crea).
- `added: false` significa que ya estaba: importar dos veces no es un error.
- `validation.verdict`:
  - `verified`: la ficha pasó todas las comprobaciones.
  - `warning`: alguna comprobación falló (`validation.issues` dice cuál: entradas de prueba, valores incoherentes…). **El equipo se importa igual**; avisa al usuario de los problemas.
  - `unverified`: no se pudo hacer la comprobación completa.

La importación puede tardar hasta un minuto la primera vez que alguien trae ese equipo (se descarga y comprueba la ficha).

## Después de importar

La ficha técnica es de Suntropy y es de solo lectura. El usuario solo puede cambiar el coste, si está activo y, en baterías, el precio:

```bash
suntropy inventory panels update <solarPanelId> --data '{"costPerUnit":95}'
suntropy inventory batteries update <batteryId> --data '{"costPerUnit":3000,"price":4200}'
suntropy inventory inverters update <idInverter> --data '{"active":false}'
```

Cambiar cualquier otro campo falla con la API v2 (`422 CATALOG_ITEM_READ_ONLY`) y se ignora con una sesión v1. Borrar el equipo (`delete`) lo quita del inventario del usuario; el catálogo lo conserva.

## Errores

- `CATALOG_UNAVAILABLE` (503): el catálogo no responde o no está disponible en este servidor. Reintenta más tarde; no lo crees a mano sin decírselo al usuario.
- `NOT_FOUND` al importar: el `catalogId` no existe. Vuelve a buscar.
- `INVALID_PARAMETER`: falta un filtro, `--offset` no es múltiplo de `--limit` o `--limit` pasa de 50.

Con una sesión de solo lectura (perfil `read`), `catalog import` no existe: es una escritura.
