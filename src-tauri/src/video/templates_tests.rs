use super::*;
use serde_json::json;

/// A workspace with a video: footage, music, a logo, and a scene that names a picture of its own.
/// The variables are process-wide, so every test uses the same folders and its own names.
struct Place {
    ws: PathBuf,
}

impl Place {
    fn new(name: &str) -> Self {
        let tmp = std::env::temp_dir();
        std::env::set_var("NYXS_PROJECTS_ROOT", tmp.join("nyxs-test-projects"));
        std::env::set_var("NYXS_VIDEO_TEMPLATES", root_for_tests());
        let ws = tmp.join(format!("nyxs-templates-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&ws);
        let dir = ws.join("videos").join("trip");
        for (file, text) in [
            ("media/lake.mp4", "lake"),
            ("media/song.mp3", "a song"),
            ("media/logo.png", "logo"),
            ("media/map.png", "map"),
            (
                "scenes/Intro.tsx",
                "import { tone } from \"./lib/tone\";\nexport const Intro = () => <Img src={staticFile(\"media/map.png\")} />;",
            ),
            ("scenes/lib/tone.ts", "export const tone = 1;"),
            ("scenes/Unused.tsx", "export const Unused = 1;"),
            ("notes.txt", "private"),
        ] {
            put(&dir.join(file), text.as_bytes()).unwrap();
        }
        project::write_json(&dir.join(project::TIMELINE), &document()).unwrap();
        Self { ws }
    }

    fn ws(&self) -> String {
        self.ws.to_string_lossy().into_owned()
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.ws);
    }
}

fn root_for_tests() -> PathBuf {
    std::env::temp_dir().join(format!("nyxs-templates-root-{}", std::process::id()))
}

fn document() -> Value {
    json!({ "version": 1, "assets": [], "compositions": [{
        "id": "Main", "name": "Main", "width": 1920, "height": 1080, "fps": 30, "durationInFrames": 60,
        "background": "#000", "tracks": [], "markers": []
    }]})
}

fn fixed(src: &str) -> Fixed {
    Fixed {
        src: src.into(),
        name: src.into(),
    }
}

fn request(name: &str) -> SaveTemplate {
    SaveTemplate {
        name: name.into(),
        replaces: None,
        timeline: document(),
        slots: vec![json!({ "id": "lake", "kind": "video" })],
        texts: vec![json!({ "key": "title" })],
        fixed: vec![fixed("media/song.mp3"), fixed("media/logo.png")],
        scenes: vec!["Intro".into(), "TitleCard.tsx".into()],
        examples: Vec::new(),
    }
}

fn files(dir: &Path) -> Vec<String> {
    let mut out: Vec<String> = walkdir::WalkDir::new(dir)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_file())
        .map(|e| {
            e.path()
                .strip_prefix(dir)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/")
        })
        .collect();
    out.sort();
    out
}

#[test]
fn keeps_what_stays_and_only_that() {
    let p = Place::new("keeps");
    let t = save(None, &p.ws(), "trip", &request("Keeps")).unwrap();
    let dir = root_for_tests().join(&t.id);
    // The footage is what changes, and neither the scenes it doesn't play nor the user's notes go.
    assert_eq!(
        files(&dir.join(CONTENT)),
        [
            "media/logo.png",
            "media/map.png",
            "media/song.mp3",
            "scenes/Intro.tsx",
            "scenes/lib/tone.ts"
        ]
    );
    assert_eq!((t.width, t.height, t.seconds), (1920, 1080, 2.0));
    assert!(t.bytes > 0 && t.missing.is_empty() && !t.broken);
    let n = needs(&p.ws(), "trip", &["Intro.tsx".into()]).unwrap();
    assert_eq!(n.scene_media, ["media/map.png"]);
    assert_eq!(n.sizes["media/song.mp3"], 6);
    assert!(n.scene_bytes > 0);

    let made = create(None, &p.ws(), &t.id, "Asturias", &document()).unwrap();
    assert_eq!(made.project.slug, "asturias");
    assert_eq!(made.project.name, "Asturias");
    assert!(made.missing.is_empty());
    let new = p.ws.join("videos/asturias");
    assert_eq!(fs::read(new.join("media/song.mp3")).unwrap(), b"a song");
    assert!(new.join("scenes/lib/tone.ts").is_file());
    // Another with the same name gets its own folder.
    let again = create(None, &p.ws(), &t.id, "Asturias", &document()).unwrap();
    assert_eq!(again.project.slug, "asturias-2");
}

#[test]
fn makes_the_video_without_a_file_that_was_lost() {
    let p = Place::new("lost");
    let t = save(None, &p.ws(), "trip", &request("Lost")).unwrap();
    fs::remove_file(
        root_for_tests()
            .join(&t.id)
            .join(CONTENT)
            .join("media/song.mp3"),
    )
    .unwrap();
    let made = create(None, &p.ws(), &t.id, "Lost", &document()).unwrap();
    assert_eq!(made.missing, [fixed("media/song.mp3")]);
    assert!(p.ws.join("videos/lost/media/logo.png").is_file());
    let listed = list().unwrap().into_iter().find(|x| x.id == t.id).unwrap();
    assert_eq!(listed.missing.len(), 1);
}

