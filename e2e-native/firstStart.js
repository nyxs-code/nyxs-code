// What the app has in its localStorage the first time it opens, for a run nobody drives (try-cloud.ts):
// the language, this computer's name, the open folder. It is left in the test data folder's
// secrets.json. Without it (every other test) this does nothing. Only in the test build (build.mjs).
(() => {
  const DONE = "nyxs.e2e.started";
  const app = window.__TAURI_INTERNALS__;
  if (!app || localStorage.getItem(DONE)) return;
  app.invoke("nyxs_secret_get", { account: "e2e:first-start" }).then(
    (text) => {
      if (!text) return;
      for (const [key, value] of Object.entries(JSON.parse(text))) localStorage.setItem(key, value);
      localStorage.setItem(DONE, "1");
      location.reload();
    },
    () => undefined,
  );
})();
