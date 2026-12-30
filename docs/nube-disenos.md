# Diseños aprobados de la nube

Los que el usuario ya aprobó, con los textos en español y lo que no se ve en los componentes. Se
construyen así. El contrato está en `nube-spec.md`.

## 1. Ajustes: «Tu ordenador en la nube» (aprobado el 2026-12-17)

En Ajustes › Nyxs Code, el primer grupo de «Entornos en la nube» (`CloudSettingsSection.tsx`), con
`PaneGroup`, `PaneRow` y `paneButtonClass`. Debajo siguen las claves y los equipos. La introducción de
hoy pasa a hablar de sesiones en vez de hilos.

**Fila del estado**: título con un punto de 8 px (o el `Loader2` de 14 px girando, en `text-400`),
descripción y, a la derecha, su botón.

| Estado | Título | Descripción | Botón |
|---|---|---|---|
| `awake` | Despierto (punto `--success`) | Un Linux solo tuyo que sigue trabajando con este equipo apagado. Se duerme tras 30 minutos sin usarlo. | Reiniciar |
| `new` | Sin crear (punto `--text-500`) | Se crea solo la primera vez que empieces una sesión en la nube. | |
| `asleep`, `archived` | Dormido (punto `--text-500`) | Tus archivos siguen ahí. Despierta al abrir una sesión en la nube y escribirle. | Despertar |
| `waking` | Despertando… (girando) | Suele tardar unos segundos. | |
| `restoring` | Recuperando tus archivos · {n} % (girando) | Llevaba más de 30 días sin usarse y se había archivado. Puede tardar unos minutos. | |
| espera con `box_full` | Esperando sitio (girando) | La nube está llena. Empieza en cuanto quede un hueco. | |
| no despertó (`detail`) | No se pudo despertar (punto `--danger`) | Tus archivos siguen guardados. Vuelve a intentarlo en un rato. | Reintentar |
| se paró con `disk_full` | Disco lleno (punto `--warning`) | El texto de `cloud.pcDiskFullDesc`: por qué se paró y cómo borrar archivos. | Despertar |
| se paró con `box_disk` | Dormido (punto `--text-500`) | El texto de `cloud.pcBoxDiskDesc`: a los servidores les queda poco espacio. | Despertar |

`disk_missing` no puede decir que los archivos siguen guardados: necesita su propio texto.

**Disco**: «Disco» a la izquierda y «6,2 GB de 20 GB» a la derecha (14 px, `tabular-nums`), y debajo una
barra de 6 px con radio de 6 px, `bg-text-100/10` y relleno `--accent`. Desde el 90 %, relleno
`--warning` y «Queda poco espacio. Si se llena, las sesiones no podrán empezar tareas nuevas.» Al 100 %,
el texto de `cloud.diskFull`, que dice dónde borrar archivos.

**Borrar todo**: «Elimina el ordenador y lo que hay en él: proyectos, programas instalados e inicios de
sesión.», con el botón «Borrar todo…». Abre `ConfirmDialog` con `danger`: «¿Borrar tu ordenador en la
nube?», «Se eliminan sus proyectos, programas e inicios de sesión, y se paran las sesiones que estén
trabajando. El código que no hayas subido a GitHub se pierde. Tus conversaciones se
conservan para leerlas. No se puede deshacer.», «Cancelar» y
«Borrar todo».

**Reiniciar** también confirma: corta lo que esté trabajando, pero no borra nada.

## 2. Elegir la nube al empezar una sesión (aprobado el 2026-12-17)

**Menú «Dónde trabaja»** (`MachineSelector`): fila «Nube de Nyxs» justo debajo de «Este equipo», con el
icono `Cloud` de lucide de 14 px, y como las demás: `text-accent` y `Check` cuando está elegida. El chip
pasa a «Nube de Nyxs» con el mismo icono. Nyxs recuerda la última elección.

Con la nube elegida no se muestra el interruptor «Worktree»: cada sesión trabaja siempre en su rama.

