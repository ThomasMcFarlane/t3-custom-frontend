import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  buildVoiceStateMessage,
  buildVoiceTranscriptMessage,
  createVoiceDockStore,
  isMainComposerEditableElement,
  isVoiceDockPhase,
  parseVoiceRequestMessage,
  parseVoiceTargetMessage,
} from "../src/voice-dock.mjs";
import {
  ComposerWidgetSlot,
  VOICE_JOIN_MEDIA_QUERY,
  buildWidgetContextMessage,
  createEmbedWidgetStateCache,
  createViewportJoinStore,
  handleEmbedWidgetMessage,
  normalisePinnedWidget,
  parseWidgetStateMessage,
} from "../src/composer-widget-slot.mjs";
import { RightPanelSurfaceFrame, handleRightPanelMessage } from "../src/right-panel-slot.mjs";

function makeFakeWindow() {
  const posted = [];
  return {
    closed: false,
    posted,
    postMessage(payload, origin) {
      posted.push({ payload, origin });
    },
  };
}

function makeFakeDoc() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event) {
      for (const fn of listeners.get(type) ?? []) {
        fn(event);
      }
    },
  };
}

function makeFakeElement({
  tagName = "DIV",
  contentEditable = "",
  isContentEditable = false,
  role = null,
  inWidgetSlot = false,
  inWarmEmbed = false,
  inComposer = false,
} = {}) {
  return {
    tagName,
    contentEditable,
    isContentEditable,
    getAttribute(attr) {
      if (attr === "role") return role;
      if (attr === "contenteditable") return contentEditable || null;
      return null;
    },
    closest(selector) {
      if (selector.includes("t3-composer-widget-slot") && inWidgetSlot) return {};
      if (selector.includes("t3-warm-embed-item") && inWarmEmbed) return {};
      if (selector.includes("chat-composer") && inComposer) return {};
      return null;
    },
  };
}

function makeFakeReact() {
  const cleanups = [];
  const stateSlots = [];
  let cursor = 0;

  return {
    reset() {
      cursor = 0;
    },
    cleanupAll() {
      while (cleanups.length > 0) {
        cleanups.pop()?.();
      }
    },
    useState(initial) {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = typeof initial === "function" ? initial() : initial;
      }
      const setState = (next) => {
        stateSlots[idx] = typeof next === "function" ? next(stateSlots[idx]) : next;
      };
      return [stateSlots[idx], setState];
    },
    useRef(initial) {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = { current: initial };
      }
      return stateSlots[idx];
    },
    useCallback(fn) {
      return fn;
    },
    useMemo(fn) {
      return fn();
    },
    useEffect(fn) {
      const cleanup = fn();
      if (typeof cleanup === "function") cleanups.push(cleanup);
    },
    useLayoutEffect(fn) {
      const cleanup = fn();
      if (typeof cleanup === "function") cleanups.push(cleanup);
    },
    useSyncExternalStore(_sub, getSnap) {
      return getSnap();
    },
  };
}

function jsx(type, props, key) {
  return { type, props, key };
}

test("mo-xaky5p: protocol parsers validate t3:voice_target, t3:voice_request, and build t3:voice_transcript", () => {
  assert.deepEqual(
    parseVoiceTargetMessage({
      protocol: "t3.widget.v1",
      type: "t3:voice_target",
      active: true,
      targetId: "question-1",
      label: "Question 1",
    }),
    { active: true, targetId: "question-1", label: "Question 1" },
  );
  assert.deepEqual(
    parseVoiceTargetMessage({
      protocol: "t3.widget.v1",
      type: "t3:voice_target",
      active: false,
      targetId: "question-1",
    }),
    { active: false, targetId: "question-1", label: null },
  );
  assert.equal(parseVoiceTargetMessage({ protocol: "other", type: "t3:voice_target", active: true, targetId: "q" }), null);
  assert.equal(parseVoiceTargetMessage({ protocol: "t3.widget.v1", type: "t3:voice_target", active: "yes", targetId: "q" }), null);
  assert.equal(parseVoiceTargetMessage({ protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "" }), null);

  assert.deepEqual(
    parseVoiceRequestMessage({
      protocol: "t3.widget.v1",
      type: "t3:voice_request",
      action: "toggle",
      targetId: "question-1",
    }),
    { action: "toggle", targetId: "question-1", label: null },
  );
  assert.deepEqual(
    parseVoiceRequestMessage({
      protocol: "t3.widget.v1",
      type: "t3:voice_request",
      action: "start",
      targetId: "question-2",
    }),
    { action: "start", targetId: "question-2", label: null },
  );
  assert.deepEqual(
    parseVoiceRequestMessage({
      protocol: "t3.widget.v1",
      type: "t3:voice_request",
      action: "stop",
      targetId: "question-2",
    }),
    { action: "stop", targetId: "question-2", label: null },
  );
  assert.equal(parseVoiceRequestMessage({ protocol: "t3.widget.v1", type: "t3:voice_request", action: "cancel", targetId: "q" }), null);
  assert.equal(parseVoiceRequestMessage({ protocol: "t3.widget.v1", type: "t3:voice_request", action: "start", targetId: "" }), null);

  assert.deepEqual(
    buildVoiceTranscriptMessage({ targetId: "question-1", text: "Hello world", final: true }),
    {
      protocol: "t3.widget.v1",
      type: "t3:voice_transcript",
      targetId: "question-1",
      text: "Hello world",
      mode: "insert",
      final: true,
    },
  );
  assert.deepEqual(
    buildVoiceTranscriptMessage({ targetId: "question-1", text: "Hel", final: false }),
    {
      protocol: "t3.widget.v1",
      type: "t3:voice_transcript",
      targetId: "question-1",
      text: "Hel",
      mode: "insert",
      final: false,
    },
  );

  assert.equal(isVoiceDockPhase("recording", false), true);
  assert.equal(isVoiceDockPhase("transcribing", false), true);
  assert.equal(isVoiceDockPhase("post-processing", false), true);
  assert.equal(isVoiceDockPhase("error", false), true);
  assert.equal(isVoiceDockPhase("idle", false), false);
  assert.equal(isVoiceDockPhase("idle", true), true);
});

test("mo-xaky5p: createVoiceDockStore tracks dock host, voice active state, and notifies subscribers", () => {
  const store = createVoiceDockStore({ documentImpl: null });
  const fakeNode = { id: "voice-dock-el" };
  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });

  assert.equal(store.isVoiceDockActive("env:t1"), false);
  assert.equal(store.getDockHost("env:t1"), null);

  store.setVoiceDockActive("env:t1", true);
  assert.equal(store.isVoiceDockActive("env:t1"), true);
  assert.equal(notifications, 1);

  store.registerDockHost("env:t1", fakeNode);
  assert.equal(store.getDockHost("env:t1"), fakeNode);
  assert.equal(notifications, 2);

  store.registerDockHost("env:t1", null);
  assert.equal(store.getDockHost("env:t1"), null);
  assert.equal(notifications, 3);

  store.setVoiceDockActive("env:t1", false);
  assert.equal(store.isVoiceDockActive("env:t1"), false);
  unsub();
  store.reset();
});

