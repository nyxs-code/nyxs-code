# La nube de Nyxs: un ordenador por cuenta

Estado: fase 1 hecha, sin publicar (2026-12-17); las demás, sin empezar. Sustituye las fases 2 y 3 de
`proyectos-nube-spec.md` (un contenedor por turno). Es el contrato de todo el trabajo de la nube:
se cambia aquí primero y después en el código.

## Qué recibe el usuario

- **Su ordenador en la nube.** Cada cuenta de Nyxs tiene uno, siempre el mismo: un contenedor
  Linux en el servidor de Nyxs con su propio disco. Lo que se clona, instala o configura allí sigue al día
  siguiente, como en un PC propio.
- **«Nube de Nyxs» en «Dónde trabaja»** (`MachineSelector`), junto a «Este equipo» y las
  máquinas SSH. Una sesión en la nube sigue trabajando aunque se cierre Nyxs en todos los equipos.
- **La misma sesión en todos sus equipos, en vivo.** Cualquier PC con la cuenta iniciada ve las
  sesiones de la nube en Recientes, ve escribir al agente palabra a palabra, le escribe y lo para.
  La cabecera dice en qué equipos está abierta.
- **Continuar en la nube** (una sesión de este equipo pasa a la nube) y **Traer a este equipo**
  (una de la nube pasa a este PC).
- **No gasta cuando no se usa.** El ordenador se duerme solo; tras mucho tiempo sin volver, se
  archiva. Al volver se despierta sin hacer nada.

## Piezas

```
App (Trabajo) ─┐                         ┌─ ordenador de la cuenta A (contenedor + volumen)
App (Casa) ────┼─ HTTPS/SSE ─ server-rs ─┼─ ordenador de la cuenta B
               │   /api/cloud            │      ▲ enlace WebSocket saliente
               │        │                │      │
               │     Postgres ── cloud-runner (crea, despierta, duerme, archiva)
```

1. **`server-rs` (`src/cloud/`)**: API, eventos guardados, reparto en vivo (SSE) a los equipos y
   punto de llegada del enlace de cada ordenador.
2. **`cloud-runner`**: ya no ejecuta turnos. Gestiona el ciclo de vida de los ordenadores (crear,
   despertar, dormir, archivar, restaurar, actualizar la imagen) con el socket de Docker, que solo él tiene.
3. **Imagen `nyxs-cloud-pc:<versión>`** (sucesora de `nyxs-cloud-worker`): Debian con Nyxs para
   Linux, git, gh, node, Python, las CLI de agentes y Xvfb. Lleva dentro:
   - **`nyxs-remote daemon`**: el ayudante remoto (`src-tauri/remote/`) en modo demonio. Es dueño
     de los procesos (terminales, servidores de desarrollo, CLI de agentes), guarda su salida y
     deja reengancharse tras un corte.
   - **`nyxs --host`**: Nyxs sin ventana, un solo proceso para todas las sesiones de la cuenta.
     Corre los turnos (el bucle de los modelos integrados y las CLI de agentes) y manda sus
     eventos por el enlace. Parte de lo que hace hoy `nyxs --job` (`src/cloudWorker.ts`), pero
     por sesión y de larga vida, no por turno.
   - **Chromium sin ventana** (`chromium-headless-shell`), el navegador de los agentes: ver
     «El navegador del agente».

El contenedor no expone puertos. Al arrancar abre un **WebSocket saliente** a
`wss://api.nyxs.dev/api/cloud/link` con un token propio del ordenador. Por ese enlace pasan los
eventos de las sesiones, los mensajes del usuario y el protocolo del ayudante (archivos, terminal,
git, LSP, túneles de la vista previa).

## El navegador del agente

El agente de una sesión abre y prueba webs con las mismas herramientas que en la app
(`src/lib/browserTools.ts`), que no ve nadie: el usuario ve lo que el agente le enseña.

- **Una sola versión de cada herramienta.** Los comandos de la vista previa (`preview_webview/agent.rs`,
  `preview_tools.rs`, `preview_devtools.rs`, `preview_frames.rs`) y el puente de la página
  (`preview_agent.js`) trabajan sobre una `Page` (`preview_page.rs`): el webview de una pestaña o una
  página de este Chromium. `src-tauri/src/headless_browser/` solo tiene lo que en la app hace la
  ventana (abrir, fotografiar, cerrar) y `src/host/browser.ts` se lo ofrece a las herramientas.
- **El proceso.** Uno para todas las sesiones, por tuberías (`--remote-debugging-pipe`): no abre
  ningún puerto y termina con Nyxs. Arranca con la primera página y se cierra con la última pestaña;
  una sin usar se cierra a los 15 minutos.
- **Cada sesión tiene sus cookies y su almacenamiento**, en memoria: no llegan a otra ni al disco, y se
  van con su navegador.
- **Sin el aislamiento propio de Chromium**, que necesita espacios de nombres de usuario y el
  contenedor no los da: el aislamiento es el del contenedor, igual que para las órdenes del agente.
- **Las capturas** se guardan además en `/tmp/nyxs-screenshots/<sesión>` (las 30 últimas) y la
  herramienta dice la ruta: puesta como imagen en la respuesta, llega a los equipos del usuario como
  cualquier otra (`src/host/pictures.ts`).
- **Las páginas HTML del proyecto** se abren sin servidor en `http://nyxspreview.localhost:<puerto>`, que
  Nyxs contesta dentro del propio navegador (`Fetch.requestPaused`) con lo mismo que en la app.
- Los diálogos (`alert`, `confirm`, `prompt`) se aceptan solos y quedan en la consola; las descargas se
  rechazan. Una ventana que abre la página pasa a ser la de la pestaña hasta que se cierra.
- La imagen crece unos 320 MB (con fuentes para Arial, emojis y chino, japonés y coreano). Abierto ocupa
  unos 140 MB, y de 185 a 290 MB con webs reales (medido el 2026-12-30).

## El ordenador de una cuenta

- **Identidad fija.** Tabla `cloud_machines`, una fila por cuenta: `account_id` (PK), `host`
  (la máquina física, hoy solo una), `container` (`nyxs-pc-<account_id>`), `volume`
  (`nyxs-home-<account_id>`), `state`, `image_version`, `disk_bytes`, `last_activity_at`,
  `woke_at`, `slept_at`, `archived_at`, `archive_key`, `link_token_hash`. Se crea la primera vez
  que la cuenta usa la nube. Una cuenta no cambia nunca de ordenador ni de máquina física (si un día
  hay varias, la fila dice cuál es la suya).
- **Su disco.** El volumen se monta en `/home/nyxs`, el `HOME` del usuario `nyxs` (no root). Ahí
  viven los repos (`~/projects/<nombre>`), los worktrees de las sesiones, las cachés (npm, cargo,
  pip), los inicios de sesión de las CLI y las sesiones (`~/.nyxs`). Lo que está fuera de
  `/home/nyxs` se pierde al actualizar la imagen. El prompt del sistema lo dice e indica cómo
  instalar en el home (`npm -g` con prefix en el home, `pipx`, `cargo install`, binarios en
  `~/.local/bin`).
- **Límites.** 4 hilos y 16 GB de RAM (`--cpus`, `--memory`; `CLOUD_PC_CPUS` y `CLOUD_PC_MEMORY`).
  Disco: 100 GB por cuenta (`CLOUD_PC_DISK_LIMIT_GB`), medido por el runner con `du` (los volúmenes
  de Docker no tienen cuota). Al 90 % se avisa en la app. Al 100 % no entran mensajes nuevos: la API
  responde `429 { "error": "disk_full", "limit": <bytes> }` hasta que se libere espacio, pero se puede
  despertar y borrar archivos. Si sigue escribiendo 5 GB más, el runner lo para (`detail: "disk_full"`);
  el que despierta ya pasado puede quedarse, no crecer.
- **Lo que ve de sí mismo.** Sus recursos, no los del servidor: `nproc`, `free`, `df`, `lscpu`, la carga
  y lo que leen Node o Python. La imagen los escribe desde su cgroup y el runner los monta sobre los de
  `/proc` (`cloud-runner/pc/README.md`, «Its resources»). Del servidor queda el tiempo encendido
  (`uptime`), del que `ps` saca cuánto lleva cada proceso.
- **Reserva del servidor.** El runner mira el disco libre cada 5 s. Con menos de 150 GB
  (`CLOUD_PC_BOX_FREE_GB`) no despierta a nadie (`box_full`), y con menos de la mitad para los que estén
  despiertos (`detail: "box_disk"`).
- **Aislamiento.** El mismo de hoy: red `nyxs-cloud` sin tráfico entre contenedores ni hacia
  rangos privados, el host, los demás servicios de la máquina, MinIO o Postgres (`cloud-runner/infra/`). Además,
  `--cap-drop ALL`, `no-new-privileges`, `--pids-limit 512`, sin socket de Docker ni montajes del host.
