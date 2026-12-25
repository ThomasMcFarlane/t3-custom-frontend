import test from "node:test";
import assert from "node:assert/strict";

import {
  ATTENTION_FEEDS_STORAGE_KEY,
  ATTENTION_STORAGE_KEY,
  WIDGET_PROTOCOL,
  buildAttentionFeedContextMessage,
  buildAttentionFeedIframeUrl,
  createAttentionFeedRegistry,
  createWidgetAttentionStore,
  getHostThreadIdResolver,
  handleAttentionFeedMessage,
  parseAllowedAttentionFeedUrl,
  parseWidgetAttentionMessage,
} from "../src/widget-attention.mjs";
import {
  createPinnedWidgetStore,
  handleEmbedWidgetMessage,
} from "../src/composer-widget-slot.mjs";
import {
  createComposerBridge,
  createComposerMessageListener,
  deliverComposerMessage,
  parseChatKey,
  parseThreadTarget,
} from "../src/t3-composer-bridge.mjs";
import {
  createTrialPendingAtom,
  hasOpenPendingQuestion,
  pendingThreadGroups,
  revealTrialTimelineRequest,
} from "../src/pending-requests.js";
import { partitionSidebarThreads } from "../src/sidebar-sections.js";
import { extractWidgetDirectives } from "../src/reply-chips.mjs";

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function makeFakeTextarea(initial = "") {
  const events = [];
  return {
    tagName: "TEXTAREA",
    value: initial,
    focused: false,
    events,
    focus() {
      this.focused = true;
    },
    dispatchEvent(event) {
      events.push(event);
      return true;
    },
    closest() {
      return null;
    },
    getAttribute() {
      return null;
    },
  };
}

function makeFakePane({ chatKey, active = false, hidden = false, composer = null, submitButton = null }) {
  return {
    dataset: { t3SplitChat: chatKey },
    hidden,
    inert: false,
    getAttribute(name) {
      if (name === "data-t3-split-chat") return chatKey;
      if (name === "data-split-active") return active ? "true" : null;
      if (name === "data-split-hidden") return hidden ? "true" : null;
      return null;
    },
    closest() {
      return null;
    },
    querySelectorAll(selector) {
      if (selector.includes("textarea") && composer) return [composer];
      if (selector.includes("button") && submitButton) return [submitButton];
      return [];
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    },
  };
}

function makeFakeDocument({ panes = [], frames = [] } = {}) {
  return {
    body: {},
    querySelectorAll(selector) {
      if (selector === "iframe") return frames;
      if (selector === "[data-t3-split-chat]") return panes;
      return [];
    },
    querySelector(selector) {
      if (selector === "[data-t3-split-chat][data-split-active]") {
        return panes.find((p) => p.getAttribute("data-split-active") !== null) ?? null;
      }
      return null;
    },
  };
}

function makeFakeEmbedFrame({ origin, pane }) {
  const posted = [];
  const contentWindow = {
    closed: false,
    postMessage(message, targetOrigin) {
      posted.push({ message, targetOrigin });
    },
  };
  const frame = {
    contentWindow,
    dataset: { t3ComposerEmbedOrigin: origin },
    getAttribute(name) {
      if (name === "data-t3-composer-embed-origin") return origin;
      return null;
    },
    closest(selector) {
      if (selector === "[data-t3-split-chat]") return pane ?? null;
      return null;
    },
  };
  return { frame, contentWindow, posted };
}

test("parseWidgetAttentionMessage supports all 4 target formats and single/batch modes", () => {
  const resolver = (threadId) => (threadId === "t-bare" ? "env-9:t-bare" : null);

  // Single-chat with defaultChatKey
  const single = parseWidgetAttentionMessage({
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    state: "needs_input",
    count: 2,
    label: "Review needed",
  }, { defaultChatKey: "env-1:t-1" });
  assert.equal(single.kind, "single");
  assert.equal(single.item.chatKey, "env-1:t-1");
  assert.equal(single.item.count, 2);
  assert.equal(single.item.label, "Review needed");

  // Batch with all 4 target formats
  const batch = parseWidgetAttentionMessage({
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    items: [
      { chatKey: "env-1:t-chatkey", state: "needs_input", count: 1 },
      { environmentId: "env-2", threadId: "t-pair", state: "needs_input", label: "Question" },
      { href: "t3-thread://v2/env-3/t-href", state: "needs_input" },
      { threadLink: "t3-thread://v2/env-4/t-link", state: "needs_input" },
      { threadId: "t-bare", state: "needs_input" },
      { threadId: "t-unresolved", state: "needs_input" },
      // Invalid targets / states are ignored cleanly
      { href: "javascript:alert(1)", state: "needs_input" },
      { chatKey: "env-1:t-bad-state", state: "bogus" },
    ],
  }, { resolveThreadId: resolver });

  assert.equal(batch.kind, "batch");
  assert.equal(batch.mode, "replace");
  assert.equal(batch.items.length, 6);
  assert.equal(batch.items[0].chatKey, "env-1:t-chatkey");
  assert.equal(batch.items[1].chatKey, "env-2:t-pair");
  assert.equal(batch.items[2].chatKey, "env-3:t-href");
  assert.equal(batch.items[3].chatKey, "env-4:t-link");
  assert.equal(batch.items[4].chatKey, "env-9:t-bare");
  assert.equal(batch.items[5].chatKey, null);
  assert.equal(batch.items[5].threadId, "t-unresolved");
});

test("createWidgetAttentionStore handles single, replace, patch, persistence, and unpin/unregister cleanup", () => {
  const storage = makeMemoryStorage();
  let tick = 1000;
  const store = createWidgetAttentionStore({ storage, now: () => (tick += 10) });

  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });

  // Single-chat needs_input from widget
  assert.equal(
    store.applyMessage("widget-a", {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      state: "needs_input",
      count: 1,
      label: "Question",
    }, { defaultChatKey: "env-1:t-1" }),
    true,
  );
  assert.equal(store.getEntries().length, 1);
  assert.equal(store.getNeedsInputForChat("env-1:t-1").length, 1);
  assert.equal(notifications, 1);

  // Batch replace from background feed
  assert.equal(
    store.applyMessage("feed-1", {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      items: [
        { chatKey: "env-1:t-2", state: "needs_input", count: 2, label: "Approval" },
        { href: "t3-thread://v2/env-1/t-3", state: "needs_input" },
      ],
    }),
    true,
  );
  assert.equal(store.getEntries().length, 3);

  // Persistence survives reload
  const rawStored = storage.getItem(ATTENTION_STORAGE_KEY);
  assert.ok(rawStored);
  const rehydrated = createWidgetAttentionStore({ storage });
  assert.equal(rehydrated.getEntries().length, 3);

  // Patch clears one item and adds another without removing untouched items
  assert.equal(
    store.applyMessage("feed-1", {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "patch",
      items: [
        { chatKey: "env-1:t-2", state: "none" },
        { environmentId: "env-2", threadId: "t-4", state: "needs_input" },
      ],
    }),
    true,
  );
  assert.equal(store.getNeedsInputForChat("env-1:t-2").length, 0);
  assert.equal(store.getNeedsInputForChat("env-1:t-3").length, 1);
  assert.equal(store.getNeedsInputForChat("env-2:t-4").length, 1);

  // Replace with empty items clears all entries for feed-1 only
  assert.equal(
    store.applyMessage("feed-1", {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      items: [],
    }),
    true,
  );
  assert.equal(store.getEntries().length, 1);
  assert.equal(store.getEntries()[0].sourceId, "widget-a");

  // Unpin clears widget-a's entry automatically
  const pinnedStore = createPinnedWidgetStore({
    storage: makeMemoryStorage(),
    attentionStore: store,
  });
  pinnedStore.pin("env-1:t-1", { id: "widget-a", url: "https://widgets.example.com/q" });
  assert.equal(pinnedStore.unpin("env-1:t-1", "widget-a"), true);
  assert.equal(store.getEntries().length, 0);
  assert.equal(storage.getItem(ATTENTION_STORAGE_KEY), null);
  unsub();
});

test("attention feed registry validates URLs, persists feeds, handles pin_widget + directives, and clears attention on unregister", () => {
  const win = { location: { origin: "http://t3.internal:3000" } };
  assert.ok(parseAllowedAttentionFeedUrl("https://widgets.example.com/feed", { windowImpl: win }));
  assert.ok(parseAllowedAttentionFeedUrl("http://localhost:8080/feed", { windowImpl: win }));
  assert.ok(parseAllowedAttentionFeedUrl("http://127.0.0.1:8080/feed", { windowImpl: win }));
  assert.ok(parseAllowedAttentionFeedUrl("http://t3.internal:3000/feed", { windowImpl: win }));
  assert.equal(parseAllowedAttentionFeedUrl("http://remote-insecure.example.com/feed", { windowImpl: win }), null);
  assert.equal(parseAllowedAttentionFeedUrl("javascript:alert(1)", { windowImpl: win }), null);
  assert.equal(parseAllowedAttentionFeedUrl("data:text/html,hi", { windowImpl: win }), null);

  const feedStorage = makeMemoryStorage();
  const attentionStorage = makeMemoryStorage();
  const attentionStore = createWidgetAttentionStore({ storage: attentionStorage });
  const registry = createAttentionFeedRegistry({
    windowImpl: win,
    storage: feedStorage,
    isTrustedFrame: (source, event) => event.origin === "https://widgets.example.com" && source?.trusted === true,
    onUnregister: (id) => attentionStore.clearSource(id),
  });

  // Untrusted frame is ignored
  registry.onMessage({
    source: { trusted: false },
    origin: "https://evil.example.com",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:register_attention_feed",
      id: "evil-feed",
      url: "https://evil.example.com/feed",
    },
  });
  assert.equal(registry.getFeeds().length, 0);

  // Trusted postMessage registers feed
  registry.onMessage({
    source: { trusted: true },
    origin: "https://widgets.example.com",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:register_attention_feed",
      id: "main-feed",
      url: "https://widgets.example.com/attention-feed",
    },
  });
  assert.equal(registry.getFeeds().length, 1);
  assert.equal(registry.getFeeds()[0].origin, "https://widgets.example.com");
  assert.ok(feedStorage.getItem(ATTENTION_FEEDS_STORAGE_KEY));

  // Rehydrates from storage
  const rehydrated = createAttentionFeedRegistry({ windowImpl: win, storage: feedStorage });
  assert.equal(rehydrated.getFeeds().length, 1);
  assert.equal(rehydrated.getFeeds()[0].id, "main-feed");

  // Pinning a widget with attentionFeed registers in one step
  const pinnedStore = createPinnedWidgetStore({
    storage: makeMemoryStorage(),
    attentionStore,
    attentionFeedRegistry: registry,
  });
  pinnedStore.pin("env-1:t-1", {
    id: "q-widget",
    url: "https://widgets.example.com/q",
    attentionFeed: { id: "pinned-feed", url: "https://widgets.example.com/pinned-feed" },
  });
  assert.equal(registry.getFeeds().length, 2);

  // Hidden iframe message validation: wrong source or wrong origin rejected
  const feedPosted = [];
  const feedWin = {
    closed: false,
    postMessage(msg, targetOrigin) {
      feedPosted.push({ msg, targetOrigin });
    },
  };
  assert.equal(
    handleAttentionFeedMessage({
      source: {},
      origin: "https://widgets.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_attention", items: [{ chatKey: "env-1:t-9", state: "needs_input" }] },
    }, { iframeWindow: feedWin, feedId: "main-feed", feedOrigin: "https://widgets.example.com", attentionStore }),
    false,
  );
  assert.equal(
    handleAttentionFeedMessage({
      source: feedWin,
      origin: "https://evil.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_attention", items: [{ chatKey: "env-1:t-9", state: "needs_input" }] },
    }, { iframeWindow: feedWin, feedId: "main-feed", feedOrigin: "https://widgets.example.com", attentionStore }),
    false,
  );
  assert.equal(attentionStore.getEntries().length, 0);

  // Valid widget_ready triggers attention_feed_context handshake
  let readyCalled = false;
  assert.equal(
    handleAttentionFeedMessage({
      source: feedWin,
      origin: "https://widgets.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_ready" },
    }, {
      iframeWindow: feedWin,
      feedId: "main-feed",
      feedOrigin: "https://widgets.example.com",
      onReady: () => {
        readyCalled = true;
        feedWin.postMessage(
          buildAttentionFeedContextMessage({ feedId: "main-feed", origin: "http://t3.internal:3000" }),
          "https://widgets.example.com",
        );
      },
      attentionStore,
    }),
    true,
  );
  assert.equal(readyCalled, true);
  assert.deepEqual(feedPosted[0], {
    targetOrigin: "https://widgets.example.com",
    msg: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:attention_feed_context",
      feedId: "main-feed",
      origin: "http://t3.internal:3000",
    },
  });

  // Valid t3:widget_attention updates store, and unregister clears it
  assert.equal(
    handleAttentionFeedMessage({
      source: feedWin,
      origin: "https://widgets.example.com",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:widget_attention",
        items: [{ chatKey: "env-1:t-9", state: "needs_input" }],
      },
    }, { iframeWindow: feedWin, feedId: "main-feed", feedOrigin: "https://widgets.example.com", attentionStore }),
    true,
  );
  assert.equal(attentionStore.getNeedsInputForChat("env-1:t-9").length, 1);

  registry.unregister("main-feed");
  assert.equal(attentionStore.getNeedsInputForChat("env-1:t-9").length, 0);

  // Chat directives register & unregister attention feeds and strip from markdown
  const md = [
    "Hello world",
    "[[register-attention-feed:dir-feed|https://widgets.example.com/dir-feed]]",
    "```text",
    "[[register-attention-feed:ignored|https://widgets.example.com/ignored]]",
    "```",
  ].join("\n");
  const extracted = extractWidgetDirectives(md, { messageId: "m-1" });
  assert.equal(extracted.text, "Hello world\n```text\n[[register-attention-feed:ignored|https://widgets.example.com/ignored]]\n```");
  assert.equal(extracted.directives.length, 1);
  assert.equal(extracted.directives[0].action, "register_attention_feed");
  assert.equal(registry.applyDirectives("env-1:t-1", extracted.directives), true);
  assert.ok(registry.getFeeds().some((f) => f.id === "dir-feed"));

  const unregExtracted = extractWidgetDirectives("[[unregister-attention-feed:dir-feed]]", { messageId: "m-2" });
  assert.equal(unregExtracted.text, "");
  assert.equal(registry.applyDirectives("env-1:t-1", unregExtracted.directives), true);
  assert.equal(registry.getFeeds().some((f) => f.id === "dir-feed"), false);
});

