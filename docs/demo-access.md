# Acceso temporal para demostracion (Fase 3.4.1)

Implementado localmente; NO desplegado ni configurado en Azure. No es identidad de
usuario: autoriza al poseedor de una credencial aleatoria. No sustituye Entra ID.
El artefacto #40 no contiene esta proteccion: se necesitara un nuevo artefacto CI
tras revision e integracion autorizadas. No desplegar #40 esperando este control.

## Comportamiento

`POST /api/verify` mantiene el trigger `anonymous` de Functions porque valida su
propio Bearer antes de leer el JSON y antes de acceder a proveedores. No existe
modo anonimo de desarrollo. Sin configuracion completa, habilitada y vigente,
el endpoint queda cerrado. El contrato de exito y los errores existentes de
entrada/proveedores no cambian para solicitudes autorizadas.

- 401: Bearer ausente, malformado o incorrecto; respuesta generica.
- 503: demo deshabilitada, vencida, mal configurada o almacenamiento no verificable.
- 429: cuota agotada, reserva activa o conflicto de ETag. No reintentar automaticamente.
- Entradas invalidas autorizadas: 400; no consumen cuota ni invocan proveedores.
- Cada entrada valida admitida consume UN cupo antes de proveedores, incluso si
  estos fallan o no hay evidencia. Maximo dos llamadas Gemini y una Tavily por cupo;
  no se modifican las llamadas existentes ni hay reintentos.

El servidor calcula SHA-256 del Bearer y compara dos digests de igual longitud
con timingSafeEqual. El token debe provenir de 32 bytes criptograficamente
aleatorios, codificados base64url sin padding (43 caracteres). Un hash no protege
un token debil de ataques por diccionario. El token no se guarda ni registra.

## Configuracion futura (solo nombres; no hay valores reales en Git)

| Variable | Uso |
| --- | --- |
| VERIFIKA_DEMO_ENABLED | Exactamente `1` habilita; cualquier otro valor cierra. |
| VERIFIKA_DEMO_TOKEN_SHA256 | Hash hexadecimal SHA-256 de 64 caracteres del token. Nunca el token original. |
| VERIFIKA_DEMO_EXPIRES_UTC | UTC canonico `YYYY-MM-DDTHH:mm:ssZ`; fecha valida y futura. |
| VERIFIKA_DEMO_QUOTA_BLOB_URL | HTTPS sin query, credenciales ni puerto: cuenta Azure Blob y ruta exclusiva `/verifika-demo-control/quota.json`. No usar tfstate ni despliegues. |
| VERIFIKA_DEMO_QUOTA_SAS | SAS privado limitado a ese blob: `sr=b`, `sp=rw`, `spr=https`, expiracion y firma. Solo servidor. |

Las claves Gemini/Tavily permanecen exclusivamente en los ajustes existentes.
El SAS es otra credencial de almacenamiento: no incorporarlo a Git, bundles,
argumentos registrados, errores, capturas ni reportes. No necesita permisos para
listar, eliminar ni crear contenedores. No cambiar Shared Key de la cuenta de
Terraform: usar preferentemente la cuenta operativa existente, con un contenedor
privado dedicado. El backend no crea el contenedor ni el blob automaticamente.

Local: configurar explicitamente estos mismos ajustes mediante una sesion local
privada o local.settings.json ignorado. Sigue exigiendo Bearer y cuota persistente
HTTPS; no admite un contador en memoria ni bypass por NODE_ENV/Development.
Esta fase no implementa soporte HTTP/Azurite. Las pruebas simulan Storage sin red.
No cambiar .env, local.settings.json ni ajustes Azure como parte de esta entrega.

## Blob inicial, preparacion posterior autorizada

Crear mediante operacion que no sobrescriba un blob existente, con el limite
acordado. Ejemplo documental, NO aplicado:

```json
{"version":1,"enabled":false,"limit":10,"used":0,"active":null}
```

`limit` y `used` son enteros seguros; el limite debe ser positivo. La ausencia,
esquema invalido, falta de ETag o errores de lectura cierran el acceso. El limite
es global para todas las instancias que usan esta misma cuenta/blob: no repartir
instancias entre destinos distintos ni borrar el control para recuperarlo.

Una lectura GET y una escritura PUT con If-Match al ETag observado actualizan
atomica y conjuntamente `used + 1` y `active` (UUID de reserva). Solo el ganador
puede continuar. No se usan leases ni bloqueos con caducidad. Al terminar, se lee
la reserva y se borra SOLO si su UUID coincide, usando otro If-Match. Nunca se
devuelve cuota. Timeout de cada operacion Storage: 5 segundos, incluido el cuerpo;
los presupuestos existentes de proveedores siguen siendo 30/15/60 segundos.