- **Claves.** Se guardan cifradas en `cloud_secrets`, como hoy. No van como variables del
  contenedor: `nyxs --host` las pide por el enlace al empezar cada turno y solo las tiene en
  memoria. Nunca se escriben en el disco ni salen en los registros. Las mismas claves llegan a
  los PCs de la cuenta («Claves en todos tus equipos»).

## Reposo: no gastar cuando nadie la usa

Hay cuatro estados, que guarda `cloud_machines.state`:

| Estado | Qué hay | Cuánto gasta |
|---|---|---|
| `despierta` | Contenedor en marcha | CPU, RAM y disco |
| `dormida` | Contenedor parado (`docker stop`), volumen intacto | Solo disco |
| `archivada` | Volumen comprimido (`tar.zst`) fuera de Docker; volumen y contenedor borrados | Solo el archivo comprimido |
| `nueva` | Nada todavía | Nada |

**Qué cuenta como actividad.** Un turno en marcha; un mensaje, una pulsación en la terminal o
una operación con archivos del usuario. **Tener la app abierta mirando no cuenta**: un PC que se
deja encendido toda la noche no mantiene despierto el ordenador. `last_activity_at` se actualiza
con cada actividad.

**Despierta → dormida.** El runner la duerme cuando lleva `CLOUD_IDLE_SLEEP_MIN` (30) minutos sin
actividad y sin turnos en marcha. Antes avisa por el enlace: `nyxs --host` guarda las sesiones y el
demonio cierra los procesos con tiempo para terminar (`docker stop -t 30`). Los servidores de
desarrollo y las terminales se cierran al dormir. En las sesiones se ve «Pausado por inactividad»
y no se reanudan solos.

**Dormida → archivada.** Tras `CLOUD_ARCHIVE_DAYS` (30) días dormida, el runner comprime el
volumen a un archivo en MinIO (bucket `nyxs-cloud-archives`, clave en `archive_key`), comprueba
que se pueda leer y después borra el volumen y el contenedor. Lo sube y lo baja el runner: la red
de los contenedores no alcanza MinIO. Un archivado no se borra solo (se decidirá más adelante).

**Despertar.** Lo despierta abrir una sesión de la nube, mandarle un mensaje, abrir su terminal o
explorar sus archivos. Desde `dormida`, `docker start`, en pocos segundos; la app muestra
«Despertando tu ordenador…». Desde `archivada`, se restaura el volumen y después arranca; puede
tardar minutos y la app muestra «Restaurando tu ordenador…» con el progreso. Un turno mandado
mientras duerme espera en la cola y empieza al despertar.

**Límite de la máquina.** Como mucho `CLOUD_MAX_AWAKE` (5) ordenadores despiertos a la vez, porque la
máquina tiene además otros servicios. Si hace falta despertar otro, se duerme antes el que lleva más
tiempo sin actividad y sin turnos en marcha. Si todos están trabajando, el despertar espera en la
cola y la app dice «La nube está llena, empieza en cuanto haya sitio».

**Turnos muy largos.** Un turno se corta a los `CLOUD_TURN_TIMEOUT_MIN` (120) minutos, para que un
agente atascado no mantenga despierto el ordenador sin fin.

**Las máquinas SSH usan la misma regla.** El demonio del ayudante en una máquina SSH se cierra solo
a los 30 minutos sin clientes conectados y sin procesos que el usuario haya dejado en marcha.

## Contrato del ordenador: tabla, runner y enlace

Si algo de aquí no encaja al programarlo, se pregunta en la sala y se cambia aquí primero.

**La tabla** es `server-rs/src/cloud/machines.sql` (la leen también las pruebas del runner). La API
solo escribe lo que pide el usuario (`wake_requested_at`, `action`) y la actividad
(`last_activity_at`, `busy_until`); **solo el runner cambia `state`**. Estados en el código: `new`,
`waking`, `awake`, `sleeping`, `asleep`, `archiving`, `archived`, `restoring`. `user_id` no tiene
clave foránea. Al borrar una cuenta, la API pone `action = 'wipe'` en la misma transacción; el
runner nunca deduce un borrado de que falte el usuario (una base restaurada a medias borraría discos).
`progress` (0 a 100) solo tiene valor en `restoring`.

**Runner** (`cloud-runner/src/machines*.js`, junto al modo por turno, que sigue igual):
- Toma las filas sin `host` poniendo su `RUNNER_ID` y solo toca las suyas. Una operación a la vez
  por cuenta; el resto del bucle no espera. Cada cambio de estado es un `UPDATE` condicionado al
  estado anterior, así que no se cruza con una actividad o un despertar que llegue en ese momento.
- **Despertar**: `wake_requested_at` en orden de llegada. Contenedor `nyxs-pc-<user_id>`, volumen
  `nyxs-home-<user_id>` en `/home/nyxs`, los límites y el aislamiento de siempre, `--init`, y la
  etiqueta `coolify.managed=false` (los contenedores heredan la de la imagen y la limpieza nocturna
  borra los parados). Si el contenedor falta, o cambió la imagen o la configuración, se rehace con el
  mismo disco. El token del enlace es nuevo en **cada despertar** (ver «Enlace»). Ocupa sitio todo lo que no sea `new`, `asleep` o `archived`.
- **El disco es lo valioso.** Si la cuenta ya tuvo disco y ahora falta, el despertar falla con
  `disk_missing`: nunca se arranca uno vacío en su lugar. Un volumen sin fila solo se registra en
  el log, nunca se borra.
- Un despertar que falla quita `wake_requested_at`, deja el motivo en `detail` y vuelve al estado de
  antes. Con el límite lleno, `detail = 'box_full'` y la petición espera; para hacer sitio solo se
  duerme un ordenador sin turnos y con más de 5 min sin actividad, el más antiguo primero.
- **Archivar** (uno a la vez): `tar` + `zstd` por streaming a MinIO, se vuelve a leer entero y se
  compara el SHA-256, se guarda `archived` con su clave y solo entonces se borran contenedor y
  volumen. Restaurar comprueba el SHA-256 y el archivo no se borra hasta que el ordenador arranca.
  Sin MinIO configurado, no se archiva.
- **Los archivados van cifrados** (llevan los inicios de sesión de las CLI): AES-256-GCM por
  streaming, con una clave por archivo derivada (HKDF) de una clave propia del runner, distinta de
  `CLOUD_SECRETS_KEY`. La cabecera lleva versión e id de clave, para poder cambiarla sin perder los
  archivos viejos. La relectura comprueba también que se descifra. Sin clave, no se archiva. Perder
  la clave es perder los archivados: va en la copia de secretos.
- `action`: `restart` rehace el contenedor; `wipe` borra contenedor, volumen, archivo y fila.
- Al arrancar recupera lo que quedó a medias, y cada pocos segundos compara con `docker ps`: uno
  que debía estar despierto y no corre pasa a `asleep` con `detail = 'stopped'`. Si Docker no
  contesta, no se toca nada. Un redespliegue del runner no para los ordenadores.

**Enlace** (`server-rs/src/cloud/link.rs`, con los códigos de cierre):
- El ordenador abre `GET /api/cloud/link` (control) con `Authorization: Bearer <token>` y lo
  reabre si se corta, salvo con el cierre 4410: otro control más nuevo ocupó su sitio. El contenedor
  recibe `NYXS_LINK_URL` (`wss://api.nyxs.dev/api/cloud/link`).
- **El token no va en el entorno**: el agente corre con el mismo usuario y lo leería en
  `/proc/<pid>/environ`. En cada despertar el runner crea uno, guarda su hash, arranca el contenedor
  y lo escribe por la entrada de `docker exec -i` en `/run/nyxs-link/token`, un `tmpfs` de 64 KB del
  usuario `nyxs` con modo 0700 (primero `token.tmp`, después `mv`). El programa de arranque lo
  espera 30 s, lo lee, lo borra antes de abrir el enlace y lo guarda solo en memoria. Al
  arrancar no corre nada del agente, así que nadie se adelanta. Sigue sin haber root en el
  contenedor. Leer la memoria de otro proceso del mismo usuario lo impide el kernel del host con
  `kernel.yama.ptrace_scope` ≥ 1: hay que comprobarlo en el servidor antes de desplegar.
- La app abre `GET /api/cloud/machine/connect?wake=1`. El servidor pide por el control
  `{"type":"open","channel":"<uuid>"}`; el ordenador abre `GET /api/cloud/link/<uuid>`, lanza un
  `nyxs-remote serve` y pasa sus bytes. Un WebSocket por conexión, sin mezclar canales.
- Tramas binarias: los bytes del protocolo del ayudante, sin tocar, en trozos de hasta 256 KB (no
  respetan líneas). Tramas de texto: control. Hacia la app, `state` mientras despierta y `ready` al
  unirse. Desde la app, `{"type":"activity"}` **solo** cuando el usuario hace algo: un mensaje, una
  tecla en la terminal, un archivo. Los sondeos de la app no cuentan. Sin `wake=1`, un ordenador
  dormido sigue dormido (cierre 4409): así reconecta la app sola. 4401: se cerró la sesión de ese
  equipo. 4502: se cortó o se reinicia, reconectar. 4503: no pudo despertar. 4504: tardó demasiado.