test("mo-xaky5p: iframe voice target lifecycle, transcript routing, mic requests, and clean return to main composer", () => {
  const doc = makeFakeDoc();
  const store = createVoiceDockStore({ documentImpl: doc });
  const iframeWin = makeFakeWindow();
  const origin = "https://momento.example.test";
  let phase = "idle";
  const calls = [];

  const disposeController = store.registerVoiceController("env:t1", {
    getPhase: () => phase,
    start: () => {
      calls.push("start");
      phase = "recording";
    },
    stop: () => {
      calls.push("stop");
      phase = "idle";
    },
    cancel: () => {
      calls.push("cancel");
      phase = "idle";
    },
  });

  // No active target -> routeTranscript returns false so main composer receives text.
  assert.equal(store.routeTranscript("hello main", { chatKey: "env:t1", final: true }), false);

  // Activate target via t3:voice_target.
  assert.equal(
    store.handleVoiceTargetMessage(
      { protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "q-1", label: "Deploy target" },
      { iframeWindow: iframeWin, origin, chatKey: "env:t1", surface: "composer-embed" },
    ),
    true,
  );
  assert.equal(store.getActiveVoiceTarget()?.targetId, "q-1");
  assert.equal(store.getActiveVoiceTarget()?.label, "Deploy target");

  // Trigger toggle (starts recording while keeping target active).
  assert.deepEqual(
    store.handleVoiceRequestMessage(
      { protocol: "t3.widget.v1", type: "t3:voice_request", action: "toggle", targetId: "q-1" },
      { iframeWindow: iframeWin, origin, chatKey: "env:t1", surface: "composer-embed" },
    ),
    { handled: true, ok: true, action: "toggle", targetId: "q-1" },
  );
  assert.deepEqual(calls, ["start"]);
  assert.equal(store.getActiveVoiceTarget()?.targetId, "q-1");

  // Route interim and final transcripts -> delivered to exact origin, never "*".
  assert.equal(store.routeTranscript("production", { chatKey: "env:t1", final: false }), true);
  assert.equal(store.routeTranscript("production eu3", { chatKey: "env:t1", final: true }), true);
  assert.deepEqual(iframeWin.posted, [
    {
      origin,
      payload: {
        protocol: "t3.widget.v1",
        type: "t3:voice_transcript",
        targetId: "q-1",
        text: "production",
        mode: "insert",
        final: false,
      },
    },
    {
      origin,
      payload: {
        protocol: "t3.widget.v1",
        type: "t3:voice_transcript",
        targetId: "q-1",
        text: "production eu3",
        mode: "insert",
        final: true,
      },
    },
  ]);

  // End session emits clean t3:voice_state idle signal.
  assert.equal(store.endVoiceSession("env:t1", { phase: "idle", reason: "completed" }), true);
  assert.deepEqual(iframeWin.posted.at(-1), {
    origin,
    payload: {
      protocol: "t3.widget.v1",
      type: "t3:voice_state",
      targetId: "q-1",
      phase: "idle",
      reason: "completed",
    },
  });

  // Toggle again while recording -> calls stop.
  assert.deepEqual(
    store.handleVoiceRequestMessage(
      { protocol: "t3.widget.v1", type: "t3:voice_request", action: "toggle", targetId: "q-1" },
      { iframeWindow: iframeWin, origin, chatKey: "env:t1", surface: "composer-embed" },
    ),
    { handled: true, ok: true, action: "toggle", targetId: "q-1" },
  );
  assert.deepEqual(calls, ["start", "stop"]);

  // (a) Clear when iframe sends active: false.
  assert.equal(
    store.handleVoiceTargetMessage(
      { protocol: "t3.widget.v1", type: "t3:voice_target", active: false, targetId: "q-1" },
      { iframeWindow: iframeWin, origin, chatKey: "env:t1", surface: "composer-embed" },
    ),
    true,
  );
  assert.equal(store.getActiveVoiceTarget(), null);
  assert.equal(store.routeTranscript("back to main", { chatKey: "env:t1", final: true }), false);

  // (b) Clear when focus returns to main composer textarea/contenteditable.
  store.handleVoiceTargetMessage(
    { protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "q-2" },
    { iframeWindow: iframeWin, origin, chatKey: "env:t1", surface: "composer-embed" },
  );
  // Focus inside widget slot must NOT clear.
  doc.dispatch("focusin", { target: makeFakeElement({ tagName: "TEXTAREA", inWidgetSlot: true }) });
  assert.equal(store.getActiveVoiceTarget()?.targetId, "q-2");
  // Focus inside main composer ProseMirror/contenteditable MUST clear.
  doc.dispatch("focusin", {
    target: makeFakeElement({ tagName: "DIV", isContentEditable: true, role: "textbox", inComposer: true }),
  });
  assert.equal(store.getActiveVoiceTarget(), null);

  // (c) Clear bottom-pill target on thread switch, while right-panel target survives thread switch.
  store.handleVoiceTargetMessage(
    { protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "q-3" },
    { iframeWindow: iframeWin, origin, chatKey: "env:t1", surface: "composer-embed" },
  );
  store.clearBottomPillTargetForThreadSwitch("env:t2");
  assert.equal(store.getActiveVoiceTarget(), null);

  const panelWin = makeFakeWindow();
  store.handleVoiceTargetMessage(
    { protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "panel-q" },
    { iframeWindow: panelWin, origin, chatKey: "env:t1", panelId: "momento-panel", surface: "right-panel" },
  );
  store.clearBottomPillTargetForThreadSwitch("env:t2");
  assert.equal(store.getActiveVoiceTarget()?.targetId, "panel-q");

  // (d) Clear when target iframe unmounts.
  store.clearTargetForIframe(panelWin);
  assert.equal(store.getActiveVoiceTarget(), null);

  // Reject unsafe origins ("*", "null").
  assert.equal(
    store.handleVoiceTargetMessage(
      { protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "bad" },
      { iframeWindow: iframeWin, origin: "*", chatKey: "env:t1" },
    ),
    false,
  );
  assert.equal(store.getActiveVoiceTarget(), null);

  disposeController();
  store.reset();
});