Si el PUT fue aplicado pero su respuesta se pierde, no se llama a proveedores:
queda consumido el cupo y posiblemente bloqueada la reserva. Si falla la liberacion,
se conserva la respuesta normal ya calculada y se registra solo
`demo_control_release_failed`; no se afirma que la reserva haya sido liberada.
Las siguientes solicitudes quedan bloqueadas mientras active siga ocupado.

La exclusividad cubre el flujo del backend. Cancelar fetch no demuestra que el
proveedor externo haya detenido su procesamiento remoto. Tampoco es una defensa
contra DDoS o un limite monetario: peticiones rechazadas aun consumen ejecucion
Azure y, si la credencial es valida, pueden consultar Storage.

## Generar la credencial posteriormente, no ejecutado

En una PowerShell privada y sin transcripcion, generar en memoria:

```powershell
$demoBytes = New-Object byte[] 32
$demoRng = [Security.Cryptography.RandomNumberGenerator]::Create()
$demoRng.GetBytes($demoBytes)
$demoRng.Dispose()
$demoCredential = [Convert]::ToBase64String($demoBytes).TrimEnd('=').Replace('+','-').Replace('/','_')
$demoSha = [Security.Cryptography.SHA256]::Create()
$demoHash = [BitConverter]::ToString($demoSha.ComputeHash([Text.Encoding]::UTF8.GetBytes($demoCredential))).Replace('-','').ToLowerInvariant()
$demoSha.Dispose()
```

El bloque no imprime valores. Transferir el token por un medio privado al usuario
que lo introducira manualmente en la futura extension; configurar SOLO demoHash en
VERIFIKA_DEMO_TOKEN_SHA256. No pasar secretos como argumentos de comandos ni pegarlos
en el chat. Limpiar variables/portapapeles y cerrar la sesion privada despues.
La extension actual no ha sido modificada: falta implementar la entrada manual y
el encabezado Bearer antes de una demo de extremo a extremo.

## Habilitar, revocar, restablecer

1. Mantener VERIFIKA_DEMO_ENABLED deshabilitado mientras se aprovisiona el control.
2. Verificar blob, limite, SAS, hash y expiracion. Usar el mismo destino en todas
   las instancias. Habilitar el estado persistente con ETag y despues el ajuste.
3. Para cerrar nuevas admisiones: escribir `enabled=false` en el blob mediante
   If-Match conservando used/active; despues deshabilitar el ajuste del servidor.
   Un conflicto exige revisar el estado, no sobrescribirlo. Las operaciones ya
   admitidas pueden terminar; la propagacion de ajustes de Functions no es instantanea.
4. Revocar/rotar sin codigo: cerrar, esperar que terminen las operaciones admitidas,
   cambiar el hash y la expiracion, verificar propagacion/reinicio y reabrir.
   Rotar credencial no restablece used. Nunca reabrir mientras subsistan workers
   con configuracion anterior o dudas de ejecucion.
5. Restablecer cuota SOLO bajo supervision y con acceso cerrado, una vez confirmada
   la ausencia de ejecuciones activas: actualizar used=0 y limite acordado con
   If-Match. No limpiar active por tiempo transcurrido. Ante reserva huerfana,
   confirmar terminacion de workers antes de limpiar manualmente su UUID.
   No existe recuperacion destructiva ni automatica en el codigo.

El control persistente permite cierre global sin depender solo de ajustes de
procesos. No protege frente a un administrador que lo borre, cambie de destino o
restablezca indebidamente. Preservar el blob como evidencia operativa privada.

## Validacion y limites

Pruebas locales con Bearer/SAS sinteticos y Storage simulado; ninguna llamada real.
Cubren CAS simultaneo, agotamiento, reserva huerfana, fallos inciertos, errores de
almacenamiento, contrato HTTP y ausencia de secretos en respuestas/registros.
No acreditan permisos SAS, conectividad ni concurrencia real en Azure. Antes de
publicar, autorizar una prueba controlada de Storage sin proveedores y revisar
telemetria de plataforma para que no capture query strings SAS ni Authorization.
El codigo no introduce telemetria de URLs, tokens, cuerpos ni excepciones Storage.

Referencias: https://learn.microsoft.com/en-us/azure/storage/blobs/concurrency-manage
https://learn.microsoft.com/en-us/rest/api/storageservices/put-blob