- **Túneles de la vista previa**: un segundo WebSocket por equipo, `connect?kind=tunnel`. El `open`
  lleva entonces `"kind":"tunnel"` (sin `kind` es el ayudante) y el ordenador lanza
  `nyxs-remote tunnel` en vez de `serve`. Tramas binarias con número de conexión y un límite de
  datos en vuelo para cada una; solo alcanza puertos de `localhost` del ordenador. El servidor
  pasa las tramas sin mirarlas. Un clic o una tecla del usuario en la vista previa cuenta como
  `activity`; el tráfico de la página, no (la recarga en caliente no para nunca).
  - **Formato** (`src-tauri/src/remote/mux.rs`, que compilan la app y el ayudante). Es un flujo de
    bytes: como en el protocolo del ayudante, una trama de WebSocket puede cortar una de estas.
    Cada una es `id: u32 | tipo: u8 | longitud: u32 | datos`, en big endian. El `id` de cada
    conexión lo pone la app y no se repite.

    | Tipo | Quién | Datos |
    |---|---|---|
    | 0 hola | ordenador | versión del formato (1), un byte; la primera trama, con `id` 0 |
    | 1 abrir | app | puerto, `u16` |
    | 2 datos | los dos | hasta 64 KB |
    | 3 ventana | los dos | bytes ya entregados desde la última, `u32`: se pueden mandar otros tantos |
    | 4 fin | los dos | nada: este lado no manda más, el otro puede seguir |
    | 5 reinicio | los dos | motivo, un byte: se acabó en los dos sentidos |

  - **Contrapresión**: 512 KB en vuelo por conexión y sentido. Una que nadie lee se para ahí y las
    demás siguen. Pasarse de la ventana reinicia solo esa conexión.
  - La app manda los datos detrás de `abrir`, sin esperar. `127.0.0.1` y después `::1`, 10 s cada
    uno. Motivos del reinicio: 0 cortada a medias, 1 nadie escucha o no contesta, 2 demasiadas,
    3 trama fuera de las reglas. Un reinicio llega al navegador como conexión rota, nunca como
    una respuesta completa.
  - **64 conexiones** a la vez por túnel; en la app, la siguiente espera su turno.
  - Un tipo desconocido o una trama de una conexión ya cerrada se ignoran. Una de más de 64 KB
    cierra el túnel. Al cerrarse la entrada, `nyxs-remote tunnel` sale con 0.
- **Terminal**: `spawn` con `pty: { rows, cols }` y la petición `resize`, en el propio ayudante
  (Linux y macOS). Con `keep` sobrevive a un corte. Las teclas van sin esperar respuesta, y
  cerrarla termina toda su sesión de procesos.
  Sin orden ni `argv` es el shell del usuario. `stdin` y `resize` se aplican en el orden en que
  llegan y, sin `id`, no se contestan. `procBusy` dice qué programa corre en ella. `hello` trae
  `pty: true` si el ayudante las tiene.
- `nyxs --host` mandará `{"type":"busy","turns":n}` por el control cada minuto mientras haya turnos.
- Rutas de la app: `GET /machine`, `POST /machine/wake`, `POST /machine/restart`, `DELETE /machine`.

## El demonio del ayudante (`src-tauri/remote/`)

Hoy `serve` es dueño de todo y lo mata al cerrarse su stdin (`kill_all`, `remote/src/main.rs`).
Cambia así:

- `nyxs-remote daemon`: un proceso por máquina y usuario, con su socket local
  (`~/.nyxs-remote/daemon.sock`; en Windows, una tubería con nombre). Es dueño de los procesos y
  guarda los últimos 1 MB de salida de cada uno.
- `nyxs-remote serve` pasa a ser un cliente: arranca el demonio si no corre, se conecta y le
  reenvía el protocolo. Al cortarse, los procesos siguen.
- Peticiones nuevas: `procsList` (procesos conservados, con su id, comando y si siguen en
  marcha) y `procAttach { proc, after }` (la salida guardada desde un `seq` y la que llegue). La
  app las usa al reconectar para volver a enganchar los servidores de desarrollo y los turnos de
  las CLI de agentes. Las terminales de una máquina SSH van por su propio `ssh -tt` y no se
  conservan; en la nube las llevará el demonio.
- En la nube no hay SSH: el demonio habla con la app a través del enlace de `server-rs` con el
  mismo protocolo, así que el explorador de archivos, la terminal, git, el LSP y la vista previa
  funcionan igual que en una máquina SSH. El espacio de trabajo es `cloud://<ruta absoluta sin la primera barra>`
  (como `ssh://<host>/<ruta>`).

## Sesiones en la nube

Una sesión en la nube la trabaja `nyxs --host` dentro del ordenador de la cuenta. La guarda en su
`~/.nyxs` con el mismo formato que una local. El servidor guarda el índice, los eventos y la cola
de mensajes, así que se puede leer una sesión con el ordenador dormido.

```
App ── POST mensajes ──▶ server-rs ── WebSocket link/host ──▶ nyxs-cloud-pc.mjs ── stdin ──▶ nyxs --host
App ◀──── SSE ────────── server-rs ◀───────────────────────── nyxs-cloud-pc.mjs ◀─ stdout ── nyxs --host
```

### Qué se mantiene igual que en local

- **El chat se ve igual**: razonamiento, herramientas con su salida, diffs, tareas, preguntas e
  imágenes. Los eventos los escribe el host y los lee la app con **el mismo módulo**,
  `src/lib/cloud/sessionEvents.ts`: las dos direcciones juntas, con pruebas de que un turno
  grabado y vuelto a leer da el mismo `ChatMessage` que en local.
- **Modelos**: los proveedores con clave de API, Claude Code con `CLAUDE_CODE_OAUTH_TOKEN` y Codex
  con el plan de ChatGPT si tiene la sesión iniciada allí, o con `OPENAI_API_KEY`. Los locales (Ollama, LM Studio, red local) no.
- **Permisos**: las herramientas no preguntan (el contenedor es el sandbox). Las reglas de denegar y
  el modo plan siguen valiendo.

### Eventos

- `event`: se guarda. El host numera los de cada sesión con `n` (1, 2, 3…) y los tiene en su disco
  hasta que el servidor confirma. El servidor les da `seq`, que es lo que ve la app, e ignora un `n`
  repetido. Así ni un redespliegue ni un corte pierden o repiten nada.
- `delta`: el texto mientras se escribe. No se guarda: quien llega tarde recibe el `event`
  completo. Los `delta` se agrupan (unos 50 ms) para no mandar una trama por palabra. El de más de
  64 KB se descarta.
- El servidor solo mira `kind` en los que cambian el índice: `status` (`queued`, `working`,
  `needs_input`, `done`, `failed`, `stopped`), `title`, `preview` y `question`. El resto pasa opaco y
  tal cual: se guarda como texto, no como `jsonb`. Lee `status.status`, `status.detail`,
  `title.title`, `preview.text` y `question.id`, que se cierra con `closed: true` o con un `status`
  `working`, `done`, `failed` o `stopped`. El título que pone el usuario gana al del ordenador.
- El servidor escribe por su cuenta dos: `gap` (sin datos), donde falta una parte, y
  `status {status: "failed", detail}` cuando lo que falla no lo puede contar el ordenador. `detail` es
  entonces un código: `stopped`, `conversations_full`, `disk_missing`, `image_missing`, `start_failed` o
  `restore_failed`.
- `context {model, tokens, compactWindow, details}`: qué llena el contexto, para el panel del medidor. Solo
  lo puede medir el ordenador (se lo pregunta a su Claude Code; con otros modelos lo calcula). Lo manda al
  acabar cada turno, y a mitad del primero si aún no hay ninguno. `tokens` es el `contextTokens` de ese
  momento: lo que crece después la app lo suma a los mensajes (`cloudContext.ts`).
- Un evento no pasa de 900 KB: el host recorta las salidas largas, como hace la app.

### Canal del host

`GET /api/cloud/link/host`, con el token del enlace, abierto mientras el ordenador está despierto.
Una trama de texto por mensaje JSON. `nyxs-cloud-pc.mjs` las pasa a líneas de la entrada y la salida de
`nyxs --host`, lo arranca y lo vuelve a arrancar si se cae. Uno más nuevo sustituye al anterior (4410).

Del servidor al host:
- `hello { protocol, account, acked: { <sesión>: n } }`: el host reenvía lo no confirmado.
- `message { session, id, device, text, files, model, effort, mode, compactWindow, start }`: `start { title, repo,
  repos, branch, settings }` trae lo necesario para crear la sesión y va **siempre**; el host lo ignora si ya la
  tiene (puede haber perdido el disco). `mode` es `"plan"`, `"auto"` o `null`
  (`start.settings.permissionMode`). `compactWindow` es el tamaño al que compacta Claude Code desde ese
  mensaje: `"auto"`, de 100.000 a 1.000.000, o `null` (el último que llegó, o el de `start`). `files: [{ id, name, type, size }]`, sin los datos.
