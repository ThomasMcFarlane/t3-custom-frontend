import assert from "node:assert/strict";
import test from "node:test";
import {
  buildVoiceTranscriptMessage,
  createVoiceDockStore,
  isMainComposerEditableElement,
  isVoiceDockPhase,
  parseVoiceRequestMessage,
  parseVoiceTargetMessage,
} from "../src/voice-dock.mjs";
import {
  ComposerWidgetSlot,
  handleEmbedWidgetMessage,
} from "../src/composer-widget-slot.mjs";
import { handleRightPanelMessage } from "../src/right-panel-slot.mjs";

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

function jsx(type, props) {
  return { type, props };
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
  assert.equal(store.routeTranscript("hello main", { final: true }), false);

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
  assert.equal(store.routeTranscript("production", { final: false }), true);
  assert.equal(store.routeTranscript("production eu3", { final: true }), true);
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
  assert.equal(store.routeTranscript("back to main", { final: true }), false);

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

  // Valid source + origin on EmbedWidgetFrame -> activates target and triggers start.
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
