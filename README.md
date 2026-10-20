# Verifika Backend

Backend de Verifika para recibir texto, extraer una afirmación verificable, buscar fuentes y generar una evaluación. Este repositorio separa el código del servidor del frontend React y de la extensión de Chrome.

## Estado de esta incorporación

La extracción conservó el código original. En Fase 4.1 se corrigió únicamente la validación del tipo de `text` en `verify.js`; los demás archivos originales y las dependencias permanecen intactos. Esta rama no incorpora pipelines ni infraestructura y no acredita un despliegue, una prueba de extremo a extremo ni el funcionamiento de las APIs externas. El historial original permanece en el repositorio frontend; esta incorporación registra una copia trazable, no una fusión de ambos historiales.

## Tecnologías y estructura

Se utiliza JavaScript CommonJS, Node.js, Azure Functions con `@azure/functions` (modelo de programación v4) y solicitudes HTTP a Gemini y Tavily.

```text
api/
├── host.json
├── local.settings.json.example
├── package.json
├── package-lock.json
└── src/
    ├── functions/verify.js
    └── lib/
        ├── claimExtraction.js
        ├── gemini.js
        └── tavily.js
```

`verify.js` coordina la extracción de la afirmación, la búsqueda de fuentes y el análisis. Los módulos de `lib/` encapsulan ese procesamiento y las llamadas a los proveedores.

## Ejecución local