test("mo-xaky5p: handleEmbedWidgetMessage and handleRightPanelMessage verify exact source and origin for voice messages", async () => {
  const store = createVoiceDockStore({ documentImpl: null });
  const iframeWin = makeFakeWindow();
  const wrongWin = makeFakeWindow();
  const origin = "https://momento.example.test";
  const calls = [];
  store.registerVoiceController("env:t1", {
    getPhase: () => "idle",
    start: () => calls.push("start"),
    stop: () => calls.push("stop"),
  });

  // Wrong source -> ignored.
  assert.equal(
    handleEmbedWidgetMessage(
      {
        source: wrongWin,
        origin,
        data: { protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "q-1" },
      },
      {
        iframeWindow: iframeWin,
        widgetOrigin: origin,
        chatKey: "env:t1",
        voiceDockStore: store,
      },
    ),
    false,
  );
  assert.equal(store.getActiveVoiceTarget(), null);

  // Wrong origin -> ignored.
  assert.equal(
    handleEmbedWidgetMessage(
      {
        source: iframeWin,
        origin: "https://evil.example.test",
        data: { protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "q-1" },
      },
      {
        iframeWindow: iframeWin,
        widgetOrigin: origin,
        chatKey: "env:t1",
        voiceDockStore: store,
      },
    ),
    false,
  );
  assert.equal(store.getActiveVoiceTarget(), null);

  // Pinned / untrusted embed (allowVoice omitted or false) -> rejected for both target and request.
  assert.equal(
    handleEmbedWidgetMessage(
      {
        source: iframeWin,
        origin,
        data: { protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "q-untrusted" },
      },
      {
        iframeWindow: iframeWin,
        widgetOrigin: origin,
        chatKey: "env:t1",
        voiceDockStore: store,
      },
    ),
    false,
  );
  assert.equal(
    handleEmbedWidgetMessage(
      {
        source: iframeWin,
        origin,
        data: { protocol: "t3.widget.v1", type: "t3:voice_request", action: "start", targetId: "q-untrusted" },
      },
      {
        iframeWindow: iframeWin,
        widgetOrigin: origin,
        chatKey: "env:t1",
        allowVoice: false,
        voiceDockStore: store,
      },
    ),
    false,
  );
  assert.equal(store.getActiveVoiceTarget(), null);
  assert.deepEqual(calls, []);

  // Valid source + origin + allowVoice: true on EmbedWidgetFrame -> activates target and triggers start.
  assert.equal(
    handleEmbedWidgetMessage(
      {
        source: iframeWin,
        origin,
        data: { protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "q-1", label: "Answer" },
      },
      {
        iframeWindow: iframeWin,
        widgetOrigin: origin,
        chatKey: "env:t1",
        allowVoice: true,
        voiceDockStore: store,
      },
    ),
    true,
  );
  assert.equal(store.getActiveVoiceTarget()?.targetId, "q-1");
  assert.equal(
    handleEmbedWidgetMessage(
      {
        source: iframeWin,
        origin,
        data: { protocol: "t3.widget.v1", type: "t3:voice_request", action: "start", targetId: "q-1" },
      },
      {
        iframeWindow: iframeWin,
        widgetOrigin: origin,
        chatKey: "env:t1",
        allowVoice: true,
        voiceDockStore: store,
      },
    ),
    true,
  );
  assert.deepEqual(calls, ["start"]);

  // Valid source + origin on RightPanelSurfaceFrame -> switches target to right panel.
  const panelWin = makeFakeWindow();
  assert.equal(
    await handleRightPanelMessage(
      {
        source: panelWin,
        origin,
        data: { protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "rp-1" },
      },
      {
        iframe: { contentWindow: panelWin },
        expectedOrigin: origin,
        chatKey: "env:t1",
        widgetId: "momento",
        voiceDockStore: store,
      },
    ),
    true,
  );
  assert.equal(store.getActiveVoiceTarget()?.targetId, "rp-1");
  assert.equal(store.getActiveVoiceTarget()?.surface, "right-panel");
  assert.equal(store.getActiveVoiceTarget()?.panelId, "momento");

  store.reset();
});

test("mo-xaky5p: ComposerWidgetSlot renders unified shared pill with voice dock on right, including when widgets are empty", () => {
  const voiceDockStore = createVoiceDockStore({ documentImpl: null });
  const emptyPinnedStore = {
    subscribe: () => () => {},
    getForChat: () => [],
    unpin: () => {},
  };
  const emptyRuntimeConfig = {
    subscribe: () => () => {},
    getSnapshot: () => [],
  };
  const themeStore = {
    subscribe: () => () => {},
    getSnapshot: () => "dark",
  };

  // 1. Voice inactive + no widgets -> returns null (no dead gap).
  const React1 = makeFakeReact();
  const inactiveEmpty = ComposerWidgetSlot({
    React: React1,
    jsx,
    chatKey: "env:t1",
    environmentId: "env",
    threadId: "t1",
    pinnedStore: emptyPinnedStore,
    runtimeConfigStore: emptyRuntimeConfig,
    themeStore,
    voiceDockStore,
  });
  assert.equal(inactiveEmpty, null);
  React1.cleanupAll();

  // 2. Voice active + no widgets -> renders shared slot with data-has-widgets="false" and voice dock host.
  voiceDockStore.setVoiceDockActive("env:t1", true);
  const React2 = makeFakeReact();
  const activeEmpty = ComposerWidgetSlot({
    React: React2,
    jsx,
    chatKey: "env:t1",
    environmentId: "env",
    threadId: "t1",
    pinnedStore: emptyPinnedStore,
    runtimeConfigStore: emptyRuntimeConfig,
    themeStore,
    voiceDockStore,
  });
  assert.ok(activeEmpty);
  assert.equal(activeEmpty.props["data-voice-dock-active"], "true");
  assert.equal(activeEmpty.props["data-has-widgets"], "false");
  assert.equal(activeEmpty.props["data-has-visible"], "true");
  assert.equal(activeEmpty.props.children.length, 2);
  assert.equal(activeEmpty.props.children[0].props.className, "t3-composer-pill-widgets");
  assert.equal(activeEmpty.props.children[0].props["data-has-widgets"], "false");
  assert.equal(activeEmpty.props.children[1].props.className, "t3-composer-voice-dock");
  assert.equal(activeEmpty.props.children[1].props["data-t3-voice-dock-slot"], "env:t1");
  React2.cleanupAll();

  // 3. Voice active + visible widget -> renders both widgets on left and voice dock on right inside one unified pill.
  const widgetPinnedStore = {
    subscribe: () => () => {},
    getForChat: () => [
      { widgetId: "momento-pill", kind: "url", url: "https://momento.example.test/pill", title: "Momento" },
    ],
    unpin: () => {},
  };
  const React3 = makeFakeReact();
  const activeWithWidget = ComposerWidgetSlot({
    React: React3,
    jsx,
    chatKey: "env:t1",
    environmentId: "env",
    threadId: "t1",
    pinnedStore: widgetPinnedStore,
    runtimeConfigStore: emptyRuntimeConfig,
    themeStore,
    voiceDockStore,
  });
  assert.ok(activeWithWidget);
  assert.equal(activeWithWidget.props["data-voice-dock-active"], "true");
  assert.equal(activeWithWidget.props["data-has-widgets"], "true");
  assert.equal(activeWithWidget.props["data-has-visible"], "true");
  assert.equal(activeWithWidget.props.children[0].props.className, "t3-composer-pill-widgets");
  assert.equal(activeWithWidget.props.children[0].props["data-has-widgets"], "true");
  assert.equal(activeWithWidget.props.children[0].props.children.length, 1);
  assert.equal(activeWithWidget.props.children[1].props.className, "t3-composer-voice-dock");
  React3.cleanupAll();
  voiceDockStore.reset();
});

test("mo-xaky5p: isMainComposerEditableElement distinguishes main composer from widget slot inputs", () => {
  assert.equal(isMainComposerEditableElement(makeFakeElement({ tagName: "TEXTAREA", inComposer: true })), true);
  assert.equal(
    isMainComposerEditableElement(
      makeFakeElement({ tagName: "DIV", isContentEditable: true, role: "textbox", inComposer: true }),
    ),
    true,
  );
  assert.equal(isMainComposerEditableElement(makeFakeElement({ tagName: "TEXTAREA", inWidgetSlot: true })), false);
  assert.equal(isMainComposerEditableElement(makeFakeElement({ tagName: "TEXTAREA", inWarmEmbed: true })), false);
  assert.equal(isMainComposerEditableElement(makeFakeElement({ tagName: "BUTTON" })), false);
});

