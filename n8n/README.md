# Automatización con n8n (carpeta vigilada → aviso)

**Qué hace.** Cada 5 minutos, n8n llama por HTTP a la herramienta `procesar_pdfs_nuevos` del servidor MCP. El **servidor** revisa la carpeta `data/biblioteca/`, registra cada PDF nuevo (completando sus metadatos desde el DOI cuando lo trae) y crea un borrador de ficha de lectura. Si hubo novedades, n8n avisa por Telegram o por correo. n8n no toca la base de datos ni los PDF: solo habla MCP.

```
Cada 5 minutos ──► Llamar al servidor MCP ──► Leer resultado ──► ¿Hay novedades? ──► Telegram / correo
                   POST http://127.0.0.1:3334/mcp
                   tools/call procesar_pdfs_nuevos
```

El flujo está en `flujo-pdf-nuevos.json`, en esta misma carpeta.

## Qué está verificado y qué no

| Parte | Estado |
|---|---|
| La llamada HTTP del flujo (cabeceras, cuerpo JSON-RPC, token) y el código del nodo «Leer resultado» | **Probados** contra el servidor real (`npm test` y simulación de la llamada) |
| `procesar_pdfs_nuevos` (registra, crea ficha, no repite avisos, ignora archivos a medio copiar) | **Probado** (`test/http-doi.test.js`) |
| Importar el JSON en n8n, los nodos Telegram/correo y las credenciales | **No verificado**: no se pudo ejecutar n8n en el entorno de desarrollo. Los nombres de los parámetros siguen el formato de n8n, pero pueden pedir un ajuste menor según la versión |

## Puesta en marcha (en el PC donde corre el proyecto)

1. **Servidor MCP en marcha.** `npm start` (levanta el portal y el servidor MCP HTTP en `127.0.0.1:3334`). Si solo quieres el servidor: `npm run mcp:http`.
2. **Token.** Es el valor de `MCP_HTTP_TOKEN` en `.env` (si no lo definiste, el que se generó en `data/mcp-token.txt`).
3. **Instalar n8n** (necesita Node; revisa en la documentación de n8n qué versión de Node exige la versión actual):
   ```
   npx n8n
   ```
   Abre `http://localhost:5678` y crea la cuenta local.
   > Si usas n8n en **Docker**, `127.0.0.1` es el contenedor, no tu PC, y el servidor MCP solo acepta conexiones locales. Para este proyecto usa `npx n8n`.
4. **Importar el flujo:** menú de tres puntos (arriba a la derecha) → *Import from file* → `n8n/flujo-pdf-nuevos.json`.
5. **Credencial del servidor:** en el nodo «Llamar al servidor MCP» → *Credential* → *Create new* → tipo **Header Auth** → Name: `Authorization`, Value: `Bearer ` seguido del token (con el espacio).
6. **Aviso:** activa **uno** de los dos nodos finales y crea su credencial.
   - Telegram: crea un bot con @BotFather, copia el *token* del bot a la credencial y pon tu `chatId`.
   - Correo: credencial SMTP (por ejemplo la de tu cuenta con contraseña de aplicación) y tu dirección.
   Con ambos desactivados el flujo igual corre y puedes ver el mensaje en el resultado de la ejecución (sirve para la demostración).
7. **Probar:** copia un PDF nuevo a `data/biblioteca/`, espera unos segundos (el servidor ignora archivos modificados hace menos de 5 s) y pulsa **Execute workflow**. Debe aparecer `hay_novedades: true`, y el documento y su ficha en el portal.
8. **Dejarlo programado:** activa el flujo con el interruptor *Active*. Desde entonces se dispara solo cada 5 minutos.

## Si algo falla

| Síntoma | Causa probable |
|---|---|
| `401` en el nodo HTTP | La credencial no tiene `Bearer ` delante del token, o el token cambió |
| `406 Not Acceptable` | Falta la cabecera `Accept: application/json, text/event-stream` (viene en el flujo; no la quites) |
| `ECONNREFUSED` | El servidor MCP no está corriendo (`npm start`) |
| `hay_novedades: false` aunque copiaste un PDF | El archivo es muy reciente (<5 s) o ya estaba registrado; revisa `procesados` y `omitidos_por_error_previo` |
| Un PDF aparece en `errores` | Es un escaneo sin texto o está dañado; se avisa una sola vez y no se reintenta hasta que el archivo cambie |