test("Pending sidebar integration surfaces closed/unmounted thread on needs_input and returns it when cleared", () => {
  const atoms = new Map();
  const makeAtom = (initial) => {
    const atom = typeof initial === "function" ? { compute: initial } : { value: initial };
    atoms.set(atom, atom.value);
    return atom;
  };
  const registry = {
    set(atom, value) {
      atom.value = value;
      atoms.set(atom, value);
    },
  };
  const get = (atom) => (typeof atom.compute === "function" ? atom.compute(get) : atom.value);

  const threadA = { id: "t-closed", environmentId: "env-1", title: "Closed Worker Thread", source: {} };
  const threadB = { id: "t-bare-id", environmentId: "env-2", title: "Bare ID Thread", source: {} };
  const threadArchived = { id: "t-arch", environmentId: "env-1", title: "Archived Thread", source: { archivedAt: 123 } };

  const shellsAtom = makeAtom([threadA, threadB, threadArchived]);
  const connectedIdsAtom = makeAtom(["env-1", "env-2"]);
  const knownIdsAtom = makeAtom(["env-1", "env-2"]);
  const detailAtom = () => makeAtom(null);

  const attentionStore = createWidgetAttentionStore({ storage: makeMemoryStorage() });

  // Bare threadId arrives BEFORE pendingAtom computes
  attentionStore.applyMessage("bg-feed", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    items: [
      { chatKey: "env-1:t-closed", state: "needs_input", label: "Needs your answer" },
      { threadId: "t-bare-id", state: "needs_input" },
      { chatKey: "env-1:t-arch", state: "needs_input" },
    ],
  });

  const pendingAtom = createTrialPendingAtom(
    makeAtom,
    registry,
    shellsAtom,
    connectedIdsAtom,
    detailAtom,
    knownIdsAtom,
    attentionStore,
  );

  const initialPending = get(pendingAtom);
  const groups = pendingThreadGroups(initialPending);
  assert.equal(groups.length, 2);
  assert.ok(groups.some((g) => g.ref.environmentId === "env-1" && g.ref.threadId === "t-closed"));
  assert.ok(groups.some((g) => g.ref.environmentId === "env-2" && g.ref.threadId === "t-bare-id"));

  // Verify sidebar partitioning moves threadA out of active into Pending
  const pendingKeys = new Set(initialPending.map((r) => `${r.ref.environmentId}:${r.ref.threadId}`));
  const partitionedActive = partitionSidebarThreads({
    pinned: [],
    active: [threadA, threadB],
    working: [],
    snoozed: [],
    settled: [],
    allThreads: [threadA, threadB],
    connectedEnvironmentIds: ["env-1", "env-2"],
    isSnoozed: () => false,
    pendingKeys,
    getKey: (t) => `${t.environmentId}:${t.id}`,
  });
  assert.equal(partitionedActive.active.length, 0);

  // Clearing state to "none" removes threadA from Pending immediately and returns it to active
  attentionStore.applyMessage("bg-feed", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "patch",
    items: [{ chatKey: "env-1:t-closed", state: "none" }],
  });

  const afterClear = get(pendingAtom);
  assert.equal(afterClear.length, 1);
  assert.equal(afterClear[0].ref.threadId, "t-bare-id");

  const pendingKeysAfter = new Set(afterClear.map((r) => `${r.ref.environmentId}:${r.ref.threadId}`));
  const partitionedAfter = partitionSidebarThreads({
    pinned: [],
    active: [threadA, threadB],
    working: [],
    snoozed: [],
    settled: [],
    allThreads: [threadA, threadB],
    connectedEnvironmentIds: ["env-1", "env-2"],
    isSnoozed: () => false,
    pendingKeys: pendingKeysAfter,
    getKey: (t) => `${t.environmentId}:${t.id}`,
  });
  assert.equal(partitionedAfter.active.length, 1);
  assert.equal(partitionedAfter.active[0].id, "t-closed");
});

test("handleEmbedWidgetMessage delivers t3:send_message and t3:draft_message with origin checks and avoids double-handling", async () => {
  let submitsA = 0;
  const textareaA = makeFakeTextarea();
  const submitA = {
    disabled: false,
    getAttribute: () => null,
    click() {
      submitsA += 1;
    },
  };
  const paneA = makeFakePane({ chatKey: "env-1:t-a", active: true, composer: textareaA, submitButton: submitA });
  const { frame: embedFrame, contentWindow: embedWin, posted } = makeFakeEmbedFrame({
    origin: "https://widgets.example.com",
    pane: paneA,
  });

  const panes = [paneA];
  const doc = makeFakeDocument({ panes, frames: [embedFrame] });
  const bridge = createComposerBridge({ documentImpl: doc, windowImpl: {} });

  // Wrong origin rejected
  assert.equal(
    handleEmbedWidgetMessage({
      source: embedWin,
      origin: "https://evil.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:send_message", text: "blocked", requestId: "r-bad" },
    }, {
      iframeWindow: embedWin,
      widgetOrigin: "https://widgets.example.com",
      widgetId: "w-1",
      chatKey: "env-1:t-a",
      composerBridge: bridge,
      documentImpl: doc,
    }),
    false,
  );
  assert.equal(textareaA.value, "");
  assert.equal(posted.length, 0);

  // Same-thread draft & send succeed with protocol ack
  assert.equal(
    handleEmbedWidgetMessage({
      source: embedWin,
      origin: "https://widgets.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:draft_message", text: "Option A", requestId: "r-draft" },
    }, {
      iframeWindow: embedWin,
      widgetOrigin: "https://widgets.example.com",
      widgetId: "w-1",
      chatKey: "env-1:t-a",
      composerBridge: bridge,
      documentImpl: doc,
    }),
    true,
  );
  assert.equal(textareaA.value, "Option A");
  assert.deepEqual(posted.at(-1), {
    targetOrigin: "https://widgets.example.com",
    message: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:composer_result",
      requestId: "r-draft",
      ok: true,
      action: "draft",
    },
  });

  // createComposerMessageListener does NOT double-handle protocol-tagged messages from EmbedWidgetFrame
  const listener = createComposerMessageListener({
    windowImpl: {},
    documentImpl: doc,
    composerBridge: bridge,
  });
  listener.onMessage({
    source: embedWin,
    origin: "https://widgets.example.com",
    data: { protocol: WIDGET_PROTOCOL, type: "t3:send_message", text: "Should be skipped by global listener", requestId: "r-skip" },
  });
  assert.equal(submitsA, 0);

  // Cross-thread send navigates to target thread, waits for composer mount, delivers, and posts ack
  let submitsB = 0;
  const textareaB = makeFakeTextarea();
  const submitB = {
    disabled: false,
    getAttribute: () => null,
    click() {
      submitsB += 1;
    },
  };
  const openedTargets = [];
  const openThread = (target) => {
    openedTargets.push(target);
    setTimeout(() => {
      panes.push(makeFakePane({
        chatKey: `${target.environmentId}:${target.threadId}`,
        active: true,
        composer: textareaB,
        submitButton: submitB,
      }));
    }, 25);
    return { ok: true };
  };

  const crossResult = await deliverComposerMessage({
    action: "send",
    source: embedWin,
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:send_message",
      href: "t3-thread://v2/env-2/t-b",
      text: "Approved from Inbox",
      requestId: "r-cross-1",
    },
    owningChatKey: "env-1:t-a",
    composerBridge: bridge,
    documentImpl: doc,
    windowImpl: {},
    openThread,
    mountTimeoutMs: 500,
    pollIntervalMs: 10,
  });

  assert.deepEqual(openedTargets, [{ environmentId: "env-2", threadId: "t-b" }]);
  assert.deepEqual(crossResult, { ok: true, action: "send" });
  assert.equal(textareaB.value, "Approved from Inbox");
  assert.equal(submitsB, 1);

  // Cross-thread send timeout returns composer_not_found cleanly
  const timeoutResult = await deliverComposerMessage({
    action: "send",
    source: embedWin,
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:send_message",
      chatKey: "env-3:t-missing",
      text: "Will timeout",
      requestId: "r-cross-timeout",
    },
    owningChatKey: "env-1:t-a",
    composerBridge: bridge,
    documentImpl: doc,
    windowImpl: {},
    openThread: () => ({ ok: true }),
    mountTimeoutMs: 60,
    pollIntervalMs: 15,
  });
  assert.deepEqual(timeoutResult, { ok: false, error: "composer_not_found" });
});