**Avisos**, encima del cuadro de mensaje y separados 8 px: borde `bg-300`, fondo `bg-100`, radio de 8 px,
13 px, icono de 16 px a la izquierda y botón `secondary` de 28 px a la derecha.

| Cuándo | Texto | Botón |
|---|---|---|
| Hay cambios que no están en el remoto (sin commit o sin push) | La nube parte de lo que hay en GitHub y no verá **{n} archivos sin subir**. | Llevarlos también |
| Pulsado «Llevarlos también» (icono `Check`, `--success`) | Se llevarán {n} archivos en la rama `nyxs/wip-…`. Tu rama no cambia. | Deshacer (sin borde) |
| La nube no tiene la clave del modelo (icono `--warning`) | La nube no tiene la clave de **{proveedor}**, que usa el modelo elegido. | Añadirla |

- Nada se sube hasta enviar el mensaje, y solo si se pulsó «Llevarlos también». Es la rama del paso 1 de
  «Continuar en la nube».
- El texto dice «GitHub» solo si el remoto es de GitHub; si no, «tu repositorio remoto».
- «Añadirla» abre el diálogo de la clave sin perder el mensaje escrito.

**Cuando no se puede elegir**, la fila sigue a la vista con el motivo debajo (11,5 px, `text-400`):
- «Esta carpeta no tiene repositorio remoto: empieza desde cero.», que se puede pulsar.
- «Inicia sesión en Nyxs para usarla.», que se puede pulsar y abre el inicio de sesión.

**Acordado al construirlo (2026-12-17):**
- Un modelo que no existe en la nube (Ollama, el de Nyxs, Cursor…): aviso con icono `--warning` y sin botón,
  «**{proveedor}** no funciona en la nube. Elige otro modelo.» No se envía y el mensaje se queda en el cuadro.
- Mientras se suben los cambios, la sesión ya está abierta con el mensaje y la línea de estado dice «Subiendo
  tus cambios…». Si el push falla, el diálogo «No se pudieron llevar tus cambios» dice el motivo de git y el
  mensaje vuelve al cuadro. No queda nada a medias.
- Los archivos sin seguimiento que parecen llevar claves (los de `walk.rs`: `.env`, claves privadas…, no
  `.env.example`) no se llevan, y el aviso añade «{n} con posibles claves se quedan aquí.» Los que git ya
  sigue viajan como cualquier otro cambio.

### De qué parte la sesión (aprobado el 2026-12-19)

Dónde corre y en qué trabaja se eligen aparte. Con la nube elegida, el segundo botón ya no enseña carpetas
de este PC (`CloudRepoSelector`):
- **«Empezar desde cero»** (`SquarePen`): sin repositorio, en `~/projects/<tema>` del ordenador de la nube.
- **«Tus proyectos»** (`Book`): los repositorios de las carpetas recientes, con `dueño/nombre`. Elegir uno
  es elegir su carpeta: por eso sigue saliendo «Llevarlos también» y la rama.
- **«Todos tus repositorios»**: los de GitHub, con buscador; sin conectar, «Conectar GitHub». También vale
  escribir la dirección de cualquier repositorio. Uno que no está en este PC parte de su rama por defecto.
- **«Abrir una carpeta de la nube…»**, como hasta ahora.

**Varios repositorios (aprobado el 2026-12-30).** Con uno elegido, las demás filas tienen un «+» al pasar el
ratón, que lo añade sin cerrar el menú. El primero lleva «principal». Cada añadido sale como un chip con
su × (`AddedChip`, el mismo de las carpetas añadidas). Pulsar la fila de otro lo hace el principal; si ya
estaba añadido, se cambian el sitio. «Empezar desde cero» los quita todos. «Llevarlos también» sale una vez
por cada uno con cambios sin subir, con su nombre delante. Con la sesión en marcha (`SessionRepos`), el botón
del repositorio se queda junto a «Nube de Nyxs» y su menú, «En esta sesión» y «Añadir de tus proyectos»,
añade otro; ahí no se quitan. Mientras se clona, su chip gira.

