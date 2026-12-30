---
name: nyxs-reuse
description: Reuse before creating, in every window of Nyxs (Nyxs Code, Nyxs Video, Design, the quick window). Use BEFORE adding or changing any button, icon, input, composer, microphone or dictation, menu, dialog, dropdown, card, list, animation, hook or helper in src/, when building a new page or window, and when reviewing one. It lists the shared pieces and how to extend one instead of making a second.
---

# Reuse what Nyxs already has

The user's rule (2026-12-20): **no second design and no second function for something Nyxs already
does.** The same control looks, moves and works the same everywhere, in Nyxs Code and in Nyxs
Video. It came from the microphone: five boxes could dictate, and only the chat's had the live
words, the dots, the errors and the shortcut. Two had a recorder of their own, one had other
animation, and the new home had the right button with nothing behind it.

## Before writing a control

1. **Look for it**: `search_code` with what it does ("dictate into a text box", "pick a model"), then
   the table below. Look at how Nyxs' chat does it: it is usually the complete one.
2. **It exists and fits**: use it, whole. The right button without its behaviour is a different
   control: a piece's hook, its visible parts and its button go together.
3. **It exists but lacks something**: add an option to the shared piece, with today's look as the
   default. Never copy it to change it.
4. **It lives inside a big component** (the chat's composer, `VideoView`): take it out to a file of its
   own, make the original use it, then use it in the new place. All in the same change, so there is
   never a second one "for now".
5. **It really doesn't exist**: say so to the user, build it as a shared piece from the start (no
   names or texts of the screen that asked for it), and add it to the table.

A deliberate difference (another layout, a smaller box) is a prop. If a mockup shows a control that
already exists drawn another way, the existing one wins: ask the user before changing it, and then
change it everywhere.