test("revealTrialTimelineRequest no-ops safely for widget_attention requests even with hasFallback=true", () => {
  const prevRaf = globalThis.requestAnimationFrame;
  let rafCalls = 0;
  let queryCalls = 0;
  let navigateCalls = 0;
  let scrollCalls = 0;
  let toggleCalls = 0;

  globalThis.requestAnimationFrame = () => {
    rafCalls += 1;
    return 1;
  };

  try {
    const fakeReact = {
      useRef(initial) {
        return { current: initial };
      },
      useEffect(fn) {
        fn();
      },
    };
    const request = {
      id: "widget-attention:inbox-feed",
      kind: "widget_attention",
      ref: { environmentId: "env-1", threadId: "t-1" },
      threadKey: "env-1:t-1",
      key: JSON.stringify(["env-1", "t-1", "widget-attention:inbox-feed"]),
    };
    const rows = [
      {
        id: "row-1",
        projectedItem: { item: { id: "widget-attention:inbox-feed" } },
      },
    ];
    const listRef = {
      current: {
        getScrollableNode() {
          return {
            isConnected: true,
            querySelector() {
              queryCalls += 1;
              return null;
            },
          };
        },
        scrollToIndex() {
          scrollCalls += 1;
          return Promise.resolve();
        },
      },
    };
    const viewportRef = {
      current: {
        navigate() {
          navigateCalls += 1;
        },
      },
    };

    revealTrialTimelineRequest(
      fakeReact,
      request,
      "env-1:t-1",
      rows,
      true,
      listRef,
      viewportRef,
      () => {
        toggleCalls += 1;
      },
    );

    assert.equal(rafCalls, 0);
    assert.equal(queryCalls, 0);
    assert.equal(navigateCalls, 0);
    assert.equal(scrollCalls, 0);
    assert.equal(toggleCalls, 0);
  } finally {
    globalThis.requestAnimationFrame = prevRaf;
  }
});

test("createAttentionFeedRegistry keeps window message listener active across subscribe/unsubscribe while start() holds it", () => {
  const listeners = new Set();
  const addCalls = [];
  const removeCalls = [];
  const fakeWindow = {
    location: { origin: "https://t3.example.com" },
    addEventListener(type, fn) {
      addCalls.push(type);
      listeners.add(fn);
    },
    removeEventListener(type, fn) {
      removeCalls.push(type);
      listeners.delete(fn);
    },
  };

  const registry = createAttentionFeedRegistry({
    windowImpl: fakeWindow,
    storage: makeMemoryStorage(),
    isTrustedFrame: () => true,
  });

  // Explicit start attaches listener once.
  registry.start();
  assert.equal(listeners.size, 1);
  assert.equal(addCalls.length, 1);
  assert.equal(removeCalls.length, 0);

  // Subscribing and unsubscribing must NOT tear down the listener while start() is active.
  const unsub = registry.subscribe(() => {});
  assert.equal(listeners.size, 1);
  assert.equal(addCalls.length, 1);

  unsub();
  assert.equal(listeners.size, 1);
  assert.equal(removeCalls.length, 0);

  // Stop while no subscribers remain detaches the listener.
  registry.stop();
  assert.equal(listeners.size, 0);
  assert.equal(removeCalls.length, 1);

  // Conversely, stop() must NOT detach while a subscriber is still active.
  registry.start();
  const unsub2 = registry.subscribe(() => {});
  assert.equal(listeners.size, 1);
  registry.stop();
  assert.equal(listeners.size, 1);
  unsub2();
  assert.equal(listeners.size, 0);
});

test("createTrialPendingAtom disposes previous attentionStore subscription and exposes dispose()", () => {
  let subscriberCount = 0;
  const storeListeners = new Set();
  const fakeStore = {
    getSnapshot() {
      return [];
    },
    subscribe(fn) {
      storeListeners.add(fn);
      subscriberCount = storeListeners.size;
      return () => {
        storeListeners.delete(fn);
        subscriberCount = storeListeners.size;
      };
    },
  };

  const makeAtom = (val) => (typeof val === "function" ? { read: val } : { value: val });
  const registry = { set() {} };
  const shellsAtom = makeAtom([]);
  const connectedIdsAtom = makeAtom([]);
  const knownIdsAtom = makeAtom([]);
  const detailAtom = () => makeAtom(null);

  const atom1 = createTrialPendingAtom(makeAtom, registry, shellsAtom, connectedIdsAtom, detailAtom, knownIdsAtom, fakeStore);
  assert.equal(subscriberCount, 1);
  assert.equal(typeof atom1.dispose, "function");

  // Re-invoking with the same store replaces the prior subscription rather than leaking.
  const atom2 = createTrialPendingAtom(makeAtom, registry, shellsAtom, connectedIdsAtom, detailAtom, knownIdsAtom, fakeStore);
  assert.equal(subscriberCount, 1);

  atom2.dispose();
  assert.equal(subscriberCount, 0);
});

test("handleEmbedWidgetMessage and createComposerMessageListener catch async delivery rejections and post error result", async () => {
  const textareaA = makeFakeTextarea();
  const paneA = makeFakePane({ chatKey: "env-1:t-a", active: true, composer: textareaA });
  const { frame: embedFrame, contentWindow: embedWin, posted: embedPosted } = makeFakeEmbedFrame({
    origin: "https://widgets.example.com",
    pane: paneA,
  });

  const panes = [paneA];
  const doc = makeFakeDocument({ panes, frames: [embedFrame] });

  const rejectingBridge = {
    hasSeenSendId: () => false,
    draft() {
      throw new Error("Boom draft failure");
    },
    send() {
      throw new Error("Boom send failure");
    },
  };

  const openThreadMountLater = (target) => {
    setTimeout(() => {
      panes.push(makeFakePane({
        chatKey: `${target.environmentId}:${target.threadId}`,
        active: true,
        composer: makeFakeTextarea(),
      }));
    }, 15);
    return { ok: true };
  };

  // 1) handleEmbedWidgetMessage catches async rejection and posts t3:composer_result with error.
  const handled = handleEmbedWidgetMessage({
    source: embedWin,
    origin: "https://widgets.example.com",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:send_message",
      chatKey: "env-2:t-reject-embed",
      text: "Trigger async rejection",
      requestId: "req-err-1",
    },
  }, {
    iframeWindow: embedWin,
    widgetOrigin: "https://widgets.example.com",
    widgetId: "w-err",
    chatKey: "env-1:t-a",
    composerBridge: rejectingBridge,
    documentImpl: doc,
    windowImpl: {},
    openThread: openThreadMountLater,
  });
  assert.equal(handled, true);

  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(embedPosted.at(-1), {
    targetOrigin: "https://widgets.example.com",
    message: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:composer_result",
      requestId: "req-err-1",
      ok: false,
      error: "Boom send failure",
    },
  });

  // 2) createComposerMessageListener catches async rejection and posts t3:composer_result with error.
  const listenerPosted = [];
  const sandboxWin = {
    closed: false,
    postMessage(message, targetOrigin) {
      listenerPosted.push({ message, targetOrigin });
    },
  };
  const listener = createComposerMessageListener({
    windowImpl: {},
    documentImpl: doc,
    composerBridge: rejectingBridge,
    openThread: openThreadMountLater,
    isTrustedFrame: (src) => src === sandboxWin,
  });

  listener.onMessage({
    source: sandboxWin,
    origin: "null",
    data: {
      type: "t3:draft_message",
      chatKey: "env-2:t-reject-listener",
      text: "Trigger listener rejection",
      requestId: "req-err-2",
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(listenerPosted.at(-1), {
    targetOrigin: "*",
    message: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:composer_result",
      requestId: "req-err-2",
      ok: false,
      error: "Boom draft failure",
    },
  });
});

test("mo-vhnlfy: widget_attention ignores unmatched/synthetic thread IDs so no question fallback rows appear in left sidebar", () => {
  const atoms = new Map();
  const makeAtom = (initial) => {
    const atom = typeof initial === "function" ? { compute: initial } : { value: initial };
    atoms.set(atom, atom.value);
    return atom;
  };
  const registry = {
    set(atom, value) {
      atom.value = value;
      atoms.set(atom, value);
    },
  };
  const get = (atom) => (typeof atom.compute === "function" ? atom.compute(get) : atom.value);

  const realThread = { id: "t-real", environmentId: "env-1", title: "Real Thread", source: {} };
  const shellsAtom = makeAtom([realThread]);
  const connectedIdsAtom = makeAtom(["env-1"]);
  const knownIdsAtom = makeAtom(["env-1"]);
  const detailAtom = () => makeAtom(null);

  const attentionStore = createWidgetAttentionStore({ storage: makeMemoryStorage() });
  attentionStore.applyMessage("momento-feed", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    items: [
      { chatKey: "env-1:t-real", state: "needs_input", label: "Real thread question" },
      { chatKey: "env-1:unknown-momento-question-99", state: "needs_input", label: "Orphan Momento question" },
      { environmentId: "env-2", threadId: "other-project-thread", state: "needs_input", label: "Unloaded question" },
    ],
  });

  const pendingAtom = createTrialPendingAtom(
    makeAtom,
    registry,
    shellsAtom,
    connectedIdsAtom,
    detailAtom,
    knownIdsAtom,
    attentionStore,
  );

  const pending = get(pendingAtom);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].ref.threadId, "t-real");
  assert.equal(pending[0].title, "Real Thread");
});

