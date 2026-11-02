# Sonda temporal de lectura de cuota

Preparada, no desplegada ni activada. No crea endpoints ni cambia verify.
Se registra con app.hook.appStart del SDK de Azure Functions Node v4;
se ejecuta en el worker, no en Azure CLI ni en el proceso de despliegue.

## Activacion posterior (requiere autorizacion separada)

1. Publicar el artefacto validado con la sonda desactivada por defecto.
2. Confirmar VERIFIKA_DEMO_ENABLED=false, VERIFIKA_DEMO_QUOTA_AUTH_MODE=managed-identity
   y VERIFIKA_DEMO_QUOTA_BLOB_URL con la URL HTTPS exacta de
   verifikargad7a/verifika-demo-control/quota.json, sin query ni SAS.
3. Confirmar que quota.json conserva enabled=false, limit=10, used=1, active=null.
4. Solo tras autorizacion, establecer VERIFIKA_QUOTA_READ_PROBE=1. El cambio reinicia
   normalmente el host. WEBSITE_SITE_NAME debe ser verifika-api y lo aporta Azure;
   no configurarlo artificialmente. No activar la demostracion ni invocar verify.
5. Consultar los logs de aplicacion buscando el evento VERIFIKA_QUOTA_READ_PROBE.
   READ_OK exige token obtenido, HTTP 200, ETag valido, esquema y estado esperado.
   No se publican ETag, tokens, URL, cuerpos, cabeceras ni errores originales.
6. Desactivar el ajuste (0 o eliminarlo) tras observar el resultado. Comprobar
   mediante una lectura independiente que la cuota conserva sus valores.

Si no aparecen logs, el resultado es no concluyente: no asumir exito ni repetir
peticiones publicas. Verificar primero la recopilacion de logs del worker.
CONFIG_BLOCKED indica guardas no satisfechas; IDENTITY_FAILED, STORAGE_FAILED,
INVALID_BLOB y TIMEOUT son estados saneados. Los logs no explican la causa
interna completa. Un fallo no impide el arranque; el intento dura como maximo
cinco segundos y nunca se reintenta dentro del proceso.

Una captura por proceso NO es una captura global: reinicios y varias instancias
pueden generar varias lecturas. Puede haber costo minimo de ejecucion y lectura,
pero no consumo de cuota de Verifika ni llamadas a Gemini/Tavily. El GET utiliza
quotaAuthorization; no llama reserveDemo ni finishDemo. Solo acredita lectura,
no permisos de escritura ni el flujo completo HTTP. No hay fallback SAS.

## Retirada

Con autorizacion, desactivar/eliminar VERIFIKA_QUOTA_READ_PROBE, retirar
api/src/functions/quotaReadProbe.js, tests/quota-read-probe.test.cjs y este documento,
validar y desplegar el paquete sin sonda. Conservar quotaIdentity.js y todas las
pruebas permanentes. No tocar los ajustes de identidad, cuota, Bearer o proveedores.
