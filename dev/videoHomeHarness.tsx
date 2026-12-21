import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import "@fontsource-variable/inter/index.css";
import "@/index.css";
import type { LangCode } from "@/locales/types";
import type { VideoProjectInfo } from "@/lib/video/videoApi";

/**
 * Nyxs Video's window without the app, to look at its start and pages (dev only: `npm run dev`,
 * then /dev/video-home.html). Query: `lang`, `videos` (how many; 0 for none), `folder=0` without
 * one, `version` (whose banners show) and `theme` (a custom theme's id, or `none`).
 * `templates=0`: none of the user's own. `channel`: `1` connected, `0` with nothing at all in it.
 * The pictures come from Unsplash.
 */

const q = new URLSearchParams(location.search);
const photo = (id: string) => `https://images.unsplash.com/photo-${id}?w=360&q=70`;
const DAY = 86_400_000;
const VIDEOS: [string, string, number, number, number, number][] = [
  ["Amanecer en el valle", "1469474968028-56623f02e42e", 1920, 1080, 208, 0.01],
  ["Paseo en barca", "1476514525535-07fb3b4ae5f1", 1920, 1080, 72, 0.13],
  ["Lago · short", "1501785888041-af3ef285b470", 1080, 1920, 58, 1],
  ["Carretera", "1500530855697-b586d89ba3ee", 1920, 1080, 125, 2],
  ["Mar de nubes, versión larga del documental", "1506905925346-21bda4d32df4", 3840, 2160, 46, 4],
  ["Globos", "1530789253388-582c481c54b0", 1080, 1080, 20, 6],
];
const projects: VideoProjectInfo[] = Array.from({ length: Number(q.get("videos") ?? 14) }, (_, i) => {
  const [name, picture, width, height, seconds, days] = VIDEOS[i % VIDEOS.length];
  const again = Math.floor(i / VIDEOS.length);
  return {
    slug: `v${i}`,
    kind: "nyxs",
    path: `C:/Videos/videos/v${i}`,
    name: again ? `${name} ${again + 1}` : name,
    compositions: [{ id: "Main", name: "Main", width, height, fps: 30, durationInFrames: seconds * 30, source: "timeline" }],
    updatedAt: Date.now() - (days + again * 40) * DAY,
    thumbnail: photo(picture),
    installed: true,
  };
});

const template = (id: string, name: string, picture: string, width: number, height: number, files: number, texts: number) => ({
  id, name, createdAt: Date.now(), fixed: [], missing: [], bytes: 18_000_000, cover: photo(picture), examples: {}, width, height, seconds: 30, broken: false,
  slots: Array.from({ length: files }, (_, i) => ({ id: `f${i}`, kind: "video", name: `Toma ${i + 1}`, seconds: 6, clips: 1 })),
  texts: Array.from({ length: texts }, (_, i) => ({ key: `x${i}`, text: `Texto ${i + 1}` })),
});
const templates = [template("a", "Videoclip con letra", "1469474968028-56623f02e42e", 1920, 1080, 2, 3), template("b", "Short con subtítulos", "1501785888041-af3ef285b470", 1080, 1920, 1, 2)];
const models = [["polyhaven.bananas", "Plátanos", "CC0-1.0", "bananas"], ["polyhaven.garden_gnome", "Gnomo de jardín", "CC0-1.0", "garden_gnome"], ["sketchfab.car", "Coche deportivo", "CC-BY-4.0", ""]].map(([id, name, license, picture]) => ({
  id, name, license, kind: "model", tags: [], status: "ready", credit: null, use: `<Model src={asset("${id}", "scene.gltf")} />`,
  thumbnail: picture ? `https://cdn.polyhaven.com/asset_img/thumbs/${picture}.png?width=256` : null,
}));
const pack = (id: string, title: string, over: object) => ({ id, revision: 1, project: null, videoPath: `${id}.mp4`, title, visibility: "private", publishAt: null, status: "draft", videoId: null, createdAt: 1, updatedAt: 1, uploadedAt: null, ...over });
const packages = [
  pack("p1", "Cinco miradores que casi nadie conoce", { visibility: "scheduled", publishAt: { date: "2027-01-05", time: "10:00", timeZone: "Europe/Madrid" } }),
  pack("p2", "Cómo se forma un mar de nubes", {}),
  pack("p3", "El puente que nadie cruza", { status: "failed" }),
  pack("p4", "Amanecer en el valle", { status: "uploaded", visibility: "public", videoId: "yt1", uploadedAt: Date.now() - 5 * DAY }),
];
const memory = {
  version: 1,
  videos: [{ id: "c1", packageId: "p4", videoId: "yt1", title: "Amanecer en el valle", script: [], fixed: [] }],
  ideas: [
    { id: "i1", title: "Por qué el lago cambia de color", subject: "", pitch: "Tres causas, una por estación, con tomas del mismo sitio.", state: "chosen", why: "", explore: false, at: 3 },
    { id: "i2", title: "La ruta más corta con mejores vistas", subject: "", pitch: "Veinte minutos andando.", state: "proposed", why: "", explore: true, at: 2 },
  ],
  decisions: [{ id: "d1", what: "Empezar con la imagen más fuerte, sin presentación", why: "Los tres últimos perdían gente en el saludo.", at: 2 }],
  notes: [{ id: "n1", about: "", what: "Nada de música con letra", why: "Tapa la voz.", videoId: null, at: 1 }],
};
const numbers = { channelId: "UC1", channelTitle: "Rutas del Norte", readAt: Date.now() - 12 * 60_000, videos: [{ card: "c1", publishedAt: "2026-12-15T10:00:00Z", privacy: "public", now: { views: 12840, likes: 913, comments: 47 }, windows: {}, curve: [] }] };

