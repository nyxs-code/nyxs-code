import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import "@fontsource-variable/inter/index.css";
import "@/index.css";
import { emit } from "@tauri-apps/api/event";
import { soundKey, type Asset, type AudioClip, type Clip, type Timeline } from "@/lib/video/timelineSchema";
import { captionsFromCues, secondFromCues } from "@/lib/video/captionLanguages";
import { CAPTION_STYLES, captionStyleById, withCaptionStyle } from "@/lib/video/captionStyles";
import type { LangCode } from "@/locales/types";
import type { RecordingInfo } from "@/lib/video/videoApi";

/**
 * The video editor on its own, with a sample project and no backend, to look at its design (dev
 * only: `npm run dev`, then /dev/video-editor.html). Query: `theme` (`dark`, `light` or
 * `cherry`), `lang`, `doc` (`trip`, `sounds`, `subtitles`, `talk` or `empty`), `select` (a clip's id), `tab`
 * (a tool of the library) and `frame`.
 * `said=1`: the sample's files are transcribed, `looked` (`0`: nothing yet) looked at, to see the Media tab's search.
 * `slowsound` leaves the sound work halfway, `download` is a
 * computer without the models and `beats` (`none`: no clear ones) a song already listened to, to see them. `left` has a
 * recording that wasn't finished, and `space` (`low`, `full`) says how the disk is while recording. `player` and `json` are
 * the address of a real player and of its project's timeline.json, and `cutouts` that of what it has ready without
 * its background (`{ sources, trial }`), and `pictures` where the footage's are (`<asset>/<ms>.jpg`); `slowcut` leaves that work halfway and `busy` is a computer other programs use. The pictures come from Unsplash.
 */

const q = new URLSearchParams(location.search);
const photo = (id: string, w = 1280) => `https://images.unsplash.com/photo-${id}?w=${w}&h=${Math.round((w * 9) / 16)}&fit=crop&q=75`;

const FOOTAGE: [string, string, string, number][] = [
  ["valle", "Amanecer en el valle", "1469474968028-56623f02e42e", 14],
  ["barca", "Paseo en barca", "1476514525535-07fb3b4ae5f1", 22],
  ["lago", "Lago di Braies", "1501785888041-af3ef285b470", 31],
  ["ruta", "Carretera", "1500530855697-b586d89ba3ee", 18],
  ["nubes", "Mar de nubes", "1506905925346-21bda4d32df4", 26],
  ["globos", "Globos", "1530789253388-582c481c54b0", 19],
  ["calle", "Casco antiguo", "1527631746610-bca00a040d60", 12],
  ["playa", "Playa al atardecer", "1507525428034-b723cf961d3e", 24],
];
const FPS = 30;
type CatalogFile = { categories: { id: string; names: Record<string, string> }[]; items: { id: string; names: Record<string, string>; categories: string[]; rank: Record<string, number> }[] };
let catalogFile: Promise<CatalogFile> | null = null;
const transitionCatalog = () =>
  (catalogFile ??= q.get("transitions") ? fetch(q.get("transitions")!).then((r) => r.json() as Promise<CatalogFile>) : Promise.resolve({ categories: [], items: [] }));
const installedTransitions = new Set<string>();
const sec = (s: number) => Math.round(s * FPS);

const assets: Asset[] = [
  ...FOOTAGE.map(([id, name, p, s]) => ({ id, kind: "video", src: photo(p), name, durationInFrames: sec(s), fps: FPS, width: 1920, height: 1080 }) as Asset),
  { id: "voz", kind: "audio", src: "media/voz.wav", name: "Voz en off", durationInFrames: sec(64), fps: FPS } as Asset,
  { id: "musica", kind: "audio", src: "media/horizonte.mp3", name: "Horizonte", durationInFrames: sec(80), fps: FPS } as Asset,
];
const video = (id: string, from: number, to: number, extra: object = {}) =>
  ({ id: `v-${id}`, type: "video", assetId: id, from: sec(from), durationInFrames: sec(to - from), trimStart: 0, ...extra }) as Clip;
const title = (id: string, from: number, to: number, text: string, extra: object = {}) =>
  ({
    id,
    type: "text",
    from: sec(from),
    durationInFrames: sec(to - from),
    text,
    style: { fontFamily: "Inter", fontSize: 120, fontWeight: 800, color: "#ffffff", align: "left" },
    ...extra,
  }) as Clip;
