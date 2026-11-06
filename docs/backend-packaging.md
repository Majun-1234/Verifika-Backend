# Empaquetado local del backend

Esta herramienta genera y verifica un artefacto local; no publica, configura ni despliega Azure.
La integración de CI se describe en Fase 6.2.2D al final. La fuente es el HEAD local: antes de construir,
comprobar la rama y el commit. Se rechazan cambios locales dentro de api/.
Los archivos de la aplicación se obtienen como blobs de Git para evitar conversiones CRLF
y archivos locales no versionados. Los cambios de scripts/documentación sin commit se
indican en source.workingTreeDirty; un artefacto revisable debe generarse con árbol limpio.

## Requisitos y comandos

Node.js 24 (validación inicial: 24.16.0), npm y Git accesibles. Sin dependencias nuevas
para el empaquetador, sin Python, PowerShell específico, zip externo o Core Tools requeridos.
Se usa node:zlib.crc32, disponible en Node.js 24. No se descarga una aplicación desplegada.

Desde la raíz del repositorio:

~~~sh
node --test tests/providers.test.cjs tests/verify.test.cjs
node --test scripts/packaging/test/packaging.test.cjs
node scripts/packaging/package.cjs build
node scripts/packaging/package.cjs verify artifacts/packages/build-XXXX
~~~

Cada construcción usa un directorio nuevo artifacts/packages/build-XXXX/.
La salida JSON informa la ruta real, tamaño, SHA-256, cantidad de archivos y directorio
extraído. No reutiliza un staging ni una caché de una construcción anterior.
Si falla, devuelve código distinto de cero y un código de error sin contenido del proveedor,
credenciales, salida cruda de npm ni URLs confidenciales. No cambiar ignore-scripts para
resolver una dependencia: revisar y solicitar autorización si necesita scripts de instalación.

## Contenido y seguridad

Raíz del ZIP:

