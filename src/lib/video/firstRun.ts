// The first time it opens, Nyxs Video starts from a copy of what Nyxs Code had in localStorage
// (Rust copies it before the window exists). Nearly all of it is wanted (the folder, the models, the
// theme) or lies still. What would act by itself in this app is dropped, once.

const DONE_KEY = "nyxs.video.ownStorage.v1";

/** Kept plain or per account (`<key>::<uid>`). */
const ACTS_BY_ITSELF = [
  // Reports Nyxs Code hasn't sent yet: both apps would send them.
  "nyxs.errorReports.pending",
  // Turns it left halfway or waiting for the usage limit, which are taken up again at start.
  "nyxs.apiTurns",
  "nyxs.apiTurnResumes",
  "nyxs.limitResume.v1",
  "nyxs.projectLimitContinue.v1",
  // Pull requests it looks after.
  "nyxs.prAutoFix.v1",
  "nyxs.prAutoFixAsked.v1",
  "nyxs.prAutoFixReviewSeen.v1",
  // Its scheduled tasks, and what was being written in its chats.
  "nyxs.routineRuns.v1",
  "nyxs.inputDrafts",
];

/** Leaves Nyxs Video's storage without what only Nyxs Code should act on. Before anything reads it. */
export function dropNyxsCodeState(): void {
  try {
    if (localStorage.getItem(DONE_KEY)) return;
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? "");
    for (const key of keys) {
      if (ACTS_BY_ITSELF.some((k) => key === k || key.startsWith(`${k}::`))) localStorage.removeItem(key);
    }
    localStorage.setItem(DONE_KEY, "1");
  } catch {
    // Storage blocked: there is nothing copied either.
  }
}