test("mo-mml6n9: widget_attention resolves t3-<hex> launch prefixes, worktree/branch task slugs, and %3A thread IDs", () => {
  const atoms = new Map();
  const makeAtom = (initial) => {
    const atom = typeof initial === "function" ? { compute: initial } : { value: initial };
    atoms.set(atom, atom.value);
    return atom;
  };
  const registry = {
    set(atom, value) {
      atom.value = value;
      atoms.set(atom, value);
    },
  };
  const get = (atom) => (typeof atom.compute === "function" ? atom.compute(get) : atom.value);

  const incrediblesThread = {
    id: "mcp:launch:2e74c0110e63c164f2420a0bb6df4cc05ef21827c23f757d5a6cd6b177bcaf5d",
    environmentId: "env-hq1",
    title: "IncrediblesClassified Orchestrator",
    source: {},
  };
  const aftermathThread = {
    id: "mcp:launch:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    environmentId: "env-hq0",
    title: "Aftermath UI Direction",
    worktreePath: "/home/Storage/Projects/repositories/.worktrees/PsychoZone/mo-z13yhq-ui-direction/aftermath",
    source: { branch: "thomas/feat/mo-z13yhq-ui-direction" },
  };
  const archivedDuplicateAftermath = {
    id: "mcp:launch:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    environmentId: "env-hq0",
    title: "Old Aftermath",
    worktreePath: "/home/Storage/Projects/repositories/.worktrees/PsychoZone/mo-z13yhq-ui-direction/aftermath",
    source: { archivedAt: "2026-12-20T00:00:00Z" },
  };
  const fringeThread = {
    id: "thread:delegated-task:command:mcp:6528a0dd:delegate-task:ff-audit",
    environmentId: "env-hq0",
    title: "FringeFinance Audit",
    source: {},
  };
  const ambiguousA = {
    id: "t-amb-a",
    environmentId: "env-hq0",
    title: "Ambiguous A",
    worktreePath: "/home/Storage/Projects/repositories/.worktrees/Org/shared-slug/repo",
    source: { branch: "main" },
  };
  const ambiguousB = {
    id: "t-amb-b",
    environmentId: "env-hq0",
    title: "Ambiguous B",
    worktreePath: "/home/Storage/Projects/repositories/.worktrees/Org/shared-slug/repo",
    source: { branch: "main" },
  };

  const shellsAtom = makeAtom([
    incrediblesThread,
    aftermathThread,
    archivedDuplicateAftermath,
    fringeThread,
    ambiguousA,
    ambiguousB,
  ]);
  const connectedIdsAtom = makeAtom(["env-hq0", "env-hq1"]);
  const knownIdsAtom = makeAtom(["env-hq0", "env-hq1"]);
  const detailAtom = () => makeAtom(null);

  // Message arrives BEFORE shellsAtom has been evaluated (bare unresolved entries).
  const attentionStore = createWidgetAttentionStore({ storage: makeMemoryStorage() });
  attentionStore.applyMessage("momento-dock", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { threadId: "t3-2e74c0110e63", state: "needs_input", label: "Approve Mr Incredible GLBs?" },
      { threadId: "mo-z13yhq-ui-direction", state: "needs_input", label: "Approve Fault line direction?" },
      {
        threadId: "thread:delegated-task:command%3Amcp%3A6528a0dd%3Adelegate-task%3Aff-audit",
        state: "needs_input",
        label: "FringeFinance audit question",
      },
      { threadId: "shared-slug", state: "needs_input", label: "Ambiguous slug must not guess" },
      { threadId: "main", state: "needs_input", label: "Generic branch must not match" },
    ],
  });

  const pendingAtom = createTrialPendingAtom(
    makeAtom,
    registry,
    shellsAtom,
    connectedIdsAtom,
    detailAtom,
    knownIdsAtom,
    attentionStore,
  );

  const pending = get(pendingAtom);
  const byId = new Map(pending.map((req) => [req.ref.threadId, req]));
  assert.equal(pending.length, 3);
  assert.equal(byId.get(incrediblesThread.id)?.ref.environmentId, "env-hq1");
  assert.equal(byId.get(aftermathThread.id)?.ref.environmentId, "env-hq0");
  assert.equal(byId.get(fringeThread.id)?.ref.environmentId, "env-hq0");

  // Host resolver (used for composer send/draft) resolves unique t3-<hex> but refuses guessed worktree/branch slugs.
  const resolver = getHostThreadIdResolver();
  assert.equal(resolver("t3-2e74c0110e63"), `env-hq1:${incrediblesThread.id}`);
  assert.equal(resolver("mo-z13yhq-ui-direction"), null);
  assert.equal(resolver("shared-slug"), null);
  assert.equal(resolver("main"), null);

  // Patching state: "none" with the original short slug clears the previously bare entry cleanly.
  attentionStore.applyMessage("momento-dock", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "patch",
    items: [{ threadId: "t3-2e74c0110e63", state: "none" }],
  });
  const afterClear = get(pendingAtom);
  assert.equal(afterClear.length, 2);
  assert.equal(afterClear.some((req) => req.ref.threadId === incrediblesThread.id), false);

  pendingAtom.dispose();
});

test("mo-mml6n9 R2: alias persists across reload so state=none clears even without resolver, and non-task paths/generic slugs are ignored", () => {
  const storage = makeMemoryStorage();
  const store1 = createWidgetAttentionStore({
    storage,
    resolveThreadId: (id) => (id === "t3-2e74c0110e63" ? "env-hq1:mcp:launch:2e74c0110e63ffff" : null),
  });
  store1.applyMessage("momento-dock", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "patch",
    items: [{ threadId: "t3-2e74c0110e63", state: "needs_input", label: "Approve GLBs" }],
  });
  assert.equal(store1.getSnapshot().length, 1);
  assert.equal(store1.getSnapshot()[0].rawThreadId, "t3-2e74c0110e63");

  // Simulate reload where shells have not loaded yet (no resolver available).
  const store2 = createWidgetAttentionStore({ storage, resolveThreadId: null });
  assert.equal(store2.getSnapshot().length, 1);
  store2.applyMessage("momento-dock", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "patch",
    items: [{ threadId: "t3-2e74c0110e63", state: "none" }],
  });
  assert.equal(store2.getSnapshot().length, 0);

  // Reject org-only paths, nested paths, generic path slugs, and generic branch tails.
  const atoms = new Map();
  const makeAtom = (initial) => {
    const atom = typeof initial === "function" ? { compute: initial } : { value: initial };
    atoms.set(atom, atom.value);
    return atom;
  };
  const registry = { set(atom, value) { atom.value = value; atoms.set(atom, value); } };
  const get = (atom) => (typeof atom.compute === "function" ? atom.compute(get) : atom.value);

  const shellsAtom = makeAtom([
    { id: "t-1", environmentId: "env-1", title: "OrgOnly", worktreePath: "/x/.worktrees/Org/task-9", source: {} },
    { id: "t-2", environmentId: "env-1", title: "Nested", worktreePath: "/x/.worktrees/Org/real-task/repo/src", source: {} },
    { id: "t-3", environmentId: "env-1", title: "GenericPath", worktreePath: "/x/.worktrees/Org/main/repo", source: { branch: "feat/test" } },
  ]);
  const attentionStore = createWidgetAttentionStore({ storage: makeMemoryStorage() });
  attentionStore.applyMessage("momento-dock", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { threadId: "org", state: "needs_input" },
      { threadId: "real-task", state: "needs_input" },
      { threadId: "main", state: "needs_input" },
      { threadId: "test", state: "needs_input" },
    ],
  });
  const pendingAtom = createTrialPendingAtom(
    makeAtom,
    registry,
    shellsAtom,
    makeAtom(["env-1"]),
    () => makeAtom(null),
    makeAtom(["env-1"]),
    attentionStore,
  );
  assert.equal(get(pendingAtom).length, 0);
  pendingAtom.dispose();
});

test("mo-mml6n9: buildAttentionFeedIframeUrl appends parentOrigin while preserving existing params", () => {
  assert.equal(
    buildAttentionFeedIframeUrl("https://momento.dynacom.dev/embed/attention-feed", {
      origin: "http://100.69.199.83:5173",
    }),
    "https://momento.dynacom.dev/embed/attention-feed?parentOrigin=http%3A%2F%2F100.69.199.83%3A5173",
  );
  assert.equal(
    buildAttentionFeedIframeUrl("https://momento.dynacom.dev/embed/attention-feed?scope=inbox", {
      origin: "http://100.69.199.83:5173",
    }),
    "https://momento.dynacom.dev/embed/attention-feed?scope=inbox&parentOrigin=http%3A%2F%2F100.69.199.83%3A5173",
  );
  assert.equal(
    buildAttentionFeedIframeUrl("https://momento.dynacom.dev/embed/attention-feed?parentOrigin=https%3A%2F%2Fcustom.example", {
      origin: "http://100.69.199.83:5173",
    }),
    "https://momento.dynacom.dev/embed/attention-feed?parentOrigin=https%3A%2F%2Fcustom.example",
  );
});

test("mo-apx9sr: scoped EmbedWidgetFrame replace snapshots never wipe global AttentionFeedFrame entries", () => {
  const store = createWidgetAttentionStore({ storage: makeMemoryStorage() });
  const feedRegistry = createAttentionFeedRegistry({
    windowImpl: { location: { origin: "https://t3.example.com" }, addEventListener() {}, removeEventListener() {} },
    storage: makeMemoryStorage(),
    isTrustedFrame: () => true,
  });
  feedRegistry.register({
    id: "momento-dock",
    url: "https://momento.dynacom.dev/embed/attention-feed",
  });

  const feedWin = { closed: false, postMessage() {} };
  const embedWin = { closed: false, postMessage() {} };

  // 1) Global AttentionFeedFrame publishes cross-project open questions.
  handleAttentionFeedMessage({
    source: feedWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "replace",
      items: [
        { chatKey: "env-1:t-momento", state: "needs_input", count: 1, label: "Momento Q" },
        { chatKey: "env-1:t-incredibles", state: "needs_input", count: 1, label: "Incredibles Q" },
        { chatKey: "env-1:t-aftermath", state: "needs_input", count: 2, label: "Aftermath Q" },
      ],
    },
  }, {
    iframeWindow: feedWin,
    feedId: "momento-dock",
    feedOrigin: "https://momento.dynacom.dev",
    attentionStore: store,
  });
  assert.equal(store.getSnapshot().length, 3);

  // 2) Thread-scoped EmbedWidgetFrame mounts on an empty thread and emits mode:"replace", items:[].
  // Must NOT wipe the global feed entries (both via hasAttentionFeed flag and via registry lookup).
  handleEmbedWidgetMessage({
    source: embedWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "replace",
      items: [],
    },
  }, {
    iframeWindow: embedWin,
    widgetOrigin: "https://momento.dynacom.dev",
    widgetId: "momento-dock",
    chatKey: "env-1:t-other",
    hasAttentionFeed: true,
    attentionStore: store,
    attentionFeedRegistry: feedRegistry,
  });
  assert.deepEqual(
    store.getSnapshot().map((e) => e.chatKey).sort(),
    ["env-1:t-aftermath", "env-1:t-incredibles", "env-1:t-momento"],
  );

  // 3) Stale or scoped EmbedWidgetFrame emitting mode:"replace" with needs_input
  // must NEVER inject or resurrect entries into the global AttentionFeedFrame source.
  handleEmbedWidgetMessage({
    source: embedWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "replace",
      items: [
        { chatKey: "env-1:t-blacksky", state: "needs_input", count: 1, label: "Blacksky Q" },
      ],
    },
  }, {
    iframeWindow: embedWin,
    widgetOrigin: "https://momento.dynacom.dev",
    widgetId: "momento-dock",
    chatKey: "env-1:t-blacksky",
    hasAttentionFeed: false, // Even if flag is false, registry detects global feed id match.
    attentionStore: store,
    attentionFeedRegistry: feedRegistry,
  });
  assert.deepEqual(
    store.getSnapshot().map((e) => e.chatKey).sort(),
    ["env-1:t-aftermath", "env-1:t-incredibles", "env-1:t-momento"],
  );

  // 4) Answering Momento in the bottom pill emits mode:"patch" with state:"none".
  // Must clear Momento immediately without affecting the other threads.
  handleEmbedWidgetMessage({
    source: embedWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "patch",
      items: [
        { chatKey: "env-1:t-momento", state: "none", count: 0 },
      ],
    },
  }, {
    iframeWindow: embedWin,
    widgetOrigin: "https://momento.dynacom.dev",
    widgetId: "momento-dock",
    chatKey: "env-1:t-momento",
    hasAttentionFeed: true,
    attentionStore: store,
    attentionFeedRegistry: feedRegistry,
  });
  assert.deepEqual(
    store.getSnapshot().map((e) => e.chatKey).sort(),
    ["env-1:t-aftermath", "env-1:t-incredibles"],
  );

  // 5) Standalone widget with NO global attention feed still honours mode:"replace" normally.
  handleEmbedWidgetMessage({
    source: embedWin,
    origin: "https://standalone.example.com",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "replace",
      items: [{ chatKey: "env-1:t-solo", state: "needs_input", count: 1, label: "Solo Q" }],
    },
  }, {
    iframeWindow: embedWin,
    widgetOrigin: "https://standalone.example.com",
    widgetId: "solo-widget",
    chatKey: "env-1:t-solo",
    hasAttentionFeed: false,
    attentionStore: store,
    attentionFeedRegistry: feedRegistry,
  });
  assert.ok(store.getSnapshot().some((e) => e.sourceId === "solo-widget" && e.chatKey === "env-1:t-solo"));

  handleEmbedWidgetMessage({
    source: embedWin,
    origin: "https://standalone.example.com",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "replace",
      items: [],
    },
  }, {
    iframeWindow: embedWin,
    widgetOrigin: "https://standalone.example.com",
    widgetId: "solo-widget",
    chatKey: "env-1:t-solo",
    hasAttentionFeed: false,
    attentionStore: store,
    attentionFeedRegistry: feedRegistry,
  });
  assert.equal(store.getSnapshot().some((e) => e.sourceId === "solo-widget"), false);
  // Global feed entries remain completely untouched.
  assert.deepEqual(
    store.getSnapshot().map((e) => e.chatKey).sort(),
    ["env-1:t-aftermath", "env-1:t-incredibles"],
  );

  // 6) Once a global feed is unregistered from the registry, standalone replace works cleanly
  //    even if a caller passes a legacy hasAttentionFeed: true option.
  feedRegistry.unregister("momento-dock");
  handleEmbedWidgetMessage({
    source: embedWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "replace",
      items: [{ chatKey: "env-1:t-after-unreg", state: "needs_input", count: 1 }],
    },
  }, {
    iframeWindow: embedWin,
    widgetOrigin: "https://momento.dynacom.dev",
    widgetId: "momento-dock",
    chatKey: "env-1:t-after-unreg",
    hasAttentionFeed: true,
    attentionStore: store,
    attentionFeedRegistry: feedRegistry,
  });
  assert.deepEqual(
    store.getSnapshot().map((e) => e.chatKey),
    ["env-1:t-after-unreg"],
  );

  handleEmbedWidgetMessage({
    source: embedWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "replace",
      items: [],
    },
  }, {
    iframeWindow: embedWin,
    widgetOrigin: "https://momento.dynacom.dev",
    widgetId: "momento-dock",
    chatKey: "env-1:t-after-unreg",
    hasAttentionFeed: true,
    attentionStore: store,
    attentionFeedRegistry: feedRegistry,
  });
  assert.equal(store.getSnapshot().length, 0);
});

