// Editing the timeline: clips, tracks, markers, comments, keyframes, transitions and undo.

import * as edits from "@/lib/video/agentEdits";
import { VideoToolError } from "@/lib/video/agentEdits";
import { updateComment } from "@/lib/video/commands";
import * as ops from "@/lib/video/timelineOps";
import { EASINGS, MOTION_LOOP_KINDS, MOTION_MOVE_KINDS, TRANSITION_KINDS } from "@/lib/video/timelineSchema";
import { addCommentTo, findComment, openComments, removeCommentIn, reopenCommentIn, resolveCommentIn } from "@/lib/video/comments";
import { isReplyOf } from "@/lib/video/videoChats";
import { runEdit, targetFor, type VideoCallContext, type VideoTarget } from "@/lib/video/videoControl";
import { applyMotionPreset, MOTION_PRESETS } from "@/lib/video/motionPresets";
import { animateClips } from "@/lib/video/motionEdits";
import { TEXT_ANIMATION_LIST } from "@/lib/video/textMotions";
import { applyColorStyle, COLOR_STYLES } from "@/lib/video/colorPresets";
import { presetTransition, transitionPreset, TRANSITION_PRESET_IDS } from "@/lib/video/transitionPresets";
import { catalogCard, catalogPage, installCard } from "@/lib/video/transitionCatalog";
import { getLanguage } from "@/lib/i18n";
import { isTextTemplate, templateClipInput, TEXT_TEMPLATES } from "@/lib/video/textPresets";
import { getTimelineState, timelineActions } from "@/lib/video/timelineStore";
import { type VideoToolResult, type VideoToolDef, type Json, schema } from "./toolDef";
import { compOf, frameArg, edit } from "./shared";

/** Everything the latest reply of this chat that changed the video did: its key and the steps it takes. */
function wholeReply(which: "undo" | "redo", t: VideoTarget, ctx: VideoCallContext, withOthers: boolean): { reply: string; steps: number } | null {
  const own = [...t.replies()].find(([key, r]) => isReplyOf(key, ctx.chat) && r[which] > 0);
  if (!own) return null;
  const [reply, { undo, redo, others }] = own;
  if (which === "undo" && others && !withOthers) {
    throw new VideoToolError(
      `After those changes the video was edited ${others === 1 ? "once more" : `${others} more times`} by the user or another session, and going back to before them would lose that too. Nothing was changed. Tell the user and, if they agree, call undo with turn: true and with_later: true; or put back only what they mean with the other tools.`,
    );
  }
  return { reply, steps: which === "undo" ? undo : redo };
}

async function historyStep(which: "undo" | "redo", input: Json, ctx: VideoCallContext): Promise<VideoToolResult> {
  const steps = Math.max(1, Math.min(50, Math.round(Number(input.steps) || 1)));
  let done = 0;
  const text = await runEdit(ctx, async (tl, _c, t) => {
    if (input.turn === true) {
      const whole = wholeReply(which, t, ctx, input.with_later === true);
      if (!whole) return { timeline: tl, message: which === "undo" ? "Nothing you did in this chat is left to undo in this video." : "There is nothing of yours to redo in this video." };
      if (await t[which](whole.reply)) done = whole.steps;
    } else {
      while (done < steps && (await t[which]())) done++;
    }
    const comp = ops.getComposition(t.timeline(), t.compositionId());
    const left = t.filesLeft();
    const kept = !left
      ? ""
      : left.skipped.length
        ? ` These files changed after that version was restored, so they were left as they are: ${left.skipped.join(", ")}.`
        : " The version with the scenes' code is gone, so the scenes' files stay as they are.";
    const count = comp ? comp.tracks.reduce((n, tr) => n + tr.clips.length, 0) : 0;
    return { timeline: tl, message: done ? `${which === "undo" ? "Undid" : "Redid"} ${done} step${done === 1 ? "" : "s"}; the composition has ${count} clips now.${kept}` : `There is nothing to ${which}.` };
  });
  return { text };
}

