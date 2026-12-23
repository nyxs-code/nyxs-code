/** Reading shell command lines the agent ran: their segments and the folder each one runs in.
 *  Shared by prArchive (`gh pr create`) and prDetect (`git push`). */

/** Splits a command line into words per shell segment, keeping quoted text as one word. */
export function shellSegments(command: string): string[][] {
  const segments: string[][] = [[]];
  let word: string | null = null;
  const push = () => {
    if (word !== null) segments[segments.length - 1].push(word);
    word = null;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (ch === "'" || ch === '"') {
      const close = command.indexOf(ch, i + 1);
      const end = close < 0 ? command.length : close;
      word = (word ?? "") + command.slice(i + 1, end);
      i = end;
    } else if (/\s/.test(ch) && ch !== "\n") push();
    else if (ch === "\n" || ch === ";" || ch === "|" || ch === "&") {
      push();
      if (segments[segments.length - 1].length) segments.push([]);
    } else word = (word ?? "") + ch;
  }
  push();
  return segments.filter((s) => s.length);
}

const ASSIGNMENT_RE = /^([A-Za-z_]\w*)=([\s\S]*)$/;
const PS_ASSIGNMENT_RE = /^\$(\w+)=([\s\S]*)$/;

/** The variables a segment sets for the ones after it: `R=x`, `export R=x`, PowerShell's
 *  `$R = x`. `FOO=1 cmd` sets none: it is only `cmd`'s. */
function assignmentsOf(words: string[]): [string, string][] {
  if (words.length === 3 && words[1] === "=" && /^\$\w+$/.test(words[0])) return [[words[0].slice(1), words[2]]];
  const list = words[0] === "export" ? words.slice(1) : words;
  const found = list.map((w) => ASSIGNMENT_RE.exec(w) ?? PS_ASSIGNMENT_RE.exec(w));
  // The value of `R=$(git rev-parse …)` comes in several words.
  if (list.length && list[0].includes("$(") && found[0]) return [[found[0][1], found[0][2]]];
  return found.every((m) => m) ? found.map((m) => [m![1], m![2]]) : [];
}

/** Whether `text` depends on something only the shell knew: a variable set elsewhere, `$(…)`. */
export const isUnresolved = (text: string): boolean => /[$`]/.test(text);

/** The segments with the variables the same command line set (`R=/x; cd "$R"`) put in their
 *  place. One whose value isn't written there stays as it is (see isUnresolved). */
export function expandVariables(segments: string[][]): string[][] {
  const vars = new Map<string, string>();
  const expand = (word: string) =>
    word.replace(/\$(?:\{(\w+)\}|(\w+))/g, (all, braced?: string, bare?: string) => vars.get(braced ?? bare ?? "") ?? all);
  return segments.map((words) => {
    const set = assignmentsOf(words);
    for (const [name, raw] of set) {
      const value = expand(raw);
      if (isUnresolved(value)) vars.delete(name);
      else vars.set(name, value);
    }
    return set.length ? words : words.map(expand);
  });
}

/** `p` resolved against `base`, unless it is absolute already. In a Windows folder, Git Bash's
 *  `/c/Users` is `C:/Users`: git run by the app doesn't know the first. */
export function resolvePath(base: string, p: string): string {
  const drive = /^[a-zA-Z]:/.test(base) ? /^\/([a-zA-Z])(?=\/|$)/.exec(p) : null;
  if (drive) return `${drive[1].toUpperCase()}:${p.slice(2) || "/"}`;
  return /^(?:[a-zA-Z]:[\\/]|[\\/])/.test(p) ? p : `${base.replace(/[\\/]+$/, "")}/${p}`;
}

/** The folder a segment changes to (`cd x`, cmd's `cd /d x`, `Set-Location -Path x`, `pushd x`),
 *  or null when it isn't one. */
export function cdTarget(words: string[]): string | null {
  if (words[0] !== "cd" && words[0] !== "Set-Location" && words[0] !== "pushd") return null;
  // cmd's `cd /d D:\x` and PowerShell's `-Path` come before the folder.
  return words.slice(1).find((w) => !/^(?:\/d|-Path|-LiteralPath)$/i.test(w)) ?? null;
}