- `file { session, message, id, name, mime, size, offset, data }`: los adjuntos de un mensaje, **antes**
  que él, en orden y en trozos de 512 KB (`data` en base64, `offset` en bytes). Así 20 MB no retrasan el
  `stop` de otra sesión, que puede llegar entre dos trozos; lo de una misma sesión va siempre en orden.
  Tras un corte se empieza otra vez por `offset: 0`. Si el mensaje se retira a medias, no llega: se
  descartan sus trozos al cerrarse el canal.
- `stop { id, session }`, `answer { id, session, question, answers }`, `delete { id, session }`.
- `withdraw { id, session }`: el usuario retira un mensaje que el host ya puede tener. Contesta
  `withdrawn { id }` si estaba a tiempo o `taken { id }` si no.
- `ack { session, n }` y `secrets { req, items: [{ key, value }] }`, la respuesta a una petición.

Todo lo que lleva `id`, salvo `file`, se repite en cada canal nuevo hasta recibir `taken { id }`; el
host recuerda los que ya tomó. Nada de esto sale hasta que el host manda `ready`.

Del host al servidor:
- `ready { protocol, running: [<sesión>] }`, `taken { id }`, `withdrawn { id }`,
  `event { session, n, kind, data }`, `delta { session, data }`, `busy { turns }` cada minuto mientras
  haya turnos.
- Antes de `taken` de un mensaje van sus eventos (el mensaje del usuario y el `status`), para que no
  desaparezca un instante de la pantalla.
- `file { session, id, name, mime, offset, data }`: una imagen o un archivo que hizo el agente, en trozos
  que quepan en 1 MB, antes del evento que lo nombra y otra vez si ese evento se reenvía. Lo repetido no
  se duplica. Hasta 10 MB por archivo.
- `secrets { req }` al empezar cada turno. El host solo las tiene en memoria y nunca salen en un evento
  ni en el log (`redact.js` del runner es el modelo).

Orden y cortes:
- El host manda `ready` solo como respuesta a un `hello`. Justo detrás van los eventos sin confirmar, en
  orden, los `taken` y los `secrets` que sigan esperando. Lo que diga antes de ese `ready` se descarta:
  un evento nuevo podría adelantar a uno perdido, que después se ignoraría por repetido.
- El servidor solo acepta `n` = último + 1. Uno repetido se confirma y se ignora; uno más alto cierra el
  canal con 4400, y el host reenvía desde lo confirmado. Con 1011 falló la base de datos: se reabre y se
  reenvía igual. Si `hello.acked` dice más que el host, este sigue numerando desde ahí.
- Un evento de una sesión borrada, o que no es de la cuenta, recibe su `ack` y no se guarda: el host la
  suelta. Una trama de más de 1 MB cierra el canal.
- Si el host ya no tiene lo que falta (su cola se dañó), manda `gap { session, n }` antes de seguir desde
  `n`: el servidor lo acepta y deja en la sesión un evento que dice que falta una parte. Sin esto, el
  canal se cerraría sin fin.
- Si se cae el host, arranca otro en un canal nuevo. Si otro canal ocupa el sitio del suyo (4410), espera
  30 s y lo reabre, sin parar los turnos: mientras el de control sea suyo, el otro es un intento propio
  que llegó tarde.
### Turnos

- **A la vez**: 2 por cuenta; los demás esperan como `queued`. Al día: 300 por cuenta
  (`CLOUD_MAX_SESSION_TURNS_DAY`), aparte de los 30 de los hilos de Proyectos. Un turno se corta a los
  120 min.
- **Escribir mientras trabaja**: entra en el turno en marcha entre dos pasos, como en local
  (`turnInbox.ts`). Un mensaje que aún no se ha tomado se puede retirar.
- **Preguntas**: la tarjeta llega a todos los equipos y vale la primera respuesta. Tras 10 min sin
  respuesta el turno termina en `needs_input` y la respuesta empieza otro: una pregunta sin contestar
  no mantiene despierto el ordenador.
- **Si el ordenador se para a mitad** (límite de memoria, reinicio): al volver, el host cierra ese turno
  con un evento que lo dice y conserva lo que ya hizo. No lo repite solo.
- **Un turno a medias con el ordenador caído** queda en `failed` con `detail: "stopped"` en unos 15 s.
  Solo cuenta el estado del ordenador (ni `awake` ni `waking`): un redespliegue, un corte del canal o la
  caída del host se arreglan solos. Al volver, el host cierra el turno y vale su estado.
- **Si se para con mensajes sin tomar**: el servidor lo mira cada 15 s y lo despierta, hasta 3 veces en
  una hora por cuenta. Después, las sesiones que esperan quedan en `failed` con `detail: "stopped"`. Si
  el despertar falló por un motivo (`disk_missing`, `image_missing`, `start_failed`, `restore_failed`)
  no se reintenta: quedan en `failed` con ese `detail`. `box_full` no es un fallo: sigue en `queued`. Los
  mensajes no se pierden: mandar otro, o repetir el mismo, vuelve a intentarlo, y si el ordenador
  despierta por otra cosa los recibe igual.

### Solo lectura tras «Borrar todo»

`DELETE /machine` deja las conversaciones que hubiera con `readOnly: "wiped"`, en el índice y al leer la
sesión: el ordenador nuevo no las conoce. Se pueden leer, renombrar, archivar y borrar; mandar, contestar
o parar responde 409 `read_only`. Sus mensajes sin tomar se retiran, las preguntas se cierran y lo que
estaba en marcha queda `stopped`. Cuántos mensajes se retirarían lo dice `queuedMessages` en
`GET /machine`. Lo que el ordenador viejo aún mande se guarda, pero ya no cambia su
estado. Las sesiones creadas desde ese momento son del ordenador siguiente: el viejo no las recibe aunque
siga encendido, y se despierta uno nuevo para ellas en cuanto termina el borrado (hasta 15 s más).

### Repositorio

Al crear la sesión se clona su remoto en `~/projects/<nombre>` si no está, y la sesión trabaja en un
worktree con la rama `nyxs/<tema>-<id>`. Nyxs **no** hace push ni abre PR solo: eso lo piden el usuario
o el agente, como en local. Una carpeta sin remoto de git no puede ir a la nube. Una sesión puede
empezar sin repositorio, en `~/projects/<tema>`, o desde uno que este PC no tiene, en su rama por defecto.

**Varios repositorios.** `repo` es el principal: el agente arranca en su worktree. `repos` son los demás, hasta
10 en total, cada uno `{url, branch?}`. Una app, un servidor o un host anteriores no lo conocen y siguen
con `repo`; las sesiones de antes no tienen ninguno.
- Cada uno se clona en `~/projects/<nombre>` y tiene su propio worktree, todos con la misma rama
  (`nyxs/<tema>-<id>`). El agente los recibe como las carpetas añadidas de una sesión local
  (`sessionFolders.ts`), y un `<system-reminder>` en el turno que los estrena dice dónde está cada uno.
- `POST /sessions/:id/repos` añade uno a una sesión en marcha. No despierta el ordenador: llega con el
  `start` del siguiente mensaje. Si hay un turno trabajando, ese mensaje no entra en él y empieza el
  siguiente, que ya lo tiene. No se pueden quitar: pueden tener trabajo sin commit.
- Uno que no se puede clonar no para el turno: el agente trabaja con los demás y dice cuál falta y por
  qué. Se vuelve a intentar en cada turno.
- La app los conoce por el campo `repos` del chat (evento `chat`): `{url, workspace, path, branch?}`.
- Cada uno con cambios o con un PR abierto tiene su barra de Git (`SessionGitBars`), también en las sesiones
  de la nube, y solo mientras el ordenador está despierto.

Con una carpeta `cloud://` abierta en la app, la sesión empieza en esa carpeta, que el ordenador ya
tiene. Va en `settings.folder`, como ruta absoluta (`/home/nyxs/projects/app`) y sin `repo`; el índice
la repite en `folder`, y la app agrupa por ella en Recientes. No hace falta que tenga remoto:
- Con commits, el host abre un worktree desde su HEAD, con la rama `nyxs/<tema>-<id>`, y copia en él los
  cambios sin commit.
- Sin git o sin ningún commit, la sesión trabaja en la propia carpeta.
- Solo vale una carpeta dentro de la personal (`/home/nyxs`) y sin `..`. Si ya no existe, la sesión falla
  y lo dice. La app no la comprueba antes: el ordenador puede estar dormido.

### Rutas de la app (`/api/cloud`)

Los `id` de sesión, mensaje y archivo los crea la app: letras, cifras, `-` y `_`, hasta 80. El de una
sesión es único dentro de su cuenta.