export const CLIP_TOOLS: VideoToolDef[] = [
  {
    name: "add_clip",
    description:
      "Adds a clip. clip takes the fields of the video skill's schema; only type is required, and from defaults to the playhead, durationInFrames to the media's length or 3 s, style to a legible default. E.g. {type: \"text\", text: \"Hello\", from: 30}, {type: \"video\", assetId: \"a1\"}. Without track_id it goes on a track where it fits, or a new one; with it, an overlap is an error. template makes a ready animated title, the same as dropping it from the editor's Text tab: big-title, lower-third (a name and role), typewriter, word-by-word, quote, tag (a small label), big-number (a stat), call-to-action; pass clip {text} with it, and any other field you want to change (from, durationInFrames, style, transform, animation).",
    inputSchema: schema(
      {
        clip: { type: "object", description: "type: video, image, audio (assetId), text (text, style, animation), shape (shape, fill, width, height), captions; for a scene use add_scene." },
        template: { type: "string", enum: [...TEXT_TEMPLATES], description: "A ready text template; clip is then optional, {text} at least." },
        track_id: { type: "string" },
        new_track_name: { type: "string", description: "The name, if it gets a new track." },
      },
    ),
    readOnly: false,
    run: (input, ctx) =>
      edit(ctx, (tl, c, t) => {
        if (input.template === undefined) return edits.addClip(tl, c, input, t.playhead());
        if (!isTextTemplate(input.template)) throw new VideoToolError(`template must be one of ${TEXT_TEMPLATES.join(", ")}, got ${JSON.stringify(input.template)}.`);
        const given = input.clip && typeof input.clip === "object" ? (input.clip as Record<string, unknown>) : {};
        if (given.type !== undefined && given.type !== "text") throw new VideoToolError(`A template makes a text clip, not ${JSON.stringify(given.type)}.`);
        return edits.addClip(tl, c, { ...input, clip: templateClipInput(input.template, edits.requireComp(tl, c), given, t.playhead()) }, t.playhead());
      }),
  },
  {
    name: "update_clip",
    description:
      "Changes a clip's fields: text, style, transform, opacity, animation, motion, motionBlur, volume, fit, kenBurns, fadeIn, name, from, durationInFrames, captions, highlightColor… style, transform, animation and motion merge with what's there; null removes a field. Any of them can be { keyframes: [...] } where the schema allows.",
    inputSchema: schema({ clip_id: { type: "string" }, patch: { type: "object", description: "The fields to change." } }, ["clip_id", "patch"]),
    readOnly: false,
    run: (input, ctx) => edit(ctx, (tl, c) => edits.updateClip(tl, c, input)),
  },
  {
    name: "move_clips",
    description: "Moves clips in time (frame: where the earliest one lands; or delta) and/or to another track (track_id): that refuses an overlap instead of shifting anything. To change their order, before or after another clip: they go in there together, the others make room and the gap they leave closes, with the titles, captions and detached sound that go with each clip; the answer says what couldn't follow.",
    inputSchema: schema({ clip_ids: { type: "array", items: { type: "string" } }, frame: { type: "number" }, delta: { type: "number" }, track_id: { type: "string" }, before: { type: "string", description: "A clip id: they go right before it, on its track." }, after: { type: "string", description: "Or right after it." } }, ["clip_ids"]),
    readOnly: false,
    run: (input, ctx) => edit(ctx, (tl, c) => edits.moveClips(tl, c, input)),
  },
  {
    name: "trim_clip",
    description: "Moves one edge of a clip to a composition frame. Trimming the start keeps the content in place (media trim, keyframes and captions follow). The error tells the limits.",
    inputSchema: schema({ clip_id: { type: "string" }, edge: { type: "string", enum: ["start", "end"] }, frame: { type: "number" } }, ["clip_id", "edge", "frame"]),
    readOnly: false,
    run: (input, ctx) => edit(ctx, (tl, c) => edits.trimClip(tl, c, input)),
  },
  {
    name: "split_clips",
    description: "Cuts clips in two at a frame (the playhead by default): the given ones, or everything under it on unlocked tracks. Returns the new clips' ids.",
    inputSchema: schema({ clip_ids: { type: "array", items: { type: "string" } }, frame: { type: "number" }, timecode: { type: "string" } }),
    readOnly: false,
    run: (input, ctx) => edit(ctx, (tl, c, t) => edits.splitClips(tl, c, input, frameArg(input, edits.requireComp(tl, c), t.playhead()))),
  },
  {
    name: "duplicate_clips",
    description: "Copies clips to the first free place after them on their track.",
    inputSchema: schema({ clip_ids: { type: "array", items: { type: "string" } } }, ["clip_ids"]),
    readOnly: false,
    run: (input, ctx) => edit(ctx, (tl, c) => edits.duplicateClips(tl, c, input)),
  },
  {
    name: "delete_clips",
    description: "Deletes clips. ripple: true also moves what follows left to close the gaps.",
    inputSchema: schema({ clip_ids: { type: "array", items: { type: "string" } }, ripple: { type: "boolean" } }, ["clip_ids"]),
    readOnly: false,
    run: (input, ctx) => edit(ctx, (tl, c) => edits.deleteClips(tl, c, input)),
  },
  {
    name: "track",
    description: "Tracks. action add (kind: video, audio, text, overlay; name, index), remove, rename (name), move (index; 0 is the bottom layer), set (hidden, muted, locked, volume, height in px, or null for the S/M/L size; height is a view setting that only applies while the project is open in the editor).",
    inputSchema: schema(
      {
        action: { type: "string", enum: ["add", "remove", "rename", "move", "set"] },
        track_id: { type: "string" },
        kind: { type: "string", enum: ["video", "audio", "text", "overlay"] },
        name: { type: "string" },
        index: { type: "number" },
        hidden: { type: "boolean" },
        muted: { type: "boolean" },
        locked: { type: "boolean" },
        volume: { type: "number", description: "0 to 2." },
        height: { description: "Height in px in the timeline, or null for the S/M/L size; a view setting, applied only while the editor is open." },
      },
      ["action"],
    ),
    readOnly: false,
    run: (input, ctx) =>
      edit(ctx, (tl, c, t) => {
        const r = edits.editTrack(tl, c, input);
        if (input.height === undefined) return r;
        edits.requireTrack(edits.requireComp(tl, c), input.track_id);
        const height = input.height === null ? null : Number(input.height);
        if (height !== null && !Number.isFinite(height)) throw new VideoToolError(`height must be a number of pixels or null, got ${JSON.stringify(input.height)}.`);
        if (t.kind !== "live") {
          const why = "height is view state of the editor, not part of timeline.json: it only applies while the project is open there, so this track keeps the S/M/L size.";
          return { ...r, message: r.message.startsWith("Nothing to set") ? why : `${r.message}\n${why}` };
        }
        timelineActions.setTrackHeight(String(input.track_id), height);
        const px = getTimelineState().trackHeights[String(input.track_id)];
        const line = height === null ? "Track height back to the S/M/L size." : `Track height ${px ?? height}px.`;
        return { ...r, message: r.message.startsWith("Nothing to set") ? line : `${r.message}\n${line}` };
      }),
  },
  {
    name: "marker",
    description: "Markers. action add (frame, the playhead by default; label, color), update (marker_id; frame, label, color), remove (marker_id).",
    inputSchema: schema(
      { action: { type: "string", enum: ["add", "update", "remove"] }, marker_id: { type: "string" }, frame: { type: "number" }, label: { type: "string" }, color: { type: "string" } },
      ["action"],
    ),
    readOnly: false,
    run: (input, ctx) => edit(ctx, (tl, c, t) => edits.editMarker(tl, c, input, t.playhead())),
  },
  {
    name: "comment",
    description:
      "The user's notes pinned to frames of the timeline (\"this cut feels slow\"), the ones snapshot lists. action add (frame, the playhead by default; note), update (comment; note, frame or both), resolve (comment: its id or #number; what_changed: what you did), reopen (comment), remove (comment). Resolve one after making the change it asks for, so the note and the edit agree.",
    inputSchema: schema(
      {
        action: { type: "string", enum: ["add", "update", "resolve", "reopen", "remove"] },
        comment: { type: "string", description: "Its id or #number, as snapshot lists it." },
        frame: { type: "number" },
        note: { type: "string" },
        what_changed: { type: "string", description: "resolve only: the edit that answers the note, for the user to read." },
      },
      ["action"],
    ),
    readOnly: false,
    run: (input, ctx) =>
      edit(ctx, (tl, c, t) => {
        const before = edits.requireComp(tl, c);
        if (input.action === "add") {
          const note = String(input.note ?? "").trim();
          if (!note) throw new VideoToolError("note is empty: write what there is to look at.");
          const r = addCommentTo(tl, c, { frame: typeof input.frame === "number" ? input.frame : t.playhead(), note, author: "agent" });
          return { timeline: r.timeline, message: `Added comment #${r.comment?.number} at frame ${r.comment?.frame}.` };
        }
        if (input.action === "update") return updateComment(tl, c, input);
        const ref = String(input.comment ?? "").trim();
        if (!ref) throw new VideoToolError("comment is required: its id or #number, as snapshot lists it.");
        const target = findComment(before, ref);
        if (!target) {
          const open = openComments(before).map((x) => `#${x.number} "${x.note}"`).join("; ");
          throw new VideoToolError(`There is no comment "${ref}". Open ones: ${open || "none"}.`);
        }
        if (input.action === "resolve") {
          const what = typeof input.what_changed === "string" ? input.what_changed.trim() : "";
          const timeline = resolveCommentIn(tl, c, target.id, "agent", what || undefined);
          return { timeline, message: `Resolved comment #${target.number} ("${target.note}")${what ? `, saying what changed: "${what}"` : ""}.` };
        }
        if (input.action === "reopen") return { timeline: reopenCommentIn(tl, c, target.id), message: `Reopened comment #${target.number}.` };
        return { timeline: removeCommentIn(tl, c, target.id), message: `Removed comment #${target.number}.` };
      }),
  },
  {
    name: "keyframe",
    description:
      "Keyframes of a clip, with frames RELATIVE to its start. action add (path: transform.x, transform.y, transform.scale, transform.rotation, opacity, volume, effects.0.amount; frame, the playhead by default; value, the current one by default; easing), move (frame, to_frame), ease (frame, easing: changes the curve from the keyframes there to the next ones, of path or of all), remove (frame), preset (a ready camera move on a video, image, text or shape clip, the same as the editor's Motion tab; library lists the 26 by category; amount scales it, 1 by default; frame is where a punch-zoom lands or a shake starts, 0 by default; seconds is how long a shake lasts, 2 by default; point {x, y} is what zoom-point zooms to, in composition px; it replaces the keyframes of the transform values it moves, and the opacity for zoom-exit).",
    inputSchema: schema(
      {
        action: { type: "string", enum: ["add", "move", "ease", "remove", "preset"] },
        clip_id: { type: "string" },
        path: { type: "string" },
        preset: { type: "string", enum: [...MOTION_PRESETS] },
        amount: { type: "number", description: "preset only: 0.5 subtler, 2 stronger; at most 3." },
        seconds: { type: "number", description: "shake only: how long it lasts, 2 by default, at most 10." },
        point: { type: "object", description: "zoom-point only: {x, y} in composition px, its centre by default." },
        frame: { type: "number" },
        to_frame: { type: "number" },
        value: { type: "number" },
        easing: { description: `How it goes from this keyframe to the next: ${EASINGS.join(", ")}, or a curve of your own, {bezier: [x1, y1, x2, y2]}.` },
      },
      ["action", "clip_id"],
    ),
    readOnly: false,
    run: (input, ctx) =>
      edit(ctx, (tl, c, t) => (input.action === "preset" ? applyMotionPreset(tl, c, input) : edits.editKeyframe(tl, c, input, t.playhead()))),
  },
  {
    name: "set_transition",
    description:
      "Sets the transition into a clip, or removes it (none). library is a transition of the library on nyxs.dev, by its id (library section transitions finds them by name): it is downloaded into the project, the same as dropping its card. preset is one of the transitions that come with the app; or give kind, and direction for slide, wipe, flip, whip, bounce and circle. It blends with the previous clip when that ends right where this one starts.",
    inputSchema: schema(
      {
        clip_id: { type: "string" },
        library: { type: "string", description: "A transition of the library, by id. Its own length unless durationInFrames is given." },
        preset: { type: "string", enum: [...TRANSITION_PRESET_IDS], description: "One that comes with the app: its kind and direction." },
        kind: { type: "string", enum: [...TRANSITION_KINDS] },
        durationInFrames: { type: "number", description: "Half a second by default." },
        direction: { type: "string", enum: ["from-left", "from-right", "from-top", "from-bottom"] },
      },
      ["clip_id"],
    ),
    readOnly: false,
    run: async (input, ctx) => {
      if (typeof input.library === "string") {
        // The card the Transitions tab would have: from a page already seen, or found by its id.
        const id = input.library;
        const card = catalogCard(id) ?? (await catalogPage({ q: id, offset: 0, lang: getLanguage() })).items.find((c) => c.id === id);
        if (!card) throw new VideoToolError(`No transition "${id}" in the library. library {section: "transitions", query} finds them by name.`);
        const t = await targetFor(ctx);
        await installCard(t.workspace, t.slug, card);
        return edit(ctx, (tl, c) => {
          const fps = edits.requireComp(tl, c).fps;
          return edits.setTransition(tl, c, { ...input, kind: "shader", program: card.id, durationInFrames: input.durationInFrames ?? Math.max(1, Math.round((card.durationMs / 1000) * fps)) });
        });
      }
      return edit(ctx, (tl, c) => {
        if (input.preset === undefined) return edits.setTransition(tl, c, input);
        const preset = transitionPreset(input.preset);
        if (!preset) throw new VideoToolError(`preset must be one of ${TRANSITION_PRESET_IDS.join(", ")}, got ${JSON.stringify(input.preset)}.`);
        return edits.setTransition(tl, c, { ...input, ...presetTransition(preset) });
      });
    },
  },
  {
    name: "effect",
    description: "A clip's effects, and how it moves. action animate gives clips a movement without keyframes, which stays right when they're trimmed: in, loop and out (a kind, {kind, strength 0..1, durationInFrames, easing}, or null to take it off, a text's own animation too; loop takes speed and sync: \"music\" to follow the sound), text_style (how a text comes in and leaves by letters or words; library lists them) and motion_blur (0..1, null for the composition's; without clips, the whole composition's). action add (effect), update (index, effect), remove (index), style (a ready colour look on a video or image clip, the same as the editor's Color tab: original removes it, vivid, warm, cinematic, faded, black-white, noir, vintage, cold, teal-orange, sunset, night; it replaces only the colour effects, tints included). effect: {kind: blur|brightness|contrast|saturate|grayscale|sepia|invert, amount}, {kind: hue-rotate, degrees}, {kind: drop-shadow, x, y, blur, color}, {kind: chroma-key, color, tolerance}, {kind: vignette, amount}, {kind: tint, color, amount 0..1, blend: color|soft-light|overlay|multiply|screen|lighten|darken} (a colour mixed into the picture, soft-light by default).",
    inputSchema: schema(
      { action: { type: "string", enum: ["add", "update", "remove", "style", "animate"] }, clip_id: { type: "string" }, clip_ids: { type: "array", items: { type: "string" }, description: "animate: several at once." }, in: { description: `animate: ${MOTION_MOVE_KINDS.join(", ")}.` }, loop: { description: `animate: ${MOTION_LOOP_KINDS.join(", ")}.` }, out: { description: "animate: the kinds of in." }, text_style: { description: `animate, on text clips: one of ${TEXT_ANIMATION_LIST.map((a) => a.id).join(", ")}, or {in, out} with one of them to change only that side.` }, motion_blur: { description: "animate: 0 to 1, or null." }, index: { type: "number" }, effect: { type: "object" }, style: { type: "string", enum: [...COLOR_STYLES] } },
      ["action"],
    ),
    readOnly: false,
    run: (input, ctx) => edit(ctx, (tl, c) => (input.action === "style" ? applyColorStyle(tl, c, input) : input.action === "animate" ? animateClips(tl, c, input) : edits.editEffect(tl, c, input))),
  },
  {
    name: "update_composition",
    description: "Changes the composition's settings: name, width, height, fps, durationInFrames, background, motionBlur (0..1 on everything that moves, null for none). Another width or height is another format, the same as the header's menu: every clip keeps its place in the frame, and titles and shapes scale to fit.",
    inputSchema: schema({ motionBlur: { description: "0 to 1, or null." }, name: { type: "string" }, width: { type: "number" }, height: { type: "number" }, fps: { type: "number" }, durationInFrames: { type: "number" }, background: { type: "string" } }),
    readOnly: false,
    run: (input, ctx) => edit(ctx, (tl, c) => edits.updateComposition(tl, c, input)),
  },
  {
    name: "select",
    description: "Selects clips in the timeline, for the user to see (or none, with an empty list).",
    inputSchema: schema({ clip_ids: { type: "array", items: { type: "string" } } }, ["clip_ids"]),
    readOnly: true,
    run: async ({ clip_ids }, ctx) => {
      const t = await targetFor(ctx);
      const ids = Array.isArray(clip_ids) ? clip_ids.map(String) : [];
      const comp = compOf(t);
      for (const id of ids) edits.requireClip(comp, id);
      t.select(ids);
      return { text: ids.length ? `Selected ${ids.join(", ")}.` : "Selection cleared." };
    },
  },
  {
    name: "undo",
    description:
      "Undoes the latest step of the editor's history (the same one the user's Ctrl+Z walks, so it may be an edit of theirs: snapshot if unsure). A batch is one step. turn: true takes back everything your latest turn that changed this video did, at once, as \"Undo these changes\" under your reply does: for \"undo what you did\". Call it again for the turn before. When somebody edited after it, it changes nothing and says so; with_later: true goes on and takes those edits back too, only after the user agrees.",
    inputSchema: schema({
      steps: { type: "number", description: "How many; default 1." },
      turn: { type: "boolean", description: "Everything your latest turn that changed the video did, instead of steps." },
      with_later: { type: "boolean", description: "With turn: also take back the edits made after it." },
    }),
    readOnly: false,
    run: (input, ctx) => historyStep("undo", input, ctx),
  },
  {
    name: "redo",
    description: "Redoes what undo took back. turn: true brings back a whole turn of yours that was undone, by you or by the user, with the edits that went with it.",
    inputSchema: schema({ steps: { type: "number" }, turn: { type: "boolean" } }),
    readOnly: false,
    run: (input, ctx) => historyStep("redo", input, ctx),
  },
];