test("moq-e0zqpn8y: createTrialPendingAtom resolves delegated sub-thread attention via resolveShellKey when environmentId differs", () => {
  const atoms = new Map();
  const makeAtom = (initial) => {
    const atom = typeof initial === "function" ? { compute: initial } : { value: initial };
    atoms.set(atom, atom.value);
    return atom;
  };
  const registry = {
    set(atom, value) {
      atom.value = value;
      atoms.set(atom, value);
    },
  };
  const get = (atom) => (typeof atom.compute === "function" ? atom.compute(get) : atom.value);

  const shells = [
    {
      environmentId: "hq1",
      id: "thread:delegated-task:inix-audit-1",
      title: "Full security, bug, and performance audit of iNIX",
      projectId: "proj-inix",
      source: {},
      updatedAt: "2026-12-24T08:44:00Z",
    },
  ];
  const shellsAtom = makeAtom(shells);
  const connectedIdsAtom = makeAtom(new Set(["hq1"]));
  const detailAtom = makeAtom(new Map());
  const knownIdsAtom = makeAtom(new Set(["hq1:thread:delegated-task:inix-audit-1"]));

  const store = createWidgetAttentionStore();
  store.applyMessage("momento-attention", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        environmentId: "wrong-env",
        threadId: "thread:delegated-task:inix-audit-1",
        state: "needs_input",
        count: 1,
        label: "iNIX Audit Triage",
      },
    ],
  });

  const pendingAtom = createTrialPendingAtom(
    makeAtom,
    registry,
    shellsAtom,
    connectedIdsAtom,
    detailAtom,
    knownIdsAtom,
    store,
  );
  const pending = get(pendingAtom);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].ref.environmentId, "hq1");
  assert.equal(pending[0].ref.threadId, "thread:delegated-task:inix-audit-1");
  pendingAtom.dispose();
});

test("mo-reba48: parseChatKey rejects bare mcp:/thread: IDs, parseThreadTarget prefers href over threadKey, and deliverComposerMessage re-resolves cross-node subthreads", async () => {
  assert.equal(parseChatKey("mcp:launch:abc123"), null);
  assert.equal(parseChatKey("thread:delegated-task:fof%3Asub"), null);
  assert.deepEqual(parseChatKey("env-hq0:mcp:launch:abc123"), {
    environmentId: "env-hq0",
    threadId: "mcp:launch:abc123",
    chatKey: "env-hq0:mcp:launch:abc123",
  });

  // href must win over bare threadKey so mcp:launch:* never splits into environmentId="mcp".
  const parsedFromHref = parseThreadTarget(
    {
      threadKey: "mcp:launch:abc123",
      href: "t3-thread://v2/env-hq0/mcp:launch:abc123",
    },
    { allowBareThreadId: true },
  );
  assert.equal(parsedFromHref.ok, true);
  assert.equal(parsedFromHref.environmentId, "env-hq0");
  assert.equal(parsedFromHref.threadId, "mcp:launch:abc123");
  assert.equal(parsedFromHref.chatKey, "env-hq0:mcp:launch:abc123");

  // Bare delegated threadKey without href falls back cleanly to bare threadId for resolveThreadId.
  const parsedBareKey = parseThreadTarget(
    { threadKey: "thread:delegated-task:fof%3Asub" },
    { allowBareThreadId: true },
  );
  assert.equal(parsedBareKey.ok, true);
  assert.equal(parsedBareKey.environmentId, null);
  assert.equal(parsedBareKey.threadId, "thread:delegated-task:fof%3Asub");
  assert.equal(parsedBareKey.chatKey, null);

  // Attention message carrying bare threadKey + href resolves cleanly.
  const attn = parseWidgetAttentionMessage(
    {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "replace",
      items: [
        {
          threadKey: "mcp:launch:abc123",
          href: "t3-thread://v2/env-hq0/mcp:launch:abc123",
          state: "needs_input",
          count: 1,
          label: "Favour of Fate question",
        },
      ],
    },
    {},
  );
  assert.equal(attn.items.length, 1);
  assert.equal(attn.items[0].environmentId, "env-hq0");
  assert.equal(attn.items[0].threadId, "mcp:launch:abc123");

  // Cross-node deliverComposerMessage re-resolves stale href env (env-hq0) to live subthread env (env-hq1).
  const directCalls = [];
  const outcome = await deliverComposerMessage({
    action: "send",
    source: {},
    data: {
      text: "Answer for FavourOfFate subthread",
      threadKey: "thread:delegated-task:fof%3Asub",
      href: "t3-thread://v2/env-hq0/thread:delegated-task:fof%3Asub",
    },
    owningChatKey: "env-hq0:mcp:launch:fof-orch",
    allowSilentCrossThread: true,
    directSend: async (req) => {
      directCalls.push(req);
      return { ok: true, action: "send" };
    },
    resolveThreadId: (key) => {
      if (key === "env-hq1:thread:delegated-task:fof%3Asub") return key;
      if (key === "thread:delegated-task:fof%3Asub") return "env-hq1:thread:delegated-task:fof%3Asub";
      return null;
    },
  });
  assert.equal(outcome.ok, true);
  assert.equal(directCalls.length, 1);
  assert.equal(directCalls[0].environmentId, "env-hq1");
  assert.equal(directCalls[0].threadId, "thread:delegated-task:fof%3Asub");

  // Low R1 checks: bare chatKey + valid href falls back cleanly, invalid href falls back to threadLink,
  // and explicit mcp/thread environmentIds are rejected.
  const bareChatKeyWithHref = parseThreadTarget({
    chatKey: "mcp:launch:abc123",
    href: "t3-thread://v2/env-hq0/mcp:launch:abc123",
  });
  assert.equal(bareChatKeyWithHref.ok, true);
  assert.equal(bareChatKeyWithHref.environmentId, "env-hq0");
  assert.equal(bareChatKeyWithHref.threadId, "mcp:launch:abc123");

  const badHrefGoodLink = parseThreadTarget({
    href: "https://example.invalid/not-t3",
    threadLink: "t3-thread://v2/env-hq0/mcp:launch:abc123",
  });
  assert.equal(badHrefGoodLink.ok, true);
  assert.equal(badHrefGoodLink.environmentId, "env-hq0");

  assert.equal(parseThreadTarget({ environmentId: "mcp", threadId: "launch:abc123" }).ok, false);
  assert.equal(parseThreadTarget({ href: "t3-thread://v2/mcp/launch:abc123" }).ok, false);
});

test("mo-f9jzfi: backedByGlobalFeed blocks stale EmbedWidgetFrame needs_input resurrection while allowing explicit clears", () => {
  const store = createWidgetAttentionStore({ storage: makeMemoryStorage() });
  const feedRegistry = createAttentionFeedRegistry({
    windowImpl: { location: { origin: "https://t3.example.com" }, addEventListener() {}, removeEventListener() {} },
    storage: makeMemoryStorage(),
    isTrustedFrame: () => true,
  });
  feedRegistry.register({
    id: "momento-dock",
    url: "https://momento.dynacom.dev/embed/attention-feed",
  });

  const feedWin = { closed: false, postMessage() {} };
  const inboxEmbedWin = { closed: false, postMessage() {} };
  const threadEmbedWin = { closed: false, postMessage() {} };

  // 1) Global AttentionFeedFrame publishes Roamora + Border Break + Aftermath.
  handleAttentionFeedMessage({
    source: feedWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "replace",
      items: [
        { chatKey: "env-1:t-roamora", state: "needs_input", count: 1, label: "Roamora Q" },
        { chatKey: "env-1:t-border", state: "needs_input", count: 1, label: "Border Break Q" },
        { chatKey: "env-1:t-aftermath", state: "needs_input", count: 1, label: "Aftermath Q" },
      ],
    },
  }, {
    iframeWindow: feedWin,
    feedId: "momento-dock",
    feedOrigin: "https://momento.dynacom.dev",
    attentionStore: store,
  });
  assert.deepEqual(
    store.getSnapshot().map((e) => e.chatKey).sort(),
    ["env-1:t-aftermath", "env-1:t-border", "env-1:t-roamora"],
  );

  // 2) Global AttentionFeedFrame removes Roamora after it is answered.
  handleAttentionFeedMessage({
    source: feedWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "replace",
      items: [
        { chatKey: "env-1:t-border", state: "needs_input", count: 1, label: "Border Break Q" },
        { chatKey: "env-1:t-aftermath", state: "needs_input", count: 1, label: "Aftermath Q" },
      ],
    },
  }, {
    iframeWindow: feedWin,
    feedId: "momento-dock",
    feedOrigin: "https://momento.dynacom.dev",
    attentionStore: store,
  });
  assert.deepEqual(
    store.getSnapshot().map((e) => e.chatKey).sort(),
    ["env-1:t-aftermath", "env-1:t-border"],
  );

  // 3) Stale Inbox/warm EmbedWidgetFrame posts replace, patch, and single needs_input for Roamora.
  // None of them may resurrect Roamora into Pending.
  for (const data of [
    {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "replace",
      items: [{ chatKey: "env-1:t-roamora", state: "needs_input", count: 1, label: "Roamora Q" }],
    },
    {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "patch",
      items: [{ chatKey: "env-1:t-roamora", state: "needs_input", count: 1, label: "Roamora Q" }],
    },
    {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      chatKey: "env-1:t-roamora",
      state: "needs_input",
      count: 1,
      label: "Roamora Q",
    },
  ]) {
    handleEmbedWidgetMessage({
      source: inboxEmbedWin,
      origin: "https://momento.dynacom.dev",
      data,
    }, {
      iframeWindow: inboxEmbedWin,
      widgetOrigin: "https://momento.dynacom.dev",
      widgetId: "momento-dock",
      chatKey: "env-1:t-inbox",
      attentionStore: store,
      attentionFeedRegistry: feedRegistry,
    });
  }
  assert.deepEqual(
    store.getSnapshot().map((e) => e.chatKey).sort(),
    ["env-1:t-aftermath", "env-1:t-border"],
  );

  // 4) Invalid mode (e.g. "bogus") with state:"none" is rejected and does NOT clear Border Break.
  handleEmbedWidgetMessage({
    source: threadEmbedWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "bogus",
      items: [{ chatKey: "env-1:t-border", state: "none", count: 0 }],
    },
  }, {
    iframeWindow: threadEmbedWin,
    widgetOrigin: "https://momento.dynacom.dev",
    widgetId: "momento-dock",
    chatKey: "env-1:t-border",
    attentionStore: store,
    attentionFeedRegistry: feedRegistry,
  });
  assert.deepEqual(
    store.getSnapshot().map((e) => e.chatKey).sort(),
    ["env-1:t-aftermath", "env-1:t-border"],
  );

  // 5) Empty replace snapshot (even with chatKey set) never clears Border Break or Aftermath
  // because scoped embeds may emit empty replace on mount or when unauthenticated.
  handleEmbedWidgetMessage({
    source: threadEmbedWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "replace",
      chatKey: "env-1:t-border",
      items: [],
    },
  }, {
    iframeWindow: threadEmbedWin,
    widgetOrigin: "https://momento.dynacom.dev",
    widgetId: "momento-dock",
    chatKey: "env-1:t-border",
    attentionStore: store,
    attentionFeedRegistry: feedRegistry,
  });
  assert.deepEqual(
    store.getSnapshot().map((e) => e.chatKey).sort(),
    ["env-1:t-aftermath", "env-1:t-border"],
  );

  // 6) Explicit batch state:"none" clears Border Break immediately without touching Aftermath.
  handleEmbedWidgetMessage({
    source: threadEmbedWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "patch",
      items: [{ chatKey: "env-1:t-border", state: "none", count: 0 }],
    },
  }, {
    iframeWindow: threadEmbedWin,
    widgetOrigin: "https://momento.dynacom.dev",
    widgetId: "momento-dock",
    chatKey: "env-1:t-border",
    attentionStore: store,
    attentionFeedRegistry: feedRegistry,
  });
  assert.deepEqual(
    store.getSnapshot().map((e) => e.chatKey).sort(),
    ["env-1:t-aftermath"],
  );

  // 7) Explicit single state:"none" on Aftermath clears Aftermath immediately.
  handleEmbedWidgetMessage({
    source: threadEmbedWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      chatKey: "env-1:t-aftermath",
      state: "none",
      count: 0,
    },
  }, {
    iframeWindow: threadEmbedWin,
    widgetOrigin: "https://momento.dynacom.dev",
    widgetId: "momento-dock",
    chatKey: "env-1:t-aftermath",
    attentionStore: store,
    attentionFeedRegistry: feedRegistry,
  });
  assert.deepEqual(store.getSnapshot(), []);
});

