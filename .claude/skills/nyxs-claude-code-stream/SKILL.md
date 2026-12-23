---
name: nyxs-claude-code-stream
description: How Nyxs reads Claude Code's stream-json output and when a turn starts and ends. Use whenever changing src/lib/claudeCode*.ts (claudeCode, claudeCodeStream, claudeCodeProcesses, claudeCodeTasks), the "Working…" state of a Claude Code session, background sub-agents or commands, wake turns, or when a Claude Code session shows working while nothing runs.
---

# Claude Code's stream in Nyxs

Nyxs runs the Claude Code CLI as a long-lived process (`--input-format stream-json
--output-format stream-json --verbose --include-partial-messages --forward-subagent-text
--replay-user-messages --permission-prompt-tool=stdio`, built in
`src-tauri/src/agent/claude_code/args.rs`) and turns its lines into a chat turn.

## When a turn starts and ends

- A turn of ours ends at the `result` line (`onResultMessage` in `claudeCodeStream.ts`), unless
  queued messages are still on their way (`inflight`). Claude Code sends `result` **while
  background sub-agents and commands keep running**: their work is not the turn's.
- After `result`, a message with no turn attached goes to `onUnattended`
  (`claudeCodeProcesses.ts`). Only Claude Code's **own** `assistant` / `stream_event` lines mean
  it started a turn on its own (a wake turn after a task notification): those open a turn the
  app shows.
- **A line with `parent_tool_use_id` is a sub-agent's, never the start of a turn.** Taking it as
  one left the chat on "Working…" until the sub-agent ended, and marked the session busy so the
  next message waited up to two minutes (`AUTONOMOUS_WAIT_MS`). Both checks
  (`onUnattended` and `unattendedDefault`) skip it; keep it that way.

## One process per session

Two processes with `--resume` of the same session work in the same folder without knowing of each
other and split its conversation in two (2026-12-12: a message came while a background command ran,
after NYXS.md had changed; Nyxs started a second one, and the first woke up when its command ended).

- `acquireProcess` never starts one while `runOfSession` finds another. A turn of the same chat that
  has it is waited for (`sessionFree`); another chat's makes this one go on in a copy (`fork`).
- A change that can't go into a process with background work waits for it to end (`WAITS`: Nyxs'
  prompt with NYXS.md, the variables…). Model, mode, effort, hosted MCP servers and added folders go
  in place (`switchInPlace`). Only what can't wait (trust, sandbox, a change the CLI refuses) ends it
  first, with `endRun`, which waits for it to be gone; the resumed session is told its work stopped.
- A new field of `config` has to be in one of those three groups.
- Rust has the last guard (`register_run` in `runs.rs`): a second run of a session ends the first.

## Hooks Nyxs registers (`claudeCodeProcesses.ts`)

The `initialize` control request carries `hooks` (`hooksFor`); the CLI then sends
`hook_callback` control requests, answered at once in `answerHook`, turn or no turn.

- **No hook ends the turn at `mcp__nyxs-sessions__wrap_up`.** One did (`nyxs_wrap_up_ends_turn`,
  `{ continue: false }`, 2c983a7) and lost the final message: models write it after the wrap-up
  (about 3 in 4 turns in the transcripts), or in their reasoning when told to write nothing after,
  so only the recap card was left. The prompt now asks for the wrap-up first and the final message
  after it; a real repeat is hidden by `withoutRepeatAfterWrapUp` (`turnWrapUp.ts`).
- **`nyxs_reply_language`** (PostToolUse, every tool) answers every `LANGUAGE_EVERY` calls of the
  main agent with `hookSpecificOutput.additionalContext`: a short reminder of the language of the
  user's latest message (`proc.replyLanguage`, read from the language check `sendTo` sends). Long
  turns drifted into English among English tool results. A sub-agent's calls (`agent_id`) don't
  count.
- Hooks only go with the `initialize` that hosted MCP servers or prompt suggestions already need:
  an `initialize` for them alone would hold up a CLI that doesn't answer it.
- Checked with the real CLI (haiku): `continue: false` ends with `result` right after the tool's
  `user` line; `additionalContext` reaches the model; a hook without `matcher` runs on every tool.

## Tasks (`claudeCodeTasks.ts`)

| Line | What it means |
|---|---|
| `system/task_started` | A task: `task_type` (`local_agent`, `local_bash`, `monitor`…), `description`, `tool_use_id` (the tool call that started it), `is_backgrounded`. |
| `system/task_progress` | A sub-agent's one-line `description` of what it does now. |
| `system/task_updated` | `patch.status` (`completed`, `failed`, `killed`…). |
| `system/task_notification` | It ended: `status`, `output_file`, and a `summary` of what it found (Markdown). |