#[test]
fn replaces_one_whole_and_never_leaves_half() {
    let p = Place::new("replaces");
    let first = save(None, &p.ws(), "trip", &request("Weekly")).unwrap();
    let mut req = request("Weekly 2");
    req.replaces = Some(first.id.clone());
    req.fixed.pop();
    let second = save(None, &p.ws(), "trip", &req).unwrap();
    assert_eq!(
        (second.id.as_str(), second.name.as_str()),
        (first.id.as_str(), "Weekly 2")
    );
    assert!(!root_for_tests()
        .join(&second.id)
        .join("project/media/logo.png")
        .exists());

    let root = root_for_tests();
    // Closed while it was being written: it isn't a template.
    let half = root.join(format!("{SAVING}half"));
    put(&half.join(MANIFEST), b"{}").unwrap();
    // Closed between putting the old one aside and the new one taking its name: the old one comes back.
    let home = root.join(&second.id);
    fs::rename(&home, root.join(format!("{OLD}{}--t-1", second.id))).unwrap();
    let listed = list().unwrap();
    assert!(listed.iter().any(|t| t.id == second.id && !t.broken));
    assert!(listed.iter().all(|t| !t.id.starts_with('.')));
    let _ = fs::remove_dir_all(half);
}

#[test]
fn renames_and_shows_one_that_cannot_be_read() {
    let p = Place::new("renames");
    let t = save(None, &p.ws(), "trip", &request("Before")).unwrap();
    assert_eq!(rename(&t.id, " After ").unwrap().name, "After");
    assert!(rename(&t.id, " ").is_err());
    fs::write(root_for_tests().join(&t.id).join(MANIFEST), "{ half").unwrap();
    let broken = list().unwrap().into_iter().find(|x| x.id == t.id).unwrap();
    assert!(broken.broken && broken.bytes > 0);
    assert!(save(None, &p.ws(), "trip", &request("  ")).is_err());
}

#[test]
fn stays_inside_its_folders() {
    let p = Place::new("inside");
    let mut req = request("Inside");
    req.fixed = vec![
        fixed("../../secret.txt"),
        fixed("C:/Windows/win.ini"),
        fixed("/etc/passwd"),
    ];
    req.scenes = vec!["../notes.txt".into()];
    fs::write(p.ws.join("secret.txt"), "x").unwrap();
    let t = save(None, &p.ws(), "trip", &req).unwrap();
    assert!(files(&root_for_tests().join(&t.id).join(CONTENT)).is_empty());
    for id in ["..", "a/b", ".saving-x", ""] {
        assert!(timeline(id).is_err() && delete(id).is_err());
    }
}

#[test]
fn looks_at_each_chosen_file_on_its_own() {
    let p = Place::new("looks");
    let path = |n: &str| {
        p.ws.join("videos/trip")
            .join(n)
            .to_string_lossy()
            .into_owned()
    };
    let seen = look_at(
        None,
        &[path("media/lake.mp4"), path("notes.txt"), path("gone.mp4")],
    )
    .unwrap();
    assert_eq!(
        seen.iter().map(|f| f.error).collect::<Vec<_>>(),
        [None, Some("unsupported"), Some("missing")]
    );
    let asset = seen[0].asset.as_ref().unwrap();
    assert_eq!((asset.kind, asset.name.as_str()), ("video", "lake"));
}

/// With the installed runtime and a real video and image:
/// `NYXS_TEMPLATE_VIDEO=… NYXS_TEMPLATE_IMAGE=… cargo test --lib video::templates -- --ignored`.
#[test]
#[ignore]
fn takes_pictures_of_real_files() {
    let p = Place::new("real");
    let rt = runtime::any_ready_dir().expect("the runtime");
    let video = std::env::var("NYXS_TEMPLATE_VIDEO").unwrap();
    let image = std::env::var("NYXS_TEMPLATE_IMAGE").unwrap();
    let damaged = p.ws.join("damaged.mp4");
    let bytes = fs::read(&video).unwrap();
    fs::write(&damaged, &bytes[..bytes.len() / 2]).unwrap();
    let seen = look_at(
        Some(&rt),
        &[video, image, damaged.to_string_lossy().into_owned()],
    )
    .unwrap();
    for f in &seen[..2] {
        println!("{:?} {:?}", f.asset, f.picture);
        assert!(f.error.is_none() && f.picture.is_some());
    }
    assert!(seen[0].asset.as_ref().unwrap().duration_in_frames.is_some());
    assert_eq!(seen[2].error, Some("unreadable"));
}
