// The Nyxs cloud to try by hand: the same local system as cloud.ts, with the app on screen. It stays
// until its windows are closed and then leaves nothing on this PC, also when it is cut halfway: a
// process of its own does the cleaning (`--keeper`), and the next run finishes what that one couldn't.
// Windows only. See e2e-native/README.md.
//
//   node e2e-native/try-cloud.ts              one window
//   node e2e-native/try-cloud.ts --two        two computers of the same account, "Trabajo" and "Casa"
//   node e2e-native/try-cloud.ts --sleep 3    the cloud computer sleeps after 3 minutes unused (30)
//   node e2e-native/try-cloud.ts --build      builds the test app again first
//   node e2e-native/try-cloud.ts --clean      only takes away what an earlier run left
//
// What it prints is for whoever tries it, in Spanish.

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { APP_EXE, SERVER_PORT, build } from "./build.mjs";
import { CloudStack, docker } from "./cloudStack.ts";

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PREFIX = "nyxs-try-cloud-";
const SELF = fileURLToPath(import.meta.url);
/** Small, public and not the user's: a session can clone it there without any sign-in. */
const EXAMPLE = "https://github.com/octocat/Hello-World.git";

/** What has to be taken away. It holds no key. */
interface Run {
  pid: number;
  keeper?: number;
  stack: string;
  user: number;
}
const runFile = (root: string) => path.join(root, "run.json");
const save = (root: string, r: Run) => writeFileSync(runFile(root), JSON.stringify(r));
const read = (root: string): Run | null => {
  try {
    return JSON.parse(readFileSync(runFile(root), "utf8")) as Run;
  } catch {
    return null;
  }
};
const alive = (pid: number | undefined) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0];

// --- leaving nothing --------------------------------------------------------------------------

/** Takes a run's things away. Answers what is left; its note stays then, for the next run. */
async function clean(root: string): Promise<string[]> {
  const left: string[] = [];
  const r = read(root);
  // First the folder: what the user signed in with is there.
  for (const name of readdirSync(root)) {
    if (name === "run.json") continue;
    try {
      rmSync(path.join(root, name), { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    } catch (e) {
      left.push(`${path.join(root, name)} (${message(e)})`);
    }
  }
  if (r) {
    const stack = new CloudStack(SERVER_PORT, 1, r.stack);
    stack.user = r.user;
    try {
      await stack.stop();
      left.push(...(await stack.left()));
    } catch (e) {
      left.push(`Docker: ${r.stack}-*${r.user ? `, nyxs-pc-${r.user}, nyxs-home-${r.user}` : ""} (${message(e)})`);
    }
  }
  if (!left.length) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  return left;
}

/** Runs apart from the one the user sees, and cleans once that one is gone, whatever ended it. */
async function keeper(root: string): Promise<void> {
  process.stdin.resume();
  await new Promise<void>((resolve) => process.stdin.once("end", resolve).once("close", resolve).once("error", resolve));
  // The windows end with their helper, which hears of it at the same time.
  await sleep(1500);
  const left = await clean(root).catch((e: unknown) => [message(e)]);
  try {
    process.stdout.write(`${JSON.stringify(left)}\n`);
  } catch {
    // Nobody is there to read it.
  }
}

/** What earlier runs left: the PC was turned off, or Docker was. */
async function sweep(): Promise<string[]> {
  const left: string[] = [];
  for (const name of readdirSync(tmpdir())) {
    const root = path.join(tmpdir(), name);
    if (!name.startsWith(PREFIX) || !statSync(root).isDirectory()) continue;
    const r = read(root);
    if (alive(r?.pid) || alive(r?.keeper)) continue;
    console.log("Quito lo que dejó una prueba anterior…");
    left.push(...(await clean(root)));
  }
  return left;
}

// --- starting ---------------------------------------------------------------------------------

/** This PC's environment without any key of the user's, nor anything that points at their Nyxs or their
 *  agents' accounts. Everything temporary goes in its folder of data. */
function ownEnv(data: string, base: string): NodeJS.ProcessEnv {
  const temp = path.join(data, "tmp");
  mkdirSync(temp, { recursive: true });
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/KEY|TOKEN|SECRET|PASSW|CREDENTIAL/i.test(k) || /^(NYXS|CLAUDE|ANTHROPIC|OPENAI|CODEX|GEMINI|GROK|GH|GITHUB|AWS|NODE|VITE|NPM|WEBVIEW2)_/i.test(k) || /^(CLAUDECODE|NODE_OPTIONS)$/i.test(k)) continue;
    env[k] = v;
  }
  return {
    ...env,
    NYXS_DATA_DIR: data,
    NYXS_API_BASE: base,
    TEMP: temp,
    TMP: temp,
    // Git may use the GitHub sign-in this PC already has, and never asks for one, which would stay.
    GCM_INTERACTIVE: "never",
    GIT_TERMINAL_PROMPT: "0",
  };
}

const git = (cwd: string, ...args: string[]) =>
  run("git", args, { cwd, windowsHide: true, timeout: 60_000, env: { ...process.env, GCM_INTERACTIVE: "never", GIT_TERMINAL_PROMPT: "0" } });