Elegir la nube desde una carpeta sin repositorio remoto empieza desde cero, y la fila lo dice debajo.
«Abre una carpeta para usarla.» ya no existe.

**En este equipo** también se puede empezar desde cero: Nyxs crea una carpeta propia para la sesión,
`~/.nyxs[/accounts/<uid>]/scratch/scratch-<fecha>-<id>` (`src-tauri/src/agent/scratch.rs`), al enviar el
primer mensaje. No pide confianza, no sale en las carpetas recientes y otra sesión nueva no la reutiliza.
Al borrar la sesión, pasados los 7 días de deshacer, la carpeta va a la papelera del sistema.

**Barra lateral:** cada sesión va al grupo de su repositorio, también si corre en la nube, y las que no
tienen ninguno a «Sin carpeta», el último grupo. Todos los grupos tienen su «+». «Nueva sesión» vuelve a lo
último que se eligió, no al proyecto de la sesión abierta.

## 3. La sesión abierta en varios equipos (aprobado el 2026-12-17)

El chat es el de siempre. Lo nuevo:

- **Recientes** (`Sidebar.tsx`): icono `Cloud` de 13 px al final de la fila, `text-500` (`text-400` en la
  abierta). El estado de la izquierda no cambia.
- **Barra de título**, detrás del nombre y su menú (`SessionTitle`): `Monitor` de 13 px y «Abierta también en
  **Trabajo**» (12 px, `text-400`; el nombre, `text-300`). Con dos: «en Trabajo y Portátil». Con más: «en
  otros {n} equipos». Nada si solo está abierta en este.
- **Mensajes del usuario**: debajo de la burbuja y a la derecha, «desde {equipo}» (11,5 px, `text-400`), solo
  en los escritos desde otro equipo.
- **En cola**: la burbuja de `MessageQueue` (opacidad 70 %) con «En cola · lo leerá al terminar este paso»
  debajo. Se ve en todos los equipos; la escrita en otro dice además «desde {equipo}».
- **Cuadro de mensaje**: el chip fijo «Nube de Nyxs» con `Cloud`, como `LockedMachineChip`.
- **Línea de estado** al escribir a un ordenador dormido: «Despertando tu ordenador en la nube…»; si estaba
  archivado, «Recuperando tus archivos · {n} %»; si no hay sitio, «La nube está llena. Empieza en cuanto quede
  un hueco.».
- **Sin conexión**: aviso encima del cuadro de mensaje (como los del diseño 2, sin botón, icono `WifiOff`):
  «Sin conexión. El agente sigue trabajando en la nube; verás lo nuevo al volver.» Espera unos segundos antes
  de salir, para no parpadear en un corte breve.
- **Preguntas**: la tarjeta de hoy. Contestada en otro equipo, queda cerrada con la respuesta y «· respondida
  desde {equipo}».

**Acordado al construirlo (2026-12-17):**
- «En cola · lo leerá al terminar este paso» sale solo con un turno trabajando. Con la sesión parada, el
  mensaje sale normal mientras llega y la línea de estado dice lo que pasa.
- Un mensaje rechazado cuando ya nadie lo espera (límite diario, cola llena) lleva debajo el motivo y
  «Reintentar».
- **Avisos del sistema** (terminó, pregunta): solo en el equipo desde el que se escribió el último mensaje,
  con los ajustes y condiciones de una sesión local. En los demás, la marca de sin leer en Recientes. Si ese
  equipo está apagado, no avisa nadie.
- Sesión de un ordenador borrado (`readOnly: "wiped"`): en el sitio del cuadro de mensaje, «Esta sesión es de
  un ordenador que borraste. Puedes leerla, pero no seguirla.»
- Sin espacio en la cuenta: «No queda espacio para más conversaciones en la nube. Borra alguna para seguir.»

## 4. Tus equipos y tus claves (aprobado el 2026-12-17)