| Ruta | Cuerpo y respuesta |
|---|---|
| `POST /sessions` | `{id, title, repo?, repos?, settings, message}` → 201 `{session, message: <estado>}` |
| `GET /sessions` | → `{sessions: [sesión]}` |
| `GET /sessions/:id` | → `{session, queue}` |
| `PATCH /sessions/:id` | `{title?, archived?}` → `{session}` |
| `DELETE /sessions/:id` | → `{ok}`. No despierta el ordenador: borra lo suyo la próxima vez |
| `POST /sessions/:id/messages` | un mensaje → 201 `{message: <estado>}` |
| `DELETE /sessions/:id/messages/:mid` | → 200 `{ok: true}`, 409 `already_taken`, o 202 `{withdrawing: true}` si el ordenador no contesta en 5 s: lo dirá `queue` |
| `POST /sessions/:id/repos` | `{url, branch?}` → `{session}`. El que ya tiene no cambia nada; más de 10, 429 `too_many_repos` |
| `POST /sessions/:id/stop` | `{device?}` → `{ok}`. Si no hay nada en marcha ni en espera, no hace nada |
| `POST /sessions/:id/answer` | `{question, answers, device?}` → `{ok}`, 409 `already_answered` o `not_pending` |
| `GET /sessions/:id/files/:fid` | el archivo, siempre como descarga |
| `GET /sessions/:id/stream` | SSE de una sesión |
| `GET /sessions/stream` | SSE de la cuenta |

- **Una sesión**: `{id, title, status, detail, preview, model, repo, repos, branch, folder, archived, readOnly,
  lastDevice, questions, lastSeq, rev, createdAt, updatedAt}`. `questions` son los `id` sin contestar y `lastDevice`, el equipo del último mensaje o respuesta (o `null`). Sale `queued` mientras
  tenga mensajes sin tomar y no esté trabajando.
- **Un mensaje**: `{id, text, files?, model?, effort?, mode?, device?}`. `model` es `{id, provider}`;
  `mode`, `"plan"` o `"auto"`. `device` es el nombre del equipo; sin él, el de su inicio de sesión.
  `files: [{id, name, type, data}]` con `data` en base64: hasta 10 y 20 MB por mensaje. Su estado es
  `queued`, `taken` o `withdrawn`.
- **Repetir un `POST`** con el mismo `id` no duplica nada ni cuenta como otro turno: devuelve el estado
  que tenga. El de una sesión borrada responde 410 `deleted`.
- **Espacio por cuenta**: 1 GB de conversaciones (`CLOUD_SESSION_EVENTS_MB`) y 500 MB de archivos
  (`CLOUD_SESSION_FILES_MB`). Con las conversaciones llenas no entran mensajes ni sesiones nuevas
  (`conversations_full`); con los archivos llenos, solo se rechazan los mensajes que traen alguno
  (`files_full`). Un turno en marcha puede acabar, pero las imágenes del agente que no caben no se
  guardan. Borrar una sesión libera su espacio.
- **Tope duro: el doble del espacio de conversaciones.** Al llegar, el servidor manda `stop` a todos los
  turnos en marcha o en espera de la cuenta, y cada una de esas sesiones recibe un `gap` y queda en
  `failed` con `conversations_full`. Lo que el host aún mande de esos turnos se confirma sin guardarse,
  salvo `title`, `preview` y `question`; su `status` tampoco, para que no tape el motivo. Sus `delta` no
  se reparten: lo que se ve en vivo no puede desaparecer después. Termina cuando hay espacio y el usuario
  manda otro mensaje.
- **Límites**: 50 mensajes en espera por sesión
  (`queue_full`), 2.000 sesiones (`too_many_sessions`), 64 SSE y 4 mensajes subiendo a la vez por cuenta.
  Estos y los de espacio responden 429, con `limit` cuando hay una cifra que enseñar (en bytes, los de
  espacio); también `daily_limit`.

**SSE de una sesión**, `?after=<seq>&device=<nombre>`. Al abrir: `presence`, `queue`, `machine`, los
eventos guardados después de `after` y `live {seq}`, que dice que ya está al día. Después, según pase:

- `event` (`id: <seq>`): `{seq, at, kind, data}`.
- `delta`: `{after, data}`. Vale solo si el último evento que tiene la app es `after`.
- `queue {messages: [{id, device, text, files, at, withdrawing}]}`: los que el ordenador no ha tomado, la
  lista entera cada vez.
- `presence {devices: [<nombre>]}` y `machine {state, detail, progress, waking}`.

**SSE de la cuenta**: `index {sessions}` entero al abrir, `session` con cada una que cambia,
`deleted {id}` y `machine`. Puede repetir `index` si el equipo se quedó atrás.

Un SSE que se corta se vuelve a abrir con el último `seq`: pasa en un redespliegue, si el equipo tarda
más de 30 s en leer o se queda muy atrás, al borrar la sesión (al volver, 404) y al cerrar la sesión de
la cuenta en ese equipo (al volver, 401).

**Quién la tiene abierta** sale de las conexiones SSE vivas: al cerrar la ventana desaparece sola. Estar
conectado no es actividad; mandar un mensaje, contestar o parar sí, y despiertan el ordenador. Un SSE
lleva un comentario cada 20 s para que Cloudflare no lo corte, y a la vez se revisa la sesión de la
cuenta.

**Borrada es borrada**: un evento o un mensaje que llegue después para una sesión borrada no la recrea, ni
en el servidor ni en el host.

### En la app

- **Recientes** junta las locales con las de la nube de la cuenta. Guarda una copia local de lo ya
  leído en la carpeta de datos de la app (nunca dentro del proyecto) para pintarlas al instante.
- Dos equipos pueden escribir a la vez. El orden es el de `seq`, que ven todos igual.
- Los `cloud_threads` de Proyectos siguen aparte hasta la fase 6.

## Continuar en la nube y traer a este equipo

**Continuar en la nube** (menú de una sesión local con remoto de git):

1. Commit de lo que está sin commit en una rama `nyxs/wip-<tema>-<id>`, sin tocar la rama del
   usuario (se hace en un worktree temporal), y push.
2. `POST /api/cloud/sessions/import` con la conversación (el mismo formato que guarda la app) y
   la rama.
3. El ordenador hace fetch de la rama, abre el worktree e importa la conversación. La sesión local
   queda en solo lectura con una tarjeta «Esta sesión sigue en la nube» y el botón «Traer a este
   equipo». Los mensajes que se escriban ahí van a la de la nube.

**Traer a este equipo** (en una sesión de la nube):

1. Se para el turno si lo hay. El ordenador hace commit y push de la rama de la sesión.
2. La app hace fetch de la rama en la carpeta local del proyecto, abre un worktree e importa la
   conversación como sesión local, con todo el contexto.
3. La de la nube queda parada y marcada «Pasada a <equipo>» para que no trabajen dos agentes en
   lo mismo.

### Contrato

**Continuar en la nube**
- La app sube la rama `nyxs/wip-…` como en «Llevarlos también» y llama a `POST /sessions/import`: lo mismo
  que `POST /sessions`, sin `message` obligatorio, más `history`, la conversación con el formato local,
  hasta 50 MB y con su propio límite de cuerpo. El mismo `id` repetido no duplica.
- El servidor se la da al host en tramas `file`, como un adjunto. El host crea la sesión y manda la
  conversación como eventos normales, desde `n = 1`: los demás equipos la ven entera sin nada especial.
- El siguiente turno lleva el contexto completo. Las CLI no pueden retomar su propia sesión en otra
  máquina: empiezan una nueva con la conversación como texto, igual que al cambiar de CLI en local.
- La sesión local queda en solo lectura solo cuando el servidor confirma. Si algo falla antes, sigue como
  estaba. Con un turno en marcha, primero se para, y la app lo pregunta.

**Traer a este equipo**
- `POST /sessions/:id/handoff { id, device }`: el servidor se lo pasa al host como un mensaje más
  (`handoff`, hasta `taken`). El host para el turno, hace commit de lo pendiente en la rama de la sesión,
  la sube y manda un evento `handoff { branch, sha }` o `handoff { error }`. Sin cambios, sube lo que haya.
- Con el evento, la app hace fetch, comprueba el `sha`, abre un worktree y crea la sesión local con los
  mensajes que ya tiene. Solo entonces llama a `POST /sessions/:id/handoff/done { id }`, y la de la nube
  queda `readOnly: "moved"` con el equipo. Si algo falla antes, la de la nube sigue viva.
- Los secretos no se suben: el mismo filtro que en «Llevarlos también», y el evento dice cuántos archivos
  se quedaron.
- Una sesión sin repositorio trae solo la conversación, y la app lo dice antes.
- Con varios, el evento lleva además `repos: [{url, branch, sha}]` y `left` los suma todos. La app pregunta
  dónde está cada uno, abre un worktree en cada uno y los deja como carpetas de la sesión. Si uno no se
  puede subir, el error dice cuál (`url`) y no se mueve nada.
- **Al llevar** una sesión local, van también las carpetas que se le añadieron y tienen remoto, cada una con
  sus cambios en su propia rama `nyxs/wip-…`.

Las dos direcciones se pueden repetir (nube, PC, nube): cada vez nace una sesión nueva enlazada con la
anterior (`handoffFrom`), y nunca hay dos vivas del mismo trabajo.

### Servidor

