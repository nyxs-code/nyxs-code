//! The chats Nyxs Video made while both windows kept their sessions in the same place. They are
//! its own now: it took a copy of them (its first start), and Nyxs Code leaves them out of its
//! lists and searches. Their files stay where they are.

use serde_json::Value;

/// 2026-12-20 00:00 UTC: no chat was made in Nyxs Video before that day.
const FIRST_DAY_MS: f64 = 1_797_724_800_000.0;

/// What a chat started in Nyxs Code has and one made in Nyxs Video never had. The first is the one
/// that tells: Nyxs Code saves every new chat with its mode. The rest cover those it makes without
/// one (a project's coordinator, a session started by another, one brought from the cloud).
const ONLY_IN_CODE: &[&str] = &[
    "permissionMode",
    "parentId",
    "projectId",
    "worktree",
    "cloudLink",
];

/// Whether the session with this meta was made in Nyxs Video. Its `videoProject` isn't enough:
/// a chat of Nyxs Code whose agent opened a video project got one too, and that chat is still the
/// user's in Nyxs Code. In doubt, it's Nyxs Code's.
fn made_in_video(meta: &str) -> bool {
    // Most sessions have nothing to do with a video: they aren't parsed.
    if !meta.contains("\"videoProject\"") {
        return false;
    }
    let Ok(meta) = serde_json::from_str::<Value>(meta) else {
        return false;
    };
    let has = |key: &str| meta.get(key).is_some_and(|v| !v.is_null());
    has("videoProject")
        && !ONLY_IN_CODE.iter().any(|key| has(key))
        && meta
            .get("createdAt")
            .and_then(Value::as_f64)
            .is_some_and(|at| at >= FIRST_DAY_MS)
}

/// Whether this app leaves the session out: only Nyxs Code does, with those of Nyxs Video. The one
/// rule for the session list, the search in sessions, the project's history and the list of chats.
/// `meta` needs at least the fields the list reads (`LISTED_FIELDS` in sessions.rs).
pub(crate) fn left_to_video(meta: &str) -> bool {
    !crate::app_kind::is_video() && made_in_video(meta)
}

/// The app's own list of chats (`chats/index.json`) without them: the sidebar adds from it what the
/// session list lacks. The list says too little of each chat, so its saved session decides; one that
/// can't be read stays.
pub(super) fn index_without_video(index: String) -> String {
    if crate::app_kind::is_video() {
        return index;
    }
    without(index, |workspace, id| {
        !crate::remote::is_remote(workspace)
            && super::session_meta_path(workspace, id)
                .ok()
                .and_then(|path| super::vfs::read(&path).ok())
                .is_some_and(|meta| made_in_video(&String::from_utf8_lossy(&meta)))
    })
}

fn without(index: String, in_video: impl Fn(&str, &str) -> bool) -> String {
    if !index.contains("\"videoProject\"") {
        return index;
    }
    let Ok(mut list) = serde_json::from_str::<Value>(&index) else {
        return index;
    };
    let Some(chats) = list.get_mut("chats").and_then(Value::as_array_mut) else {
        return index;
    };
    let mut gone = Vec::new();
    chats.retain(|chat| {
        let text = |key: &str| chat.get(key).and_then(Value::as_str).unwrap_or_default();
        let (workspace, id) = (text("workspace"), text("id"));
        let leaves = chat.get("videoProject").is_some_and(|v| !v.is_null())
            && !workspace.is_empty()
            && !id.is_empty()
            && in_video(workspace, id);
        if leaves {
            gone.push(id.to_string());
        }
        !leaves
    });
    if gone.is_empty() {
        return index;
    }
    // The one that was open: Nyxs Code opens on a new session instead.
    let open = list.get("activeId").and_then(Value::as_str);
    if open.is_some_and(|open| gone.iter().any(|id| id == open)) {
        list["activeId"] = Value::Null;
    }
    list.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A meta as Nyxs Video's chats were saved, with these fields changed.
    fn meta(changes: Value) -> String {
        let mut m = json!({
            "title": "Marker at second 5",
            "model": "claude-code:haiku",
            "effort": "medium",
            "videoProject": { "workspace": "C:\\videos", "slug": "clip" },
            "createdAt": 1_797_810_234_593_u64,
            "updatedAt": 1_797_810_259_125_u64,
        });
        for (key, value) in changes.as_object().unwrap() {
            m[key] = value.clone();
        }
        m.to_string()
    }

    #[test]
    fn a_chat_made_in_nyxs_video_is_told() {
        assert!(made_in_video(&meta(json!({}))));
        assert!(made_in_video(&meta(json!({ "permissionMode": null }))));
    }

    #[test]
    fn a_chat_of_nyxs_code_that_opened_a_video_is_still_its_own() {
        for (key, value) in [
            ("permissionMode", json!("ask")),
            ("parentId", json!("calm-river")),
            ("projectId", json!("p1")),
            ("worktree", json!({ "path": "C:\\wt" })),
            ("cloudLink", json!({ "id": "c1" })),
            // From before Nyxs Video had a chat.
            ("createdAt", json!(1_790_000_000_000_u64)),
            ("createdAt", Value::Null),
        ] {
            assert!(!made_in_video(&meta(json!({ key: value }))), "{key}");
        }
    }

    #[test]
    fn a_session_without_a_video_or_unreadable_stays() {
        assert!(!made_in_video(""));
        assert!(!made_in_video(&meta(json!({ "videoProject": null }))));
        assert!(!made_in_video(
            r#"{"title":"about \"videoProject\"","createdAt":1797810234593}"#
        ));
        assert!(!made_in_video(r#"{"videoProject": {"#));
    }

    #[test]
    fn the_apps_list_of_chats_loses_only_those_of_nyxs_video() {
        let video = json!({ "workspace": "C:/v", "slug": "clip" });
        let index = |active: &str| {
            json!({
                "version": 2,
                "activeId": active,
                "chats": [
                    { "id": "made", "workspace": "C:/v", "videoProject": video },
                    { "id": "opened", "workspace": "C:/v", "videoProject": video },
                    { "id": "nowhere", "videoProject": video },
                    { "id": "plain", "workspace": "C:/v" },
                ],
            })
            .to_string()
        };
        let read = |text: String| -> (Value, Vec<String>) {
            let v: Value = serde_json::from_str(&text).unwrap();
            let ids = v["chats"].as_array().unwrap().iter();
            let ids = ids.map(|c| c["id"].as_str().unwrap().to_string()).collect();
            (v["activeId"].clone(), ids)
        };
        let made = |_: &str, id: &str| id == "made" || id == "plain";
        let (open, ids) = read(without(index("made"), made));
        assert_eq!(open, Value::Null);
        assert_eq!(ids, ["opened", "nowhere", "plain"]);
        assert_eq!(read(without(index("plain"), made)).0, json!("plain"));
        // Nothing to take out: the list as it was, to the letter.
        assert_eq!(without(index("made"), |_, _| false), index("made"));
        assert_eq!(
            without("not json \"videoProject\"".into(), made),
            "not json \"videoProject\""
        );
    }
}