En «Entornos en la nube», debajo de «Tu ordenador en la nube». El contrato es «Claves en todos tus equipos»
de `nube-spec.md`.

**Grupo «Tus equipos»** (`PaneGroup`, `PaneRow`, `paneButtonClass`):
- {lugar} es la ciudad y el país por su nombre: «Miami, Estados Unidos». Por debajo de un minuto, «ahora
  mismo» y «visto ahora».
- Primero los que esperan: nombre, «{sistema} · {lugar} · hace {t}. Quiere usar tus claves.», con «No es mío»
  y «Aprobar» (fondo `accent`, texto `bg-0`).
- Este equipo: nombre, `PaneBadge` «Este equipo», «{sistema} · {lugar}» y «Cambiar nombre». El nombre se
  guarda en este PC y va en `POST /devices`; por defecto, el del sistema. Es el que sale en las sesiones.
- Los demás: «{sistema} · {lugar} · visto hace {t}» y «Quitar», que confirma y recuerda: borra las claves de
  ese PC la próxima vez que se conecte; si lo perdiste, cámbialas también en cada proveedor.

**Grupo «Claves de proveedores»**: «Elige dónde puedes usar cada clave. Se guardan cifradas en los servidores
de Nyxs, que las descifran cuando la nube las necesita.» Un `SettingSelect` por proveedor en vez del
interruptor de hoy:

| Opción | Debajo, en el menú | Qué hace |
|---|---|---|
| Solo en este equipo | La nube y tus otros equipos no la tienen. | `DELETE /secrets/:key`. Si estaba en más sitios, confirma antes diciendo de cuáles se borra. |
| También en la nube | La usan tus sesiones en la nube. | `devices: false`. Viniendo de «todos», los demás conservan su copia sin actualizar: la fila lo dice. |
| En todos tus equipos | En la nube y en cada equipo aprobado. | `devices: true`. |

La descripción de la fila dice dónde está de verdad (`syncedAt` de cada equipo): «En la nube, Casa y Trabajo»,
«En la nube y en este equipo», «No sale de aquí». Los proveedores locales no tienen desplegable.

**Aviso en los equipos aprobados** (diálogo): «¿Es tuyo este equipo?», «**{nombre}**, con {sistema}, acaba de
entrar en tu cuenta desde {lugar}. Si lo apruebas, podrá usar las claves que tienes en todos tus equipos.»,
con «Más tarde» (`ghost`, a la izquierda), «No es mío» (`secondary`) y «Aprobar» (`primary`). Una vez por
equipo nuevo. «No es mío» lo quita, cierra su sesión y abre Ajustes › Cuenta.

**En el equipo sin aprobar**: «Falta aprobarlo para que reciba tus claves. Hazlo desde {equipos}, o con un
código que te enviamos por correo.», con «Enviar código». Una vez enviado, el botón pasa a «Reenviar en {n} s»,
desactivado durante 60 s, y después a «Reenviar código»; si el correo no salió, a «Reintentar». Sin cupo
(`mail_quota`): «Hoy no se pueden enviar más códigos. Prueba mañana o aprueba este equipo desde otro que ya
tengas.» La caducidad de la fila sale de `expiresIn`. Después, la fila «Escribe el código», «Lo enviamos
a {correo tapado}. Caduca en 10 minutos.», un campo de 6 cifras y «Confirmar». Con `mail_disabled` no se
ofrece el código. Lo demás de Nyxs funciona igual mientras tanto.

### GitHub y Claude Code

Pedido por la orquestación el 2026-12-17; falta enseñárselo al usuario. Van debajo de las claves, con el
mismo desplegable de tres opciones. El contrato es «GitHub y Claude Code» de `nube-spec.md`.

**Grupo «Agentes»**, fila «Claude Code»:
- Sin conectar: «Al conectar, tu inicio de sesión se guarda en este equipo y en la nube, para usar allí tu
  suscripción. Después puedes dejarlo solo aquí.», con «Usar un token» y «Conectar». Las dos formas lo dejan
  en «También en la nube», nunca en «En todos tus equipos» (aprobado por el usuario el 2026-12-18).