| Ruta | Cuerpo y respuesta |
|---|---|
| `POST /sessions/import` | la sesión y la conversación → 201 `{session, message}` |
| `POST /sessions/:id/handoff` | `{id, device, allowSecrets?}` → `{session, messages}` |
| `POST /sessions/:id/handoff/done` | `{id}` → `{session, messages}` |
| `DELETE /sessions/:id/handoff/:hid` | → `{ok, session}`: la app renuncia, y la sesión sigue en la nube en el acto |

**Importar.** El cuerpo son dos partes seguidas, no un solo JSON: una primera línea con
`{id, title, repo?, repos?, settings, device?, handoffFrom?, message?}` y un salto de línea, y detrás `history` tal
cual, hasta 50 MB. El servidor la guarda según llega, sin tenerla entera en memoria.
- `handoffFrom` es la sesión de la que viene, `<id>@<id del equipo>`: dos equipos pueden tener una con el
  mismo nombre. Sale en el índice de la nueva.
- Repetir el mismo `id` devuelve la que ya está. Con otro `id` y el mismo `handoffFrom`, si la primera sigue
  viva, 409 `already_in_cloud {session}`. Así una app que se cerró a medias no crea dos.
- **Hasta tener una respuesta, la app no sabe si la de la nube existe**: guarda el `id` antes de mandar, no
  deja seguir con la local y repite con ese `id`. Con un error (4xx), la local sigue viva.
- Errores: `invalid_history` (vacía), `invalid_handoff_from`, 413 `history_too_large`, 429
  `conversations_full` (ocupa espacio de conversaciones) y 429 `too_many_requests` (una a la vez por cuenta).
- Si la subida se corta, no queda nada. 60 s sin recibir datos, o 30 min en total, son 408 `timeout`.
- Al host: `file {…, message, id: "history", name: "history.json"}` en trozos y después `import {id, session,
  device, start, files: [{id, name, type, size}]}`, hasta `taken`; ahí el servidor borra su copia.
  `start` lleva también `handoffFrom`. El primer `message`, si lo hay, va detrás.

**Traer.** `id` lo crea la app, uno por intento. Mientras dura, el índice trae `handoff: {id, device, ready}`.
- **Gana el primero.** A otro equipo se le responde 409 `handing_off {device}`. También a los mensajes y las
  respuestas de cualquiera, porque el equipo que se la lleva no los tendría. Parar sí se puede.
- **Los mensajes que el ordenador no ha tomado se devuelven** en `messages`, enteros (`id`, `text`, `files`,
  `model`, `effort`, `mode`, `device`); sus archivos se leen en `GET /sessions/:id/files/:fid`. La lista buena
  es la de `done`: hasta entonces el turno puede tomar alguno.
- **La app repite `POST …/handoff` cada minuto** con el mismo `id` mientras trabaja. A los 15 min sin repetirlo
  caduca, y otro equipo puede pedirla.
- **`done` solo vale** cuando ha llegado el evento `handoff` de ese `id` sin error (`ready`); antes, 409
  `not_ready`. Deja `readOnly: "moved"` y `movedTo`. Repetirlo da la misma respuesta.
- **Si caduca, se cancela o el host no puede** (evento con `error`), la sesión sigue en la nube y los mensajes
  devueltos vuelven a su cola, en su orden. La app que los recibió los descarta. Desde entonces ese `id`
  responde 409 `moved_on`, también a `done`.
- **La sesión local no está viva hasta que `done` responde 200.** Es la regla que impide tener dos: con
  `moved_on` se borra la local; sin respuesta, se repite `done`, también al volver a abrir la app. Un 404 es que
  alguien borró la de la nube: la local vale.
- **`allowSecrets: true`** llega al host en la trama `handoff`, también al repetirla: el usuario acepta subir
  commits que llevan claves. Sin él, el host responde con el evento `{id, error: "secrets_committed",
  files}`, que cancela el traslado como cualquier error; el nuevo intento lleva otro `id`.
- Al host: `handoff {id, session, device, allowSecrets?}`, hasta `taken`. Contesta `withdrawn {id}` por cada mensaje de esa
  sesión que tenga sin tomar, para el turno y manda el evento `handoff` con ese `id`: `{id, branch, sha, left,
  history}` o `{id, error, detail}`. Un mensaje que soltó le puede llegar otra vez con el mismo `id`: es nuevo.
- Si el ordenador se cae con un `import` o un `handoff` sin tomar, se le despierta como con los mensajes.

**Archivos que no caben**: si el servidor no guarda un `file` del host, le contesta una vez `refused {session,
id, why}`, con `files_full` o `too_large`.

## Claves en todos tus equipos

Conectar un proveedor en un equipo lo deja disponible en la nube y, si el usuario quiere, en los
demás PCs de la cuenta. La parte del servidor está hecha, sin publicar
(`server-rs/src/cloud/devices.rs` y `store.rs`); falta la de la app.

**No se publica hasta que el servidor pueda enviar correo.** Reinstalar el único PC es algo normal,
y sin el código por correo ese usuario no podría aprobar el equipo nuevo. No hay «empezar de cero»
a propósito: también le serviría a quien robe la sesión.

### Qué ve el usuario

- **Qué se sincroniza.** Lo que tiene clave o token fijo: las claves de API de los proveedores
  (`<ID>_API_KEY`), el token de Claude Code de `claude setup-token` (un año; Nyxs ofrece sacarlo
  al conectar Claude Code), `OPENAI_API_KEY` para Codex y `GITHUB_TOKEN`. Las sesiones que se
  renuevan solas (el inicio de sesión normal de Claude Code, Codex con la cuenta de ChatGPT) no:
  una copia en otro sitio cerraría la del original. Cada una de esas se inicia en cada equipo. Los
  proveedores locales (Ollama, LM Studio, URLs de la red local) tampoco.
- **Tú eliges.** Está en la página de cada proveedor; ver «Conectar una vez».
- **Equipos.** Un PC nuevo no recibe claves hasta que se aprueba desde otro ya aprobado (aviso «¿Es
  tuyo este equipo?», con su nombre, sistema y lugar) o con un código de 6 cifras enviado al correo
  de la cuenta. Ajustes › Nube lista los equipos y deja quitar uno.
- **Cifrado.** En reposo, AES-256-GCM (`CLOUD_SECRETS_KEY`). Por el camino, además de HTTPS, los
  valores van cifrados para el equipo que los pide. El servidor puede descifrarlos porque la nube
  los usa en claro: no hay cifrado de extremo a extremo, y Ajustes lo dice.

### El equipo y su permiso

Cada PC crea una vez por cuenta un par de claves X25519 y guarda la privada en su llavero; no sale
de ahí. El servidor no se fía de un id de equipo: quien robe el token de la cuenta podría decir que
es uno aprobado. Por eso pide un **permiso**, que manda cifrado para ese equipo:

1. `POST /devices` cada vez que se abre Nyxs con la sesión iniciada. Con la misma clave pública
   devuelve el mismo equipo, con el nombre puesto al día.
2. `POST /devices/:id/grant`. Se descifra `sealed` y sale el permiso, un texto.
3. Ese texto va en la cabecera `X-Nyxs-Device`, junto al `Authorization` de siempre.

El permiso dura 10 minutos (`expiresIn: 600`) y solo vale con la misma sesión iniciada; renovar el
token de la sesión no lo invalida. La app lo guarda en memoria, pide otro cuando le queda menos de
un minuto y, si recibe `device_required`, pide uno nuevo y reintenta una vez.

**Formato de `sealed`.** Base64 estándar con relleno de: 32 bytes de clave encapsulada + texto
cifrado (con su etiqueta al final). Es HPKE (RFC 9180) en modo base, de un solo mensaje:

| | |
|---|---|
| KEM | DHKEM(X25519, HKDF-SHA256) |
| KDF | HKDF-SHA256 |
| AEAD | AES-256-GCM |
| `info` | `nyxs-cloud/v1/grant` para el permiso, `nyxs-cloud/v1/secrets` para las claves |
| `aad` | el id del equipo, en minúsculas y con guiones |

El servidor usa el crate `hpke` 0.15 (`X25519HkdfSha256`, `HkdfSha256`, `AesGcm256`).

### Rutas

Todas bajo `/api/cloud` y con el `Authorization` de la cuenta. «Permiso»: `no`; `sí`, de
cualquier equipo no quitado; `aprobado`, de un equipo aprobado.

| Ruta | Permiso | Cuerpo y respuesta |
|---|---|---|
| `POST /devices` | no | `{name, platform, publicKey}` → un equipo |
| `GET /devices` | no | → `{devices: [equipo]}`, sin los quitados |
| `POST /devices/:id/grant` | no | → `{sealed, expiresIn}` |
| `POST /devices/:id/approve` | aprobado | → `{ok: true}` |
| `DELETE /devices/:id` | aprobado, o el propio equipo | → `{ok: true}` |
| `POST /devices/:id/code` | sí, el propio equipo | `{lang?}` → 202 `{ok: true, expiresIn}`, en segundos |
| `POST /devices/:id/confirm` | sí, el propio equipo | `{code}` → `{ok: true}` |
| `GET /secrets` | no | → `{keys, items: [{key, updatedAt, devices}]}`, sin valores |
| `PUT /secrets` | aprobado si toca una sincronizada | `{items: [{key, value, devices?, changedAt?}]}` → como `GET /secrets` |
| `DELETE /secrets/:key?changedAt=` | aprobado si está sincronizada | → `{ok: true}` |
| `GET /secrets/values` | aprobado | → `{sealed}` |

