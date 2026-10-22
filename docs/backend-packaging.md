# Empaquetado local del backend

Esta herramienta genera y verifica un artefacto local; no publica, configura ni despliega Azure.
El YAML de CI permanece sin cambios. La fuente es el HEAD local: antes de construir,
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
node scripts/packaging/package.cjs verify artifacts/packages/build-XXXX/verifika-backend.zip artifacts/packages/build-XXXX/manifest.json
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