test("mo-xaky5p R1: multi-pane isolation, missing-controller rejection, and end-state signals", () => {
  const store = createVoiceDockStore({ documentImpl: null });
  const paneAWin = makeFakeWindow();
  const paneBWin = makeFakeWindow();
  const origin = "https://momento.example.test";
  const paneACalls = [];

  store.registerVoiceController("env:paneA", {
    ownerKey: "owner:paneA",
    getPhase: () => "idle",
    start: () => paneACalls.push("start"),
    stop: () => paneACalls.push("stop"),
  });

  // Pane B has NO controller -> t3:voice_request must fail and NEVER fall back to Pane A.
  const missingCtrl = store.handleVoiceRequestMessage(
    { protocol: "t3.widget.v1", type: "t3:voice_request", action: "start", targetId: "b-1" },
    { iframeWindow: paneBWin, origin, chatKey: "env:paneB", surface: "composer-embed" },
  );
  assert.deepEqual(missingCtrl, {
    handled: true,
    ok: false,
    error: "Voice controller unavailable for this chat",
  });
  assert.deepEqual(paneACalls, []);
  assert.equal(store.getActiveVoiceTarget(), null);

  // Activate target in Pane A.
  assert.equal(
    store.handleVoiceTargetMessage(
      { protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "a-1" },
      { iframeWindow: paneAWin, origin, chatKey: "env:paneA", surface: "composer-embed" },
    ),
    true,
  );

  // Pane B starts a voice session -> must NOT bind Pane A's target, and Pane B transcripts never leak to Pane A.
  assert.equal(store.beginVoiceSession("env:paneB"), false);
  assert.equal(store.hasVoiceSessionTarget("env:paneB"), false);
  assert.equal(store.routeTranscript("pane B secret", { chatKey: "env:paneB", final: true }), false);
  assert.equal(store.routeTranscript("missing chatKey", { final: true }), false);
  assert.deepEqual(paneAWin.posted, []);

  // Pane A starts via its mapped ownerKey -> binds Pane A's target and routes via ownerKey.
  assert.equal(store.beginVoiceSession("owner:paneA"), true);
  assert.equal(store.hasVoiceSessionTarget("owner:paneA"), true);
  assert.equal(store.routeTranscript("interim", { chatKey: "owner:paneA", final: false }), true);
  assert.equal(paneAWin.posted.length, 1);
  assert.equal(paneAWin.posted[0].payload.text, "interim");

  // Cancel / no-speech / error end signal posts t3:voice_state to bound iframe and clears session binding.
  assert.equal(
    store.endVoiceSession("owner:paneA", { phase: "idle", reason: "no-speech", errorCode: "no-speech" }),
    true,
  );
  assert.deepEqual(paneAWin.posted[1], {
    origin,
    payload: buildVoiceStateMessage({ targetId: "a-1", phase: "idle", reason: "no-speech", errorCode: "no-speech" }),
  });
  // Idempotent second end call does not duplicate post.
  assert.equal(store.endVoiceSession("owner:paneA", { phase: "idle", reason: "cancelled" }), false);
  assert.equal(paneAWin.posted.length, 2);

  store.reset();
});

test("mo-xaky5p R1: ComposerWidgetSlot keeps stable wrapper and dock tree across undocked/docked toggle", () => {
  const voiceDockStore = createVoiceDockStore({ documentImpl: null });
  const widgetPinnedStore = {
    subscribe: () => () => {},
    getForChat: () => [
      { widgetId: "inline-draft-pill", kind: "url", url: "https://momento.example.test/pill", title: "Momento" },
    ],
    unpin: () => {},
  };
  const emptyRuntimeConfig = {
    subscribe: () => () => {},
    getSnapshot: () => [],
  };
  const themeStore = {
    subscribe: () => () => {},
    getSnapshot: () => "dark",
  };
  const ReactInst = makeFakeReact();

  const undocked = ComposerWidgetSlot({
    React: ReactInst,
    jsx,
    chatKey: "env:draft-1",
    environmentId: "env",
    threadId: "draft-1",
    pinnedStore: widgetPinnedStore,
    runtimeConfigStore: emptyRuntimeConfig,
    themeStore,
    voiceDockStore,
  });

  voiceDockStore.setVoiceDockActive("env:draft-1", true);
  ReactInst.reset();
  const docked = ComposerWidgetSlot({
    React: ReactInst,
    jsx,
    chatKey: "env:draft-1",
    environmentId: "env",
    threadId: "draft-1",
    pinnedStore: widgetPinnedStore,
    runtimeConfigStore: emptyRuntimeConfig,
    themeStore,
    voiceDockStore,
  });

  // Outer element and both child wrappers keep identical types and keys so inline embeds never remount.
  assert.equal(undocked.type, docked.type);
  assert.equal(undocked.props["data-voice-dock-active"], "false");
  assert.equal(docked.props["data-voice-dock-active"], "true");
  assert.equal(undocked.props.children.length, 2);
  assert.equal(docked.props.children.length, 2);
  assert.equal(undocked.props.children[0].type, docked.props.children[0].type);
  assert.equal(undocked.props.children[0].key, "pill-widgets");
  assert.equal(docked.props.children[0].key, "pill-widgets");
  assert.equal(undocked.props.children[0].props.children[0].key, docked.props.children[0].props.children[0].key);
  assert.equal(undocked.props.children[1].type, docked.props.children[1].type);
  assert.equal(undocked.props.children[1].key, "voice-dock");
  assert.equal(docked.props.children[1].key, "voice-dock");
  assert.equal(undocked.props.children[1].props["data-voice-dock-active"], "false");
  assert.equal(docked.props.children[1].props["data-voice-dock-active"], "true");

  ReactInst.cleanupAll();
  voiceDockStore.reset();
});

test("mo-xaky5p R1: RightPanelSurfaceFrame captures iframeWindow before unmount so cleanup clears active target immediately", () => {
  const store = createVoiceDockStore({ documentImpl: null });
  const panelWin = makeFakeWindow();
  const origin = "https://momento.example.test";
  const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
  const ReactInst = makeFakeReact();

  const tree = RightPanelSurfaceFrame({
    React: ReactInst,
    jsx,
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    visible: true,
    chatKey: "env:t1",
    themeStore,
    voiceDockStore: store,
    panels: [{ id: "momento", title: "Momento", url: "https://momento.example.test/panel" }],
    panelsLoaded: true,
  });

  // Mount iframe ref callback with contentWindow, then register active voice target.
  const iframeEl = tree.props.children;
  assert.equal(typeof iframeEl.props.ref, "function");
  iframeEl.props.ref({ contentWindow: panelWin });
  store.setActiveVoiceTarget({
    iframeWindow: panelWin,
    origin,
    targetId: "rp-1",
    chatKey: "env:t1",
    panelId: "momento",
    surface: "right-panel",
  });
  assert.equal(store.getActiveVoiceTarget()?.targetId, "rp-1");

  // React detaches ref with null BEFORE running useEffect cleanup.
  iframeEl.props.ref(null);
  ReactInst.cleanupAll();
  assert.equal(store.getActiveVoiceTarget(), null);

  store.reset();
});