- **Un equipo** es `{id, name, platform, location, status, createdAt, approvedAt, lastSeenAt,
  syncedAt}`. `status`: `pending`, `approved` o `revoked`. `platform`: `windows`, `macos` o `linux`.
  `publicKey` son los 32 bytes en base64 estándar. Del nombre quedan letras, cifras, espacios y
  `-_'’()`, hasta 60 caracteres, para que no lleve enlaces al aviso ni al correo.
- **El primero se aprueba solo**, y solo si la cuenta no ha tenido nunca un equipo aprobado. Si se
  quitan todos, el siguiente necesita el código por correo.
- **Hasta 20 equipos** entre aprobados y en espera. Si no caben, se olvida el que más tiempo lleva
  sin conectarse de los que esperan; si los 20 están aprobados, `too_many_devices`.
- **El código** caduca a los 10 minutos, admite 5 intentos y uno nuevo anula el anterior. 5 códigos al día
  por cuenta y 10 por IP (en IPv6, por red de casa); los dos responden 429 `too_many_requests`. No se guarda: se calcula con `CLOUD_SECRETS_KEY` y un identificador, y la base sola no basta
  para sacarlo.
- **Nunca dos códigos por un reintento.** Pedirlo otra vez antes de 60 s responde 202 sin mandar nada; si el
  envío anterior falló o quedó en duda, se repite el mismo código con la misma clave de idempotencia.
- **El correo** (`server-rs/src/cloud/mail.rs`) sale por la API de Resend, en los 10 idiomas de la app;
  `lang` es `es-ES` o `es`, y con otro o sin él va en inglés. HTML sencillo y texto plano, sin enlaces,
  imágenes ni seguimiento: código, equipo, sistema, lugar, caducidad y qué hacer si no eres tú. Necesita
  `RESEND_API_KEY` y `CLOUD_MAIL_FROM` (`Nyxs <no-reply@nyxs.dev>`); sin las dos, `mail_disabled`. Al
  arrancar, el log dice si está activo, y avisa al llegar al 80 % de `CLOUD_MAIL_PER_DAY` (100). El seguimiento de aperturas y clics es un ajuste del dominio en
  Resend, apagado de inicio: no hay que encenderlo.
- **Al quitar un equipo** se cierra también su sesión de la cuenta (nunca la de quien lo pide) y sus
  conexiones se cortan en unos 30 s. `DELETE /devices/:id` responde `{ok, signedOut, sameSession}`.
  `sameSession: true` es que otro equipo usa la misma sesión, o sea, que está copiada: la app ofrece
  «Cerrar todas las sesiones».
- **Cómo se entera el quitado.** Su sesión ya no vale, así que recibe un 401. Entonces pregunta
  `POST /devices/:id/removed {publicKey}`, sin sesión, que responde `{removed}`. Con `true` borra las
  claves que le llegaron por sincronización; con un 401 normal no borra nada.
- **Equipo quitado.** Recibe `device_revoked` en `grant` y en todo lo que pide permiso: borra de su
  llavero las claves que le llegaron por sincronización. Esa clave pública no se puede volver a
  aprobar; si el usuario quiere recuperarlo, la app crea otro par y se registra como nuevo.

### Sincronizar

Al abrir Nyxs, cada 5 minutos y tras cada cambio. Primero se sube lo pendiente y después se pide
`GET /secrets/values`. Dentro de `sealed` hay un JSON:

```json
{
  "items": [{ "key": "ANTHROPIC_API_KEY", "value": "…", "updatedAt": "2026-12-17T10:20:30.123Z" }],
  "deleted": [{ "key": "XAI_API_KEY", "deletedAt": "2026-12-17T10:21:00.000Z" }]
}
```

- **`items`**: las claves con `devices` encendido. El PC las guarda en su llavero (`secureStore`) y
  anota `updatedAt`, que es la versión.
- **`deleted`**: las que se quitaron de todos los equipos. El PC borra **solo** las que vienen aquí y
  que tenía por sincronización. Que una clave falte en `items` no es motivo para borrarla: puede
  que solo se haya apagado su interruptor.
- **`devices`** (en `PUT`): `true` la manda a los PCs y a la nube, `false` la deja solo en la nube y
  sin ponerlo se queda como estaba (una nueva, solo en la nube). Las guardadas antes de esta función
  no bajan a ningún PC. Para cambiarlo hay que volver a mandar `value`.
- **`changedAt`** (en `PUT` y `DELETE`): cuándo hizo el cambio el usuario, en ISO 8601 con
  milisegundos (`Date.toISOString()`). Hace falta para lo que se cambió sin conexión: **gana el más
  reciente**, también frente a un borrado. Sin él cuenta como ahora mismo, y una hora futura también.
- **Un `PUT` atrasado no da error.** Responde 200 sin aplicar esa clave. La app guarda como versión
  el `updatedAt` de la respuesta, no la hora que mandó, y el `GET` siguiente le trae el valor que
  ganó. Si la clave no viene en la respuesta, la borraron después de ese cambio.
- **Un `DELETE` atrasado** responde 409 `changed_since`: la clave sigue y baja en el `GET` siguiente.
  Un 404 es que ya no estaba, y se da por hecho.
- **Todo o nada.** Si una clave del `PUT` no vale o necesita un equipo aprobado, no se guarda
  ninguna. Hasta 50 claves por cuenta, de 64 K caracteres cada una.
- **«En qué equipos está».** Un equipo aprobado tiene una clave si su `syncedAt` es igual o posterior
  al `updatedAt` de la clave.

### En la app (`src/lib/cloud/keySync.ts`, `keyLedger.ts`)

- Cada PC anota de cada clave compartida su versión, una huella para saber si la que usa sigue siendo esa,
  y los cambios por enviar. Nunca la clave. Una clave que no está anotada es solo del usuario: nada la
  cambia ni la borra.
- **Solo se cambia o borra la que es, seguro, la compartida.** Si la huella no coincide (la cambió una
  versión anterior de Nyxs, por ejemplo) se deja como está.
- **Un PC que ya tenía otra clave** del mismo proveedor conserva la suya y la fila lo dice. Para ponerla
  en todos, confirma antes: cambia la de los demás.
- **Desconectar un proveedor** lo quita solo de ese PC, y no vuelve solo. La fila ofrece «Usar en este equipo».
- **El PC que pide un borrado conserva siempre su copia.** Los demás la borran, también el que la escribió.
- **«En todos tus equipos» no se ofrece** para el proveedor personalizado ni para uno con la dirección
  cambiada, ni se aplica si llega una: los demás la mandarían a otro servidor.
- Un cambio va en la hora del servidor (cabecera `Date`) y siempre después de la versión que cambiaba: un
  reloj atrasado no lo hace perder.
- La clave privada (`cloud-device:<cuenta>`) solo la lee Rust (`src-tauri/src/cloud_device.rs`).

### Conectar una vez

Decidido por el usuario el 2026-12-18: conectar un proveedor en Ajustes › Proveedores lo deja
funcionando en este equipo, en la nube y en los proyectos. **La nube va encendida por defecto**; antes
había que elegirla clave por clave en Ajustes › Nube, que ya no tiene las claves ni los agentes. Las
claves que ya estaban solo en el equipo no suben por su cuenta. Sin la nube, Proveedores no cambia.

- **«Dónde funciona»** (`settings/cloud/PlacesGroup.tsx`), en la página de cada proveedor: este equipo,
  «Nube y proyectos» y «Tus otros equipos», que sigue apagado de inicio. La lista lo resume en una
  línea (`reachOf`, `src/lib/cloud/places.ts`) y señala lo que falta o caduca con su botón.
- **Clave de API:** el diálogo lleva «Usar también en la nube y en proyectos», encendido.
- **Claude Code:** al conectarlo, o con «Conectar la nube», se saca el token de `claude setup-token`. Dura
  un año: este equipo recuerda cuándo lo sacó y ofrece renovarlo el último mes. Si el usuario apaga la
  nube no se le vuelve a señalar. En un PC que recibe el token, el proveedor queda conectado
  (`receivedAgent.ts`).
- **Lo que falta se dice antes de empezar** (`lacksCredential`): el aviso de una sesión nueva abre la
  página del proveedor, y el coordinador de un proyecto no lanza un hilo que no podría entrar.

### Codex con ChatGPT

Codex inicia sesión aparte dentro del ordenador de la nube (`src-tauri/src/agent/codex_cloud.rs`): la
de un PC se renueva sola y cada renovación gasta el token, así que copiarla cerraría una de las dos. Dos
sesiones independientes conviven (probado el 2026-12-18: renovar o cerrar una no toca la otra).

- El navegador es el del PC. Un túnel lleva su respuesta al puerto 1455 de allí, que tiene que ser el
  mismo en el PC: si está ocupado, se dice cuál.
