# Artefactos compartidos

Estado: en construcción (2026-12-21). Es el contrato entre la app (`src/lib/artifacts/sharing/`) y el
servidor (`D:\nyxsdev\server-rs\src\artifacts\`): se cambia aquí primero y después en el código.

## Qué recibe el usuario

- **Compartir por correo.** En el menú de un artefacto o en el botón Compartir del panel: correos,
  rol (Editor o Lector), un mensaje opcional y si la invitación enseña una vista previa. Abajo, quién
  tiene acceso y las invitaciones pendientes (reenviar, revocar).
- **Aceptar antes de entrar.** La invitación llega por correo y aparece en Artefactos › Compartidos
  contigo. Con vista previa, se ve lo que trae (solo lectura, sin descargar) antes de Aceptar o
  Rechazar. Nada entra en la lista sin aceptar.
- **Trabajar a la vez.** Los cambios de cada uno (a mano o de su agente) llegan a los demás en
  segundos; la cabecera del panel dice quién está dentro y qué está editando.
- **El dueño manda.** Solo el dueño elimina el artefacto, invita, cambia roles, lo renombra y
  bloquea partes. Los demás pueden «Salir del artefacto».
- **Bloqueos.** El dueño bloquea el artefacto entero, un artboard de un diseño o una parte marcada de
  una página, para todos o para personas concretas. Lo bloqueado solo lo cambia el dueño (y quien el
  bloqueo no incluya). Lo exige el servidor, no solo la interfaz.
- **Cualquier editor puede usar su agente** sobre el artefacto: sus cambios pasan por las mismas
  reglas (rol y bloqueos) que los de la persona.

## Por qué partes con versión y no Yjs

Los artefactos son HTML que el agente reescribe entero o por reemplazos, no un estado estructurado
editado tecla a tecla. Un CRDT de texto sobre ese HTML mezclaría etiquetas a medias. Se sincroniza
por **partes** con versión y control optimista: cada escritura dice de qué versión parte; si otro
escribió antes, el servidor responde 409 con lo actual y el cliente vuelve a aplicar su cambio
encima (los `edits` del agente se pueden reaplicar; un artboard es una parte propia, así que dos
personas en artboards distintos nunca chocan). Lo «en tiempo real» es el aviso inmediato por SSE.

## Modelo

Un artefacto compartido vive en el servidor con un `id` (uuid) que es también su id local en cada
equipo: `shared-<uuid>`. El artefacto local del dueño, al compartirse por primera vez, sube y guarda
ese id remoto en su meta (`share.remoteId`); su id local no cambia.

**Partes** (nombre → contenido de texto):

| Parte | Tipos | Contenido |
| --- | --- | --- |
| `page` | todos menos `design` | el HTML de la página |
| `design` | `design` | `design.json` (páginas, artboards, comentarios) |
| `board:<boardId>` | `design` | el HTML de un artboard |
| `asset:<nombre>` | `design` | un recurso en base64 |

Nombres: `^(page|design|board:[A-Za-z0-9_-]{1,64}|asset:[A-Za-z0-9._-]{1,128})$`. Límites: 400 partes,
5 MB por parte, 25 MB por artefacto, 500 artefactos compartidos por cuenta.

**Roles:** `owner` (uno, quien lo subió), `editor`, `viewer`.

**Bloqueos** (`target`):

- `artifact`: todas las partes.
- `part:<parte>`: esa parte (un artboard es `part:board:<id>`).
- `region:<parte>#<regionId>`: el elemento con `data-nyxs-part="<regionId>"` dentro del HTML de esa
  parte. `regionId`: `^[A-Za-z0-9_-]{1,64}$`. Para bloquear un elemento que no lo tiene, la app del
  dueño le pone el atributo (una escritura normal de la parte) y después crea el bloqueo.

Cada bloqueo es `{ target, everyone: bool, userIds: number[] }`: con `everyone`, afecta a todos menos
al dueño; sin él, solo a `userIds`. El dueño nunca queda bloqueado.

**Cómo lo exige el servidor** en `PUT`/`DELETE` de una parte, para quien no es el dueño:

1. `viewer` → 403 `read_only`.
2. Un bloqueo `artifact` o `part:<esa parte>` que lo incluye → 403 `locked` con `target`.
3. Por cada `region:<esa parte>#<id>` que lo incluye: el `outerHTML` del elemento con ese
   `data-nyxs-part` antes y después (con el espacio en blanco colapsado) debe ser igual y seguir
   existiendo; si no → 403 `locked`. Se parsea con html5ever (`scraper`), nunca con regex.
4. En la parte `design`: los artboards con `part:board:<id>` bloqueado para él deben seguir en
   `pages[].boards[]` (no los puede quitar).

## API (`/api/artifacts`, con la sesión de la cuenta)

Errores como el resto del servidor: `{"error":"<código>"}`. Códigos propios: `not_found` (también
cuando no tienes acceso: no se dice que existe), `not_owner`, `read_only`, `locked` (+ `target`),
`conflict` (409, + `version` y `content` actuales), `too_large`, `too_many`, `already_member`,
`invite_gone`, `mail_off` (no hay correo configurado: la invitación se crea igual y se ve en la app).

Un **resumen** de artefacto:

```json
{ "id": "uuid", "name": "Roadmap", "kind": "document", "role": "owner|editor|viewer",
  "owner": { "id": 7, "email": "a@b.c", "name": "Ana", "picture": "https://…" },
  "members": 3, "rev": 42, "createdAt": "…", "updatedAt": "…",
  "updatedBy": { "id": 9, "name": "Luis" }, "deletedAt": null }
```

| Método y ruta | Quién | Qué |
| --- | --- | --- |
| `POST /` `{name, kind, parts:[{part, content}]}` | cualquiera | sube un artefacto; 201 `{artifact}` |
| `GET /` | cualquiera | `{artifacts:[resumen]}`: los suyos y los aceptados; los eliminados por su dueño siguen 7 días con `deletedAt` |
| `GET /{id}` | miembro | `{artifact, members:[{userId,email,name,picture,role}], invites?:[…solo el dueño], locks:[…], parts:[{part,version,bytes,updatedBy,updatedAt}]}` |
| `GET /{id}/content` | miembro | `{parts:[{part, version, content}]}` (todas) |
| `GET /{id}/parts/{part}` | miembro | `{part, version, content}` |
| `PUT /{id}/parts/{part}` `{baseVersion, content}` | editor | `baseVersion` 0 crea; 200 `{version}`, 409 `conflict`, 403 `locked`/`read_only` |
| `DELETE /{id}/parts/{part}?baseVersion=n` | editor | quita la parte (mismas reglas) |
| `PATCH /{id}` `{name}` | dueño | renombra |
| `DELETE /{id}` | dueño | lo elimina (403 `not_owner` a los demás) |
| `POST /{id}/leave` | miembro no dueño | sale |
| `PATCH /{id}/members/{userId}` `{role}` | dueño | cambia el rol |
| `DELETE /{id}/members/{userId}` | dueño | quita a alguien; su stream recibe `removed` |
| `POST /{id}/invites` `{emails[≤20], role, message?, preview, lang}` | dueño | `{invites:[…], mailed: bool}`; 50 correos al día por cuenta |
| `POST /{id}/invites/{inviteId}/resend` | dueño | vuelve a mandar el correo (1 por hora) |
| `DELETE /{id}/invites/{inviteId}` | dueño | revoca |
| `GET /invites` | cualquiera | las pendientes para su correo (verificado): `{invites:[{id, artifact:{id,name,kind}, from:{name,email,picture}, role, message, preview, lockedForYou, createdAt, expiresAt}]}` |
| `GET /invites/{inviteId}/preview` | el invitado | `{kind, parts:[{part, content}], locks}` si la invitación tiene vista previa; 404 si no |
| `POST /invites/{inviteId}/accept` | el invitado | lo añade como miembro; `{artifact}` |
| `POST /invites/{inviteId}/decline` | el invitado | la rechaza |
| `PUT /{id}/locks` `{target, everyone, userIds}` | dueño | crea o cambia un bloqueo |
| `DELETE /{id}/locks?target=…` | dueño | lo quita |
| `POST /{id}/presence` `{where?, agent?}` | miembro | latido cada 20 s; caduca a los 45 s |
| `GET /{id}/stream` | miembro | SSE del artefacto (abajo) |
| `GET /stream` | cualquiera | SSE de la cuenta: `invites` (cambiaron sus invitaciones), `list` (cambió su lista) |

Invitaciones: caducan a los 14 días; una pendiente por artefacto y correo (invitar otra vez la
renueva); invitarse a uno mismo o a un miembro → `already_member`. Solo la acepta la cuenta cuyo
correo **verificado** es el invitado. El correo no lleva enlaces que inicien sesión: dice quién
invita, a qué, con qué rol, el mensaje (escapado) y «Ábrelo en Nyxs › Artefactos › Compartidos
contigo», con un enlace a nyxs.dev para descargar la app. En los 10 idiomas, como `cloud/mail.rs`.

**SSE del artefacto** (`event:` + `data:` JSON; un comentario cada 20 s):

- `hello` `{rev, presence:[…]}` al conectar.
- `part` `{part, version, by:{id,name}}`: una parte cambió (la app la pide si no es suya).
- `part-deleted` `{part, version, by}`.
- `meta` `{rev}`: nombre, miembros, roles, invitaciones o bloqueos: la app vuelve a pedir `GET /{id}`.
- `presence` `{users:[{userId, name, picture, where, agent}]}`.
- `deleted` (lo eliminó el dueño) y `removed` (te quitaron): la app cierra el stream.

Con varias réplicas, los avisos van por `LISTEN/NOTIFY` de Postgres (canal `shared_artifacts`), y la
presencia vive en una tabla, no en memoria.

## App

- `src/lib/artifacts/sharing/api.ts`: el cliente (como `cloud/cloudApi.ts`: `tauriFetch`, la sesión,
  `answerOf`).
- `src/lib/artifacts/sharing/sync.ts`: subir un artefacto, traer los aceptados como `shared-<id>`,
  empujar cada escritura local (página, `design.json`, artboards, recursos) con su `baseVersion`,
  reintentar sobre 409, escuchar el SSE mientras el artefacto está abierto (y el de la cuenta
  siempre que haya sesión) y escribir lo remoto en local con los comandos de siempre, para que el
  panel se actualice solo.
- `Artifact.share?: { remoteId, role, owner: {id,email,name,picture}, versions: Record<part, number>,
  deletedAt? }` en `types.ts`.
- La herramienta `update_artifact` del agente comprueba rol y bloqueos antes de escribir (con la
  misma regla que el servidor) y explica al modelo qué está bloqueado.
- Interfaz: diálogo Compartir, invitaciones con vista previa en Compartidos contigo, menú según el
  rol (Eliminar solo para el dueño, Salir para los demás), avatares de presencia en
  `ArtifactPanelHeader`, bloquear artboards en el editor de diseño y partes de una página con el
  selector de elementos del panel, y el aviso «Solo X puede editar esta parte».

## Fases

1. Servidor: tablas, rutas, reglas, correo, SSE, tests. **En curso.**
2. App: cliente, sincronización, herramienta del agente. **En curso.**
3. App: interfaz y textos en los 10 idiomas. **En curso.**
4. Historial de versiones con autor en el servidor y restaurar.
5. Sin conexión: cola de escrituras pendientes al volver.