Se requieren Node.js y npm compatibles con las dependencias bloqueadas y Azure Functions Core Tools v4. El lockfile resuelve `@azure/functions` 4.16.2, que requiere Node.js >=20. El pipeline de origen configura Node.js 20.x para su agente; eso no acredita el runtime desplegado. Según la [matriz de Azure Functions](https://learn.microsoft.com/en-us/azure/azure-functions/functions-versions?pivots=programming-language-javascript), consultada el 20-10-2026, las versiones soportadas de Node.js son 22 y 24. Node.js 22 es la última admitida en Linux Consumption. La configuración original declara Flex Consumption, pero el plan y runtime reales de Azure siguen pendientes de consulta. Node.js 24 es el entorno local validado, no una declaración del runtime de producción.

1. Desde `api/`, instalar las dependencias con `npm ci`.
2. Preparar localmente `local.settings.json` a partir de `local.settings.json.example` y configurar los ajustes necesarios mediante un canal seguro.
3. Configurar el almacenamiento requerido por el host. Si se utiliza almacenamiento de desarrollo, disponer del emulador correspondiente.
4. Ejecutar `npm start` desde `api/`; el script invoca `func start`.

El `.gitignore` excluye `local.settings.json`, archivos `.env` y variantes, claves, dependencias, logs y artefactos. Conserva los ejemplos versionados. Las exclusiones de Git no excluyen automáticamente archivos de un ZIP: revisar también la lista de empaquetado. No usar credenciales de producción para las pruebas locales.

## Pruebas aisladas

Desde la raíz del repositorio:

```sh
node --test tests/verify.test.cjs
```

Se utiliza `node:test`, incluido en Node.js; no se agregan dependencias. La suite evalúa el código real de `verify.js` dentro de un contexto aislado con módulos simulados y sin acceso a proveedores. Comprueba registro, entradas inválidas, mínimo de diez caracteres, transformación de fuentes, estructura de respuesta y errores 502. Cuatro casos comprueban que números, booleanos, arreglos y objetos reciben 400 con el mensaje de error existente, sin invocar proveedores.

Para revisar sintaxis: ejecutar `node --check` sobre cada archivo JavaScript de `api/src/`.

## Validación local de Fase 4 — 20-10-2026

- Entorno: Windows, Node.js 24.16.0, Core Tools 4.13.0, runtime local 4.1051.300.26316.
- `npm ci --no-audit --no-fund`: correcto, sin cambios del lockfile.
- Sintaxis de los cuatro módulos: correcta. Suite aislada: 16 pruebas aprobadas.
- Core Tools leyó `api/host.json`, cargó `src/functions/verify.js` y registró `verify` como POST en `/api/verify`, con el paquete real `@azure/functions` 4.16.2.
- La descarga del extension bundle no estuvo disponible por restricciones de red; el host utilizó la versión 4.37.1 previamente almacenada.
- Se desactivó telemetría de Core Tools y se dejaron vacíos, en el entorno del proceso, los ajustes de almacenamiento, las claves de proveedores y las conexiones de Application Insights. No se invocaron Gemini ni Tavily.
- El host inició y atendió solicitudes, pero reportó almacenamiento **Unhealthy** por no poder crear el cliente de `AzureWebJobsStorage`. Este arranque no demuestra un host completamente saludable.
- HTTP real en `localhost:7075`: JSON malformado, objeto sin `text` y texto corto devolvieron 400 con `error` textual. `text: 42` devolvió 500, confirmando un defecto de validación.
- El host fue detenido al terminar. No se verificó una respuesta 200 real con proveedores ni un despliegue.

Para reproducir únicamente los casos negativos sin consumir APIs, arrancar desde `api/` con `FUNCTIONS_WORKER_RUNTIME=node`, sin claves de proveedores ni configuración de producción, y ejecutar `func start --port 7075`. No sobrescribir un `local.settings.json` existente: usar una copia de trabajo aislada y ajustes exclusivamente locales. Enviar solamente JSON inválido, `{}`, `{"text":"corto"}` o `{"text":42}` mediante POST JSON a `http://localhost:7075/api/verify`. Para completar la validación de salud se requiere configurar almacenamiento local y comprobar su disponibilidad.

## Corrección de Fase 4.1 — 20-10-2026

Se comprueba `typeof body?.text === 'string'` antes de ejecutar `trim()`. Los tipos incorrectos siguen la validación existente de texto inválido: HTTP 400 con `{ error: 'Falta el texto a verificar (mínimo 10 caracteres).' }`. No se convierten valores a cadenas. Se conservan longitud mínima, tratamiento de espacios, lógica de proveedores y respuestas satisfactorias.

Antes de la corrección, las pruebas actualizadas produjeron 12 aprobadas y cuatro fallidas por TypeError. Después: 16 aprobadas y cero fallidas; sintaxis correcta. Core Tools 4.13.0, runtime local 4.1051.300.26316 y Node.js 24.16.0 registraron `verify`. Nueve solicitudes HTTP locales confirmaron 400 y el mensaje esperado: número, booleano, arreglo, objeto, campo ausente, cadena vacía, espacios, nueve caracteres y JSON malformado.

Las respuestas satisfactorias y errores de proveedores se validaron con simulaciones. No se utilizaron proveedores externos reales. Persisten las advertencias del bundle 4.37.1 en caché y almacenamiento Unhealthy sin configurar. El host fue detenido al finalizar. El resultado 500 documentado en Fase 4 es un antecedente histórico del defecto ya corregido.

El ZIP de Fase 4 y la huella original de `api/` documentados más abajo son referencias históricas: no representan el código corregido. El paquete debe regenerarse y validarse antes de cualquier uso posterior.

## Hallazgos pendientes

1. La función declara acceso anónimo y no implementa límites de frecuencia ni límite máximo de texto. Los controles efectivos de Azure no están verificados.
2. Las llamadas externas no tienen timeout explícito ni validación local completa de la respuesta del modelo. Los cuerpos de errores de proveedores pueden llegar a los logs.
3. CORS efectivo y el acceso desde las redes sociales deben comprobarse con la extensión. No se añadió CORS permisivo.
4. El esquema satisfactorio conserva los campos consumidos por `src/lib/apiClient.js` y `src/components/ResultPanel.jsx` del frontend fuente. La simulación no equivale a una prueba de extremo a extremo.

Los hallazgos pendientes no se modificaron en Fase 4.1. No se alteraron la lógica de negocio, el contrato de solicitudes válidas, la arquitectura ni las dependencias productivas.

## Variables de entorno

| Nombre | Propósito |
| --- | --- |
| `FUNCTIONS_WORKER_RUNTIME` | Selección del worker del host de Functions. |
| `AzureWebJobsStorage` | Configuración de almacenamiento del host. |
| `GEMINI_API_KEY` | Acceso a Gemini para extracción y análisis. |
| `TAVILY_API_KEY` | Acceso a Tavily para búsqueda de fuentes. |

Los ajustes del host aparecen en el ejemplo local. Los módulos consumen las dos claves de proveedores desde `process.env`. Los valores efectivos de Azure no se definen ni se verifican en este repositorio.

## Contrato HTTP con el frontend

La función registra `POST /api/verify`, considerando el prefijo HTTP predeterminado de Azure Functions. El frontend utiliza `VITE_API_BASE_URL` para construir la URL; esta variable pertenece al cliente.

La solicitud utiliza `Content-Type: application/json` y un objeto con la propiedad `text` de tipo texto. El código exige al menos diez caracteres después de eliminar espacios de los extremos.

La respuesta satisfactoria contiene `verdict`, `confidence`, `explanation`, `evidence` y `sources`. Cada fuente contiene `name`, `domain`, `url` y `stance`. Los veredictos previstos son `trust`, `caution`, `alert` y `neutral`.

El handler devuelve 400 para JSON inválido o texto insuficiente, y 502 para errores capturados durante la verificación. La función declara acceso anónimo. Este documento no afirma que existan autenticación adicional, límites de solicitudes o CORS configurado en Azure; deben revisarse antes de integrar o desplegar.

## Empaquetado previsto

El contenido de `api/` debe ser la raíz del paquete: `host.json`, `package.json` y `src/` deben quedar directamente dentro del ZIP, sin una carpeta exterior `api/`. Las dependencias de ejecución deben resolverse conforme al mecanismo de despliegue elegido. No se crea ni ejecuta un despliegue en esta incorporación.

En Fase 4 se generó e inspeccionó localmente `artifacts/verifika-api-phase4.zip` (no versionado ni publicado). Contiene los siete archivos productivos de `api/` —excluido el ejemplo local— y archivos de ejecución, manifiestos y licencias de las dependencias instaladas: 20 entradas. Se excluyeron configuraciones locales, ejemplos, pruebas, documentación de dependencias, sourcemaps y archivos Git. SHA-256 del ZIP inspeccionado: `836d6a61ffa8c121b4e9aa1a2f1d1ad2bba6c7158c3e2b2c938ecd81d86c9567`. La inspección del ZIP no acredita un despliegue ni su ejecución en Azure.

## Procedencia y recuperación

- Proyecto: `Taller ING software`.
- Repositorio fuente: `IngSoftware-Frontend`.
- ID del repositorio fuente: `37834392-dffa-4348-b8ac-c0fca50a681d`.
- Commit fuente: `00778ed61283337ccda456003ca0530750afd0fe`.
- Directorio fuente: `api/` (ocho archivos versionados).
- Árbol Git de `api/`: `d1a2bc2369cfd6d3d88400227bdc51de10f8d875`.
- Etiqueta de recuperación en el frontend: `backup/pre-backend-split-2026-10`.
- Commit base del backend: `a1e32b13e9b1c2d217638a01424502e9ff7cf101`.

[Consultar el commit fuente](https://dev.azure.com/mpereza16/Taller%20ING%20software/_git/IngSoftware-Frontend/commit/00778ed61283337ccda456003ca0530750afd0fe).

La incorporación no elimina `api/` del frontend, no modifica su historial y no integra esta rama en `main`.