test("mo-xaky5p R2: thread switch during active recording unbinds bottom-pill session, emits idle signal, and returns transcript to original chat draft", () => {
  const store = createVoiceDockStore({ documentImpl: null });
  const warmWin = makeFakeWindow();
  const origin = "https://momento.example.test";

  store.setActiveVoiceTarget({
    iframeWindow: warmWin,
    origin,
    targetId: "q-1",
    chatKey: "env:A",
    widgetId: "momento",
    surface: "composer-embed",
  });
  assert.equal(store.beginVoiceSession("env:A"), true);
  assert.equal(store.hasVoiceSessionTarget("env:A"), true);

  // Even if activeTarget was already cleared before the switch, switching the
  // warm iframe from env:A to env:B must unbind env:A's session and emit idle.
  store.clearActiveVoiceTarget("blur");
  assert.equal(store.getActiveVoiceTarget(), null);
  assert.equal(store.clearBottomPillTargetForThreadSwitch("env:B", warmWin), true);

  // Idle signal was sent to the iframe with exact origin.
  assert.equal(warmWin.posted.length, 1);
  assert.equal(warmWin.posted[0].origin, origin);
  assert.deepEqual(warmWin.posted[0].payload, {
    protocol: "t3.widget.v1",
    type: "t3:voice_state",
    targetId: "q-1",
    phase: "idle",
    reason: "thread-switch",
  });

  // Subsequent interim and final transcripts for env:A must NOT route to the iframe
  // (returning false so T3 commits them to env:A's own draft).
  assert.equal(store.hasVoiceSessionTarget("env:A"), false);
  assert.equal(store.routeTranscript("interim for A", { chatKey: "env:A", final: false }), false);
  assert.equal(store.routeTranscript("final for A", { chatKey: "env:A", final: true }), false);
  assert.equal(warmWin.posted.length, 1);

  // Right-panel targets are not affected by bottom-pill thread switch (even with panelWin or null filter).
  const panelWin = makeFakeWindow();
  store.setActiveVoiceTarget({
    iframeWindow: panelWin,
    origin,
    targetId: "rp-1",
    chatKey: "env:B",
    panelId: "momento",
    surface: "right-panel",
  });
  assert.equal(store.beginVoiceSession("env:B"), true);
  assert.equal(store.clearBottomPillTargetForThreadSwitch("env:C", warmWin), false);
  assert.equal(store.clearBottomPillTargetForThreadSwitch("env:C", panelWin), false);
  assert.equal(store.clearBottomPillTargetForThreadSwitch("env:C", null), false);
  assert.equal(store.hasVoiceSessionTarget("env:B"), true);
  assert.equal(panelWin.posted.length, 0);

  store.reset();
});

test("mo-w185dg: notifyVoiceSessionState emits deduplicated t3:voice_state phase: listening to bound session only", () => {
  const store = createVoiceDockStore({ documentImpl: null });
  const winA = makeFakeWindow();
  const winB = makeFakeWindow();
  const origin = "https://momento.example.test";

  store.registerVoiceController("env:A", {
    ownerKey: "owner:A",
    getPhase: () => "idle",
    start: () => {},
  });

  // Unbound chat -> no-op.
  assert.equal(store.notifyVoiceSessionState("owner:A", { phase: "listening" }), false);
  assert.equal(winA.posted.length, 0);

  // Bind chat A target and start session.
  store.setActiveVoiceTarget({
    iframeWindow: winA,
    origin,
    targetId: "q-listen-1",
    chatKey: "env:A",
    widgetId: "momento",
    surface: "composer-embed",
  });
  assert.equal(store.beginVoiceSession("owner:A"), true);

  // First listening transition emits t3:voice_state to exact bound origin.
  assert.equal(store.notifyVoiceSessionState("owner:A", { phase: "listening" }), true);
  assert.deepEqual(winA.posted, [
    {
      origin,
      payload: {
        protocol: "t3.widget.v1",
        type: "t3:voice_state",
        targetId: "q-listen-1",
        phase: "listening",
      },
    },
  ]);

  // Repeated listening notifications for the same bound session are deduplicated.
  assert.equal(store.notifyVoiceSessionState("owner:A", { phase: "listening" }), false);
  assert.equal(winA.posted.length, 1);

  // Another chat with an active (non-session) target must NOT receive listening.
  store.setActiveVoiceTarget({
    iframeWindow: winB,
    origin,
    targetId: "q-other",
    chatKey: "env:B",
    panelId: "momento",
    surface: "right-panel",
  });
  assert.equal(store.notifyVoiceSessionState("env:B", { phase: "listening" }), false);
  assert.equal(winB.posted.length, 0);

  // Ending session emits idle and clears phase tracking so a new session can emit listening again.
  assert.equal(store.endVoiceSession("owner:A", { phase: "idle", reason: "completed" }), true);
  assert.equal(winA.posted.length, 2);
  assert.deepEqual(winA.posted[1].payload, {
    protocol: "t3.widget.v1",
    type: "t3:voice_state",
    targetId: "q-listen-1",
    phase: "idle",
    reason: "completed",
  });

  // After unbind on thread switch, listening is no longer emitted.
  store.setActiveVoiceTarget({
    iframeWindow: winA,
    origin,
    targetId: "q-listen-2",
    chatKey: "env:A",
    widgetId: "momento",
    surface: "composer-embed",
  });
  assert.equal(store.beginVoiceSession("owner:A"), true);
  assert.equal(store.notifyVoiceSessionState("owner:A", { phase: "listening" }), true);
  assert.equal(winA.posted.length, 3);
  assert.equal(winA.posted[2].payload.targetId, "q-listen-2");
  assert.equal(winA.posted[2].payload.phase, "listening");

  store.clearBottomPillTargetForThreadSwitch("env:B", winA);
  assert.equal(store.notifyVoiceSessionState("owner:A", { phase: "listening" }), false);
  assert.equal(winA.posted.length, 4);
  assert.equal(winA.posted[3].payload.phase, "idle");
  assert.equal(winA.posted[3].payload.reason, "thread-switch");

  store.reset();
});

