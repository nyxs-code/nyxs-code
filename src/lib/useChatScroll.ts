import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatMessage } from "@/components/Message";
import { getAppearance } from "@/lib/appearance";

/** Messages rendered when a chat opens: about a screen and a half of a long session, so it opens
 *  at once. Scrolling up to the top draws more. */
const MESSAGE_RENDER_FIRST = 20;
/** How many more each "show earlier" (or reaching the top) adds. */
const MESSAGE_RENDER_STEP = 40;
/** Fewer when they are long: a reply can hold a hundred tool calls, and twenty like that held the
 *  window for seconds on a slow PC each time their chat opened. These many characters are drawn at
 *  once, and at least `MESSAGE_RENDER_LEAST` messages. */
const MESSAGE_RENDER_CHARS = 25_000;
const MESSAGE_RENDER_LEAST = 4;
/** What is drawn should take this much of the chat's height, so there is something to scroll. */
const FILL_SCREENS = 1.5;
/** This close to the top, scrolling up draws the earlier messages by itself. */
const LOAD_EARLIER_PX = 300;
/** Back at the end this long, the earlier messages drawn on the way up go again: a long chat read
 *  to the top kept every message in the page (and its memory) until another chat opened. */
const TRIM_AFTER_MS = 2000;

/** How many messages, counted from the end, Find in chat has to draw to reach the first one whose
 *  text holds `query` (any case); 0 when none does. */
export function messagesToShowFor(messages: ChatMessage[], query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const first = messages.findIndex((m) => typeof m.content === "string" && m.content.toLowerCase().includes(q));
  return first < 0 ? 0 : messages.length - first;
}

/** How many messages to draw in one go before the last `after` ones, `most` of them at most. */
export function messagesToDraw(messages: ChatMessage[], after: number, most: number): number {
  let chars = 0;
  let n = 0;
  for (let i = messages.length - 1 - after; i >= 0 && n < most; i--) {
    chars += messages[i].content?.length ?? 0;
    if (n >= MESSAGE_RENDER_LEAST && chars > MESSAGE_RENDER_CHARS) break;
    n++;
  }
  // All of them fit: the ones that come later do too.
  return n < messages.length - after ? n : most;
}

/** Messages the user wrote: not the app's notices or what another session sent. */
const sentByUser = (messages: ChatMessage[] | undefined): number =>
  messages?.reduce((n, m) => (m.role === "user" && !m.notice && !m.fromSession ? n + 1 : n), 0) ?? 0;

/** Growth this soon after a click or key press in the chat is the user opening something (a tool's
 *  details, a message to edit): the chat stays put so what they opened doesn't jump away. */
const USER_ACTION_GRACE_MS = 1000;

/** Scrolling of the open chat: it follows new output while the user is at the bottom, stops
 *  following when they scroll up, and keeps their place when older messages are shown. */