const audio = (id: string, assetId: string, from: number, to: number) => ({ id, type: "audio", assetId, from: sec(from), durationInFrames: sec(to - from), trimStart: sec(from), name: assetId === "voz" ? "Voz" : undefined }) as Clip;
const fade = { transitionIn: { kind: "fade", durationInFrames: 15 } };

const trip = {
  assets,
  tracks: [
    { id: "music", name: "Música", kind: "audio", clips: [audio("music-1", "musica", 0, 64)] },
    { id: "voice", name: "Voz", kind: "audio", clips: [audio("a1", "voz", 2, 16), audio("a2", "voz", 19, 36), audio("a3", "voz", 40, 62)] },
    {
      id: "video",
      name: "Vídeo",
      kind: "video",
      clips: [
        video("valle", 0, 9),
        video("barca", 9, 18, fade),
        video("lago", 18, 30, {
          transform: { x: 960, y: 516, scale: 1.12, rotation: 0 },
          effects: [{ kind: "sepia", amount: 0.2 }, { kind: "saturate", amount: 1.1 }, { kind: "brightness", amount: 1.03 }],
        }),
        video("ruta", 30, 38),
        video("nubes", 38, 50, fade),
        video("globos", 50, 64, fade),
      ],
    },
    {
      id: "text",
      name: "Títulos",
      kind: "text",
      clips: [title("t1", 1, 8, "Viaje por los Alpes"), title("t2", 18.5, 26, "Día 2\nLago di Braies", { transform: { x: 560, y: 220, scale: 1, rotation: 0 } }), title("t3", 39, 46, "Día 3 · Mar de nubes")],
    },
  ],
  seconds: 64,
};
/** Many short effects, as an animated video has. */
const sounds = {
  assets: [...assets.slice(0, 1), ...Array.from({ length: 30 }, (_, i) => ({ id: `s${i}`, kind: "audio", src: `media/${i}.wav`, name: `SFX ${["pop", "plop", "whoosh", "boing"][i % 4]}`, durationInFrames: 8 + (i % 5) * 6, fps: FPS }) as Asset)],
  tracks: [
    { id: "scene", name: "Escena", kind: "video", clips: [{ id: "sc", type: "scene", file: "GummyBears.tsx", exportName: "GummyBears", from: 0, durationInFrames: 630, name: "Ositos" } as unknown as Clip] },
    ...[0, 1, 2].map((t) => ({ id: `sfx${t}`, name: `SFX ${t + 1}`, kind: "audio", clips: Array.from({ length: 10 }, (_, i) => ({ id: `sfx-${t}-${i}`, type: "audio", assetId: `s${t * 10 + i}`, from: 15 + i * 60 + t * 18, durationInFrames: 8 + ((t * 10 + i) % 5) * 6, trimStart: 0 }) as Clip) })),
  ],
  seconds: 21,
};
/** The trip with its captions in two languages (one with `&second=0`). */
const SAID: [number, number, string, string][] = [
  [1, 4.2, "Salimos de casa cuando todavía era de noche.", "We left home while it was still dark."],
  [4.6, 8.4, "El valle se iba iluminando poco a poco.", "The valley was lighting up little by little."],
  [9, 13.5, "Cruzamos el lago en una barca de madera.", "We crossed the lake in a wooden boat."],
  [18.6, 23.4, "El agua está tan quieta que el bosque se ve dos veces.", "The water is so still that you see the forest twice."],
  [24, 28.5, "Nos quedamos un buen rato sin decir nada.", "We stayed a good while without saying a word."],
];
const spoken = (language: 2 | 3) => SAID.map((s) => ({ startMs: s[0] * 1000, endMs: s[1] * 1000, text: s[language] }));
const captions = {
  ...withCaptionStyle(
    { id: "subs", type: "captions", name: "Subtítulos", from: 0, durationInFrames: sec(30), captions: captionsFromCues(spoken(2)), mode: "line", style: { fontFamily: "Inter", fontSize: 60, fontWeight: 700, color: "#fff", align: "center" }, language: "es" },
    captionStyleById(q.get("style") ?? "classic") ?? CAPTION_STYLES[0],
    { width: 1920, height: 1080 },
  ),
  ...(q.get("second") === "0" ? {} : { second: secondFromCues(spoken(3), "en") }),
} as Clip;
const subtitles = { ...trip, tracks: [...trip.tracks.filter((t) => t.id !== "text"), { id: "captions", name: "Subtítulos", kind: "text", clips: [captions] }] };
/** A long talk, with its moments already proposed (`&shorts=1` opens them; `&shorts=new`, from the start). */
const TALK = ["Bueno, eso ya lo hablamos antes.", "Lo primero que hace todo el mundo es comprarse un micro caro.", "Y es justo al revés.", "Lo que más se oye es la habitación.", "Yo me gasté el dinero en el micro y sonaba igual de mal, hasta que puse una alfombra y dos cortinas.", "Arregla la habitación y después piensa en el micro.", "¿Y tú qué tienes puesto ahora?", "Pues mira, una manta colgada en la puerta.", "Vale más que un panel caro, y la tienes en casa."];
const MOMENTS: [string, string, number, number][] = [
  ["El error de comprar primero el micro", "Empieza con una equivocación que casi todos cometen y la resuelve.", 1, 5],
  ["Una manta vale más que un panel caro", "Un consejo barato que se puede probar hoy mismo.", 6, 8],
  ["Grabé tres meses sin darme cuenta", "Una anécdota con final inesperado.", 10, 15],
  ["Cuánto cuesta empezar de verdad", "Da una cifra concreta y la desglosa.", 18, 23],
  ["Por qué tu voz suena lejos", "Responde una duda muy común con una prueba sencilla.", 27, 33],
];
const talkWords: [string, number, number][] = [];
const talkStarts: [number, number][] = [];
for (let s = 0, ms = 840_000; s < 40; s++, ms += 700) {
  const from = ms;
  for (const w of TALK[s % TALK.length].split(" ")) talkWords.push([w, ms, (ms += 330)]);
  talkStarts.push([from - 150, ms + 300]);
}
const talk = {
  assets: [{ id: "charla", kind: "video", src: photo("1589903308904-1010c2294adc"), name: "Charla sobre montar un estudio.mp4", durationInFrames: sec(4360), fps: FPS, width: 1920, height: 1080 } as Asset],
  tracks: [{ id: "video", name: "Vídeo", kind: "video", clips: [{ ...video("charla", 0, 4360), name: "Charla" } as Clip] }],
  seconds: 4360,
};
/** What is said in the trip's files. */
const TRIP_SAID: Record<string, string> = {
  valle: "Salimos de casa cuando todavía era de noche y el valle se iba iluminando poco a poco.",
  barca: "Cruzamos el lago en una barca de madera. Nadie decía nada.",
  voz: "Aquel verano compramos una casa vieja junto al agua, y entonces compramos la barca sin saber remar, que esa es otra historia. La barca la pintamos nosotros.",
  lago: "Aquí no se puede entrar con motor, solo con barca o nadando.",
};
function saidIn(id: string): string | null {
  const text = TRIP_SAID[id];
  return text ? JSON.stringify({ version: 1, durationMs: 60_000, doneMs: 60_000, words: text.split(" ").map((w, i) => [w, 1000 + i * 400, 1350 + i * 400]) }) : null;
}
const DOCS = { trip, sounds, subtitles, talk, empty: { assets: [], tracks: [], seconds: 10 } };
const sample = DOCS[(q.get("doc") as keyof typeof DOCS) ?? "trip"] ?? trip;