Nyxs Code and Nyxs Video are two apps: they share the code, never what it keeps while it runs. Pieces
go where both can load them: `src/components/ui/` or `src/lib/`, with nothing from `App.tsx`. An app or
window with its own entry (`videoApp.tsx`) must also mount what a piece needs around it (tooltips,
dialogs' hosts): check it there, not only in Nyxs Code. A piece that differs between the two asks
`isVideoApp()` (`lib/appKind.ts`) in one place.

## The shared pieces

| For | Use | Not |
|---|---|---|
| Dictating into any text box | `useDictation` + `DictationTextarea` (or `DictationField` for a small framed box) + `DictationCanvas` + `DictationError` + `MicButton`, all in `components/ui/chat-input/` | `useVoiceInput` alone, `VoiceRecorder`, a `Mic` icon that pulses |
| Choosing the microphone or camera | `lib/audioDevices.ts`, `lib/micAccess.ts` | `enumerateDevices` by hand |
| A chat box | `ClaudeChatInput` (`claude-style-chat-input.tsx`) with its props (`sideChat`, `videoChat`) | another composer |
| Attaching, pasting, dropping files | `useComposerAttachments`, `ComposerAttachments`, `FileDropOverlay` | own drop handlers |
| A text box that grows | `useAutoHeight` | measuring `scrollHeight` |
| Something added to a session, as a chip with its × (a folder, a repository) | `AddedChip` (`components/ui/chat-input/`) | another chip |
| A menu that offers the user's repositories | `RepoMenu` and `Choice` (`RepoMenu.tsx`), with `repoOffer.ts` | another search over GitHub's |
| The Git bar over a chat | `SessionGitBars`, which draws one per repository | `GitBar` alone |
| Picking the model and effort | `ModelSelector` | another menu |
| Messages, permissions, questions | `Message`, `TurnPrompts` | own bubbles or cards |
| Following a conversation | `useChatScroll`, `ScrollToBottom` | own scroll logic |
| A choice among options | `SettingSelect` (skill nyxs-setting-select) | `<select>` |
| Anything that scrolls | `overflow-auto` alone: the bar is the app's by itself (skill nyxs-scrollbars) | `scrollbar-width: thin`, own `::-webkit-scrollbar` rules |
| Settings pages and rows | `SettingsShell`, `PaneGroup`, `PaneRow`, `SettingsToggle` | own rows or switches |
| A service used with the user's own key | `ServiceKeysGroup` (`components/settings/`), its rows and its dialog | own key fields |
| Menus | skill nyxs-menus; in the editors `CascadeMenu` | a new popover |
| Dialogs and buttons | `ConfirmDialog`, `Button` (skill nyxs-dialogs) | `fixed inset-0` by hand |
| A notice under a reply that didn't end as it should | `ReplyWarning` (`components/message/`) | another amber strip |
| Comments on lines of code | `lib/diffComments.ts` + `CommentCard`, `ReviewBar` (Changes and Files share them) | a second list of comments |
| Hints | `data-tooltip` (skill nyxs-tooltips) | `title`, own bubbles |
| The account's menu | `AccountMenu` | another one per window |
| Opening the other app (Nyxs Code, Nyxs Video) | `openOtherApp` (`lib/otherApp.ts`) | an `invoke` of its own |
| What both apps do as they start | `lib/appStart.ts` | a copy in each entry |
| Window buttons | `WindowControls` | own minimize and close |
| A video project's card | `ProjectCard` | another card |
| A library tab's cards in the video editor | `PanelHeader`, `PanelSearch`, `CategoryChips`, `PanelCards`, `PanelCard`, `PanelNotice` (`video/library/`) | own grids, hover state or notices |
| A row of pictures to choose from in the inspector | `PickCards`; a switch with a long name, `ToggleRow` | own radiogroups |
| A card's picture that plays under the pointer | `useCardClock` (`video/library/cardClock.ts`) | a `requestAnimationFrame` loop of its own |
| Drawing over a picture, a page or a video | `AnnotationBar` (`inSight` for a few shapes and colors in the bar) | another drawing toolbar |
| An arrow the user draws | `arrowShape` / `paintArrow` (`lib/arrowShape.ts`), `ArrowSvg` in an `<svg>`; `annArrow` and `arrow_of` repeat it where TS can't be imported | a head of its own, an SVG `marker` |
| Something else that goes with a message | the composer's `extra`, with a chip like `ElementChip` or `VideoSelectionChip` | a strip over the composer |
| Icons | `ClaudeIcon`, the editor's own sets, lucide as the file does | a drawn path |

## Dictation, in short

```tsx
const dictation = useDictation({ textareaRef, value: text, onChange: setText, onSend: send });
const submit = () => (dictation.recording ? void dictation.voice.stopVoice("send") : send(text));

<div ref={dictation.boxRef} className="relative isolate … bg-bg-100">
  <DictationCanvas canvasRef={dictation.canvasRef} />
  <DictationTextarea dictation={dictation} textareaRef={textareaRef} value={text} onChange={setText} />
  <MicButton voice={dictation.voice} />
  <DictationError error={dictation.error} />
</div>
```

- Send and Enter call `submit`: while listening, what was said goes with it, and the send button shows.
- After a send that empties the box call `dictation.forget()`; when the box closes, `dictation.cancel()`.
- The box is a stacking context with its own background: the dots are drawn under its text.
- `claude` only when the box has a model of its own; left out, it goes by the model chosen in Nyxs.
- `MicButton menu="start"` when the button is at the left of a small box, so its list isn't cut.
- Ctrl+D comes with `DictationTextarea`.
- `dictationShared.test.tsx` fails when something in `src/` records or dictates on its own.

Recording that isn't dictation (a clip in the video editor, a demo, the voice call) keeps its own
recorder, but the devices come from `audioDevices.ts`.

## When you find a second one

Join them in that task if you are already touching it; otherwise propose it to the user as a task.
When you do, delete the copy with its texts in the ten languages, and add a test like
`dictationShared.test.tsx` if it is easy to make again.
