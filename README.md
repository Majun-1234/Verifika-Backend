# Verifika Backend

Backend de Verifika para recibir texto, extraer una afirmación verificable, buscar fuentes y generar una evaluación. Este repositorio separa el código del servidor del frontend React y de la extensión de Chrome.

## Estado de esta incorporación

El código de `api/` se conserva sin cambios respecto de su origen. Esta rama no incorpora pipelines ni infraestructura y no acredita un despliegue, una prueba de extremo a extremo ni el funcionamiento de las APIs externas. El historial original permanece en el repositorio frontend; esta incorporación registra una copia trazable, no una fusión de ambos historiales.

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

Se requieren Node.js y npm compatibles con las dependencias bloqueadas, Azure Functions Core Tools compatible con Functions v4 y acceso a los servicios externos para una verificación real. El pipeline del repositorio de origen especifica Node.js 20.x; la compatibilidad con el host efectivo debe comprobarse antes de desplegar. No se instala Core Tools automáticamente desde este proyecto.

1. Desde `api/`, instalar las dependencias con `npm ci`.
2. Preparar localmente `local.settings.json` a partir de `local.settings.json.example` y configurar los ajustes necesarios mediante un canal seguro.
3. Configurar el almacenamiento requerido por el host. Si se utiliza almacenamiento de desarrollo, disponer del emulador correspondiente.
4. Ejecutar `npm start` desde `api/`; el script invoca `func start`.

No versionar `local.settings.json`, archivos `.env`, claves, `node_modules` ni artefactos. Esta incorporación no añade reglas `.gitignore`; revisar los archivos seleccionados antes de cada commit. No incluir la configuración local con secretos en paquetes de despliegue.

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