/** A folder of data ready to open: signed in, in Spanish, with an example project. */
async function prepare(root: string, name: string, user: { uid: string; token: string }): Promise<{ data: string; example: boolean }> {
  const data = path.join(root, name);
  const home = path.join(data, "home");
  const project = path.join(data, "Hello-World");
  mkdirSync(path.join(home, ".nyxs"), { recursive: true });
  const example = await git(root, "clone", "-q", EXAMPLE, project).then(() => true, () => false);
  if (!example) {
    mkdirSync(project, { recursive: true });
    writeFileSync(path.join(project, "README.md"), "# Hello World\n");
  }
  // Closing the window closes the app.
  writeFileSync(path.join(home, ".nyxs", "settings.json"), JSON.stringify({ desktop: { tray: false } }, null, 2));
  // The commits are the user's, as with their Nyxs.
  const own = async (key: string) => (await git(root, "config", "--global", key).catch(() => ({ stdout: "" }))).stdout.trim();
  const [who, mail] = [await own("user.name"), await own("user.email")];
  if (who && mail) writeFileSync(path.join(home, ".gitconfig"), `[user]\n\tname = ${JSON.stringify(who)}\n\temail = ${JSON.stringify(mail)}\n`);
  const storage = {
    "nyxs.language.v1": "es-ES",
    "nyxs.deviceName.v1": name,
    "optimicer.account.adopted.v1": "1",
    "optimicer.providers.adopted.v1": "1",
    [`optimicer.workspace.v1::${user.uid}`]: project,
    [`optimicer.recentWorkspaces.v1::${user.uid}`]: JSON.stringify([project]),
  };
  writeFileSync(path.join(data, "secrets.json"), JSON.stringify({ "auth:session": user.token, "e2e:first-start": JSON.stringify(storage) }, null, 2));
  return { data, example };
}

/** Opens a window; `closed` settles when it is closed. */
function openWindow(name: string, env: NodeJS.ProcessEnv, slot: number, slots: number): { child: ChildProcess; shown: Promise<void>; closed: Promise<void> } {
  const script = path.join(path.dirname(SELF), "visibleApp.ps1");
  const child = spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Exe", APP_EXE, "-Name", name, "-Slot", String(slot), "-Slots", String(slots)],
    { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  );
  // The app may hold the pipe for a moment after the user's last click.
  child.stdin!.on("error", () => undefined);
  let wrong = "";
  child.stderr!.on("data", (d: Buffer) => (wrong += String(d)));
  const closed = new Promise<void>((r) => child.once("exit", () => r()));
  const shown = new Promise<void>((resolve, reject) => {
    createInterface({ input: child.stdout! }).on("line", (line) => {
      if (line.startsWith("open ")) resolve();
      else if (line.startsWith("none ")) reject(new Error("la ventana no llegó a abrirse"));
    });
    void closed.then(() => reject(new Error(wrong.trim().split("\n")[0] || "la app se cerró al abrirse")));
  });
  shown.catch(() => undefined);
  return { child, shown, closed };
}

const portFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false)).listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });

/** Why it can't start here, in the user's words. */
async function missing(): Promise<string | null> {
  if (!(await docker("version", "-f", "{{.Server.Version}}").catch(() => ""))) return "Docker no responde. Abre Docker Desktop, espera a que arranque y vuelve a probar.";
  for (const image of ["nyxs-e2e-api:latest", "nyxs-e2e-runner:latest", process.env.NYXS_IMAGE ?? "nyxs-cloud-pc:latest"])
    if (!(await docker("image", "inspect", "-f", "{{.Id}}", image).catch(() => ""))) return `Falta la imagen ${image}. Se hace en C:\\nyxs-backend: cloud-runner/pc/build.sh y después node cloud-runner/pc/e2e.mjs.`;
  if (!(await portFree(SERVER_PORT))) return `El puerto ${SERVER_PORT} está ocupado: hay otra prueba de la app en marcha. Espera a que termine.`;
  return null;
}