test("mo-kk423f: open Momento questions roll up from settled/cancelled child to live parent or project orchestrator, match project-only items, and block settle via hasOpenPendingQuestion", () => {
  const atoms = new Map();
  const makeAtom = (initial) => {
    const atom = typeof initial === "function" ? { read: initial } : { value: initial };
    return atom;
  };
  const get = (atom) => (atom.read ? atom.read(get) : atoms.has(atom) ? atoms.get(atom) : atom.value);
  const registry = {
    set(atom, value) {
      atoms.set(atom, value);
    },
  };

  const projects = [
    {
      id: "proj-displaytap",
      name: "DisplayTap",
      workspaceRoot: "/home/Storage/Projects/repositories/DynacomSolutions/DisplayTap",
    },
    {
      id: "proj-other",
      name: "Other",
      workspaceRoot: "/home/Storage/Projects/repositories/DynacomSolutions/Other",
    },
  ];
  const displayTapOrch = {
    environmentId: "hq1",
    id: "mcp:launch:displaytap-orch-0001",
    title: "DisplayTap Orchestrator",
    projectId: "proj-displaytap",
    settledOverride: null,
    updatedAt: "2026-12-25T10:00:00Z",
    source: {},
  };
  const settledChild = {
    environmentId: "hq0",
    id: "mcp:launch:4391e10a922c7409e9f28750ae494578fdca6f32b0b9089ae6f57ab44da14f0f",
    title: "DisplayTap worker child",
    projectId: "proj-displaytap",
    settledOverride: "settled",
    delegatedFrom: {
      environmentId: "hq1",
      threadId: "mcp:launch:displaytap-orch-0001",
    },
    updatedAt: "2026-12-25T09:50:00Z",
    source: {},
  };
  const standaloneSettled = {
    environmentId: "hq0",
    id: "mcp:launch:aaaa1111bbbb2222",
    title: "Standalone settled thread",
    projectId: "proj-other",
    settledOverride: "settled",
    updatedAt: "2026-12-25T09:40:00Z",
    source: {},
  };

  const shellsAtom = makeAtom([displayTapOrch, settledChild, standaloneSettled]);
  const connectedIdsAtom = makeAtom(new Set(["hq0", "hq1"]));
  const detailAtom = makeAtom(new Map());
  const knownIdsAtom = makeAtom(new Set(["hq0", "hq1"]));
  const projectsAtom = makeAtom(projects);

  const storage = makeMemoryStorage();
  const store = createWidgetAttentionStore({ storage });

  // 1) Settled/cancelled child with t3-<hex> threadKey + project rolls up to live DisplayTap Orchestrator.
  store.applyMessage("momento-global", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        threadKey: "t3-4391e10a922c",
        project: "DynacomSolutions/DisplayTap",
        state: "needs_input",
        count: 1,
        label: "moq-fmpz103t",
      },
      {
        // Project-only item (no threadKey/href) also matches DisplayTap Orchestrator and aggregates count.
        project: "DynacomSolutions/DisplayTap",
        state: "needs_input",
        count: 2,
        label: "Project-scoped question",
      },
      {
        // Standalone settled thread with no live ancestor or live project thread still stays visible in Pending.
        environmentId: "hq0",
        threadId: "mcp:launch:aaaa1111bbbb2222",
        project: "DynacomSolutions/Other",
        state: "needs_input",
        count: 1,
        label: "Standalone open question",
      },
    ],
  });

  const pendingAtom = createTrialPendingAtom(
    makeAtom,
    registry,
    shellsAtom,
    connectedIdsAtom,
    detailAtom,
    knownIdsAtom,
    store,
    projectsAtom,
  );

  const pending = get(pendingAtom);
  const orchReq = pending.find((r) => r.ref.environmentId === "hq1" && r.ref.threadId === displayTapOrch.id);
  const standaloneReq = pending.find((r) => r.ref.environmentId === "hq0" && r.ref.threadId === standaloneSettled.id);
  assert.ok(orchReq, "settled child and project-only attention must roll up to live DisplayTap Orchestrator");
  assert.equal(orchReq.kind, "widget_attention");
  assert.equal(orchReq.count, 3, "counts from rolled-up child + project-only question aggregate on orchestrator");
  assert.ok(standaloneReq, "standalone settled thread with no live project thread must still surface in pending");
  assert.equal(
    pending.some((r) => r.ref.threadId === settledChild.id),
    false,
    "settled child should roll up to live parent instead of duplicating under child",
  );

  // hasOpenPendingQuestion blocks settling threads with open questions (by object or key).
  assert.equal(hasOpenPendingQuestion({ environmentId: "hq1", threadId: displayTapOrch.id }), true);
  assert.equal(hasOpenPendingQuestion({ environmentId: "hq0", id: standaloneSettled.id }), true);
  assert.equal(hasOpenPendingQuestion(`hq1:${displayTapOrch.id}`), true);
  assert.equal(hasOpenPendingQuestion({ environmentId: "hq0", threadId: settledChild.id }), false);
  assert.equal(hasOpenPendingQuestion(null), false);

  // Partitioning with openQuestionKeys surfaces standalone settled thread in Pending,
  // while a settled thread without openQuestionKeys stays in Settled.
  const openQuestionKeys = new Set(
    pending
      .filter((item) => item.kind === "widget_attention" || item.kind === "question")
      .map((item) => `${item.ref.environmentId}:${item.ref.threadId}`),
  );
  const part = partitionSidebarThreads({
    active: [displayTapOrch],
    settled: [settledChild, standaloneSettled],
    allThreads: [displayTapOrch, settledChild, standaloneSettled],
    projects,
    connectedEnvironmentIds: ["hq0", "hq1"],
    pendingKeys: new Set([`hq1:${displayTapOrch.id}`, `hq0:${standaloneSettled.id}`]),
    openQuestionKeys,
    sectionOrder: ["pending", "everything", "working", "snoozed", "settled"],
  });
  assert.equal(part.pendingKeys.has(`hq1:${displayTapOrch.id}`), true);
  assert.equal(part.pendingKeys.has(`hq0:${standaloneSettled.id}`), true);
  assert.deepEqual(part.settled.map((t) => t.id), [settledChild.id]);

  // Persistence preserves project on project-only items and clears on state="none".
  const hydrated = createWidgetAttentionStore({ storage });
  assert.equal(
    hydrated.getSnapshot().some((e) => !e.chatKey && !e.threadId && e.project === "DynacomSolutions/DisplayTap"),
    true,
    "project-only attention entry must persist and hydrate",
  );
  hydrated.applyMessage("momento-global", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    project: "DynacomSolutions/DisplayTap",
    state: "none",
  });
  assert.equal(
    hydrated.getSnapshot().some((e) => !e.chatKey && !e.threadId && e.project === "DynacomSolutions/DisplayTap"),
    false,
    "state=none with project clears project-only attention entry",
  );

  pendingAtom.dispose();
});

