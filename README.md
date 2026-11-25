# Verifika Backend

Backend de Verifika para recibir texto, extraer una afirmación verificable, buscar fuentes y generar una evaluación. Este repositorio separa el código del servidor del frontend React y de la extensión de Chrome.

## Estado de esta incorporación

La extracción conservó el código original. La Fase 4.3 agrega limites, cancelacion de proveedores y registros seguros; consultar su seccion al final. En Fase 4.1 se corrigió únicamente la validación del tipo de `text` en `verify.js`; los demás archivos originales y las dependencias permanecieron intactos en aquella fase. La Fase 4.5 valida los esquemas de proveedores sin cambiar prompts ni dependencias. Hasta Fase 4.5 esta rama no incorporaba pipelines ni infraestructura. Fase 5.1 agrega solo YAML de CI, sin definicion remota ni despliegue. Esta incorporacion no acredita un despliegue, una prueba de extremo a extremo ni el funcionamiento de las APIs externas. El historial original permanece en el repositorio frontend; esta incorporación registra una copia trazable, no una fusión de ambos historiales.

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
        ├── providerHttp.js
        ├── responseValidation.js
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
node --test tests/*.test.cjs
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

## Hallazgos registrados antes de Fase 4.3 (historicos)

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

La solicitud utiliza `Content-Type: application/json` y un objeto con la propiedad `text` de tipo texto. El codigo exige entre 10 y 50000 unidades UTF-16 (String.length), despues de trim(). El exceso devuelve 400 con un campo error textual y no invoca proveedores.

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

## Fase 4.3: seguridad y resiliencia

### Recuperacion local y alcance

Clonacion limpia desde Azure DevOps en C:\Users\matia\Verifika-Backend-Fase43-20261020, rama feature/backend-extraction, base 096c30c4d5ad13e9a006170a67976b74d901ef80. HEAD exacto, git fsck --full sin errores, once archivos versionados presentes y directorio limpio antes de editar. No se uso ni modifico la carpeta temporal incompleta. Se comprobaron exclusiones de node_modules, .env, .env.local, local.settings.json y ZIP; el ejemplo permanece versionado.

### Comportamiento y presupuestos

- Minimo 10 y maximo 50000 unidades UTF-16 despues de trim(), sin coercion de tipos ni truncamiento. Este maximo ofrece margen para publicaciones y articulos extensos y limita el contenido reenviado a proveedores. No deriva de metricas de uso ni equivale a un numero fijo de tokens. Debe contrastarse con casos reales antes de desplegar.
- Gemini: extraccion hasta 30000 ms con el modelo principal. Analisis: presupuesto compartido de 30000 ms; principal hasta 18000 ms, espera de 500-1000 ms y un unico intento de respaldo con el tiempo restante ante HTTP 503, 429 o timeout del principal. No hay respaldo por cancelacion global, autenticacion o respuesta invalida. Tavily: 15000 ms. Presupuesto global: 60000 ms desde el inicio del flujo de proveedores, despues de leer y validar JSON. Son limites de espera, no SLA.
- Modelos configurables mediante `GEMINI_MODEL` (predeterminado `gemini-3.1-flash-lite`) y `GEMINI_FALLBACK_MODEL` (predeterminado `gemini-3.5-flash-lite`). Los identificadores se validan y el endpoint de Google permanece fijo. Ambos intentos de analisis conservan el mismo cuerpo y esquema; las configuraciones explicitas prevalecen sobre estos valores predeterminados.
- Seleccion del principal respaldada por una prueba sintetica puntual: 3.1 devolvio HTTP 200 en 5,226 s con JSON y esquema compatibles; 3.5 devolvio HTTP 503 en 1,822 s. Esto no garantiza disponibilidad futura. El respaldo puede consumir cuota adicional. Los fallos registran proveedor, modelo, operacion, codigo y estado HTTP sin cuerpos ni credenciales.
- providerHttp.js usa AbortController y AbortSignal.any; fetch recibe la senal combinada y la lectura JSON queda dentro del plazo. Se liberan temporizadores en finally. No hay Promise.race, reintentos ni dependencias nuevas.
- Cancelar fetch no garantiza que el proveedor detenga trabajo ya recibido o revierta su facturacion. El plazo no limita la lectura inicial del cuerpo HTTP ni interrumpe procesamiento sincronico del event loop. Falta un limite de bytes del cuerpo en la entrada de infraestructura.
- Los errores y timeouts conservan HTTP 502 y el mensaje generico existente. La respuesta 200 y los prompts/modelos/opciones de proveedores se conservan.
- Logs: solo verify_failed, operacion fija (extract/search/analyze) y categoria permitida (TIMEOUT, HTTP_ERROR, INVALID_RESPONSE, NETWORK_ERROR, CONFIGURATION o INTERNAL_ERROR). Nunca se pasa el objeto Error, stack, URL, encabezados, texto del usuario ni cuerpo de proveedor al logger. Los cuerpos HTTP de error no se leen; se cancela su stream. La captura automatica de telemetria de Azure requiere revision independiente.

### Validacion realizada

Node.js 24.16.0. Suite inicial: 16/16. Suite final: 38/38, sin pruebas omitidas, con reloj manual y fetch simulado sin acceso a la red ni al entorno real. Incluye limites 9/10/11 y 49999/50000/50001, normalizacion, tipos, JSON invalido, timeout durante headers y cuerpo para los tres modulos, plazo total, limpieza de timers, no lectura de errores HTTP, errores sensibles y contrato 200 con los modulos reales. Una primera ejecucion ampliada tuvo 36/37 por sincronizacion insuficiente de la prueba del plazo total; corregida la espera del harness, la suite completa pasa.

npm.cmd --prefix api ci --no-audit --no-fund instalo las tres dependencias bloqueadas. El lanzador npm.ps1 fue bloqueado por la politica local; no se cambio esa politica. Sintaxis de los cinco modulos productivos correcta; package.json y package-lock.json sin cambios.

Core Tools 4.13.0 / runtime 4.1051.300.26316 inicio el worker y registro verify POST en localhost:7083/api/verify. Proceso con entorno permitido limitado, sin claves ni conexiones de produccion y telemetria de Core Tools desactivada; detenido al terminar. El almacenamiento reporto Unhealthy por AzureWebJobsStorage sin configurar. No se hicieron solicitudes HTTP en esta fase, pruebas productivas ni despliegues. Las nueve pruebas HTTP anteriores son antecedentes de Fase 4.1.

### Proteccion futura contra abuso (no implementada)

El usuario verifico manualmente Linux Flex Consumption, Node.js 24, acceso publico anonimo y CORS *. Estos datos no se consultaron mediante ARM en esta fase. Reducir CORS no autentica clientes externos al navegador.

| Alternativa | Alcance y limitaciones | Coste y operacion |
| --- | --- | --- |
| Cuotas de proveedores | Limite agregado compartido por instancias; verificar si es limite efectivo o solo alerta. Puede bloquear a todos los usuarios al agotarse. No identifica abusadores. | Primer control a revisar; disponibilidad y costes segun proveedor/plan. |
| Gateway Azure con limites y autenticacion | Afecta tambien clientes no navegador si se impide acceso directo a la Function. Limitar por usuario validado y usar IP como control secundario; NAT puede agrupar usuarios legitimos. Contadores dependen de gateway/region, no asumir exactitud global. | Recurso, coste segun SKU/trafico, politicas y monitoreo adicionales. |
| Contador distribuido con almacen compartido | Coordinacion entre instancias y cuotas por identidad mediante operaciones atomicas; definir conducta ante indisponibilidad. IP sola es insuficiente y puede bloquear redes compartidas. | Almacen, latencia, coste, disponibilidad y codigo adicionales. No usar memoria local como limite global. |
| OAuth/OIDC en extension | Cliente publico con flujo adecuado y PKCE cuando corresponda; validar emisor, audiencia y expiracion del access token en servidor. No incluir un secreto compartido en la extension. Autenticacion no sustituye cuotas. | Registro de identidad, cambios futuros de frontend/backend, consentimiento y posibles costes de identidad. |

Recomendacion: revisar primero cuotas y alertas de proveedores; luego disenar identidad de usuario para la extension y gateway con limites por identidad y restriccion del acceso directo. Evaluar SKU/coste antes de elegir APIM; sus limites distribuidos no son un tope financiero exacto. No se implementa autenticacion, rate limiting, CORS, red ni recursos nuevos en esta fase.

Referencias: https://learn.microsoft.com/en-us/azure/api-management/api-management-sample-flexible-throttling ; https://learn.microsoft.com/en-us/azure/api-management/rate-limit-policy ; https://developer.chrome.com/docs/extensions/reference/api/identity ; https://nodejs.org/api/globals.html#class-abortcontroller

Pendientes: almacenamiento local saludable, pruebas de extremo a extremo autorizadas, medir latencias reales y validar limites con contenido representativo, esquema de respuesta del modelo, controles de abuso y telemetria de plataforma, y recuperacion del paquete desplegado. Esta fase no habilita pipelines, no integra main, no modifica frontend ni despliega Azure.

## Fase 4.5: validacion de respuestas de proveedores

Base revisada: 68b2a5b78da8c2336f0c4cd0fa43432ccebfc10c. Se agrega responseValidation.js con JavaScript nativo; no se cambian modelos, prompts, parametros de busqueda, dependencias, timeouts ni contrato publico de respuestas validas.

- Gemini: se exige objeto con candidates como arreglo y primer candidato con content.parts como arreglo y primera parte con text de tipo cadena. Se interpreta esa cadena como JSON, conservando la seleccion del primer candidato y parte que ya hacia el backend. Envolturas o JSON invalidos producen INVALID_RESPONSE sin conservar el mensaje de SyntaxError ni contenido del proveedor.
- Extraccion: objeto con claim textual e isLikelySatire booleano, ambos obligatorios. No se convierten tipos ni se crean valores por defecto.
- Analisis: objeto con verdict en trust/caution/alert/neutral; confidence numerico finito entre 0 y 100 inclusive; explanation y evidence textuales; sourceStances como arreglo. Cada postura requiere url textual y stance en supports/contradicts/context. Se admiten decimales: el frontend calcula el porcentaje y no exige enteros, aunque el esquema enviado a Gemini sigue solicitando INTEGER.
- Las cadenas vacias se conservan: los esquemas existentes no declaran longitud minima para estos campos. Esta fase garantiza estructura y tipos, no suficiencia semantica. sourceStances puede estar vacio; si no existe postura para una fuente se conserva el fallback context del handler.
- Tavily: objeto con results como arreglo obligatorio. results: [] es una busqueda valida sin resultados; results ausente, null o de otro tipo es una respuesta malformada. Cada elemento debe ser objeto con title y url textuales. content puede ser cadena, null o estar ausente, tal como lo toleraba el procesamiento anterior.
- Politica de fuentes invalidas: rechazar toda la respuesta con 502, sin descartar elementos silenciosamente ni inventar fuentes. Asi no se confunde una respuesta defectuosa con ausencia de evidencia ni se presenta una seleccion parcial no declarada.
- Todos los fallos de esquema usan ProviderError('INVALID_RESPONSE'); el manejador conserva HTTP 502 y su mensaje publico generico. Logs limitados a operacion y categoria; sin respuestas, textos, URLs ni claves.

Contrato contrastado con apiClient.js, ResultPanel.jsx, StatusRing.jsx y SourceChip.jsx del frontend original 00778ed61283337ccda456003ca0530750afd0fe. La transformacion conserva verdict, confidence, explanation, evidence y sources; cada fuente conserva name, domain, url y stance. Referencia de estructura Tavily: https://docs.tavily.com/documentation/api-reference/endpoint/search (consulta documental, sin llamadas a su API).

Validacion: Node.js 24.16.0; 38/38 pruebas antes y 106/106 despues, sin fallos ni omitidas. Suite con modulos reales y fetch simulado, entorno ficticio y reloj manual. Casos de ausencia y tipos incorrectos, porcentajes fuera de rango, NaN/Infinity mediante llamada directa al validador (JSON no los representa), envolturas invalidas, fuentes incompletas, busqueda vacia, contrato 200 y 502, y ausencia de filtracion de marcadores sensibles. Se mantienen las pruebas de limite de entrada, timeout individual/compartido, cancelacion y liberacion de temporizadores. Sintaxis de los seis modulos productivos correcta. npm.cmd --prefix api ci --no-audit --no-fund correcto; package.json y package-lock.json sin cambios. Sin proveedores reales, credenciales productivas ni despliegues.

Limitaciones: no se verifica veracidad, correspondencia semantica entre posturas y fuentes, accesibilidad de URLs ni protocolos de enlaces. No se incorporan restricciones nuevas de longitud para respuestas ni rechazo de campos adicionales no consumidos. El host local saludable, controles de abuso, limites de cuerpo HTTP, telemetria de plataforma y recuperacion del paquete productivo siguen pendientes. Esta fase no equivale a una prueba de extremo a extremo con Azure o proveedores reales ni autoriza despliegue.

## Fase 5.1: CI independiente, sin despliegue

Preparado desde main 5658f50b9a00ff537680a5b1ccd0117d9931f2f7 (PR #5), en feature/backend-ci. El archivo azure-pipelines.yml no crea una definicion de Azure Pipeline por si solo. No se crearon definiciones, politicas, PR, ejecuciones ni despliegues en esta fase.

### Flujo

1. Agente Microsoft hospedado ubuntu-24.04, sujeto a permisos y cupo de la organizacion.
2. NodeTool@0 selecciona Node.js 24.16.0, version exacta validada localmente. Actualizarla requiere una revision posterior.
3. npm ci --no-audit --no-fund desde api/. package.json solo declara start (func start); CI no invoca ese script. No hay scripts npm de ciclo de instalacion en el proyecto.
4. node --check para todos los archivos .js de api/src/ y para scripts/ci-tests.cjs.
5. Una ejecucion de node:test produce JUnit y LCOV en artifacts/ci/ con reporteros nativos, sin dependencias agregadas al proyecto.
6. PublishTestResults@2 publica JUnit incluso si fallan pruebas. Falla ante pruebas fallidas, resultados ausentes o error de publicacion; no se utiliza continueOnError. Bash conserva el codigo de fallo con set -euo pipefail.
7. PublishPipelineArtifact@1 conserva exclusivamente artifacts/ci/ como backend-ci-reports. Son reportes diagnosticos, no un paquete desplegable.

scripts/ci-tests.cjs descubre los archivos tests/*.test.cjs y los agrupa en suites de node:test sin modificar los casos existentes. Esto produce testsuites/testsuite/testcase, estructura documentada por Azure, en lugar de los testcase directamente bajo testsuites que generaba la ejecucion sin agrupador. La aceptacion real por PublishTestResults@2 queda pendiente de una ejecucion autorizada.

### Disparadores y PR

CI explicito para main, feature/* y fix/*; batch: true agrupa cambios mientras corre una validacion de la misma rama. Filtros de rutas: api/**, tests/**, scripts/** y azure-pipelines.yml. Cambios solo de documentacion no disparan CI. No hay schedules, recursos de otros pipelines ni disparador YAML pr.

Azure Repos Git requiere politica de Build validation sobre main para validar PR. No se configuro esa politica. Cuando se autorice, revisar la coexistencia con CI de ramas: una ejecucion de rama y otra de validacion del merge de PR pueden coexistir. batch no elimina esta duplicidad; si no se desean ambas, reducir los triggers de ramas en una fase autorizada. Crear solo una definicion de CI backend y conservar 2/3 deshabilitados.

### Reproduccion local

Desde api/: npm ci --no-audit --no-fund. Desde la raiz, crear artifacts/ci/ y ejecutar:

~~~sh
node --test --experimental-test-coverage --test-coverage-include='api/src/**' --test-reporter=junit --test-reporter-destination=artifacts/ci/junit.xml --test-reporter=lcov --test-reporter-destination=artifacts/ci/coverage.lcov scripts/ci-tests.cjs
~~~

Validado en Windows con Node.js 24.16.0 y Git Bash: los tres bloques Bash del YAML terminaron con codigo 0; JUnit contiene dos suites y 106 casos, cero fallos. Un ensayo separado no versionado con fallo deliberado produjo exit 1 y un failure en JUnit. La primera prueba exploratoria con tres reporteros produjo MaxListenersExceededWarning; la configuracion final usa dos y no reprodujo la advertencia. Sintaxis productiva y del agrupador correcta; dependencias y lockfile sin cambios.

YAML analizado sin errores ni claves duplicadas con yaml 2.8.1 instalado exclusivamente en artifacts/ci-audit/yaml-parser, sin scripts de instalacion. Es herramienta local de auditoria ignorada por Git, no dependencia ni paso del pipeline. Se comprobaron tareas permitidas, condiciones, rutas y directorios. No se simula una validacion de servidor de Azure ni una ejecucion en Linux hospedado.

### Cobertura: generacion, conservacion y umbral

Node genera LCOV nativo con experimental-test-coverage. La medicion inicial local registra 354/369 lineas (95.93%) en seis archivos productivos. Es diagnostica: los tests del handler en verify.test.cjs cargan un vm con filename relativo verify.js, que queda fuera del filtro api/src/**; por ello parte de su ejecucion no se atribuye al archivo productivo. No usar ese porcentaje como cobertura exhaustiva o criterio de aprobacion.

Se conserva coverage.lcov como artefacto, pero no se publica una pestaña de cobertura mediante PublishCodeCoverageResults@2. Esa tarea admite LCOV, pero documenta un prerrequisito .NET y la medicion necesita corregir primero la atribucion de VM. No se agregan convertidores, herramientas de cobertura ni umbrales. No se modifica codigo productivo para alterar metricas.

### Seguridad y activacion pendiente

El YAML no contiene AzureFunctionApp, AzureCLI, AzurePowerShell, service connections, variables secretas, plantillas externas, comandos de despliegue ni empaquetado productivo. Checkout no conserva credenciales. Las pruebas usan proveedores simulados; no requieren claves de Gemini/Tavily, almacenamiento ni Application Insights. El agente necesita acceso a Azure DevOps, descarga de Node y registro npm, no a recursos productivos Azure.

Antes de ejecutar se requiere autorizacion adicional para crear una definicion vinculada a IngSoftware-Backend y /azure-pipelines.yml en feature/backend-ci, acceso de lectura al repositorio para la identidad Build Service, permiso de uso del pool Azure Pipelines y capacidad de agentes Microsoft hospedados, permiso para encolar builds y publicar resultados/artefactos. Verificar permisos efectivos y no conceder privilegios de Azure ni conexiones de servicio.

Tras autorizar una primera ejecucion, comprobar seleccion de rama/commit, version de Node, 106 casos visibles en Tests, fallo del job ante pruebas fallidas y artefacto diagnostico. La posterior politica de validacion de PR requiere permisos de administracion de politicas y autorizacion separada. No se creo PR borrador.

Referencias: [Node.js 24 test runner](https://nodejs.org/docs/latest-v24.x/api/test.html), [PublishTestResults@2](https://learn.microsoft.com/en-us/azure/devops/pipelines/tasks/reference/publish-test-results-v2?view=azure-pipelines), [Azure Repos y triggers](https://learn.microsoft.com/en-us/azure/devops/pipelines/repos/azure-repos-git?view=azure-devops), [PublishCodeCoverageResults@2](https://learn.microsoft.com/en-us/azure/devops/pipelines/tasks/reference/publish-code-coverage-results-v2?view=azure-pipelines).

## Fase 5.3: CI de main y validacion futura de PR

El trigger automatico queda limitado a main, conservando batch y los filtros api/**, tests/**, scripts/** y azure-pipelines.yml. Las tareas de instalacion, sintaxis, pruebas, JUnit y reportes diagnosticos no cambian. No se agrega pr: porque Azure Repos Git utiliza politicas de Build Validation.

Los pushes futuros a feature/* y fix/* no ejecutaran este CI por trigger YAML. Sigue disponible la ejecucion manual seleccionando rama y commit. Hasta activar una politica, las PR no tienen validacion automatica obligatoria garantizada. Tras activarla, una validacion del merge propuesto y el CI posterior al merge cumplen funciones distintas y son intencionales.

Primera ejecucion verificada: pipeline ID 4, build 17 / 20261021.1, commit 8657a8b7885837711e3aa79f3c86b2c8d9d83daa: https://dev.azure.com/mpereza16/Taller%20ING%20software/_build/results?buildId=17 . No contiene despliegues.

Propuesta pendiente de autorizacion: Build Validation sobre main, pipeline Verifika Backend CI (ID 4), Automatic, Required, expiracion inmediata cuando cambie main y sin filtros de rutas para validar todas las PR. El proyecto es pequeno y la suite rapida; validar todas las PR evita omitir cambios de configuracion o rutas nuevas. Los filtros del trigger CI posterior al merge se conservan. Recomendada activacion antes de completar esta PR, tras verificar que la politica puede ejecutar el YAML de la rama/merge propuesto; si hay una limitacion de arranque por no existir aun YAML en main, documentarla antes de decidir otra secuencia. No se configuraron politicas ni auto-complete ni se realizo merge.

Limitaciones de auditoria: el conector disponible no expone politicas de rama ni Azure Resource Manager. No se infiere ausencia de politicas ni se certifica el estado de la Function App mediante esta fase. La validacion y reportes de cobertura siguen teniendo las limitaciones descritas en Fase 5.1.

## Empaquetado local (Fase 6.2.2B)

Los comandos, formato del manifiesto, validaciones y limitaciones están en
[docs/backend-packaging.md](docs/backend-packaging.md). Se genera un ZIP local verificable
con host.json en la raíz, sin modificar CI, publicar la rama ni desplegar.

## Herramientas de calidad de código

El `package.json` y el `package-lock.json` de la raíz son exclusivos de desarrollo.
No usan workspaces ni sustituyen `api/package.json` o su lockfile productivo.
Se fijan Husky 9.1.7, Oxlint 1.89.0 y Prettier 3.9.10, con Node.js 24.

Desde la raíz, instalar reproduciblemente y activar Husky de forma explícita:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run prepare
```

`prepare` ejecuta Husky y configura `core.hooksPath=.husky/_` en este clon.
En Windows requiere Git for Windows y Node.js/npm accesibles desde el entorno de Git.
`.husky/_` es generado e ignorado; solo se versiona el hook fuente.

- `npm run lint`: Oxlint sobre `api/src`, `scripts` y `tests`; las advertencias hacen fallar la comprobación.
- `npm run format:check`: Prettier en modo comprobación para `.js` y `.cjs` de esas rutas.
- `npm run quality`: lint seguido de formato; se detiene si lint falla.
- `npm test`: suite existente de backend y empaquetado, con proveedores simulados.

El hook `.husky/pre-commit` ejecuta `npm run quality` y bloquea el commit si falla.
No corrige archivos ni hace staging: comprueba el árbol de trabajo completo de las
rutas indicadas, no solamente los archivos preparados. Las correcciones se revisan
por separado; no se ejecutan `--fix` ni `--write` desde el hook.

Las extensiones actuales son `.js` en `api/src` y `.cjs` en `scripts` y `tests`.
Se excluyen dependencias, artefactos, temporales y configuraciones sensibles.

En CI, `Validate` instala desde el lockfile raíz con
`npm ci --include=dev --ignore-scripts --no-audit --no-fund` y `HUSKY=0`,
y ejecuta `npm run quality` antes de las validaciones existentes. No instala hooks.
El trigger de `main` incluye los manifiestos raíz, las configuraciones de calidad
y `.husky/**`. Se conservan las comprobaciones de sintaxis, pruebas y reportes.

La etapa `Package` permanece sin cambios. El empaquetador sigue leyendo únicamente
`api/` desde Git, usando su propio lockfile y sus restricciones de instalación
y plataforma. Las herramientas de desarrollo de la raíz no forman parte del paquete.
La construcción del ZIP es una operación separada: su `npm ci` puede descargar dependencias.


## Proteccion temporal de la demostracion

El endpoint exige Bearer, configuracion habilitada y vigente, y reserva atomica de
cuota persistente antes de llamar a proveedores. Sin configuracion queda cerrado.
Ver [configuracion, revocacion y recuperacion](docs/demo-access.md).
Esta fase no esta desplegada; el artefacto #40 no contiene esta proteccion.