const timeline = {
  version: 1,
  assets: sample.assets,
  compositions: [
    { id: "Main", name: q.has("comps") ? "Charla sobre montar un estudio" : "Main", width: 1920, height: 1080, fps: FPS, durationInFrames: sec(sample.seconds), background: "#000000", tracks: sample.tracks, markers: [] },
    // `&comps=3`: as many shorts beside it.
    ...Array.from({ length: Number(q.get("comps") ?? 0) }, (_, i) => ({ id: `Short-${i}`, name: MOMENTS[i % MOMENTS.length][0], width: 1080, height: 1920, fps: FPS, durationInFrames: sec(35 + i * 4), background: "#000000", tracks: [], markers: [] })),
  ],
} as unknown as Timeline;

const CHERRY: Record<string, string> = {
  "--bg-0": "#120d13", "--bg-000": "#120d13", "--bg-100": "#22191e", "--bg-200": "#392830", "--bg-300": "#4a3a42",
  "--text-100": "#fff0f3", "--text-200": "#e0c5cf", "--text-300": "#c3a4b0", "--text-400": "#a58a95", "--text-500": "#7d6670", "--accent": "#ef9cb2", "--accent-hover": "#f4b3c4",
};
const theme = q.get("theme") ?? "dark";
document.documentElement.classList.toggle("dark", theme !== "light");
if (theme === "cherry") for (const [k, v] of Object.entries(CHERRY)) document.documentElement.style.setProperty(k, v);