~~~text
host.json
package.json
package-lock.json
src/functions/verify.js
src/lib/*.js
node_modules/@azure/functions/...
node_modules/@azure/functions-extensions-base/...
node_modules/cookie/...
~~~

Solo se aceptan los tres JSON raíz y los JS productivos versionados de src/functions/
y src/lib/; se excluye explícitamente local.settings.json.example. Archivos adicionales
de api/ requieren revisar la lista permitida. No se incluye el directorio padre api/.

Instalación en staging:

~~~sh
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
~~~

El comando se ejecuta con registro https://registry.npmjs.org, configuraciones de usuario
y global vacías, HOME/caché aislados y entorno reducido. No hereda NPM_TOKEN, configuración
de registros privados, claves de proveedores, NODE_OPTIONS ni proxy del usuario.
El lockfile debe ser v3; sus paquetes deben tener URL pública e integridad SHA-512.
Se rechazan enlaces, paquetes opcionales/específicos de plataforma, binarios .node
y scripts de instalación. npm ls --omit=dev --all y las versiones instaladas se validan.
No se cambia package.json ni package-lock.json.

No se copian node_modules locales, pruebas propias, scripts, configuraciones de desarrollo,
README ni este documento al ZIP. Se conservan los archivos publicados de las dependencias
(incluidos licencias, tipos, fuentes y mapas) para no podar contenido del proveedor sin
evaluar compatibilidad. Se excluye el lock interno de npm. Una dependencia que incorpore
directorios tests/scripts o archivos sensibles provoca rechazo, no inclusión silenciosa.

Se rechazan rutas absolutas, .., separadores Windows, nombres reservados, duplicados
incluyendo diferencias de mayúsculas, colisiones archivo/directorio, symlinks y hardlinks.
Hay detección preventiva de algunos patrones de claves y nombres sensibles; no sustituye
una revisión de secretos ni demuestra ausencia de cualquier formato posible.

El manifiesto es externo al ZIP y contiene commit, árbol api, hash del lockfile,
estado de limpieza, herramientas/plataforma, hashes del empaquetador, dependencias,
tamaño/hash del ZIP y listado completo de archivos con hashes SHA-256 y modo 100644.
No contiene variables de entorno, URLs remotas con credenciales ni valores de configuración.
No se firma: verificar ZIP y manifiesto detecta corrupción, pero no autentica a su autor.
Conservar juntos en un canal de confianza.

## Verificación e interoperabilidad

El ZIP32 usa método STORE (sin compresión), orden estable, fecha fija 1980-01-01 y permisos
100644. El lector es deliberadamente estricto: solo acepta el formato canónico generado.
No es una biblioteca para extraer ZIP arbitrarios. Límite propio: 64 MiB de contenido,
menos de 65535 entradas, sin ZIP64. Fallar ante esos límites evita producir paquetes
parcialmente válidos. El límite es del empaquetador, no una cuota de Azure.

Se verifica CRC32, estructuras ZIP, hashes, listado y layout Azure Functions; después se
extrae en una carpeta nueva y se comparan todos los bytes. Se carga el SDK real y cada
módulo JS desde staging y desde la extracción, en procesos sin claves. El checker bloquea
fetch/http/https/net, restringe filesystem y subprocesos con permisos de Node, y nunca
invoca el handler. Esto valida importaciones, no arranque real del host ni integraciones.

El directorio de construcción conserva ZIP, manifest.json, staging, extracción y HOME/caché
npm aislados para inspección; todo está bajo artifacts/ (ignorado). Solo ZIP y manifest.json
serían candidatos a publicación futura, nunca el directorio completo. Los tests eliminan
únicamente sus propios directorios temporales, verificando la ruta absoluta.

## Reproducibilidad y límites

Comparar dos invocaciones limpias de build: SHA-256 y tamaño del ZIP deben coincidir
con el mismo commit, lockfile, herramientas y plataforma. Los manifiestos difieren en
createdAt; las rutas temporales no se incorporan. Git blobs evitan diferencias por CRLF;
fechas, permisos y orden no dependen del filesystem.

No se garantiza igualdad entre versiones de npm, sistemas operativos o cambios futuros
de dependencias. La caché vacía exige acceso al registro público. Los paquetes actuales
son JavaScript; un módulo nativo o un cambio de plataforma exige nueva validación Linux.
La carga en Windows no certifica comportamiento de Azure Linux/Flex Consumption, ni
recuperabilidad de despliegues anteriores. Core Tools y servicios productivos están fuera
de esta comprobación de importaciones.

## Integración posterior al CI (requiere autorización)

1. Ejecutar las 106 pruebas y los tests de empaquetado como pasos separados.
2. Construir en Ubuntu/Node 24 desde checkout limpio del commit que aprobó la validación.
3. Ejecutar verify y comprobar la carga extraída. Medir reproducibilidad en Linux.
4. Publicar solo verifika-backend.zip y manifest.json como artefacto independiente
   de los reportes diagnósticos; no añadir tareas de despliegue ni service connections.
5. Acordar retención, trazabilidad y permisos antes de usarlo en una fase de despliegue.

Referencias:
- https://learn.microsoft.com/en-us/azure/azure-functions/deployment-zip-push
- https://docs.npmjs.com/cli/v11/commands/npm-ci/

## Comprobaciones locales de esta implementación

En Windows, Node.js 24.16.0 y npm 11.13.0 (incluido junto a Node): 106 pruebas originales y 30 pruebas
específicas del empaquetado aprobadas. El ZIP inicial tiene 125 archivos y 904865 bytes.
Un lector independiente System.IO.Compression de .NET leyó sus 125 entradas y confirmó
los tamaños y SHA-256 contra el manifiesto. Se comprobó carga real de módulos desde
staging y extracción, sin handler ni proveedores. El host de Core Tools no se arrancó.
El resultado de las dos construcciones finales y sus manifiestos se conserva localmente
en artifacts/packages/ y se informa en la entrega; no se versionan artefactos generados.

El npm.cmd del PATH informa 12.2.0, pero el empaquetador selecciona primero el CLI incluido junto a process.execPath (11.13.0 en esta maquina). El manifiesto registra la version realmente ejecutada.

## Fase 6.2.2D: empaquetado incorporado al CI

Esta sección sustituye la propuesta de integración futura de arriba. El YAML tiene dos
etapas: Validate ejecuta las 106 pruebas originales y las 30 del empaquetador en tres
suites JUnit; Package depende del éxito completo de Validate. Ambas usan Ubuntu 24.04
y UseNode@1 con version 24.16.0 y checkLatest false. No cambian los casos de prueba ni
las dependencias de la aplicación.

Validate comprueba sintaxis de api/src, scripts y tests. Mantiene JUnit, LCOV y el artefacto
backend-ci-reports. LCOV incorpora api/src y scripts/packaging, excluyendo sus tests;
sigue siendo diagnóstico, sin umbral y con la limitación de atribución de módulos en vm.
La ejecución fallida de pruebas conserva su código de salida; publicar reportes no la
convierte en exitosa.

Package utiliza scripts/ci-package.cjs: exige checkout limpio y HEAD igual a
Build.SourceVersion. En PR este valor es el commit de integración propuesto por Azure,
no el HEAD de la rama origen. El manifiesto registra ese commit real. Se construye,
verifica y carga el paquete extraído sin handler ni proveedores, y se prepara una carpeta
backend-deployment con exactamente verifika-backend.zip y manifest.json. Staging,
extracción, caché y metadatos auxiliares no se copian a esa carpeta.

La tarea de publicación exige simultáneamente succeeded(), Build.SourceBranch igual a
refs/heads/main y Build.Reason diferente de PullRequest. En las PR se ejecuta Package,
pero la publicación de backend-deployment queda omitida. Los reportes diagnósticos sí
se publican. No hay conexiones de servicio, tareas de despliegue ni acceso a Azure.
La publicación efectiva desde main no puede verificarse en esta PR sin autorizar su merge;
debe comprobarse posteriormente, sin confundir publicación de artefacto con despliegue.

Para reproducir el adaptador localmente: utilizar un checkout limpio, definir EXPECTED_COMMIT
con git rev-parse HEAD y DEPLOYMENT_OUTPUT_ROOT con una carpeta absoluta existente y vacía;
ejecutar node scripts/ci-package.cjs. Para repetir, usar otra carpeta de salida. El adaptador
rechaza discrepancias de commit antes de instalar dependencias. No iniciar builds manuales
para sustituir la validación automática de esta PR.

Referencia de la tarea:
https://learn.microsoft.com/en-us/azure/devops/pipelines/tasks/reference/use-node-v1?view=azure-pipelines

## Exclusiones puntuales de Azure Identity

@azure/identity 4.14.1 incorpora @azure/msal-browser 5.27.0. Su paquete npm
incluye scripts/README.md y scripts/decode-logs.cjs por su campo files.
Son documentacion y una CLI manual de decodificacion de logs, invocada por
npm run decode-logs; no son entradas main/exports ni scripts de instalacion.
La inspeccion de lib/dist/src no encontro imports ni referencias a esos archivos.

El empaquetador omite exclusivamente esas dos rutas completas bajo
node_modules/@azure/msal-browser, antes de inspeccionar el paquete. La exclusion
exige version 5.27.0 en el lockfile; un cambio de version requiere nueva revision.
No se alteran node_modules instalados ni se permiten otras carpetas scripts.
Las entradas runtime, manifiestos y dependencias del SDK se conservan.

Una prueba genera un ZIP del arbol de trabajo con dependencias reales, verifica
su contenido y hashes, extrae fuera del repositorio y carga Azure Functions,
ManagedIdentityCredential y los modulos del backend con red bloqueada.
La resolucion de modulos externos esta prohibida; quitar Identity de la copia
extraida debe hacer fallar la carga. No solicita tokens ni invoca el handler.
Este ZIP temporal de prueba no es un artefacto de despliegue: la compilacion
oficial sigue exigiendo api limpio y obtiene su fuente desde el commit Git.

### Documentacion MSAL Node 7.1.2

Se omiten tambien, por ruta exacta y version verificada:
- node_modules/@azure/msal-node/src/config/Configuration.ts
- node_modules/@azure/msal-node/types/config/Configuration.d.ts

Ambos incluyen en JSDoc delimitadores PEM con solo tres puntos como contenido,
no credenciales. El detector preventivo rechaza el marcador sin interpretar
comentarios; se conserva sin excepciones. npm distribuye src/types mediante
files y el empaquetador recorre todas las dependencias, por eso los encontraba.
Son fuente TypeScript y declaraciones de tipos; no forman parte del runtime
CommonJS (lib/msal-node.cjs) ni de la entrada ESM (dist/index.mjs).
La busqueda en runtime no encontro referencias a esos dos archivos.

No se eliminan globalmente src, types ni archivos TypeScript: otros paquetes
pueden necesitarlos. El cambio solo afecta la seleccion de entradas del ZIP,
no los archivos instalados. Un cambio de version exige nueva revision.
Las pruebas conservan el rechazo de PEM en runtime y documentos no excluidos.
La carga aislada verifica el SDK real y los modulos del backend, pero no
acredita obtencion real de tokens ni permisos RBAC de Azure.


### Lanzadores generados por npm

El recorrido de produccion omite exclusivamente el directorio raiz
node_modules/.bin: npm lo genera a partir del campo bin de los paquetes
(shims en Windows, enlaces en Unix). No es una dependencia del lockfile.
El backend carga modulos JavaScript y no ejecuta esos lanzadores; Azure
Functions carga src/functions/*.js sin ejecutar npm start.
Se conservan los paquetes completos, incluidos index.js, cli.js y bin/*.js.
No se excluyen directorios bin de paquetes ni se modifica la instalacion local.
La omision ocurre antes de recorrer los enlaces de .bin; los enlaces fuera
de ese directorio siguen rechazados, al igual que un .bin que sea un enlace.
La inspeccion de un ZIP rechaza .bin si aparece. Secretos, integridad,
versiones y presencia de todas las dependencias del lockfile siguen validados.
La prueba del ZIP real extraido exige carga sin dependencias externas ni red.
Si se introduce en el futuro una llamada a CLI desde el backend, esta decision
requiere revision; no habilitar lanzadores globalmente.

## Lectura CLI y ejecutable Git confiable

`verify <directorio>` recibe una carpeta elegida por el operador y lee exclusivamente
`verifika-backend.zip` y `manifest.json`. Admite rutas con espacios y descargas fuera
del repositorio. Sustituye la antigua interfaz de dos rutas. Rechaza componentes
`..`, enlaces simb?licos/junctions en la ruta, archivos no regulares y escapes del
directorio can?nico. No usar carpetas modificables por terceros durante la lectura;
estas comprobaciones no constituyen un sandbox frente a un administrador hostil.
Los errores del CLI siguen mostrando ?nicamente c?digos saneados.

El adaptador CI y el empaquetador comparten una pol?tica expl?cita para Git:
`/usr/bin/git` en Ubuntu/Linux (propietario root, sin escritura de grupo/otros en
el ejecutable ni sus directorios); en Windows 11,
`C:\Program Files\Git\cmd\git.exe` o
`C:\Program Files (x86)\Git\cmd\git.exe`, con las ACL est?ndar protegidas
por administradores. Se rechazan enlaces en esas rutas. No se consulta PATH,
no hay variable de override y una instalaci?n no est?ndar falla de forma cerrada.
Cambiar esta pol?tica exige revisi?n; no copiar Git al checkout ni relajar las ACL.
La pol?tica conf?a en el sistema operativo y su instalaci?n administrativa, no
certifica la integridad de un equipo ya comprometido.

La instalaci?n de `api/` en Validate usa `--ignore-scripts`, igual que la
instalaci?n aislada de producci?n. El lockfile y las dependencias actuales no
requieren scripts de instalaci?n. Conservar los rechazos del empaquetador y
revisar nuevamente este requisito al actualizar dependencias.
