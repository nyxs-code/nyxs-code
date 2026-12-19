/** The words of `text` without case or punctuation; scripts written without spaces go by character. */
function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

/** How many words of `a` come in `b` in the same order. */
function inOrder(a: string[], b: string[]): number {
  let row = new Array<number>(b.length + 1).fill(0);
  for (const word of a) {
    const next = [0];
    for (let j = 1; j <= b.length; j++) next[j] = word === b[j - 1] ? row[j - 1] + 1 : Math.max(row[j], next[j - 1]);
    row = next;
  }
  return row[b.length];
}

/** Whether `text` is `pieces` said as a whole, not what came after them. A service rewrites it at
 *  the end ("veinticinco" becomes "25"), so it can be shorter and its words needn't all match. */
export function isWholeOf(text: string, pieces: string): boolean {
  const said = wordsOf(pieces);
  const whole = wordsOf(text);
  if (!said.length) return true;
  const start = Math.min(2, said.length);
  if (whole.length >= start && said.slice(0, start).every((w, i) => w === whole[i])) return true;
  return inOrder(said, whole) * 2 >= said.length;
}

/** Whether `text` says `before` again from its start, perhaps with more after it. */
export function restates(text: string, before: string): boolean {
  const said = wordsOf(before);
  const now = wordsOf(text);
  if (!said.length || said[0] !== now[0]) return false;
  return inOrder(said, now) >= said.length * 0.7;
}

/** Whether both say the same, whatever their case and punctuation. */
export function sameWords(a: string, b: string): boolean {
  return wordsOf(a).join(" ") === wordsOf(b).join(" ");
}

export function wordCount(text: string): number {
  return wordsOf(text).length;
}