const NO_CHANGE = { added: 0, removed: 0, changed: 0, texts: 0, scenes: 0, format: false, first: false };
const ago = (days: number, hour: number, minute: number) => new Date(new Date().setHours(hour, minute, 0, 0) - days * 86_400_000).getTime();
const VERSIONS = [
  { id: "v6", at: ago(0, 0, 4), reason: "agent", changes: { ...NO_CHANGE, added: 3, texts: 1 }, missing: [], scenes: true },
  { id: "v5", at: ago(0, 0, 2), reason: "named", name: "Primer montaje", changes: NO_CHANGE, missing: [], scenes: true },
  { id: "v4", at: ago(0, 0, 1), reason: "auto", changes: { ...NO_CHANGE, added: 2, scenes: 1 }, missing: [], scenes: true },
  { id: "v3", at: ago(1, 19, 5), reason: "close", changes: { ...NO_CHANGE, changed: 4 }, missing: ["playa.mp4"], scenes: false },
  { id: "v2", at: ago(1, 18, 20), reason: "auto", changes: { ...NO_CHANGE, removed: 1, changed: 4, format: true }, missing: [], scenes: false },
  { id: "v1", at: ago(12, 11, 48), reason: "auto", changes: { ...NO_CHANGE, first: true }, missing: [], scenes: false },
];

mockWindows("main");
/** What was recorded, for a script to look at: the pieces as they would be on the disk. */
const recorded = { info: null as RecordingInfo | null, pieces: [] as Uint8Array[] };
Object.assign(window, { recorded });