export function useChatScroll(activeId: string | null, messages: ChatMessage[] | undefined) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  // Set before the app scrolls by itself, so that scroll event doesn't count as the user's.
  const programmaticScrollRef = useRef(false);
  const lastUserActionRef = useRef(Number.NEGATIVE_INFINITY);
  // Older messages wait behind "show earlier" (filled in after each render).
  const hasEarlierRef = useRef(false);
  const showEarlierRef = useRef<() => void>(() => {});
  const trimRef = useRef<() => void>(() => {});
  const trimTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelTrim = useCallback(() => {
    clearTimeout(trimTimerRef.current);
    trimTimerRef.current = undefined;
  }, []);
  const scheduleTrim = useCallback(() => {
    if (trimTimerRef.current !== undefined) return;
    trimTimerRef.current = setTimeout(() => {
      trimTimerRef.current = undefined;
      if (stickToBottomRef.current) trimRef.current();
    }, TRIM_AFTER_MS);
  }, []);

  const pinToEnd = useCallback(() => {
    const el = scrollRef.current;
    // Already there no scroll event fires, and the mark would swallow the user's next one.
    if (!el || el.scrollHeight - el.scrollTop - el.clientHeight < 1) return;
    programmaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
  }, []);

  const handleChatScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (programmaticScrollRef.current) {
      programmaticScrollRef.current = false;
      lastScrollTopRef.current = el.scrollTop;
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const scrolledUp = el.scrollTop < lastScrollTopRef.current - 1;
    lastScrollTopRef.current = el.scrollTop;
    // Content shrinking also moves scrollTop up, but leaves it at the end: the user didn't leave.
    if (scrolledUp && distanceFromBottom >= 1) {
      stickToBottomRef.current = false;
      cancelTrim();
    } else if (distanceFromBottom < 80) {
      stickToBottomRef.current = true;
      scheduleTrim();
    }
    if (scrolledUp && el.scrollTop < LOAD_EARLIER_PX && hasEarlierRef.current) showEarlierRef.current();
  }, [cancelTrim, scheduleTrim]);

  // How many a chat starts with, told once its messages are in memory.
  const firstCount = () => (messages?.length ? messagesToDraw(messages, 0, MESSAGE_RENDER_FIRST) : null);
  const [first, setFirst] = useState(firstCount);
  const [visibleCount, setVisibleCount] = useState(first ?? MESSAGE_RENDER_FIRST);
  // Another chat starts with its own number drawn, not with what the previous one grew to.
  const [countedChat, setCountedChat] = useState(activeId);
  if (countedChat !== activeId || (first === null && messages?.length)) {
    const count = firstCount();
    setCountedChat(activeId);
    setFirst(count);
    setVisibleCount(count ?? MESSAGE_RENDER_FIRST);
  }
  const messagesRef = useRef(messages);
  const restoreScrollRef = useRef<number | null>(null);
  const showEarlierMessages = useCallback(() => {
    // Already growing: the scroll that asked again came before the earlier ones were drawn.
    if (restoreScrollRef.current != null) return;
    const el = scrollRef.current;
    if (el) restoreScrollRef.current = el.scrollHeight - el.scrollTop;
    setVisibleCount((c) => c + messagesToDraw(messagesRef.current ?? [], c, MESSAGE_RENDER_STEP));
  }, []);
  // What Find in chat asked to draw stays drawn while it looks (in this chat).
  const findFloorRef = useRef({ chat: activeId, count: 0 });
  // How many it took to have something to scroll (in this chat). Letting go of more than that drew
  // them again at once, and the chat blinked every two seconds for as long as it was open.
  const fillFloorRef = useRef({ chat: activeId, count: 0 });
  // Before the browser paints: the filling below reads them in the same pass.
  useLayoutEffect(() => {
    messagesRef.current = messages;
    hasEarlierRef.current = (messages?.length ?? 0) > visibleCount;
    showEarlierRef.current = showEarlierMessages;
    trimRef.current = () => {
      const floors = [findFloorRef.current, fillFloorRef.current].map((f) => (f.chat === activeId ? f.count : 0));
      setVisibleCount((c) => Math.min(c, Math.max(first ?? MESSAGE_RENDER_FIRST, ...floors)));
    };
  });
  useEffect(() => cancelTrim, [activeId, cancelTrim]);
  const activeIdRef = useRef(activeId);
  useEffect(() => {
    activeIdRef.current = activeId;
  });
  /** Draws at least the last `count` messages, keeping the scroll where it is. */
  const showAtLeast = useCallback((count: number) => {
    findFloorRef.current = { chat: activeIdRef.current, count };
    setVisibleCount((c) => Math.max(c, count));
  }, []);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && restoreScrollRef.current != null) {
      programmaticScrollRef.current = true;
      el.scrollTop = el.scrollHeight - restoreScrollRef.current;
    }
    restoreScrollRef.current = null;
  }, [visibleCount]);
  // Long texts can take little room (a reply's steps are folded) and short ones come later: more
  // are drawn while there is nothing to scroll, before the browser paints the ones there are.
  const drawable = messages?.length ?? 0;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || drawable <= visibleCount || el.scrollHeight >= el.clientHeight * FILL_SCREENS) return;
    const count = visibleCount + messagesToDraw(messagesRef.current ?? [], visibleCount, MESSAGE_RENDER_STEP);
    fillFloorRef.current = { chat: activeId, count };
    showEarlierRef.current();
  }, [activeId, drawable, visibleCount]);

  // Another chat opens at its end.
  useEffect(() => {
    stickToBottomRef.current = true;
    lastScrollTopRef.current = 0;
    lastUserActionRef.current = Number.NEGATIVE_INFINITY;
  }, [activeId]);
  // A message the user just sent takes the chat down to it (Scroll to the bottom on send); with
  // that setting off, a user reading above stays where they are.
  const sentRef = useRef({ chat: activeId, count: sentByUser(messages) });
  useEffect(() => {
    const count = sentByUser(messages);
    const before = sentRef.current;
    sentRef.current = { chat: activeId, count };
    if (before.chat === activeId && count > before.count && getAppearance().scrollOnSend) stickToBottomRef.current = true;
    if (stickToBottomRef.current) pinToEnd();
  }, [activeId, messages, pinToEnd]);

  // Some content takes its height after the messages render, with no new message to trigger the
  // effect above: a visual loads its iframe and reports its size, an image decodes.
  useEffect(() => {
    const el = scrollRef.current;
    const content = el?.firstElementChild;
    if (!el || !content) return;
    const noteUserAction = () => { lastUserActionRef.current = performance.now(); };
    const onContentResize = () => {
      if (!stickToBottomRef.current) return;
      if (performance.now() - lastUserActionRef.current < USER_ACTION_GRACE_MS) return;
      // Clicks inside a visual never reach the page, only the focus shows the user is using it.
      const active = document.activeElement;
      if (active?.tagName === "IFRAME" && el.contains(active)) return;
      pinToEnd();
    };
    el.addEventListener("click", noteUserAction, true);
    el.addEventListener("keydown", noteUserAction, true);
    const ro = new ResizeObserver(onContentResize);
    ro.observe(content);
    return () => {
      el.removeEventListener("click", noteUserAction, true);
      el.removeEventListener("keydown", noteUserAction, true);
      ro.disconnect();
    };
  }, [pinToEnd]);

  /** Follow new output again (the user jumped to the end). */
  const followOutput = useCallback(() => {
    stickToBottomRef.current = true;
    scheduleTrim();
  }, [scheduleTrim]);

  return { scrollRef, handleChatScroll, visibleCount, showEarlierMessages, showAtLeast, followOutput };
}
