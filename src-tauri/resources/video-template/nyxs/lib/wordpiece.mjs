// The words of a search as the numbers the text network reads: BERT's multilingual WordPiece, with its accents
// and capitals, from the model's own `vocab.txt` (one piece a line).

const UNKNOWN = "[UNK]";
/** What the network takes at its most; a search is a few words. */
const MOST = 128;

const isPunctuation = (c) => /[\p{P}]/u.test(c) || /[!-/:-@[-`{-~]/.test(c);
// Written without spaces: each character is a word.
const isIdeograph = (c) => /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{2a6df}\u{2a700}-\u{2ceaf}\u{2f800}-\u{2fa1f}]/u.test(c);

export const readVocabulary = (text) => new Map(text.split("\n").map((piece, i) => [piece.replace(/\r$/, ""), i]));

export function wordsOf(text) {
  let spaced = "";
  for (const c of text) {
    if (/\s/u.test(c)) spaced += " ";
    else if (c === "\ufffd" || /\p{C}/u.test(c)) continue;
    else spaced += isPunctuation(c) || isIdeograph(c) ? ` ${c} ` : c;
  }
  return spaced.split(" ").filter(Boolean);
}

/** The numbers of a text, with the ones that open and close it. */
export function encode(text, vocabulary) {
  const ids = [];
  for (const word of wordsOf(text)) {
    const letters = [...word];
    const pieces = [];
    let start = 0;
    while (start < letters.length && letters.length <= 100) {
      let end = letters.length;
      let id;
      for (; end > start; end--) {
        id = vocabulary.get((start ? "##" : "") + letters.slice(start, end).join(""));
        if (id !== undefined) break;
      }
      if (id === undefined) break;
      pieces.push(id);
      start = end;
    }
    if (start < letters.length) ids.push(vocabulary.get(UNKNOWN));
    else ids.push(...pieces);
  }
  return [vocabulary.get("[CLS]"), ...ids.slice(0, MOST - 2), vocabulary.get("[SEP]")];
}