let json = q.has("json") ? await (await fetch(q.get("json")!)).text() : JSON.stringify(timeline);
const cutouts = q.has("cutouts") ? await (await fetch(q.get("cutouts")!)).json() : { sources: {}, trial: { output: photo("1589903308904-1010c2294adc"), people: 0.3, msPerLook: 103, msPerFrame: 16, looks: 0.65, others: q.has("busy") ? 0.7 : 0 } };
mockIPC(
  (cmd, raw) => {
    const args = (raw ?? {}) as Record<string, unknown>;
    switch (cmd) {
      case "plugin:path|resolve_directory": return "C:/Users/dev";
      case "video_read_timeline": return json;
      case "video_write_timeline": json = String(args.json); return null;
      case "video_player_start": return { url: q.get("player") ?? "/dev/video-player-stub.html", port: 0 };
      case "video_record_start": recorded.info = args.info as RecordingInfo; recorded.pieces = []; return "rec-1";
      case "video_record_write": recorded.pieces.push(new Uint8Array(raw as unknown as Uint8Array)); return q.get("space") ?? "fine";
      case "video_record_note": Object.assign(recorded.info!, { frame: args.frame, skip: args.skip }); return null;
      case "video_recordings_left": return q.has("left") ? [{ id: "rec-0", kind: "voice", started: ago(0, 18, 42), secs: 72 }] : [];
      case "video_record_finish": {
        const info = recorded.info ?? { kind: "voice", format: "pcm", rate: 48000, started: 0, compositionId: "Main", frame: sec(21.4), skip: 0 };
        const secs = info.kind === "voice" && recorded.pieces.length ? (recorded.pieces.reduce((n, p) => n + p.length, 0) / 2 - info.skip) / info.rate : 8;
        return { info, asset: { id: `rec-${Date.now()}`, kind: info.kind === "voice" ? "audio" : "video", src: info.kind === "voice" ? "media/voice.m4a" : photo("1589903308904-1010c2294adc"), name: info.kind, durationInFrames: Math.round(secs * 30), fps: 30, width: 1920, height: 1080 } };
      }
      case "video_thumbnails": {
        const f = FOOTAGE.find(([id]) => id === args.assetId);
        return f ? Array.from({ length: Number(args.count) }, () => photo(f[2], 320)) : cutouts.frame ? Array.from({ length: Number(args.count) }, () => cutouts.frame) : [];
      }
      case "video_pictures": {
        const f = FOOTAGE.find(([id]) => id === args.assetId);
        return (args.times as number[]).map((ms) => ({ path: q.has("pictures") ? `${q.get("pictures")}/${args.assetId}/${ms}.jpg` : f ? photo(f[2], 320) : cutouts.frame ?? null, rough: false }));
      }
      case "video_waveform":
        return Array.from({ length: Number(args.buckets) }, (_, i) => Math.min(1, Math.abs(Math.sin(i * 0.037) * Math.sin(i * 0.0083 + String(args.assetId).length)) * 0.8 + Math.abs(Math.sin(i * 1.9)) * 0.2));
      case "video_detect_silences": return [[120, 160], [300, 345]];
      case "video_shots": return { cuts: [3.1, 5.4, 8.2, 12.9, 17], fades: [7] };
      case "video_looked": return { downloadMb: q.get("looked") === "0" ? 228 : 0, ready: q.get("looked") === "0" ? [] : sample.assets.map((a) => a.id) };
      case "video_look":
        void emit("video-tool-progress", { jobId: args.jobId, stage: "look", progress: 0.46 });
        return new Promise(() => {});
      case "video_find_pictures": return [["barca", 4], ["lago", 11], ["lago", 23], ["playa", 6]].map(([id, secs], i) => ({ id, secs, score: 0.3 - i * 0.005 }));
      case "video_asset_frame": {
        const f = FOOTAGE.find(([id]) => id === args.assetId);
        return f ? photo(f[2], 320) : Promise.reject("none");
      }
      case "video_read_transcript":
        if (q.has("said") && args.kind === "words") return saidIn(String(args.assetId));
        if (q.get("doc") !== "talk" || q.get("shorts") === "new") return null;
        if (args.kind === "moments") return JSON.stringify({ length: "30-60", about: "", moments: MOMENTS.map(([name, why, a, b], i) => ({ id: `m${i}`, title: name, why, startMs: talkStarts[a][0], endMs: talkStarts[b][1] })) });
        return JSON.stringify({ version: 1, durationMs: 4_360_000, doneMs: 4_360_000, words: talkWords });
      // `&silent`: the lake's video and the narration are in a sound format that can't be read.
      case "video_unreadable_sounds": return q.has("silent") ? { lago: "E-AC-3", voz: "ALAC" } : {};
      // `transitions`: the address of a catalog.json, paged here as api.nyxs.dev pages it.
      case "video_transition_categories": return transitionCatalog().then((c) => {
        return { categories: c.categories.map((k) => ({ id: k.id, name: k.names.es ?? k.id, count: c.items.filter((i) => i.categories.includes(k.id)).length })), total: c.items.length };
      });
      case "video_transition_page": return transitionCatalog().then(async (c) => {
        // Without accents, as the server compares.
        const fold = (v: string) => v.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
        const words = fold(String(args.q ?? ""));
        const cat = args.category as string | null;
        const found = c.items.filter((i) => (!cat || i.categories.includes(cat)) && (!words || fold(i.names.es ?? "").includes(words)));
        if (cat) found.sort((a, b) => (a.rank[cat] ?? 1e9) - (b.rank[cat] ?? 1e9));
        const offset = Number(args.offset), end = Math.min(found.length, offset + Number(args.limit));
        await new Promise((r) => setTimeout(r, 250));
        return { items: found.slice(offset, end).map((i) => ({ ...i, name: i.names.es ?? i.id })), total: found.length, nextOffset: end < found.length ? end : null };
      });
      case "video_transitions_installed": return [...installedTransitions];
      case "video_transition_install":
        return new Promise((r) => setTimeout(r, 900)).then(() => void installedTransitions.add(String(args.id)));
      case "video_versions": return { versions: VERSIONS, bytes: 2_400_000 };
      case "video_version_document": {
        const old = JSON.parse(json) as Timeline;
        // What it was: without its last clips.
        for (const c of old.compositions) for (const t of c.tracks) if (t.clips.length > 2) t.clips = t.clips.slice(0, -1);
        return JSON.stringify(old);
      }
      case "video_version_restore": return { document: json, before: "v9", after: String(args.id), files: false };
      case "video_version_files": return { skipped: ["scenes/Mapa.tsx"] };
      case "agent_prepare_video": return { localPath: "/none.mp4" };
      case "video_measure_sound":
        if (!q.has("slowsound")) return { lufs: -22, peakDb: -9, gainDb: 6 };
        void emit("video-tool-progress", { jobId: args.jobId, stage: args.clean ? "clean" : "measure", progress: 0.42 });
        return new Promise(() => {});
      case "video_beats": {
        if (args.onlyKept && !q.has("beats")) return null;
        if (q.has("download") && args.by === "network" && !args.download) throw "The beat finder isn't on this computer (26 MB to download).";
        if (q.has("slowsound")) {
          void emit("video-tool-progress", { jobId: args.jobId, stage: "beats", progress: 0.42 });
          return new Promise(() => {});
        }
        const beats = Array.from({ length: 150 }, (_, i) => 0.3 + i * 0.5);
        return { bpm: 120, meter: 4, beats, places: beats.map((_, i) => i % 4), clear: q.get("beats") !== "none", by: args.by === "ear" ? "ear" : "network" };
      }
      case "video_cutouts": return { sources: q.has("slowcut") ? {} : cutouts.sources, downloadMb: q.has("download") ? 36 : 0 };
      case "video_cutout_try": return cutouts.trial;
      case "video_cutout_prepare":
        if (q.has("download") && !args.download) throw "What finds the people isn't on this computer (36 MB to download).";
        if (!q.has("slowcut")) return cutouts.sources[String(args.assetId)] ?? new Promise(() => {});
        for (const [ms, progress] of [[0, 0.02], [2600, 0.42]]) setTimeout(() => void emit("video-tool-progress", { jobId: args.jobId, stage: "cutout", progress }), ms);
        return new Promise(() => {});
      case "video_voice_cleaner_mb": return q.has("download") ? 24 : 0;
      case "video_prepare_sounds": {
        if (q.has("download") && !args.download) throw "The voice cleaner isn't on this computer (24 MB to download).";
        const clips = (args.timeline as Timeline).compositions.flatMap((c) => c.tracks.flatMap((t) => t.clips)) as AudioClip[];
        if (q.has("slowsound")) {
          void emit("video-tool-progress", { jobId: args.jobId, stage: "clean", progress: 0.42 });
          return new Promise(() => {});
        }
        const made: Record<string, Record<string, object>> = {};
        for (const c of clips) {
          const key = soundKey(c);
          if (key) (made[c.assetId] ??= {})[key] = { path: `/${c.assetId}-${key}.m4a`, spans: [[0, 3600]] };
        }
        return made;
      }
      default: return null;
    }
  },
  { shouldMockEvents: true },
);
(window as unknown as { __TAURI_INTERNALS__: Record<string, unknown> }).__TAURI_INTERNALS__.convertFileSrc = (path: string) => path;