test("mo-kk423f R1: never leaks across orgs on bare repo name, never moves settled question to unrelated live thread, surfaces snoozed open question, and preserves defaultChatKey on project-only single clear", () => {
  const atoms = new Map();
  const makeAtom = (initial) => (typeof initial === "function" ? { read: initial } : { value: initial });
  const get = (atom) => (atom.read ? atom.read(get) : atoms.has(atom) ? atoms.get(atom) : atom.value);
  const registry = { set(atom, value) { atoms.set(atom, value); } };

  const projects = [
    { id: "proj-orga-kinetta", name: "kinetta", workspaceRoot: "/home/Storage/Projects/repositories/OrgA/kinetta" },
    { id: "proj-orgb-kinetta", name: "kinetta", workspaceRoot: "/home/Storage/Projects/repositories/OrgB/kinetta" },
    { id: "proj-scratch", name: "Scratch", isScratch: true },
  ];
  const orgAOrch = {
    environmentId: "hq1",
    id: "mcp:launch:orga-kinetta-orch",
    title: "kinetta Orchestrator",
    projectId: "proj-orga-kinetta",
    settledOverride: null,
    updatedAt: "2026-12-25T10:00:00Z",
    source: {},
  };
  const orgBSettled = {
    environmentId: "hq0",
    id: "mcp:launch:orgb-kinetta-child",
    title: "OrgB kinetta task",
    projectId: "proj-orgb-kinetta",
    settledOverride: "settled",
    updatedAt: "2026-12-25T09:50:00Z",
    source: {},
  };
  const orgBLiveWorker = {
    environmentId: "hq0",
    id: "mcp:launch:orgb-kinetta-live",
    title: "OrgB unrelated worker",
    projectId: "proj-orgb-kinetta",
    settledOverride: null,
    updatedAt: "2026-12-25T09:55:00Z",
    source: {},
  };
  const scratchSettled = {
    environmentId: "hq0",
    id: "mcp:launch:scratch-settled",
    title: "Settled scratch thread",
    projectId: "proj-scratch",
    settledOverride: "settled",
    updatedAt: "2026-12-25T09:40:00Z",
    source: {},
  };
  const scratchLive = {
    environmentId: "hq0",
    id: "mcp:launch:scratch-live",
    title: "Unrelated live scratch thread",
    projectId: "proj-scratch",
    settledOverride: null,
    updatedAt: "2026-12-25T09:59:00Z",
    source: {},
  };

  const shellsAtom = makeAtom([orgAOrch, orgBSettled, orgBLiveWorker, scratchSettled, scratchLive]);
  const connectedIdsAtom = makeAtom(new Set(["hq0", "hq1"]));
  const detailAtom = makeAtom(new Map());
  const knownIdsAtom = makeAtom(new Set(["hq0", "hq1"]));
  const projectsAtom = makeAtom(projects);

  const store = createWidgetAttentionStore({ storage: makeMemoryStorage() });
  store.applyMessage("momento-global", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        environmentId: "hq0",
        threadId: orgBSettled.id,
        project: "OrgB/kinetta",
        state: "needs_input",
        count: 1,
        label: "OrgB question",
      },
      {
        environmentId: "hq0",
        threadId: scratchSettled.id,
        state: "needs_input",
        count: 1,
        label: "Scratch question",
      },
    ],
  });

  const pendingAtom = createTrialPendingAtom(
    makeAtom,
    registry,
    shellsAtom,
    connectedIdsAtom,
    detailAtom,
    knownIdsAtom,
    store,
    projectsAtom,
  );
  const pending = get(pendingAtom);
  assert.equal(pending.some((r) => r.ref.threadId === orgAOrch.id), false, "OrgB question must never leak to OrgA orchestrator");
  assert.equal(pending.some((r) => r.ref.threadId === orgBLiveWorker.id), false, "OrgB settled question must not jump to unrelated live worker");
  assert.equal(pending.some((r) => r.ref.threadId === orgBSettled.id), true, "OrgB settled question must stay on its own thread");
  assert.equal(pending.some((r) => r.ref.threadId === scratchLive.id), false, "Scratch settled question must not jump to unrelated live scratch thread");
  assert.equal(pending.some((r) => r.ref.threadId === scratchSettled.id), true, "Scratch settled question must stay on its own thread");

  // Snoozed thread with open question surfaces in Pending instead of staying buried in Snoozed.
  const snoozedOrch = { ...orgAOrch, id: "mcp:launch:snoozed-orch" };
  const partSnoozed = partitionSidebarThreads({
    snoozed: [snoozedOrch],
    allThreads: [snoozedOrch],
    projects,
    connectedEnvironmentIds: ["hq1"],
    pendingKeys: new Set([`hq1:${snoozedOrch.id}`]),
    openQuestionKeys: new Set([`hq1:${snoozedOrch.id}`]),
    sectionOrder: ["pending", "everything", "working", "snoozed", "settled"],
  });
  assert.equal(partSnoozed.pendingKeys.has(`hq1:${snoozedOrch.id}`), true);
  assert.deepEqual(partSnoozed.snoozed, []);

  // Single-item message with project + defaultChatKey targets defaultChatKey (so state="none" clears the chat).
  const parsedClear = parseWidgetAttentionMessage(
    { protocol: WIDGET_PROTOCOL, type: "t3:widget_attention", project: "OrgA/kinetta", state: "none" },
    { defaultChatKey: "hq1:mcp:launch:orga-kinetta-orch" },
  );
  assert.equal(parsedClear.kind, "single");
  assert.equal(parsedClear.item.chatKey, "hq1:mcp:launch:orga-kinetta-orch");
  assert.equal(parsedClear.item.project, "OrgA/kinetta");

  pendingAtom.dispose();
});

test("mo-kk423f R2: node disconnect preserves open questions on their own thread, project-only clears spare thread-specific items, and duplicate project-only replace items sum counts", () => {
  const atoms = new Map();
  const makeAtom = (initial) => {
    const atom = typeof initial === "function" ? { read: initial } : { value: initial };
    atoms.set(atom, atom);
    return atom;
  };
  const get = (atom) => (typeof atom.read === "function" ? atom.read(get) : atom.value);
  const registry = { subscribe: () => () => {} };

  const projects = [
    { id: "proj-kin", name: "kinetta", slug: "OrgA/kinetta", workspaceRoot: "/repos/OrgA/kinetta" },
    { id: "proj-solo", name: "solo", slug: "OrgA/solo", workspaceRoot: "/repos/OrgA/solo" },
  ];
  const orchOnHq1 = {
    environmentId: "hq1",
    id: "mcp:launch:orga-kinetta-orch",
    projectId: "proj-kin",
    title: "Kinetta Orchestrator",
    source: { settled: false, archivedAt: null, projectId: "proj-kin" },
  };
  const liveWorkerOnHq0 = {
    environmentId: "hq0",
    id: "mcp:launch:kin-worker-hq0",
    projectId: "proj-kin",
    title: "Kinetta Worker",
    source: { settled: false, archivedAt: null, projectId: "proj-kin" },
  };
  const liveSoloOnHq0 = {
    environmentId: "hq0",
    id: "mcp:launch:solo-worker-hq0",
    projectId: "proj-solo",
    title: "Solo Worker",
    source: { settled: false, archivedAt: null, projectId: "proj-solo" },
  };
  const archivedOnHq0 = {
    environmentId: "hq0",
    id: "mcp:launch:kin-archived-hq0",
    projectId: "proj-kin",
    title: "Archived Worker",
    source: { settled: false, archivedAt: "2026-12-25T10:00:00Z", projectId: "proj-kin" },
  };

  const shellsAtom = makeAtom([orchOnHq1, liveWorkerOnHq0, liveSoloOnHq0, archivedOnHq0]);
  // hq0 is temporarily disconnected, but still in known environments.
  const connectedIdsAtom = makeAtom(["hq1"]);
  const knownIdsAtom = makeAtom(["hq0", "hq1"]);
  const detailAtom = () => makeAtom(null);
  const projectsAtom = makeAtom(projects);

  const store = createWidgetAttentionStore({ storage: makeMemoryStorage() });
  store.applyMessage("momento-global", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        environmentId: "hq0",
        threadId: liveWorkerOnHq0.id,
        project: "OrgA/kinetta",
        state: "needs_input",
        count: 1,
        label: "Worker Q",
      },
      {
        environmentId: "hq0",
        threadId: liveSoloOnHq0.id,
        project: "OrgA/solo",
        state: "needs_input",
        count: 1,
        label: "Solo Q",
      },
      {
        environmentId: "hq0",
        threadId: archivedOnHq0.id,
        project: "OrgA/kinetta",
        state: "needs_input",
        count: 1,
        label: "Archived Q",
      },
    ],
  });

  const pendingAtom = createTrialPendingAtom(
    makeAtom,
    registry,
    shellsAtom,
    connectedIdsAtom,
    detailAtom,
    knownIdsAtom,
    store,
    projectsAtom,
  );
  const pendingDisconnected = get(pendingAtom);
  // 1) Live unsettled threads on disconnected-but-known hq0 MUST stay on their own threads
  //    (neither disappear nor jump to hq1 orchestrator).
  assert.equal(
    pendingDisconnected.some((r) => r.ref.threadId === liveWorkerOnHq0.id),
    true,
    "disconnected live worker keeps its own question",
  );
  assert.equal(
    pendingDisconnected.some((r) => r.ref.threadId === liveSoloOnHq0.id),
    true,
    "disconnected solo thread with no orchestrator stays in Pending",
  );
  // 2) Archived thread on disconnected hq0 is still detected via archivedAt and rolls up to hq1 orchestrator.
  assert.equal(
    pendingDisconnected.some((r) => r.ref.threadId === archivedOnHq0.id),
    false,
    "archived thread on disconnected node does not stay directly",
  );
  assert.equal(
    pendingDisconnected.some((r) => r.ref.threadId === orchOnHq1.id),
    true,
    "archived thread on disconnected node rolls up to live orchestrator",
  );

  // Reconnecting hq0 keeps identical ownership for the live threads.
  connectedIdsAtom.value = ["hq0", "hq1"];
  const pendingReconnected = get(pendingAtom);
  assert.equal(pendingReconnected.some((r) => r.ref.threadId === liveWorkerOnHq0.id), true);
  assert.equal(pendingReconnected.some((r) => r.ref.threadId === liveSoloOnHq0.id), true);
  assert.equal(pendingReconnected.some((r) => r.ref.threadId === orchOnHq1.id), true);
  pendingAtom.dispose();

  // 3) Project-only state:"none" patch clears ONLY project-only entries and spares thread-specific items.
  const store2 = createWidgetAttentionStore({ storage: makeMemoryStorage() });
  store2.applyMessage("momento-global", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { chatKey: "hq0:t1", project: "OrgA/kin", state: "needs_input", count: 1, label: "Thread Q" },
      { project: "OrgA/kin", state: "needs_input", count: 1, label: "Project Q1" },
      { project: "OrgA/kin", state: "needs_input", count: 2, label: "Project Q2" },
    ],
  });
  const snapBefore = store2.getSnapshot();
  const projectOnlyBefore = snapBefore.find((e) => !e.chatKey && !e.threadId && e.project === "OrgA/kin");
  assert.equal(projectOnlyBefore?.count, 3, "duplicate project-only items in replace sum their counts");

  store2.applyMessage("momento-global", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "patch",
    items: [{ project: "OrgA/kin", state: "none", count: 0 }],
  });
  const snapAfter = store2.getSnapshot();
  assert.equal(snapAfter.length, 1, "project-only clear removes project-only entry but keeps thread-specific entry");
  assert.equal(snapAfter[0].chatKey, "hq0:t1");
});