localStorage.setItem("nyxs:custom-theme", q.get("theme") ?? "cerezos-de-medianoche");
localStorage.removeItem("nyxs.video.news");
if (q.get("folder") === "0") localStorage.removeItem("optimicer.workspace.v1");
else localStorage.setItem("optimicer.workspace.v1", "C:/Users/me/Videos");

mockWindows("video");
mockIPC(
  (cmd) => {
    switch (cmd) {
      case "plugin:app|version": return q.get("version") ?? "0.9.20";
      case "plugin:path|resolve_directory": return "C:/Users/me";
      case "video_check_env": return { node: "24.0.0", npm: "11.0.0" };
      case "video_runtime_status": return { installed: true, installing: false, path: "", version: "" };
      case "video_list_projects": return projects;
      case "video_templates": return q.get("templates") === "0" ? [] : templates;
      case "video_asset_library": return { assets: models };
      case "video_sound_library": return { dir: "/sounds", takes: [["hit", 0.4], ["whoosh", 0.9], ["rain", 12], ["bell", 2.1]].map(([kind, secs]) => ({ id: kind, kind, secs, file: `${kind}.mp3` })), missing: ["cannon"] };
      case "youtube_connected": return q.get("channel") === "1";
      case "youtube_can_read": return true;
      case "youtube_channel": return { id: "UC1", title: "Rutas del Norte", thumbnail: photo("1501785888041-af3ef285b470") };
      case "youtube_read": return { status: 503, body: {} };
      case "video_publish_list": return q.get("channel") === "0" ? [] : packages;
      case "video_publish_frame": return photo("1476514525535-07fb3b4ae5f1");
      case "video_channel_read": return { memory: { revision: 1, data: q.get("channel") === "0" ? null : memory }, youtube: { revision: 1, data: numbers } };
      default: return null;
    }
  },
  { shouldMockEvents: true },
);
(window as unknown as { __TAURI_INTERNALS__: Record<string, unknown> }).__TAURI_INTERNALS__.convertFileSrc = (path: string) => path;

// After the mocks: these modules talk to the backend as they load.
const [{ createRoot }, { setLanguage }, { VideoApp }, { initTheme }] = await Promise.all([
  import("react-dom/client"),
  import("@/lib/i18n"),
  import("@/components/videoApp/VideoApp"),
  import("@/lib/theme"),
]);
initTheme();
await setLanguage((q.get("lang") as LangCode) ?? "es-ES");
createRoot(document.getElementById("root")!).render(<VideoApp />);
