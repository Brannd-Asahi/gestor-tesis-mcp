# Gestor de tesis y referencias bibliográficas con MCP

Proyecto final del Seminario de Actualización (UNIAJC), caso 6. Es una biblioteca digital para quien escribe una tesis: registra artículos en PDF, completa sus datos desde el DOI, los organiza por carpeta, tema, autor o año, busca dentro de su texto completo con número de página, genera referencias APA 7 y MLA 9, guarda fichas de lectura y ofrece un asistente de IA que responde **citando documento y página, sin inventar fuentes**.

Toda la lógica vive en un **servidor MCP** (Model Context Protocol). El portal, el asistente, el agente en Python y n8n son clientes de ese servidor: ninguno toca la base de datos directamente.

## Arquitectura

```
 1. Interfaz web (public/)          Buscar · Biblioteca · Citas · Asistente · Laboratorio MCP · Registro MCP en vivo
            │ HTTP
 2. Backend (src/web/)              Express, subida de PDF, sesiones, confirmación humana
    ├─ Agente (agent.js)            bucle modelo ⇄ herramientas (máx. 8 pasos)
    └─ Modelo (src/web/llm/)        Gemini · Claude · Simulado (sin IA)
            │ protocolo MCP sobre HTTP, con token (cliente: mcp-client.js)
 3. Servidor MCP (src/mcp/)         20 tools · 9 resources · 3 prompts · stdio y HTTP
            │
 4. Datos (src/core/, data/)        SQLite con búsqueda de texto completo por página · PDF en data/biblioteca/
```

| Cliente del servidor MCP | Transporte | Cómo se usa |
|---|---|---|
| Portal web y su asistente | HTTP (`127.0.0.1:3334/mcp`, token Bearer) | `npm start` lo levanta todo |
| Agente en Python | HTTP | `python agente_python/agente.py` |
| n8n (flujo programado) | HTTP | importar `n8n/flujo-pdf-nuevos.json` (ver `n8n/README.md`) |
| MCP Inspector o Claude Desktop | stdio | `node src/mcp/server.js` |

Cada botón del portal y cada decisión del modelo se convierte en una llamada MCP (`tools/call` o `resources/read`), visible en el panel «Registro MCP».

## Requisitos

- Node.js 22.13 o superior (usa el SQLite integrado de Node; no hay nada que compilar).
- Opcional: Python 3.9 o superior, para el agente en Python (solo usa la biblioteca estándar).
- Opcional: una clave de API para el asistente. Sirve **una** de las dos: Gemini (Google AI Studio, con capa gratuita) o Claude (consola de Anthropic, de pago con créditos prepago). Sin clave, el asistente funciona en modo «Simulado».

## Instalación y uso

```bash
npm install
copy .env.example .env    # en Linux/macOS: cp .env.example .env ; luego completa las claves
npm test                  # todas las pruebas deben pasar (fail 0)
npm run verificar         # revisión rápida del servidor MCP y de la configuración
npm start                 # abre http://localhost:3000
```

La biblioteca empieza vacía. Los documentos se agregan desde **Biblioteca → Subir PDF** (o copiando PDF a `data/biblioteca/`, que procesa la automatización de n8n). Todo se guarda en la carpeta `data/` (base de datos y PDF), que no se sube al repositorio.

## Herramientas del servidor MCP (20)

| Tool | Qué hace |
|---|---|
| `buscar_documentos` | Busca por palabras en metadatos y en el texto completo de los PDF; devuelve fragmentos con página. Filtros por tema, autor, año y carpeta |
| `listar_documentos` | Lista organizada por autor, título, año, tema, fuente, tipo o carpeta |
| `obtener_documento` | Metadatos y, si se pide, el texto de una página |
| `buscar_en_documento` | Pasajes de un solo documento para una pregunta, con página |
| `registrar_documento` / `indexar_pdf` | Registra un PDF de la biblioteca; con su DOI completa autores, año, título y revista desde Crossref (OpenAlex de respaldo) |
| `completar_desde_doi` | Corrige los datos de un documento ya registrado a partir de su DOI |
| `procesar_pdfs_nuevos` | Carpeta vigilada: registra los PDF nuevos y crea su borrador de ficha. La llama n8n |
| `agregar_referencia` / `actualizar_referencia` | Alta y edición manual, con validación |
| `organizar` / `etiquetar_documento` | Carpeta (capítulo) y temas |
| `eliminar_referencia` | Destructiva: exige `confirmar: true` y el asistente no puede ejecutarla por su cuenta |
| `crear_ficha` | Borrador extractivo: solo frases literales del PDF, cada una con su página |
| `guardar_ficha_lectura` | Ficha completa; rechaza citas textuales que no estén en la página indicada |
| `generar_referencia` / `generar_cita` | Referencia y cita en el texto, APA 7 o MLA 9, armadas por código |
| `generar_bibliografia` / `exportar_bibliografia` | Lista alfabética de una carpeta, un tema o toda la biblioteca |
| `resumen_biblioteca` | Estadísticas por año, fuente, carpeta y tema |