- La sesión vive en `~/.codex/auth.json` de ese disco, no en las claves sincronizadas, y el agente que
  trabaja allí puede leerla. «Borrar todo» se la lleva.
- `codexCli.ts` pregunta en cada turno (`codex_chatgpt_signed_in`): con sesión usa el proveedor `openai`;
  sin ella, `nyxs`, que toma la clave del entorno. El proveedor va también en `thread/start` y
  `thread/resume`, porque un hilo retomado seguiría con el suyo.
- Solo ese ordenador sabe si la sesión está iniciada, y mirar no lo despierta: se recuerda lo último visto.
- **Los hilos de Proyectos no la ven**: cada uno corre en su contenedor. Usan `OPENAI_API_KEY` hasta la
  fase 6.

### GitHub y Claude Code

GitHub sigue en Ajustes › Nube: conectarlo no sube nada, y el permiso es elegir «También en la nube» o «En
todos tus equipos». Claude Code se conecta en Proveedores; si su token no sube, sigue conectado en el equipo
y se reintenta.

- **El valor no pasa por la interfaz.** Lo guarda y lo manda Rust (`src-tauri/src/cloud_keys.rs`), solo al
  servidor de Nyxs. Lo que baja en `GET /secrets/values` llega a la interfaz con la huella en vez del
  valor, y con ella trabaja la sincronización (`keptKeys.ts`).
- **GitHub** (`GITHUB_TOKEN`): el token del conector. El de la OAuth App de Nyxs no caduca ni se renueva, así
  que la misma copia vale en varios sitios. Uno con caducidad o renovación (una GitHub App del propio
  usuario) no se copia nunca, porque renovarlo en un sitio cerraría el otro. En un equipo que lo recibe y
  no tenía GitHub, aparece conectado. Desconectar quita solo el de ese equipo y no lo revoca en GitHub.
- **Claude Code** (`CLAUDE_CODE_OAUTH_TOKEN`): «Conectar» ejecuta `claude setup-token` en una terminal que no se
  ve (`claude_code/setup_token.rs`), y el token va de ahí al llavero (`cloud-key:<cuenta>:…`). Nyxs se lo da a
  Claude Code solo en los equipos donde nadie ha iniciado sesión en él.
- **Permisos del token de GitHub**: Contents y Pull requests, los dos de escritura. Para cambiar archivos de
  `.github/workflows` hace falta además Workflows.
- **Un token pegado** de GitHub va solo a la nube, y este equipo no lo guarda; el de Claude Code, a los dos. Los de antes siguen valiendo; poner el
  de la cuenta en su lugar pide confirmación.
- `cloudHasGithub()` (`keySync.ts`) dice si la nube puede entrar en GitHub; null si aún no se sabe.

### Errores

`{"error": "<código>"}`. Los del equipo son 403 y no 401, porque la sesión está bien: la app no debe
cerrarla.

| Estado | Código | Qué hace la app |
|---|---|---|
| 403 | `device_required` | Falta el permiso, caducó o es de otro equipo: pedir otro y reintentar una vez |
| 403 | `device_not_approved` | Enseñar cómo aprobar este equipo |
| 403 | `device_revoked` | Borrar las claves sincronizadas |
| 400 | `wrong_code` | Volver a pedir el código; los intentos con 6 cifras cuentan |
| 400 | `code_expired` | Caducó, se gastaron los intentos o no se pidió: ofrecer otro |
| 409 | `already_approved` | Ya está aprobado: seguir |
| 429 | `too_many_requests` | Se pidieron los 5 códigos del día |
| 502 | `mail_failed` | El correo no salió, o no se sabe. Volver a pedirlo manda el mismo código y no gasta otro de los 5 |
| 503 | `mail_quota` | Se acabó el cupo de correos del día, para todos: probar mañana o aprobar desde otro equipo. No gasta uno de los 5 |
| 503 | `mail_disabled` | No hay correo configurado: solo se puede aprobar desde otro equipo |
| 400 | `invalid_name`, `invalid_platform`, `invalid_public_key`, `too_many_devices` | Al registrar |
| 400 | `invalid_items`, `invalid_key`, `reserved_key`, `invalid_value`, `invalid_devices`, `invalid_changed_at`, `too_many_secrets` | Al guardar claves |
| 409 | `changed_since` | Al borrar: hay un cambio posterior |
| 404 | `not_found` | Ese equipo o esa clave no existe en esta cuenta |
| 403 / 503 | `not_allowed` / `cloud_disabled` | La nube no está disponible para la cuenta o en el servidor |

### Tablas

- `cloud_devices` (`devices.sql`): `id`, `user_id`, `name`, `platform`, `location`, `public_key`,
  `created_at`, `approved_at`, `last_seen_at`, `synced_at`, `revoked_at`, `code_id`,
  `code_sent_at`, `code_expires_at`, `code_attempts`. La fila de un equipo quitado se conserva.
- `cloud_secrets` gana la columna `devices`, apagada de inicio.
- `cloud_secret_deletions`: `user_id`, `key`, `deleted_at`. Va aparte porque el runner lee todas las
  filas de `cloud_secrets`. Guarda los 200 borrados más recientes de cada cuenta.

## Hilos de Proyectos

Los hilos en la nube (`proyectos-nube-spec.md`) pasan a ser sesiones de la nube en el ordenador de
la cuenta. `start_thread { where: "cloud" }` crea una sesión allí. El borrador de PR al acabar se
mantiene. Los volúmenes `nyxs-cloud-<threadId>` que existan se copian a
`~/threads/<threadId>` la primera vez que se despierta el ordenador y después se borran.

## Fases

1. **Demonio del ayudante** (hecho el 2026-12-17 para Linux y macOS; en Windows falta). El modo
   `daemon`, `serve` como cliente, `procsList` y `procAttach`, y la reconexión en la app. Se prueba con las pruebas `live` contra el contenedor
   SSH local (`docs/maquinas-remotas.md`): un servidor de desarrollo sigue vivo tras cortar la
   conexión y la app lo recupera.
2. **El ordenador por cuenta.** `cloud_machines`, el ciclo de vida en `cloud-runner` (crear,
   despertar, dormir, archivar y restaurar, con sus pruebas con el docker falso), la imagen
   `nyxs-cloud-pc` y el enlace WebSocket en `server-rs`. Todo en local con Docker antes de tocar
   el servidor.
3. **Claves en todos tus equipos.** `cloud_devices`, la aprobación de equipos, la bajada de
   claves a cada PC y los interruptores de Ajustes.
4. **Sesiones en la nube en la app.** «Nube de Nyxs» en «Dónde trabaja», `cloud://`, Recientes,
   SSE, mensajes desde varios equipos y quién la tiene abierta. Ajustes › Nube con «Tu ordenador
   en la nube»: estado, disco usado, «Reiniciar» y «Borrar todo» (con confirmación).
5. **Continuar en la nube / Traer a este equipo.**
6. **Hilos de Proyectos** en el ordenador de la cuenta y retirada del modo por turno
   (`nyxs-cloud-turn`, `nyxs-cloud-worker`).

Un solo push al final de todo, con `npm run ci:local` en verde. Nada se despliega hasta
que las fases 1 a 4 funcionen en local. Allí nunca se reinicia Docker.

## Verificación

- De punta a punta, en local: dos instancias de la app con la misma cuenta. En una se empieza una
  sesión en la nube; la otra la ve escribirse en vivo y le manda un mensaje que entra en el turno.
  Se cierran las dos; el turno acaba; al abrir una, la sesión está terminada.
- Reposo: con `CLOUD_IDLE_SLEEP_MIN=1` el ordenador se duerme tras un minuto sin actividad y no
  con la app abierta sin tocar; con `CLOUD_ARCHIVE_DAYS` en minutos en las pruebas, se archiva y
  se restaura con los mismos archivos.
- Límite: con `CLOUD_MAX_AWAKE=1`, despertar un segundo ordenador duerme al inactivo, o espera si
  el primero está trabajando.

## Decidido y por decidir

- Archivados en MinIO, movidos por el runner (2026-12-17).
- 5 ordenadores despiertos a la vez para empezar; se revisa tras medir en el servidor (2026-12-17).
  Disco: 20 GB por cuenta al principio, 100 GB desde el 2026-12-19.
- Un ordenador que se paró con mensajes en espera se despierta solo, hasta 3 veces en una hora. Después la
  sesión queda en `failed` con el motivo. Un turno a medias no se repite.
- Espacio en el servidor por cuenta, ajustable: 1 GB de conversaciones y 500 MB de archivos. Al llegar, no
  se aceptan mensajes nuevos y la app dice que hay que borrar sesiones. Se revisa con el disco real.
- «Borrar todo» conserva las conversaciones en solo lectura (`readOnly: "wiped"`): se pueden leer y borrar,
  pero no seguir, porque el ordenador nuevo no las conoce. Lo mismo si se perdió el disco.
- El correo de los códigos sale por Resend, plan gratis (2026-12-17): 3.000 al mes y 100 al día.
- Por decidir más adelante: si un archivado se borra algún día.