- `is_backgrounded: false` is part of the turn, or a step of a background sub-agent (its own
  Bash): never counted as background work of its own (`foreground`).
- Each task keeps the chat it was started from (`chatKey`): the sidebar's "N in background"
  (`runningTasksByChat`) and the Agents card (`AgentsCard.tsx`, matched by `toolUseId`) read it.
- A summary is Markdown: strip it to plain text before showing it in a line.

## A command that already failed and only waits

Nyxs moves it to the background and tells the model, so nobody watches a dead wait. The CLI only
tells how a command went at the end, but (checked with 2.1.356):

- It writes the output, as it is printed, to `<temp>/claude…/<project>/<session>/tasks/<task>.output`.
  Rust follows it (`stuck_watch.rs`) from `task_started`, which comes about 3 s into the command and
  names the task. `PreToolUse` notes which processes were there before, so only the command's count.
- `StuckWatch` (`agent/shell/stuck.rs`) decides, for Nyxs' own agent too: an error **by its form** at
  the end of the output, 10 s with no new line (the same line again isn't new) and idle processes.
  The word "error" alone is in 4 of 10 long commands: add a form with its test, never a word.
- `background_tasks` with the `tool_use_id` moves it without cutting it; the result then says "by
  user", so the `PostToolUse` hook adds why (`claudeCodeStuck.ts`). The model decides whether to stop it.
- Not seen: other CLIs' commands, one on another machine (SSH), and errors the command hides (`2>/dev/null`).

## A reload of the page

The processes go on in Rust; the page's memory doesn't. What brings each thing back
(`reattachClaudeCodeRuns`):

- **Tasks**: saved in sessionStorage (`claudeTasks`, `saveTasks`) and restored only for runs still in
  Rust, before `park`: `runningClaudeCodeTasks` decides how long a process is kept and whether it can
  be let go. Other CLIs' sub-agents aren't saved: the reload ends their turn.
- **What ended or started meanwhile**: `RunSink` keeps the last `task_updated` / `task_notification`
  lines and the last `background_tasks_changed` (every live background task, with `start_time`), and
  sends them in a `tasks` event before any replay (`catchUpClaudeCodeTasks`).
- **The turn**: `busy` means the log has lines after the last result, which can be only a background
  task's; `inTurn` is the main agent's turn; `missedTurn`, one that ended with no page attached. A
  task's end wakes Claude Code for a turn that can last under a second, so it often fits inside the
  reload: it's replayed too, or its reply is lost.
- A wake turn's reply comes right after another reply, with no user message between:
  `dropInterruptedReply` stops at the last reply that ended whole (it has `responseMessages`).
- The chat it wakes may be **out of memory** (`useChatStore` empties those not opened lately):
  `wakeClaudeCodeChat` awaits `ensureHydrated` before the turn, and `useSessionAutosave` never saves a
  chat that isn't in `hydratedRef`. Without both, the reply was saved over the whole transcript.
- Replays repeat what is already there: tasks go by id, a restored sub-agent's steps by content.
- Closing a process's input doesn't cut its background command at once (the CLI waits for it, up to
  a limit of its own), but the page no longer follows it and the next message starts another process.

Testing it live with the installed Nyxs open too: both write the same `chats/index.json`, so after a
reload the dev app may not have the test chat in its list, and a wake turn finds no chat to show in.

## Checking the CLI's real behaviour

Don't guess the order of events: run the CLI once with a cheap model and log the lines.

```bash
mkdir -p /tmp/probe && cd /tmp/probe   # a scratch folder outside the project
# probe.mjs: spawn("C:/Users/<you>/.local/bin/claude.exe", ["-p", "--input-format", "stream-json",
#   "--output-format", "stream-json", "--verbose", "--model", "haiku", ...the flags above...]),
# write one {"type":"user","message":{...}} line, print type/subtype and seconds per line.
```

- Claude Code **blocks a plain `sleep`** in Bash: for a long-running test step use
  `ping -n 30 127.0.0.1` (Windows).
- `get_settings` (a control request, no tokens) answers what applies to the session (model,
  effort, `ultracode`, `ultracodeAvailable`…): use it to check a setting without a turn.
- Delete the scratch folder afterwards.

## Tests

`src/lib/__tests__/claudeWake.test.ts` drives a fake CLI (`out({...})`); add a case there for any
change to wake turns or tasks, and check it fails without the fix.