**Resources (solo lectura):** `biblioteca://catalogo`, `biblioteca://temas`, `biblioteca://estadisticas`, `tesis://guia-apa` y las plantillas `biblioteca://documento/{id}` (también `/texto` y `/ficha`), `tesis://documento/{id}` y `tesis://fichas/{id}`.
**Prompts:** `preparar_ficha`, `estado_del_arte`, `comparar_autores`.

## Criterios de aceptación del caso

| Criterio | Cómo se comprueba |
|---|---|
| El DOI completa los metadatos | Subir un PDF que trae su DOI, o «Completar desde el DOI» en un documento: se llenan autores, año, título y revista |
| La referencia APA coincide con la manual | «Citas y bibliografía» → APA 7, y comparar con el manual |
| La búsqueda temática devuelve documentos con fragmento y página | Buscar «machine learning education» o preguntar al asistente por aprendizaje automático en educación |
| Sin respaldo, no inventa | Preguntar al asistente por un tema ausente (por ejemplo, dinosaurios): responde que no lo encuentra en la biblioteca |

## Seguridad

- Validación con `zod` en cada tool (años, formato de DOI, URL http/https, longitudes). Los errores vuelven con un mensaje claro.
- Solo se registran PDF de verdad (cabecera `%PDF-`), dentro de `data/biblioteca/`; rutas con `..` o fuera de la carpeta se rechazan. Subidas de hasta 25 MB.
- El servidor HTTP escucha solo en `127.0.0.1`, exige token Bearer y valida el encabezado `Host` (contra DNS rebinding).
- El texto de los PDF llega al modelo marcado como contenido no confiable: es dato, no orden.
- Borrar exige confirmación de una persona; el agente en Python ni siquiera recibe esa herramienta.
- SQL parametrizado y consultas de texto completo saneadas.
- Las referencias las arma el código, no el modelo, y avisan cuando falta un dato.

La prueba con un documento que esconde una orden para borrar la biblioteca está en `docs/prueba-de-seguridad.md`.

## Límites conocidos

- La búsqueda es por palabras, no por significado: una pregunta en español encuentra sobre todo textos en español.
- Los datos que se leen de un PDF son una sugerencia y pueden fallar (sobre todo título y autores): se revisan o se completan con el DOI.
- PDF escaneados (sin texto) no se pueden indexar: haría falta OCR.
- Los DOI de arXiv no están en Crossref; se intentan por OpenAlex.
- El formato APA/MLA cubre artículo, libro, capítulo, tesis, informe y web, no todos los casos del manual.
- El acceso es local (un solo usuario). Para varios usuarios haría falta autenticación por usuario.

## Pruebas

`npm test` ejecuta 46 pruebas: servidor MCP, API del portal, búsqueda, citas, DOI (con un Crossref simulado), automatización, seguridad (incluida la inyección de instrucciones con un modelo que obedece), adaptadores de Gemini y Claude (con servidores simulados) y el agente en Python con ambos modelos simulados (se omiten si no hay Python).

## Estructura

```
src/mcp/        servidor MCP: build-server.js (tools, resources y prompts), server.js (stdio), http.js (HTTP)
src/core/       base de datos (db.js), lectura de PDF (pdf.js), citas (citations.js), DOI (doi.js)
src/web/        portal: server.js, cliente MCP, agente y adaptadores de modelo (llm/)
src/verificar.js  revisión rápida (npm run verificar)
public/         interfaz web
agente_python/  agente en Python: cliente MCP por HTTP + modelo (Gemini o Claude)
n8n/            flujo de automatización importable y sus instrucciones
docs/           prueba de seguridad
test/           pruebas automáticas y sus PDF de prueba
```

## Usarlo desde Claude Desktop (opcional)

En la configuración de Claude Desktop (`claude_desktop_config.json`), con la ruta real del proyecto:

```json
{ "mcpServers": { "gestor-tesis": { "command": "node", "args": ["C:\\ruta\\al\\proyecto\\src\\mcp\\server.js"] } } }
```