test("mo-hp8quu: iframe-blur never drops an active recording session and bridges host mic click within blurGraceMs", () => {
  let clock = 1000;
  const focusListeners = new Set();
  const fakeDoc = {
    addEventListener(type, fn) {
      if (type === "focusin") focusListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "focusin") focusListeners.delete(fn);
    },
  };
  const store = createVoiceDockStore({
    documentImpl: fakeDoc,
    blurGraceMs: 450,
    now: () => clock,
  });
  const iframeWin = makeFakeWindow();
  const origin = "https://momento.example.test";
  let startCount = 0;

  store.registerVoiceController("env:A", {
    ownerKey: "owner:A",
    getPhase: () => "idle",
    start: () => { startCount += 1; },
    stop: () => {},
    cancel: () => {},
  });

  // 1. Active recording session survives iframe-blur (e.g. clicking Stop on host pill).
  assert.equal(
    store.handleVoiceTargetMessage(
      { protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "q-stop-blur", label: "Answer" },
      { iframeWindow: iframeWin, origin, chatKey: "env:A", widgetId: "momento", surface: "composer-embed" },
    ),
    true,
  );
  assert.equal(store.beginVoiceSession("owner:A"), true);
  assert.equal(
    store.handleVoiceTargetMessage(
      { protocol: "t3.widget.v1", type: "t3:voice_target", active: false, targetId: "q-stop-blur" },
      { iframeWindow: iframeWin, origin, chatKey: "env:A", widgetId: "momento", surface: "composer-embed" },
    ),
    true,
  );
  assert.equal(store.hasVoiceSessionTarget("owner:A"), true);
  assert.equal(store.routeTranscript("dictated answer", { chatKey: "owner:A", final: true }), true);
  assert.equal(iframeWin.posted.length, 1);
  assert.equal(iframeWin.posted[0].payload.targetId, "q-stop-blur");
  assert.equal(iframeWin.posted[0].payload.text, "dictated answer");
  store.endVoiceSession("owner:A", { phase: "idle", reason: "completed" });

  // 2. Clicking host composer mic button blurs iframe input right before Gl.start() -> grace window binds it.
  clock = 2000;
  store.handleVoiceTargetMessage(
    { protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "q-host-mic" },
    { iframeWindow: iframeWin, origin, chatKey: "env:A", widgetId: "momento", surface: "composer-embed" },
  );
  store.handleVoiceTargetMessage(
    { protocol: "t3.widget.v1", type: "t3:voice_target", active: false, targetId: "q-host-mic" },
    { iframeWindow: iframeWin, origin, chatKey: "env:A", widgetId: "momento", surface: "composer-embed" },
  );
  clock = 2120;
  assert.equal(store.hasVoiceSessionTarget("owner:A"), true);
  assert.equal(store.beginVoiceSession("owner:A"), true);
  assert.equal(store.routeTranscript("via host mic", { chatKey: "owner:A", final: true }), true);
  assert.equal(iframeWin.posted.at(-1).payload.targetId, "q-host-mic");
  assert.equal(iframeWin.posted.at(-1).payload.text, "via host mic");
  store.endVoiceSession("owner:A", { phase: "idle", reason: "completed" });

  // 3. Focusing main composer within grace window cancels grace immediately so dictation returns to composer.
  clock = 3000;
  store.handleVoiceTargetMessage(
    { protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "q-composer-focus" },
    { iframeWindow: iframeWin, origin, chatKey: "env:A", widgetId: "momento", surface: "composer-embed" },
  );
  store.handleVoiceTargetMessage(
    { protocol: "t3.widget.v1", type: "t3:voice_target", active: false, targetId: "q-composer-focus" },
    { iframeWindow: iframeWin, origin, chatKey: "env:A", widgetId: "momento", surface: "composer-embed" },
  );
  const composerTextarea = {
    tagName: "TEXTAREA",
    closest(sel) {
      return sel === '[data-chat-composer-form="true"]' ? {} : null;
    },
  };
  for (const fn of focusListeners) fn({ target: composerTextarea });
  clock = 3050;
  assert.equal(store.hasVoiceSessionTarget("owner:A"), false);
  assert.equal(store.beginVoiceSession("owner:A"), false);

  // 4. Async controller.start() after t3:voice_request + racing iframe-blur still binds cleanly.
  clock = 4000;
  const reqRes = store.handleVoiceRequestMessage(
    { protocol: "t3.widget.v1", type: "t3:voice_request", action: "toggle", targetId: "q-async-start" },
    { iframeWindow: iframeWin, origin, chatKey: "env:A", widgetId: "momento", surface: "composer-embed" },
  );
  assert.equal(reqRes.ok, true);
  assert.equal(startCount, 1);
  // Racing blur arrives before controller.start() calls beginVoiceSession asynchronously.
  store.handleVoiceTargetMessage(
    { protocol: "t3.widget.v1", type: "t3:voice_target", active: false, targetId: "q-async-start" },
    { iframeWindow: iframeWin, origin, chatKey: "env:A", widgetId: "momento", surface: "composer-embed" },
  );
  clock = 4600; // Past blurGraceMs (450ms), still within pendingRequest window!
  assert.equal(store.beginVoiceSession("owner:A"), true);
  assert.equal(store.routeTranscript("async start ok", { chatKey: "owner:A", final: true }), true);
  assert.equal(iframeWin.posted.at(-1).payload.targetId, "q-async-start");
  assert.equal(iframeWin.posted.at(-1).payload.text, "async start ok");

  // 5. After blurGraceMs expires with no pending request, dictation returns to main composer.
  store.endVoiceSession("owner:A", { phase: "idle", reason: "completed" });
  clock = 6000;
  store.handleVoiceTargetMessage(
    { protocol: "t3.widget.v1", type: "t3:voice_target", active: true, targetId: "q-expired" },
    { iframeWindow: iframeWin, origin, chatKey: "env:A", widgetId: "momento", surface: "composer-embed" },
  );
  store.handleVoiceTargetMessage(
    { protocol: "t3.widget.v1", type: "t3:voice_target", active: false, targetId: "q-expired" },
    { iframeWindow: iframeWin, origin, chatKey: "env:A", widgetId: "momento", surface: "composer-embed" },
  );
  clock = 6500;
  assert.equal(store.beginVoiceSession("owner:A"), false);

  // 6. R1 Finding 1: t3:voice_request -> main composer focus -> async beginVoiceSession within 1500ms
  // MUST NOT route to the iframe (both without and with an intervening iframe blur).
  clock = 7000;
  store.handleVoiceRequestMessage(
    { protocol: "t3.widget.v1", type: "t3:voice_request", action: "start", targetId: "q-pending-focus" },
    { iframeWindow: iframeWin, origin, chatKey: "env:A", widgetId: "momento", surface: "composer-embed" },
  );
  assert.equal(focusListeners.size, 1, "focusin listener stays attached while a voice request is pending");
  for (const fn of focusListeners) fn({ target: composerTextarea });
  clock = 7200;
  assert.equal(store.beginVoiceSession("owner:A"), false);
  assert.equal(store.routeTranscript("goes to composer", { chatKey: "owner:A", final: true }), false);

  // Same sequence with an intervening iframe blur before composer focus.
  clock = 8000;
  store.handleVoiceRequestMessage(
    { protocol: "t3.widget.v1", type: "t3:voice_request", action: "toggle", targetId: "q-pending-blur-focus" },
    { iframeWindow: iframeWin, origin, chatKey: "env:A", widgetId: "momento", surface: "composer-embed" },
  );
  store.handleVoiceTargetMessage(
    { protocol: "t3.widget.v1", type: "t3:voice_target", active: false, targetId: "q-pending-blur-focus" },
    { iframeWindow: iframeWin, origin, chatKey: "env:A", widgetId: "momento", surface: "composer-embed" },
  );
  clock = 8600; // Past blurGraceMs; only pendingRequestTargetByChat remains, listener must still be attached.
  assert.equal(focusListeners.size, 1, "focusin listener remains attached for pendingRequestTargetByChat");
  for (const fn of focusListeners) fn({ target: composerTextarea });
  clock = 8700;
  assert.equal(store.beginVoiceSession("owner:A"), false);
  assert.equal(store.routeTranscript("goes to composer 2", { chatKey: "owner:A", final: true }), false);

  store.reset();
});