function guide(two: boolean, sleepMin: number, example: boolean): string {
  const steps = [
    "Ajustes › Proveedores: conecta Claude Code u otro proveedor, para tener modelos. En Claude Code no hace falta añadir una cuenta.",
    "Ajustes › Nyxs Code, abajo, en la parte de la nube: conecta ahí Claude Code y GitHub para que la nube pueda usarlos, y elige qué claves recibe.",
    "Nueva sesión, abajo: pulsa «Este equipo», elige «Nube de Nyxs» y un modelo, y escribe. El ordenador se crea solo.",
    `En el panel lateral de esa sesión: archivos, terminal y vista previa del ordenador. Se duerme a los ${sleepMin} min sin usarlo, y despierta al escribirle.`,
    "En el menú «···» de una sesión de este equipo: «Continuar en la nube». En una de la nube: «Traer a este equipo».",
  ];
  if (two) steps.push("La primera ventana queda aprobada. Con la segunda abierta, la primera pregunta si ese equipo es tuyo: hasta que lo apruebes no recibe tus claves. Las sesiones se ven en las dos a la vez.");
  return [
    "",
    ...steps.map((s, i) => `  ${i + 1}. ${s}`),
    "",
    example ? "  El proyecto abierto es un repositorio público de ejemplo. Puedes abrir uno tuyo, pero los cambios en él son de verdad." : "  No se pudo bajar el repositorio de ejemplo: abre uno tuyo que tenga remoto para usar la nube.",
    "  Al conectar Claude Code o GitHub se abre tu navegador de siempre. Si ya has entrado ahí, se conecta con esa cuenta, y puede que al momento.",
    "  Al acabar, cierra las ventanas. O pulsa Ctrl+C aquí.",
    "",
  ].join("\n");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const known = new Set(["--two", "--sleep", "--build", "--clean"]);
  const at = args.indexOf("--sleep");
  const sleepMin = at < 0 ? 30 : Number(args[at + 1]);
  const odd = args.find((a, i) => !known.has(a) && !(at >= 0 && i === at + 1));
  if (odd || !(sleepMin >= 1 && sleepMin <= 24 * 60)) {
    console.error(odd ? `No conozco la opción ${odd}.` : "--sleep lleva los minutos de reposo: --sleep 3");
    console.error("Uso: node e2e-native/try-cloud.ts [--two] [--sleep <minutos>] [--build] [--clean]");
    process.exitCode = 2;
    return;
  }
  if (process.platform !== "win32") return console.log("Solo funciona en Windows.");

  const before = await sweep();
  if (before.length) console.log(`No pude quitar del todo lo de una prueba anterior:\n  ${before.join("\n  ")}`);
  if (args.includes("--clean")) {
    if (!before.length) console.log("No queda nada de pruebas anteriores.");
    else process.exitCode = 1;
    return;
  }
  const why = await missing();
  if (why) {
    console.error(why);
    process.exitCode = 1;
    return;
  }
  if (args.includes("--build") || !existsSync(APP_EXE)) {
    console.log("Compilo la app de prueba. La primera vez tarda varios minutos.");
    build();
  }

  const names = args.includes("--two") ? ["Trabajo", "Casa"] : ["Trabajo"];
  const root = mkdtempSync(path.join(tmpdir(), PREFIX));
  const stack = new CloudStack(SERVER_PORT, sleepMin, `nyxs-try-${process.pid}`);
  const note: Run = { pid: process.pid, stack: stack.name, user: 0 };
  save(root, note);
  // Not tied to this console: closing it must not take the cleaner with it.
  const cleaner = spawn(process.execPath, [SELF, "--keeper", root], { detached: true, stdio: ["pipe", "pipe", "ignore"], windowsHide: true, cwd: tmpdir() });
  cleaner.stdin!.on("error", () => undefined);
  let told = "";
  cleaner.stdout!.on("data", (d: Buffer) => (told += String(d)));
  const cleaned = new Promise<void>((r) => cleaner.once("close", () => r()));
  note.keeper = cleaner.pid;
  save(root, note);

  let stop: () => void = () => {};
  const stopped = new Promise<"stop">((r) => (stop = () => r("stop")));
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) process.on(s, stop);
  const windows: ChildProcess[] = [];

  const session = async () => {
    console.log("Levanto la nube en este PC (tarda un minuto)…");
    await stack.start();
    const user = await stack.signIn("prueba");
    note.user = stack.user;
    save(root, note);
    const open: Promise<void>[] = [];
    let example = true;
    for (const [i, name] of names.entries()) {
      const ready = await prepare(root, name, i ? await stack.session("prueba") : user);
      example &&= ready.example;
      const w = openWindow(name, ownEnv(ready.data, stack.base), i, names.length);
      windows.push(w.child);
      await w.shown;
      open.push(w.closed);
      console.log(`Abierta: ${name}`);
    }
    console.log(guide(names.length > 1, sleepMin, example));
    await Promise.all(open);
  };
  try {
    await Promise.race([session(), stopped]);
  } catch (e) {
    console.error(`No se pudo: ${message(e)}`);
    process.exitCode = 1;
  }
  console.log("Cierro y borro todo lo de la prueba…");
  for (const w of windows) w.stdin?.end();
  await Promise.race([Promise.all(windows.map((w) => w.exitCode !== null || new Promise((r) => w.once("exit", r)))), sleep(15_000)]);
  cleaner.stdin!.end();
  await cleaned;
  const left = JSON.parse(told.trim() || '["el limpiador no contestó"]') as string[];
  if (left.length) {
    console.error(`Esto no se pudo borrar:\n  ${left.join("\n  ")}\nRepítelo con: node e2e-native/try-cloud.ts --clean`);
    process.exitCode = 1;
  } else console.log("Hecho: no queda nada en este PC. Los permisos que diste siguen en tus cuentas: quítalos en claude.ai y en GitHub si no los quieres.");
  process.exit();
}

if (process.argv[2] === "--keeper") await keeper(process.argv[3]);
else await main();