- Si la nube no lo acepta: «Conectado en este equipo, pero la nube aún no lo tiene.», el motivo y «Reintentar».
- Conectando: «Termina en el navegador…», girando, con «Cancelar». Si falla o Claude Code no está instalado,
  lo dice y deja abierto el campo para pegar el token.
- Conectado: dónde está, el desplegable y «Desconectar».

**Grupo «GitHub»**:
- Sin conectar: «Cuenta de GitHub», con «Conectar GitHub».
- Conectado: «Conectado en este equipo como {login}», dónde está, el desplegable y «Desconectar».
- Debajo, si la nube no tiene token: «Falta un token para la nube», con el triángulo de aviso, por qué hace
  falta y «Añadir token». Si usa uno pegado, «Token de GitHub», con «Cambiar» y «Quitar». No sale cuando la nube
  ya usa el de la cuenta.
- Con el campo abierto, «Crearlo en GitHub» lleva al formulario de GitHub con los dos permisos marcados:
  Contents (subir ramas) y Pull requests (abrirlas).
- Al mismo campo, abierto y enfocado, llevan los avisos al empezar una sesión en la nube y los fallos por
  permiso de «Continuar en la nube» y «Traer a este equipo».

## 6. «Continuar en la nube» y «Traer a este equipo»

Cerrado por la orquestación el 2026-12-17 sobre la propuesta que aprobó el usuario; falta enseñarle las
capturas. El contrato está en esa sección de `nube-spec.md`.

**Menú de la sesión** (`SessionMenu`, en Recientes y en la barra de título), después de bifurcar:
- En una local: «Continuar en la nube» (`CloudUpload`). Si no se puede, desactivado con el motivo debajo,
  con los mismos textos del diseño 2.
- En una de la nube: «Traer a este equipo» (`MonitorDown`). Si el proyecto no está en este PC, pide la
  carpeta donde está o dónde clonarlo.

**Confirmar** (`ConfirmDialog`, botón `primary`):
- «¿Continuar en la nube?»: «La conversación y tu proyecto pasan a tu ordenador en la nube, y podrás apagar
  este equipo.» Con cambios sin subir, añade «{n} archivos sin subir irán en la rama `nyxs/wip-…`; tu rama no
  cambia.», y con claves, «{n} con posibles claves se quedan aquí.». Con un turno en marcha, «Se parará lo
  que está haciendo ahora.». Botón «Continuar en la nube».
- «¿Traer a este equipo?»: «El agente deja de trabajar en la nube y sigues aquí, en una copia aparte de tu
  proyecto. Lo que tengas abierto no cambia.». Sin repositorio, «Solo se trae la conversación: esta sesión no
  tiene repositorio.». Botón «Traer».

**Mientras**, en la línea de estado: «Subiendo tus cambios…», «Pasando la conversación…», «Guardando lo hecho
en la nube…», «Trayendo los archivos…». Se puede cancelar hasta que el otro lado confirme.

**Al terminar** se abre la sesión nueva en el sitio de la anterior. La de origen queda en solo lectura, sale de
Recientes (está en Archivadas) y, en el sitio del cuadro de mensaje, lleva un aviso como los del diseño 2:
- «Esta sesión sigue en la nube.», con «Abrir».
- «Esta sesión sigue en {equipo}.», con «Abrir» solo si es este equipo.

**Si falla**, nada cambia de sitio: diálogo «No se pudo continuar en la nube» o «No se pudo traer la sesión»,
con una frase para personas, el detalle técnico debajo y «La sesión sigue donde estaba.».

**Acordado al construirlo (2026-12-18):**
- La línea de estado ocupa el sitio del cuadro de mensaje, con «Cancelar» a la derecha: mientras pasa no se
  puede pedir nada. Lo escrito sin enviar y lo que estaba en cola van al cuadro de la sesión nueva, sin enviarse.