test("mo-hp8quu: ComposerWidgetSlot sets data-voice-joined only for sole collapsed default pill with numeric pillWidth and mobile CSS stays unjoined", () => {
  const jsx = (type, props, key) => ({ type, props, key });
  function makeFakeReact() {
    const hooks = [];
    let hookIdx = 0;
    return {
      reset() { hookIdx = 0; },
      useCallback(fn) { return fn; },
      useEffect() {},
      useRef(initial) {
        if (hookIdx >= hooks.length) hooks.push({ current: initial });
        return hooks[hookIdx++];
      },
      useState(initial) {
        if (hookIdx >= hooks.length) {
          hooks.push(typeof initial === "function" ? initial() : initial);
        }
        const idx = hookIdx++;
        return [hooks[idx], (next) => {
          hooks[idx] = typeof next === "function" ? next(hooks[idx]) : next;
        }];
      },
      useSyncExternalStore(_sub, getSnapshot) {
        return getSnapshot();
      },
    };
  }

  const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [
      {
        widgetId: "custom-pill",
        kind: "url",
        title: "Custom Pill",
        url: "https://widgets.example.test/embed/status-dock",
      },
    ],
  };

  function renderSlot({ pinned = [], cachedState = null, voiceActive = true, hostedPaneId = null }) {
    const React = makeFakeReact();
    const embedStateCache = createEmbedWidgetStateCache();
    if (cachedState) {
      const parsed = parseWidgetStateMessage({
        protocol: "t3.widget.v1",
        type: "t3:widget_state",
        ...cachedState,
      });
      embedStateCache.set("hq0:t-1", "custom-pill", parsed);
    }
    const voiceDockStore = createVoiceDockStore({ documentImpl: null });
    if (voiceActive) {
      voiceDockStore.setVoiceDockActive("hq0:t-1", true);
    }
    const pinnedStore = {
      subscribe: () => () => {},
      getForChat: () => pinned,
      unpin() {},
      toggleCollapsed() {},
    };
    const warmEmbedRegistry = hostedPaneId
      ? {
          subscribePaneMapping: () => () => {},
          getPaneIdForChat: () => hostedPaneId,
          registerSlot() {},
          unregisterSlot() {},
          setPlaceholder() {},
        }
      : null;
    return ComposerWidgetSlot({
      React,
      jsx,
      chatKey: "hq0:t-1",
      threadId: "t-1",
      environmentId: "hq0",
      projectKey: "Org/Repo",
      threadTitle: "Feature",
      themeStore,
      pinnedStore,
      runtimeConfigStore,
      embedStateCache,
      voiceDockStore,
      warmEmbedRegistry,
    });
  }

  // 1. Sole collapsed default widget with numeric pillWidth -> joined + CSS custom property.
  const joined = renderSlot({
    cachedState: { visible: true, expanded: false, height: 36, pillWidth: 248 },
    voiceActive: true,
  });
  assert.equal(joined.props["data-voice-joined"], "true");
  assert.deepEqual(joined.props.children[0].props.style, { "--t3-joined-pill-width": "248px" });

  // 2. Missing pillWidth or non-number pillWidth (true / [200]) -> NOT joined.
  for (const badWidth of [undefined, null, 0, true, [200], "248"]) {
    const unjoined = renderSlot({
      cachedState: { visible: true, expanded: false, height: 36, pillWidth: badWidth },
      voiceActive: true,
    });
    assert.equal(unjoined.props["data-voice-joined"], "false", `pillWidth=${JSON.stringify(badWidth)} must not join`);
    assert.equal(unjoined.props.children[0].props.style, undefined);
  }

  // 3. Expanded default widget -> stays unjoined on draft chats (no hostedPaneId, never covers chevron),
  // and inset-joins ("inset") on hosted panes once voiceSlotRect arrives.
  const expandedNoRect = renderSlot({
    cachedState: { visible: true, expanded: true, height: 320, pillWidth: 248 },
    voiceActive: true,
    hostedPaneId: "pane-1",
  });
  assert.equal(expandedNoRect.props["data-voice-joined"], "false");
  assert.equal(expandedNoRect.props["data-voice-join-mode"], "none");

  const expandedDraftNoHost = renderSlot({
    cachedState: {
      visible: true,
      expanded: true,
      height: 320,
      pillWidth: 248,
      voiceSlotRect: { left: 260, top: 284, width: 120, height: 32 },
    },
    voiceActive: true,
    hostedPaneId: null,
  });
  assert.equal(expandedDraftNoHost.props["data-voice-joined"], "false");
  assert.equal(expandedDraftNoHost.props["data-voice-join-mode"], "none");

  const expanded = renderSlot({
    cachedState: {
      visible: true,
      expanded: true,
      height: 320,
      pillWidth: 248,
      voiceSlotRect: { left: 260, top: 284, width: 120, height: 32 },
    },
    voiceActive: true,
    hostedPaneId: "pane-1",
  });
  assert.equal(expanded.props["data-voice-joined"], "true");
  assert.equal(expanded.props["data-voice-join-mode"], "inset");
  assert.equal(expanded.props.children[0].props.style, undefined);

  // 4. Pinned HTML card present alongside default widget -> NOT joined (never shrinks card).
  const withPinnedCard = renderSlot({
    pinned: [normalisePinnedWidget({ widgetId: "card-1", html: "<div>Card</div>", title: "Card" })],
    cachedState: { visible: true, expanded: false, height: 36, pillWidth: 248 },
    voiceActive: true,
  });
  assert.equal(withPinnedCard.props["data-voice-joined"], "false");
  assert.equal(withPinnedCard.props.children[0].props.style, undefined);

  // 5. CSS rules: desktop joined rules live inside @media (min-width: 481px) and key on data-voice-joined="true".
  const css = fs.readFileSync(path.resolve("src/composer-widget-slot.css"), "utf8");
  assert.match(css, /@media \(min-width: 481px\)\s*\{[\s\S]*data-voice-joined="true"[\s\S]*--t3-joined-pill-width/);
  assert.doesNotMatch(css, /\[data-has-widgets="true"\]\[data-has-expanded="false"\] \.t3-composer-voice-dock/);
});

test("mo-d0s0t9: buildWidgetContextMessage and createViewportJoinStore track host min-width: 481px", () => {
  assert.equal(buildWidgetContextMessage().voiceJoined, false);
  assert.equal(buildWidgetContextMessage({ voiceJoined: true }).voiceJoined, true);
  assert.equal(buildWidgetContextMessage({ voiceJoined: 0 }).voiceJoined, false);

  // matchMedia path
  let matches = true;
  const mqListeners = new Set();
  const fakeWindow = {
    matchMedia(query) {
      assert.equal(query, VOICE_JOIN_MEDIA_QUERY);
      return {
        get matches() {
          return matches;
        },
        addEventListener(type, fn) {
          if (type === "change") mqListeners.add(fn);
        },
        removeEventListener(type, fn) {
          if (type === "change") mqListeners.delete(fn);
        },
      };
    },
  };
  const store = createViewportJoinStore({ windowImpl: fakeWindow });
  assert.equal(store.getSnapshot(), true);
  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });
  assert.equal(mqListeners.size, 1);

  matches = false;
  for (const fn of mqListeners) fn();
  assert.equal(store.getSnapshot(), false);
  assert.equal(notifications, 1);

  // Same value does not notify again
  for (const fn of mqListeners) fn();
  assert.equal(notifications, 1);

  matches = true;
  for (const fn of mqListeners) fn();
  assert.equal(store.getSnapshot(), true);
  assert.equal(notifications, 2);

  unsub();
  assert.equal(mqListeners.size, 0);

  // innerWidth + resize fallback when matchMedia is absent
  const resizeListeners = new Set();
  const resizeWindow = {
    innerWidth: 480,
    addEventListener(type, fn) {
      if (type === "resize") resizeListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "resize") resizeListeners.delete(fn);
    },
  };
  const fallbackStore = createViewportJoinStore({ windowImpl: resizeWindow });
  assert.equal(fallbackStore.getSnapshot(), false);
  const unsubFallback = fallbackStore.subscribe(() => {});
  assert.equal(resizeListeners.size, 1);
  resizeWindow.innerWidth = 481;
  for (const fn of resizeListeners) fn();
  assert.equal(fallbackStore.getSnapshot(), true);
  unsubFallback();
  assert.equal(resizeListeners.size, 0);
});