test("mo-kk423f R3: orchestrator/parent node disconnect preserves rolled-up and project-only questions, and replace only sums project-only duplicates without cap", () => {
  const atoms = new Map();
  const makeAtom = (initial) => {
    const atom = typeof initial === "function" ? { read: initial } : { value: initial };
    atoms.set(atom, atom.value);
    return atom;
  };
  const get = (atom) => (typeof atom.read === "function" ? atom.read(get) : atom.value);
  const registry = { subscribe: () => () => {} };

  const projects = [
    { id: "proj-alpha", name: "alpha", slug: "OrgA/alpha", workspaceRoot: "/repos/OrgA/alpha" },
    { id: "proj-beta", name: "beta", slug: "OrgA/beta", workspaceRoot: "/repos/OrgA/beta" },
    { id: "proj-gamma", name: "gamma", slug: "OrgA/gamma", workspaceRoot: "/repos/OrgA/gamma" },
  ];

  // Alpha: single orchestrator on disconnected-but-known hq0 + archived child on hq1 + settled child on hq1
  const alphaOrchHq0 = {
    environmentId: "hq0",
    id: "mcp:launch:alpha-orch-hq0",
    projectId: "proj-alpha",
    title: "Alpha Orchestrator",
    createdAt: "2026-12-25T10:00:00Z",
    source: { settled: false, archivedAt: null, projectId: "proj-alpha" },
  };
  const alphaArchivedOrchHq0 = {
    environmentId: "hq0",
    id: "mcp:launch:alpha-archived-orch-hq0",
    projectId: "proj-alpha",
    title: "Alpha Orchestrator",
    createdAt: "2026-12-25T12:00:00Z",
    source: { settled: false, archivedAt: "2026-12-25T12:05:00Z", projectId: "proj-alpha" },
  };
  const alphaArchivedChildHq1 = {
    environmentId: "hq1",
    id: "mcp:launch:alpha-archived-child-hq1",
    projectId: "proj-alpha",
    title: "Alpha Archived Child",
    source: { settled: false, archivedAt: "2026-12-25T11:00:00Z", projectId: "proj-alpha" },
  };
  const alphaSettledChildHq1 = {
    environmentId: "hq1",
    id: "mcp:launch:alpha-settled-child-hq1",
    projectId: "proj-alpha",
    title: "Alpha Settled Child",
    source: { settledOverride: "settled", archivedAt: null, projectId: "proj-alpha" },
  };

  // Beta: newer orchestrator on disconnected hq0 + older orchestrator on connected hq1
  const betaOrchHq0Newer = {
    environmentId: "hq0",
    id: "mcp:launch:beta-orch-hq0",
    projectId: "proj-beta",
    title: "Beta Orchestrator",
    createdAt: "2026-12-25T11:00:00Z",
    source: { settled: false, archivedAt: null, projectId: "proj-beta" },
  };
  const betaOrchHq1Older = {
    environmentId: "hq1",
    id: "mcp:launch:beta-orch-hq1",
    projectId: "proj-beta",
    title: "Beta Orchestrator",
    createdAt: "2026-12-25T09:00:00Z",
    source: { settled: false, archivedAt: null, projectId: "proj-beta" },
  };

  // Gamma: live parent on disconnected hq0, settled child on hq1 with lineage to hq0 parent, plus orchestrator on hq1
  const gammaParentHq0 = {
    environmentId: "hq0",
    id: "mcp:launch:gamma-parent-hq0",
    projectId: "proj-gamma",
    title: "Gamma Feature Driver",
    source: { settled: false, archivedAt: null, projectId: "proj-gamma" },
  };
  const gammaSettledChildHq1 = {
    environmentId: "hq1",
    id: "mcp:launch:gamma-settled-child-hq1",
    projectId: "proj-gamma",
    title: "Gamma Subtask",
    source: {
      settledOverride: "settled",
      archivedAt: null,
      projectId: "proj-gamma",
      delegatedFrom: { environmentId: "hq0", threadId: gammaParentHq0.id },
    },
  };
  const gammaOrchHq1 = {
    environmentId: "hq1",
    id: "mcp:launch:gamma-orch-hq1",
    projectId: "proj-gamma",
    title: "Gamma Orchestrator",
    source: { settled: false, archivedAt: null, projectId: "proj-gamma" },
  };

  const shellsAtom = makeAtom([
    alphaOrchHq0,
    alphaArchivedOrchHq0,
    alphaArchivedChildHq1,
    alphaSettledChildHq1,
    betaOrchHq0Newer,
    betaOrchHq1Older,
    gammaParentHq0,
    gammaSettledChildHq1,
    gammaOrchHq1,
  ]);
  // hq0 is disconnected, but still in known environments.
  const connectedIdsAtom = makeAtom(["hq1"]);
  const knownIdsAtom = makeAtom(["hq0", "hq1"]);
  const detailAtom = () => makeAtom(null);
  const projectsAtom = makeAtom(projects);

  const store = createWidgetAttentionStore({ storage: makeMemoryStorage() });
  store.applyMessage("momento-global", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { project: "OrgA/alpha", state: "needs_input", count: 1, label: "Alpha Project Q" },
      { environmentId: "hq1", threadId: alphaArchivedChildHq1.id, project: "OrgA/alpha", state: "needs_input", count: 1, label: "Alpha Archived Q" },
      { environmentId: "hq1", threadId: alphaSettledChildHq1.id, project: "OrgA/alpha", state: "needs_input", count: 1, label: "Alpha Settled Q" },
      { project: "OrgA/beta", state: "needs_input", count: 1, label: "Beta Project Q" },
      { environmentId: "hq1", threadId: gammaSettledChildHq1.id, project: "OrgA/gamma", state: "needs_input", count: 1, label: "Gamma Child Q" },
    ],
  });

  const pendingAtom = createTrialPendingAtom(
    makeAtom,
    registry,
    shellsAtom,
    connectedIdsAtom,
    detailAtom,
    knownIdsAtom,
    store,
    projectsAtom,
  );
  const pending = get(pendingAtom);
  const pendingIds = new Set(pending.map((r) => `${r.ref.environmentId}:${r.ref.threadId}`));

  // Alpha: project-only, archived child, and settled child all roll up to live alphaOrchHq0 (skipping archived alphaArchivedOrchHq0).
  assert.equal(pendingIds.has(`hq0:${alphaOrchHq0.id}`), true, "alpha questions stay on disconnected-but-known hq0 orchestrator");
  assert.equal(pendingIds.has(`hq0:${alphaArchivedOrchHq0.id}`), false, "archived orchestrator on disconnected node is skipped via archivedAt");
  assert.equal(pendingIds.has(`hq1:${alphaSettledChildHq1.id}`), false, "settled child rolls up to hq0 orchestrator instead of staying on hq1");

  // Beta: stays on newer hq0 orchestrator instead of jumping to older hq1 orchestrator.
  assert.equal(pendingIds.has(`hq0:${betaOrchHq0Newer.id}`), true, "beta project-only question stays on newer hq0 orchestrator");
  assert.equal(pendingIds.has(`hq1:${betaOrchHq1Older.id}`), false, "beta project-only question does not jump to hq1 orchestrator");

  // Gamma: settled child rolls up to its live parent on hq0, not the hq1 orchestrator.
  assert.equal(pendingIds.has(`hq0:${gammaParentHq0.id}`), true, "gamma settled child rolls up to live parent on disconnected hq0");
  assert.equal(pendingIds.has(`hq1:${gammaOrchHq1.id}`), false, "gamma settled child does not jump to hq1 orchestrator");

  pendingAtom.dispose();

  // Duplicate thread-specific items in replace do NOT sum counts, and project-only sums are not arbitrarily capped at 999.
  const store2 = createWidgetAttentionStore({ storage: makeMemoryStorage() });
  store2.applyMessage("momento-global", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { chatKey: "hq0:t1", state: "needs_input", count: 2, label: "First" },
      { chatKey: "hq0:t1", state: "needs_input", count: 2, label: "Second" },
      { project: "OrgA/large", state: "needs_input", count: 1500, label: "Big 1" },
      { project: "OrgA/large", state: "needs_input", count: 5, label: "Big 2" },
    ],
  });
  const snap = store2.getSnapshot();
  const threadEntry = snap.find((e) => e.chatKey === "hq0:t1");
  const largeProjectEntry = snap.find((e) => !e.chatKey && !e.threadId && e.project === "OrgA/large");
  assert.equal(threadEntry?.count, 2, "duplicate thread-specific entries in replace do not double-count");
  assert.equal(threadEntry?.label, "Second", "duplicate thread-specific entries keep last label");
  assert.equal(largeProjectEntry?.count, 1505, "project-only sums are not arbitrarily capped at 999");
});

test("mo-6do47f: pending atom preserves shell hasPendingUserInput/hasPendingApprovals before projection loads and parses nested delegatedFrom", () => {
  const atomStore = new Map();
  const makeAtom = (val) => {
    const token = { val };
    if (typeof val === "function") {
      token.fn = val;
    }
    atomStore.set(token, typeof val === "function" ? null : val);
    return token;
  };
  const registry = {
    get: (token) => (token.fn ? token.fn(registry.get) : atomStore.get(token)),
    set: (token, val) => { atomStore.set(token, val); },
  };
  const attention = createWidgetAttentionStore({ storage: makeMemoryStorage() });
  const shellsAtom = makeAtom([
    {
      environmentId: "hq1",
      id: "orch-gamma",
      title: "Gamma Orchestrator",
      projectId: "proj-gamma-hq1",
      updatedAt: 1000,
      source: { archivedAt: null },
    },
    {
      environmentId: "hq0",
      id: "mcp:launch:g-1",
      title: "Gamma remote worker",
      projectId: "proj-gamma-hq0",
      hasPendingUserInput: true,
      updatedAt: 2000,
      source: {
        archivedAt: null,
        metadata: { delegatedFrom: { parentEnvironmentId: "hq1", parentThreadId: "orch-gamma" } },
      },
    },
    {
      environmentId: "hq0",
      id: "mcp:launch:g-2",
      title: "Gamma settled child",
      projectId: "proj-gamma-hq0",
      updatedAt: 3000,
      source: {
        archivedAt: null,
        settledOverride: "settled",
        lineage: { delegatedFrom: "hq1:orch-gamma" },
      },
    },
  ]);
  const connectedAtom = makeAtom(["hq0", "hq1"]);
  const knownAtom = makeAtom(["hq0", "hq1"]);
  const detailAtom = () => makeAtom(null);
  const projectsAtom = makeAtom([
    { id: "proj-gamma-hq1", environmentId: "hq1", name: "Gamma", workspaceRoot: "/home/Storage/Projects/repositories/ExampleOrg/Gamma" },
    { id: "proj-gamma-hq0", environmentId: "hq0", name: "Gamma", workspaceRoot: "/home/Storage/Projects/repositories/ExampleOrg/Gamma" },
  ]);

  const pendingAtom = createTrialPendingAtom(
    makeAtom,
    registry,
    shellsAtom,
    connectedAtom,
    detailAtom,
    knownAtom,
    attention,
    projectsAtom,
  );

  // Worker g-1 has hasPendingUserInput=true with no loaded projection yet -> must appear in Pending.
  const first = registry.get(pendingAtom);
  assert.equal(first.some((r) => r.threadKey === "hq0:mcp:launch:g-1" && r.kind === "question"), true);

  // Open Momento question on settled worker g-2 with lineage.delegatedFrom string -> rolls up to hq1:orch-gamma.
  attention.applyMessage("feed:mo-6do47f", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        chatKey: "hq0:mcp:launch:g-2",
        state: "needs_input",
        count: 1,
        label: "Question on settled child",
      },
    ],
  });
  const second = registry.get(pendingAtom);
  assert.equal(second.some((r) => r.threadKey === "hq1:orch-gamma" && r.kind === "widget_attention"), true);
  assert.equal(second.some((r) => r.threadKey === "hq0:mcp:launch:g-1" && r.kind === "question"), true);

  // M2: Synthetic shell-pending entry must NOT trigger hasOpenPendingQuestion (never blocks settle).
  assert.equal(hasOpenPendingQuestion("hq0:mcp:launch:g-1"), false);
  assert.equal(hasOpenPendingQuestion({ environmentId: "hq0", threadId: "mcp:launch:g-1" }), false);
  // Real widget_attention rolled up to hq1:orch-gamma DOES block settle.
  assert.equal(hasOpenPendingQuestion("hq1:orch-gamma"), true);

  // M2: Flipping hasPendingUserInput from true -> false clears synthetic entry immediately (no ghost).
  registry.set(shellsAtom, [
    ...registry.get(shellsAtom).map((s) => (
      s.id === "mcp:launch:g-1" ? { ...s, hasPendingUserInput: false } : s
    )),
    // Settled thread with stale hasPendingUserInput flag must NOT get a synthetic entry.
    {
      environmentId: "hq0",
      id: "mcp:launch:g-settled-flag",
      title: "Settled with stale flag",
      projectId: "proj-gamma-hq0",
      hasPendingUserInput: true,
      settledOverride: "settled",
      updatedAt: 4000,
      source: { archivedAt: null, settledOverride: "settled" },
    },
  ]);
  const third = registry.get(pendingAtom);
  assert.equal(third.some((r) => r.threadKey === "hq0:mcp:launch:g-1"), false, "synthetic flag entry clears when flag flips off");
  assert.equal(third.some((r) => r.threadKey === "hq0:mcp:launch:g-settled-flag"), false, "settled thread gets no synthetic entry");
  pendingAtom.dispose?.();
});