// After the mocks: these modules talk to the backend as they load.
const [{ createRoot }, { setLanguage }, { VideoEditor }, { TooltipLayer }, { timelineActions }] = await Promise.all([
  import("react-dom/client"),
  import("@/lib/i18n"),
  import("@/components/video/VideoEditor"),
  import("@/components/TooltipLayer"),
  import("@/lib/video/timelineStore"),
]);
const { setVideoModelSource } = await import("@/lib/video/videoChats");
setVideoModelSource(() => ({ modelId: "m", settings: { anthropic: { models: [{ id: "m", name: "Claude Opus 5.5", apiModel: "m", provider: "anthropic" }] } } as never }));
await setLanguage((q.get("lang") as LangCode) ?? "es-ES");
const noop = () => {};
createRoot(document.getElementById("root")!).render(
  <>
    <VideoEditor
      workspace="dev"
      project={{ slug: "viaje", kind: "nyxs", path: "dev/videos/viaje", name: "Viaje por los Alpes", compositions: [{ id: "Main", name: "Main", width: 1920, height: 1080, fps: FPS, durationInFrames: sec(sample.seconds), source: "timeline" }], updatedAt: 0, installed: true }}
      start={{ frame: Number(q.get("frame") ?? sec(21.4)) }}
      onBack={noop}
      projectActions={{ renaming: null, busy: null, error: null, serverEpoch: 0, startRename: noop, cancelRename: noop, rename: noop, duplicate: noop, reveal: noop, convert: noop, askDelete: noop, cancelDelete: noop, deleteConfirmed: noop, clearError: noop, confirmDelete: null } as never}
      visible
    />
    <TooltipLayer />
  </>,
);
if (q.has("shorts")) void import("@/components/video/shorts/shortsActions").then((m) => setTimeout(() => void m.openShorts("charla"), 800));
const tab = q.get("tab");
if (tab) void import("@/components/video/library/libraryTab").then((m) => m.setLibraryTab(tab as never));
const select = q.get("select");
if (select) setTimeout(() => timelineActions.select([select]), 600);