test("mo-d0s0t9: ComposerWidgetSlot propagates host-viewport-gated voiceJoined without waiting for pillWidth", () => {
  const React = {
    useCallback: (fn) => fn,
    useEffect: (fn) => fn(),
    useLayoutEffect: (fn) => fn(),
    useRef: (initial) => ({ current: initial }),
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useSyncExternalStore: (_sub, getSnap) => getSnap(),
  };
  const jsx = (type, props, key) => ({ type, props, key });
  const defaultWidget = {
    widgetId: "custom-feed",
    kind: "url",
    url: "https://widgets.example.test/embed/status-feed",
    origin: "https://widgets.example.test",
    isDefault: true,
    defaultVisible: true,
    title: "Custom Feed",
  };
  const themeStore = {
    subscribe: () => () => {},
    getSnapshot: () => "dark",
    getRevision: () => 0,
  };
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [defaultWidget],
  };

  function renderSlot({
    voiceActive = true,
    isDesktop = true,
    cachedState = { visible: true, expanded: false, height: 36, pillWidth: null },
    pinned = [],
  } = {}) {
    const embedStateCache = createEmbedWidgetStateCache();
    if (cachedState) {
      embedStateCache.set("hq0:t-1", "custom-feed", cachedState);
    }
    const voiceDockStore = {
      subscribe: () => () => {},
      getVersion: () => 1,
      isVoiceDockActive: () => voiceActive,
      registerDockHost() {},
    };
    const viewportJoinStore = {
      subscribe: () => () => {},
      getSnapshot: () => isDesktop,
    };
    const pinnedStore = {
      subscribe: () => () => {},
      getForChat: () => pinned,
      unpin() {},
      toggleCollapsed() {},
    };
    let registeredSlot = null;
    const warmEmbedRegistry = {
      subscribePaneMapping: () => () => {},
      getPaneIdForChat: () => "pane-1",
      registerSlot: (_paneId, entry) => {
        registeredSlot = entry;
      },
      unregisterSlot() {},
      setPlaceholder() {},
    };
    const tree = ComposerWidgetSlot({
      React,
      jsx,
      chatKey: "hq0:t-1",
      threadId: "t-1",
      environmentId: "hq0",
      projectKey: "Org/Repo",
      threadTitle: "Feature",
      themeStore,
      pinnedStore,
      runtimeConfigStore,
      embedStateCache,
      warmEmbedRegistry,
      voiceDockStore,
      viewportJoinStore,
    });
    return { tree, registeredSlot };
  }

  // 1. Desktop + voice active + sole collapsed default widget, BEFORE pillWidth is reported:
  // context.voiceJoined is immediately true (no chicken-and-egg deadlock), while DOM waits for pillWidth.
  const preWidth = renderSlot({
    voiceActive: true,
    isDesktop: true,
    cachedState: { visible: true, expanded: false, height: 36, pillWidth: null },
  });
  assert.equal(preWidth.registeredSlot.context.voiceDockActive, true);
  assert.equal(preWidth.registeredSlot.context.voiceJoined, true);
  assert.equal(preWidth.tree.props["data-voice-joined"], "false");

  // 2. Once pillWidth arrives on desktop -> both context.voiceJoined and DOM data-voice-joined are true.
  const desktopJoined = renderSlot({
    voiceActive: true,
    isDesktop: true,
    cachedState: { visible: true, expanded: false, height: 36, pillWidth: 215 },
  });
  assert.equal(desktopJoined.registeredSlot.context.voiceJoined, true);
  assert.equal(desktopJoined.tree.props["data-voice-joined"], "true");

  // 3. Mobile viewport (<= 480px): voiceDockActive stays true, but voiceJoined AND data-voice-joined are false.
  const mobileUnjoined = renderSlot({
    voiceActive: true,
    isDesktop: false,
    cachedState: { visible: true, expanded: false, height: 36, pillWidth: 215 },
  });
  assert.equal(mobileUnjoined.registeredSlot.context.voiceDockActive, true);
  assert.equal(mobileUnjoined.registeredSlot.context.voiceJoined, false);
  assert.equal(mobileUnjoined.tree.props["data-voice-joined"], "false");
  assert.equal(mobileUnjoined.tree.props.children[0].props.style, undefined);

  // 4. Expanded default widget on desktop -> context requests inset immediately; DOM enters inset once voiceSlotRect is reported.
  const expandedNoRect = renderSlot({
    voiceActive: true,
    isDesktop: true,
    cachedState: { visible: true, expanded: true, height: 320, pillWidth: 215 },
  });
  assert.equal(expandedNoRect.registeredSlot.context.voiceJoined, true);
  assert.equal(expandedNoRect.registeredSlot.context.voiceJoinMode, "inset");
  assert.equal(expandedNoRect.tree.props["data-voice-joined"], "false");
  assert.equal(expandedNoRect.tree.props["data-voice-join-mode"], "none");

  const expanded = renderSlot({
    voiceActive: true,
    isDesktop: true,
    cachedState: {
      visible: true,
      expanded: true,
      height: 320,
      pillWidth: 215,
      voiceSlotRect: { left: 260, top: 284, width: 120, height: 32 },
    },
  });
  assert.equal(expanded.registeredSlot.context.voiceJoined, true);
  assert.equal(expanded.registeredSlot.context.voiceJoinMode, "inset");
  assert.equal(expanded.tree.props["data-voice-joined"], "true");
  assert.equal(expanded.tree.props["data-voice-join-mode"], "inset");

  // 5. Pinned card alongside default widget -> voiceJoined is false.
  const withPinned = renderSlot({
    voiceActive: true,
    isDesktop: true,
    cachedState: { visible: true, expanded: false, height: 36, pillWidth: 215 },
    pinned: [normalisePinnedWidget({ widgetId: "card-1", html: "<div>Card</div>", title: "Card" })],
  });
  assert.equal(withPinned.registeredSlot.context.voiceJoined, false);
  assert.equal(withPinned.tree.props["data-voice-joined"], "false");

  // 6. Voice dock inactive -> voiceJoined is false.
  const voiceOff = renderSlot({
    voiceActive: false,
    isDesktop: true,
    cachedState: { visible: true, expanded: false, height: 36, pillWidth: 215 },
  });
  assert.equal(voiceOff.registeredSlot.context.voiceJoined, false);
});