- **Claves.** Lo que no tiene commit en un archivo con posibles claves no viaja nunca. Si lo tiene un commit sin
  subir, se pregunta antes: «¿Subir archivos con posibles claves?», con los nombres y «Subirlos igualmente» (al
  llevar, también en «Llevarlos también») o «Traer igualmente» (al traer). El foco empieza en «Cancelar».
- Si el proyecto no está en este PC: «¿Dónde está {repositorio} en este equipo?», con «Elegir su carpeta…» y
  «Clonarlo en…». Al clonar, la línea dice «Clonando el repositorio…».
- Si otro equipo se la está llevando: «{equipo} se está llevando esta sesión.», en el sitio del cuadro, y el
  mismo motivo bajo «Traer a este equipo».
- Al llegar, si se quedaron archivos con claves en la nube, un diálogo dice cuántos.
- Abrir desde Archivadas una sesión que ya se fue no la devuelve a Recientes.
- En una sesión de una carpeta de otro equipo (SSH), «Continuar en la nube» no sale.

## 5. Los paneles cuando el ordenador no está despierto (aprobado el 2026-12-17)

Archivos, Terminal, Cambios y la vista previa de una carpeta de la nube. Un solo componente,
`CloudPanel` (`src/components/cloud/CloudPanel.tsx`), con el estado de `src/lib/cloud/cloudPanel.ts`.
Nunca un error en rojo ni el nombre interno `nyxs+cloud`: en todas partes es «Nube de Nyxs».

| Estado | Título | Debajo | Botón |
|---|---|---|---|
| Dormido (icono `Moon`) | Tu ordenador en la nube está dormido | Tus archivos siguen ahí. | Despertar |
| Despertando (girando) | Despertando tu ordenador en la nube… | Suele tardar unos segundos. | |
| Recuperando (girando) | Recuperando tus archivos · {n} % | Puede tardar unos minutos. | |
| Sin sitio (`Hourglass`) | Esperando sitio | La nube está llena. Empieza en cuanto quede un hueco. | |
| Falló (`CircleAlert`, `--warning`) | No se pudo despertar | Tus archivos siguen guardados. Vuelve a intentarlo en un rato. | Reintentar |
| Falta el disco (`disk_missing`) | No se pudo despertar | El texto de Ajustes (`cloud.pcDiskMissingDesc`). | Reintentar |
| Se paró con el disco lleno (`disk_full`) | Disco lleno | El texto de Ajustes (`cloud.pcDiskFullDesc`). | Despertar |
| Se paró por el disco del servidor (`box_disk`, icono `Moon`) | Tu ordenador en la nube está dormido | El texto de Ajustes (`cloud.pcBoxDiskDesc`). | Despertar |

- **Panel vacío**: en el centro, como los demás estados vacíos: icono de 20 px, título de 13 px, texto de
  12 px en `text-400` y el botón `secondary` debajo.
- **Panel con contenido**: se queda como estaba, y encima va una línea de 36 px con el icono, el título, el
  texto en `text-400` (se recorta si no cabe) y el botón.
- **Solo lo despierta el botón o un gesto en el panel** (abrir una terminal o teclear en ella, abrir un archivo). Verlo,
  cambiar de pestaña, volver a la ventana o recargar la app, no.
- Al volver, cada panel se rellena solo. La terminal, que se cerró al dormir, abre otra debajo de lo que
  había. La página de un servidor que se paró al dormir sigue a la vista hasta que el ordenador despierta.
- En la vista previa solo cuentan las páginas del proyecto: una web de Internet no lleva aviso.

**Acordado al construirlo (2026-12-17):**
- **Sin conexión** con un ordenador que está despierto (`WifiOff`, sin botón): «Sin conexión con tu ordenador
  en la nube», «Vuelve sola en cuanto se pueda.» Sale a los 4 s, para no parpadear en un corte breve, y la
  app lo intenta de nuevo cada 15 s sin despertarlo.
- Si lo despierta otro equipo o un mensaje, los paneles se enteran por el servidor y se conectan solos.
