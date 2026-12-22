import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BRIDGE_PROTOCOL,
  MAX_WIDGET_STATE_BYTES,
  MAX_WIDGET_STATE_ID_LENGTH,
  createMomentoBridge,
  createWidgetStateStore,
  deleteWidgetState,
  getWidgetState,
  listWidgetStates,
  resolveHostFrameId,
  resolveHostThreadId,
  setWidgetState,
} from "../src/momento-bridge.mjs";
import {
  MAX_COMPOSER_TEXT_LENGTH,
  createComposerBridge,
  createComposerMessageListener,
  validateComposerPayload,
} from "../src/t3-composer-bridge.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, "..", "src");

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

function makeJsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
  };
}

function makeFakeWindow(pathname = "/env-1/thread-42", origin = "https://t3.example.com") {
  const listeners = new Map();
  return {
    location: { origin, pathname },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) ?? []) {
        fn(event);
      }
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function makeIframe({
  sandbox = "allow-scripts",
  attrs = {},
  pane = null,
  posted = [],
} = {}) {
  const contentWindow = {
    closed: false,
    postMessage(message, targetOrigin) {
      posted.push({ message, targetOrigin });
    },
  };
  const frame = {
    contentWindow,
    sandbox,
    id: attrs.id ?? "",
    name: attrs.name ?? "",
    dataset: {
      ...(attrs["data-frame-id"] ? { frameId: attrs["data-frame-id"] } : {}),
      ...(attrs["data-attachment-id"] ? { attachmentId: attrs["data-attachment-id"] } : {}),
      ...(attrs["data-t3-openui-frame"] ? { t3OpenuiFrame: attrs["data-t3-openui-frame"] } : {}),
    },
    getAttribute(name) {
      if (name === "sandbox") return sandbox;
      return name in attrs ? attrs[name] : null;
    },
    closest(selector) {
      if (selector === "[data-t3-split-chat]") return pane;
      return null;
    },
  };
  return { frame, contentWindow, posted };
}

function makeFakeTextarea({ initialValue = "", form = null } = {}) {
  const events = [];
  let focused = false;
  let value = initialValue;
  const textarea = {
    tagName: "TEXTAREA",
    get value() {
      return value;
    },
    set value(next) {
      value = String(next);
    },
    focus() {
      focused = true;
    },
    dispatchEvent(event) {
      events.push(event);
      return true;
    },
    closest(selector) {
      if (selector === "form") return form;
      return null;
    },
    getAttribute() {
      return null;
    },
    get focused() {
      return focused;
    },
    events,
  };
  return textarea;
}

function makeFakeContentEditable({ initialText = "", form = null } = {}) {
  const events = [];
  let focused = false;
  const el = {
    tagName: "DIV",
    textContent: initialText,
    focus() {
      focused = true;
    },
    dispatchEvent(event) {
      events.push(event);
      return true;
    },
    closest(selector) {
      if (selector === "form") return form;
      return null;
    },
    getAttribute(name) {
      if (name === "contenteditable") return "true";
      return null;
    },
    get focused() {
      return focused;
    },
    events,
  };
  return el;
}

function makeFakePane({
  chatKey,
  active = false,
  hidden = false,
  composer = null,
  submitButton = null,
  frames = [],
} = {}) {
  return {
    dataset: { t3SplitChat: chatKey },
    getAttribute(name) {
      if (name === "data-t3-split-chat") return chatKey;
      if (name === "data-split-active") return active ? "true" : null;
      if (name === "data-split-hidden") return hidden ? "true" : null;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === "iframe") return frames;
      if (composer && selector.includes("textarea") && composer.tagName === "TEXTAREA") return [composer];
      if (composer && selector.includes("contenteditable") && composer.tagName !== "TEXTAREA") return [composer];
      if (submitButton && selector.includes("button")) return [submitButton];
      return [];
    },
    querySelector(selector) {
      const list = this.querySelectorAll(selector);
      return list[0] ?? null;
    },
  };
}

function makeFakeDocument({ panes = [], frames = [], activeKey = null, fallbackComposer = null } = {}) {
  const workspace = activeKey
    ? {
        dataset: { t3SplitActive: activeKey },
        getAttribute(name) {
          return name === "data-t3-split-active" ? activeKey : null;
        },
      }
    : null;
  return {
    querySelectorAll(selector) {
      if (selector === "iframe") return frames;
      if (selector === "[data-t3-split-chat]") return panes;
      if (fallbackComposer && selector.includes("textarea") && fallbackComposer.tagName === "TEXTAREA") {
        return [fallbackComposer];
      }
      if (fallbackComposer && selector.includes("contenteditable") && fallbackComposer.tagName !== "TEXTAREA") {
        return [fallbackComposer];
      }
      return [];
    },
    querySelector(selector) {
      if (selector === "[data-t3-split-active]") return workspace;
      if (selector === "[data-t3-split-chat][data-split-active]") {
        return panes.find((p) => p.getAttribute("data-split-active") === "true") ?? null;
      }
      return this.querySelectorAll(selector)[0] ?? null;
    },
  };
}

test("t3-composer-bridge uses zero setInterval polling", () => {
  const source = readFileSync(join(srcDir, "t3-composer-bridge.mjs"), "utf8");
  assert.equal(source.includes("setInterval"), false);
});

test("widget-state HTTP helpers send expected requests, validate inputs, and surface 409 conflicts", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({
      url,
      method: init.method,
      headers: init.headers,
      body: init.body ? JSON.parse(init.body) : null,
      keepalive: init.keepalive ?? false,
    });
    if (init.method === "PUT" && JSON.parse(init.body).expected_revision === 99) {
      return makeJsonResponse({ error: { code: "conflict", message: "revision mismatch" } }, 409);
    }
    if (init.method === "PUT") {
      const parsed = JSON.parse(init.body);
      return makeJsonResponse({
        thread_id: parsed.thread_id,
        frame_id: parsed.frame_id,
        project: parsed.project ?? null,
        state: parsed.state,
        revision: 2,
        updated_at: "2026-12-22T10:00:00Z",
        updated_by: "widget",
      });
    }
    if (init.method === "GET" && url.includes("frame_id=")) {
      return makeJsonResponse({ found: true, item: { thread_id: "t/1", frame_id: "f 1", revision: 2, state: { a: 1 } } });
    }
    if (init.method === "GET") {
      return makeJsonResponse({ items: [{ thread_id: "t/1", frame_id: "f 1", revision: 2, state: { a: 1 } }] });
    }
    return makeJsonResponse({ deleted: true });
  };

  const putResult = await setWidgetState({
    baseUrl: "https://momento.example.com/",
    token: "motw_secret",
    threadId: "t/1",
    frameId: "f 1",
    project: "org/repo",
    state: { checked: [1, 2] },
    fetchImpl,
  });
  assert.equal(putResult.revision, 2);
  assert.equal(calls[0].method, "PUT");
  assert.equal(calls[0].url, "https://momento.example.com/api/v1/widget-states");
  assert.equal(calls[0].headers.Authorization, "Bearer motw_secret");
  assert.deepEqual(calls[0].body, {
    thread_id: "t/1",
    frame_id: "f 1",
    project: "org/repo",
    state: { checked: [1, 2] },
  });
  assert.equal("expected_revision" in calls[0].body, false);

  const getResult = await getWidgetState({
    baseUrl: "https://momento.example.com",
    token: "motw_secret",
    threadId: "t/1",
    frameId: "f 1",
    fetchImpl,
  });
  assert.equal(getResult.found, true);
  assert.equal(calls[1].url, "https://momento.example.com/api/v1/widget-states?thread_id=t%2F1&frame_id=f+1");

  const listResult = await listWidgetStates({
    baseUrl: "https://momento.example.com",
    token: "motw_secret",
    threadId: "t/1",
    fetchImpl,
  });
  assert.equal(listResult.items.length, 1);
  assert.equal(calls[2].url, "https://momento.example.com/api/v1/widget-states?thread_id=t%2F1");

  const deleteResult = await deleteWidgetState({
    baseUrl: "https://momento.example.com",
    token: "motw_secret",
    threadId: "t/1",
    frameId: "f 1",
    fetchImpl,
  });
  assert.equal(deleteResult.deleted, true);
  assert.equal(calls[3].method, "DELETE");

  await assert.rejects(
    () =>
      setWidgetState({
        baseUrl: "https://momento.example.com",
        token: "motw_secret",
        threadId: "t/1",
        frameId: "f 1",
        state: { a: 1 },
        expectedRevision: 99,
        fetchImpl,
      }),
    (err) => err.status === 409 && err.code === "conflict",
  );

  // Validation checks
  await assert.rejects(
    () => setWidgetState({ baseUrl: "https://momento.example.com", token: "tok", threadId: " ", frameId: "f1", state: {}, fetchImpl }),
    /threadId/,
  );
  await assert.rejects(
    () => setWidgetState({
      baseUrl: "https://momento.example.com",
      token: "tok",
      threadId: "t1",
      frameId: "x".repeat(MAX_WIDGET_STATE_ID_LENGTH + 1),
      state: {},
      fetchImpl,
    }),
    /frameId/,
  );
  await assert.rejects(
    () => setWidgetState({
      baseUrl: "https://momento.example.com",
      token: "tok",
      threadId: "t1",
      frameId: "f1",
      state: { blob: "a".repeat(MAX_WIDGET_STATE_BYTES) },
      fetchImpl,
    }),
    /65536/,
  );
});

test("resolveHostThreadId and resolveHostFrameId follow pane, route, and attribute fallbacks", () => {
  const win = makeFakeWindow("/env-9/thread-from-path");
  const pane = makeFakePane({ chatKey: "env-1:thread-from-pane", active: true });
  const { frame: f1, contentWindow: cw1 } = makeIframe({ attrs: { "data-frame-id": "custom-frame" }, pane });
  const { frame: f2, contentWindow: cw2 } = makeIframe({ attrs: { "data-attachment-id": "att-7" }, pane });
  const { frame: f3, contentWindow: cw3 } = makeIframe({ attrs: { id: "dom-id-3" }, pane });
  const { frame: f4, contentWindow: cw4 } = makeIframe({ attrs: { name: "frame-name-4" }, pane });
  const { frame: f5, contentWindow: cw5 } = makeIframe({ pane });
  pane.querySelectorAll = (sel) => (sel === "iframe" ? [f1, f2, f3, f4, f5] : []);
  const doc = makeFakeDocument({ panes: [pane], frames: [f1, f2, f3, f4, f5] });

  assert.equal(resolveHostThreadId({ source: cw1, documentImpl: doc, windowImpl: win }), "thread-from-pane");
  assert.equal(resolveHostThreadId({ documentImpl: makeFakeDocument(), windowImpl: win }), "thread-from-path");

  assert.equal(resolveHostFrameId({ source: cw1, payload: { frame_id: "payload-wins" }, documentImpl: doc }), "payload-wins");
  assert.equal(resolveHostFrameId({ source: cw1, documentImpl: doc }), "custom-frame");
  assert.equal(resolveHostFrameId({ source: cw2, documentImpl: doc }), "att-7");
  assert.equal(resolveHostFrameId({ source: cw3, documentImpl: doc }), "dom-id-3");
  assert.equal(resolveHostFrameId({ source: cw4, documentImpl: doc }), "frame-name-4");
  assert.equal(resolveHostFrameId({ source: cw5, documentImpl: doc }), "iframe-4");
});

test("momento bridge debounces widget_state_set, flushes on pagehide, hydrates on widget_state_ready, and deletes", async () => {
  const scheduled = [];
  let timerId = 1;
  const scheduleTimeout = (fn, delay) => {
    const id = timerId++;
    scheduled.push({ id, fn, delay, cleared: false });
    return id;
  };
  const clearScheduledTimeout = (id) => {
    const entry = scheduled.find((item) => item.id === id);
    if (entry) entry.cleared = true;
  };

  const persisted = new Map();
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null, keepalive: init.keepalive });
    const parsedUrl = new URL(url);
    if (init.method === "PUT") {
      const body = JSON.parse(init.body);
      const key = `${body.thread_id}::${body.frame_id}`;
      const prev = persisted.get(key);
      const item = {
        thread_id: body.thread_id,
        frame_id: body.frame_id,
        project: body.project ?? null,
        state: body.state,
        revision: (prev?.revision ?? 0) + 1,
        updated_at: "2026-12-22T10:00:00Z",
        updated_by: "widget",
      };
      persisted.set(key, item);
      return makeJsonResponse(item);
    }
    if (init.method === "GET" && parsedUrl.pathname === "/api/v1/widget-states") {
      const key = `${parsedUrl.searchParams.get("thread_id")}::${parsedUrl.searchParams.get("frame_id")}`;
      const item = persisted.get(key) ?? null;
      return makeJsonResponse({ found: Boolean(item), item });
    }
    if (init.method === "DELETE" && parsedUrl.pathname === "/api/v1/widget-states") {
      const key = `${parsedUrl.searchParams.get("thread_id")}::${parsedUrl.searchParams.get("frame_id")}`;
      const existed = persisted.delete(key);
      return makeJsonResponse({ deleted: existed });
    }
    return makeJsonResponse({});
  };

  const store = createWidgetStateStore({
    baseUrl: "https://momento.example.com",
    token: "motw_top_secret",
    fetchImpl,
  });

  const pane = makeFakePane({ chatKey: "env-1:thread-77", active: true });
  const { frame, contentWindow, posted } = makeIframe({
    sandbox: "allow-scripts",
    attrs: { "data-frame-id": "checklist-1" },
    pane,
  });
  const doc = makeFakeDocument({ panes: [pane], frames: [frame] });
  const win = makeFakeWindow("/env-1/thread-77");

  const bridge = createMomentoBridge({
    store,
    windowImpl: win,
    documentImpl: doc,
    widgetStateDebounceMs: 250,
    scheduleTimeout,
    clearScheduledTimeout,
  });
  bridge.start();

  // Two rapid debounced saves coalesce into one PUT.
  bridge.onMessage({
    origin: "null",
    source: contentWindow,
    data: {
      protocol: BRIDGE_PROTOCOL,
      type: "action",
      requestId: "save-1",
      action: "widget_state_set",
      payload: { state: { ticks: [1] } },
    },
  });
  bridge.onMessage({
    origin: "null",
    source: contentWindow,
    data: {
      protocol: BRIDGE_PROTOCOL,
      type: "action",
      requestId: "save-2",
      action: "widget_state_set",
      payload: { project: "example-org/example-repo", state: { ticks: [1, 2] } },
    },
  });

  assert.equal(requests.filter((r) => r.method === "PUT").length, 0);
  assert.equal(scheduled.length, 2);
  assert.equal(scheduled[0].cleared, true);
  assert.equal(scheduled[1].delay, 250);

  scheduled[1].fn();
  await new Promise((r) => setTimeout(r, 10));

  const putCalls = requests.filter((r) => r.method === "PUT");
  assert.equal(putCalls.length, 1);
  assert.deepEqual(putCalls[0].body.state, { ticks: [1, 2] });
  assert.equal(putCalls[0].body.thread_id, "thread-77");
  assert.equal(putCalls[0].body.frame_id, "checklist-1");
  assert.equal(putCalls[0].body.project, "example-org/example-repo");

  // Both coalesced waiters get action_result and never see the Bearer token.
  assert.equal(posted.length, 2);
  assert.equal(posted[0].message.requestId, "save-1");
  assert.equal(posted[1].message.requestId, "save-2");
  assert.equal(posted[1].message.ok, true);
  assert.equal(posted[1].message.result.revision, 1);
  assert.equal(JSON.stringify(posted).includes("motw_top_secret"), false);

  // Reload hydration via widget_state_ready restores persisted state.
  bridge.onMessage({
    origin: "null",
    source: contentWindow,
    data: {
      protocol: BRIDGE_PROTOCOL,
      type: "widget_state_ready",
    },
  });
  await new Promise((r) => setTimeout(r, 10));

  const hydrated = posted.at(-1).message;
  assert.equal(hydrated.type, "momento:widget_state");
  assert.equal(hydrated.thread_id, "thread-77");
  assert.equal(hydrated.frame_id, "checklist-1");
  assert.equal(hydrated.found, true);
  assert.deepEqual(hydrated.item.state, { ticks: [1, 2] });

  // Pending save flushes immediately on pagehide with keepalive: true.
  bridge.onMessage({
    origin: "null",
    source: contentWindow,
    data: {
      protocol: BRIDGE_PROTOCOL,
      type: "action",
      requestId: "save-3",
      action: "widget_state_set",
      payload: { state: { ticks: [1, 2, 3] } },
    },
  });
  win.dispatch("pagehide");
  await new Promise((r) => setTimeout(r, 10));
  const flushCall = requests.filter((r) => r.method === "PUT").at(-1);
  assert.equal(flushCall.keepalive, true);
  assert.deepEqual(flushCall.body.state, { ticks: [1, 2, 3] });

  // Explicit widget_state_get + widget_state_delete
  bridge.onMessage({
    origin: "null",
    source: contentWindow,
    data: {
      protocol: BRIDGE_PROTOCOL,
      type: "action",
      requestId: "get-1",
      action: "widget_state_get",
      payload: {},
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(posted.at(-1).message.result.item.revision, 2);

  bridge.onMessage({
    origin: "null",
    source: contentWindow,
    data: {
      protocol: BRIDGE_PROTOCOL,
      type: "action",
      requestId: "del-1",
      action: "widget_state_delete",
      payload: {},
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(posted.at(-1).message.result, { deleted: true });

  // Pending debounced save flushes on stop() instead of being dropped.
  bridge.onMessage({
    origin: "null",
    source: contentWindow,
    data: {
      protocol: BRIDGE_PROTOCOL,
      type: "action",
      requestId: "save-on-stop",
      action: "widget_state_set",
      payload: { state: { ticks: [1, 2, 3, 4] } },
    },
  });
  const putsBeforeStop = requests.filter((r) => r.method === "PUT").length;
  const pendingTimerBeforeStop = scheduled.at(-1);
  assert.equal(pendingTimerBeforeStop.cleared, false);

  bridge.stop();
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(pendingTimerBeforeStop.cleared, true);
  const putsAfterStop = requests.filter((r) => r.method === "PUT");
  assert.equal(putsAfterStop.length, putsBeforeStop + 1);
  assert.equal(putsAfterStop.at(-1).keepalive, true);
  assert.deepEqual(putsAfterStop.at(-1).body.state, { ticks: [1, 2, 3, 4] });
  assert.equal(posted.at(-1).message.requestId, "save-on-stop");
  assert.equal(posted.at(-1).message.ok, true);
  assert.equal(win.listenerCount("pagehide"), 0);
  assert.equal(win.listenerCount("beforeunload"), 0);
});

test("composer bridge supports textarea, contenteditable, replace/append, submit, duplicate protection, and missing composer", () => {
  assert.equal(validateComposerPayload({ text: "   " }).ok, false);
  assert.equal(validateComposerPayload({ text: "a".repeat(MAX_COMPOSER_TEXT_LENGTH + 1) }).ok, false);
  assert.equal(validateComposerPayload({ text: "hi", mode: "overwrite" }).ok, false);

  // 1. Textarea + submit button + replace/append + duplicate send guard
  let clicked = 0;
  const submitButton = {
    disabled: false,
    getAttribute: () => null,
    click() {
      clicked += 1;
    },
  };
  const textarea = makeFakeTextarea({ initialValue: "Existing draft" });
  const paneA = makeFakePane({ chatKey: "env:a", active: true, composer: textarea, submitButton });
  const { frame: frameA, contentWindow: cwA } = makeIframe({ pane: paneA });
  const docA = makeFakeDocument({ panes: [paneA], frames: [frameA] });
  const composerA = createComposerBridge({ documentImpl: docA, windowImpl: makeFakeWindow() });

  const appendRes = composerA.draft({ source: cwA, text: "Appended line", mode: "append" });
  assert.deepEqual(appendRes, { ok: true, action: "draft" });
  assert.equal(textarea.focused, true);
  assert.equal(textarea.value, "Existing draft\nAppended line");
  assert.deepEqual(textarea.events.map((e) => e.type), ["input", "change"]);

  const sendRes = composerA.send({ source: cwA, text: "Final message", mode: "replace", requestId: "send-1" });
  assert.deepEqual(sendRes, { ok: true, action: "send" });
  assert.equal(textarea.value, "Final message");
  assert.equal(clicked, 1);

  const dupRes = composerA.send({ source: cwA, text: "Final message", mode: "replace", requestId: "send-1" });
  assert.deepEqual(dupRes, { ok: false, error: "duplicate_request" });
  assert.equal(clicked, 1);

  // 2. Contenteditable + Enter keydown fallback when no submit button exists
  const editable = makeFakeContentEditable({ initialText: "Hello " });
  const paneB = makeFakePane({ chatKey: "env:b", active: true, composer: editable });
  const { frame: frameB, contentWindow: cwB } = makeIframe({ pane: paneB });
  const docB = makeFakeDocument({ panes: [paneB], frames: [frameB] });
  const composerB = createComposerBridge({ documentImpl: docB, windowImpl: makeFakeWindow() });

  const ceSend = composerB.send({ source: cwB, text: "world", mode: "append", requestId: "send-ce-1" });
  assert.deepEqual(ceSend, { ok: true, action: "send" });
  assert.equal(editable.textContent, "Hello world");
  assert.equal(editable.events[0].type, "input");
  assert.equal(editable.events[1].type, "keydown");
  assert.equal(editable.events[1].key, "Enter");
  assert.equal(editable.events[1].shiftKey, false);

  // 3. Missing composer returns composer_not_found
  const emptyDoc = makeFakeDocument();
  const composerEmpty = createComposerBridge({ documentImpl: emptyDoc, windowImpl: makeFakeWindow() });
  assert.deepEqual(composerEmpty.draft({ source: cwA, text: "Hi" }), { ok: false, error: "composer_not_found" });
  assert.deepEqual(composerEmpty.send({ source: cwA, text: "Hi" }), { ok: false, error: "composer_not_found" });
});

test("composer bridge isolates split panes and never falls through from hidden or disabled owning panes", () => {
  let activeClicks = 0;
  const activeSubmit = {
    disabled: false,
    getAttribute: () => null,
    click() {
      activeClicks += 1;
    },
  };
  const activeTextarea = makeFakeTextarea();
  const fallbackTextarea = makeFakeTextarea();
  const hiddenPaneTextarea = makeFakeTextarea();

  const hiddenOwningPane = makeFakePane({
    chatKey: "env:hidden",
    active: false,
    hidden: true,
    composer: hiddenPaneTextarea,
  });
  const disabledOwningPane = makeFakePane({
    chatKey: "env:disabled",
    active: false,
    composer: null,
  });
  const activePane = makeFakePane({
    chatKey: "env:active",
    active: true,
    composer: activeTextarea,
    submitButton: activeSubmit,
  });

  const { frame: hiddenFrame, contentWindow: hiddenCw } = makeIframe({ pane: hiddenOwningPane });
  const { frame: disabledFrame, contentWindow: disabledCw } = makeIframe({ pane: disabledOwningPane });
  const { frame: activeFrame, contentWindow: activeCw } = makeIframe({ pane: activePane });

  const doc = makeFakeDocument({
    panes: [hiddenOwningPane, disabledOwningPane, activePane],
    frames: [hiddenFrame, disabledFrame, activeFrame],
    activeKey: "env:active",
    fallbackComposer: fallbackTextarea,
  });
  const composer = createComposerBridge({ documentImpl: doc, windowImpl: makeFakeWindow() });

  // Hidden owning pane must not fall through to activePane or document fallback.
  assert.deepEqual(composer.draft({ source: hiddenCw, text: "Leak attempt 1" }), {
    ok: false,
    error: "composer_not_found",
  });
  assert.deepEqual(composer.send({ source: hiddenCw, text: "Leak attempt 2", requestId: "leak-1" }), {
    ok: false,
    error: "composer_not_found",
  });

  // Visible owning pane with no eligible composer must not fall through either.
  assert.deepEqual(composer.draft({ source: disabledCw, text: "Leak attempt 3" }), {
    ok: false,
    error: "composer_not_found",
  });
  assert.deepEqual(composer.send({ source: disabledCw, text: "Leak attempt 4", requestId: "leak-2" }), {
    ok: false,
    error: "composer_not_found",
  });

  assert.equal(hiddenPaneTextarea.value, "");
  assert.equal(activeTextarea.value, "");
  assert.equal(fallbackTextarea.value, "");
  assert.equal(activeClicks, 0);

  // Active pane's own iframe still injects into activePane's composer.
  assert.deepEqual(composer.draft({ source: activeCw, text: "Scoped draft" }), { ok: true, action: "draft" });
  assert.equal(activeTextarea.value, "Scoped draft");
});

test("momento bridge routes top-level and protocol composer messages and rejects untrusted origins/sources", () => {
  const textarea = makeFakeTextarea();
  const pane = makeFakePane({ chatKey: "env-1:thread-5", active: true, composer: textarea });
  const { frame: trustedFrame, contentWindow: trustedWin, posted: trustedPosted } = makeIframe({
    sandbox: "allow-scripts",
    pane,
  });
  const { frame: untrustedFrame, contentWindow: untrustedWin, posted: untrustedPosted } = makeIframe({
    sandbox: "",
    pane,
  });
  const doc = makeFakeDocument({ panes: [pane], frames: [trustedFrame, untrustedFrame] });
  const win = makeFakeWindow("/env-1/thread-5", "https://t3.example.com");

  const store = createWidgetStateStore({
    baseUrl: "https://momento.example.com",
    token: "motw_top_secret",
    fetchImpl: async () => makeJsonResponse({}),
  });
  const bridge = createMomentoBridge({ store, windowImpl: win, documentImpl: doc });

  // Untrusted iframe rejected for top-level composer message
  bridge.onMessage({
    origin: "https://evil.example.com",
    source: untrustedWin,
    data: { type: "t3:draft_message", text: "nope", requestId: "bad-1" },
  });
  assert.equal(textarea.value, "");
  assert.equal(untrustedPosted.length, 0);

  // Trusted opaque sandboxed iframe succeeds with top-level t3:draft_message
  bridge.onMessage({
    origin: "null",
    source: trustedWin,
    data: { type: "t3:draft_message", text: "Draft via top-level", requestId: "top-1" },
  });
  assert.equal(textarea.value, "Draft via top-level");
  assert.deepEqual(trustedPosted.at(-1).message, {
    type: "t3:composer_result",
    requestId: "top-1",
    ok: true,
    action: "draft",
  });

  // Trusted iframe succeeds with momento.bridge.v1 action t3_send_message
  bridge.onMessage({
    origin: "null",
    source: trustedWin,
    data: {
      protocol: BRIDGE_PROTOCOL,
      type: "action",
      requestId: "act-send-1",
      action: "t3_send_message",
      payload: { text: "Sent via bridge action", mode: "replace" },
    },
  });
  assert.equal(textarea.value, "Sent via bridge action");
  assert.deepEqual(trustedPosted.at(-1).message, {
    protocol: BRIDGE_PROTOCOL,
    type: "momento:action_result",
    requestId: "act-send-1",
    ok: true,
    result: { ok: true, action: "send" },
  });
});

test("createComposerMessageListener authorizes configured composer embed iframes by exact origin", () => {
  const textarea = makeFakeTextarea();
  const pane = makeFakePane({ chatKey: "env-1:thread-9", active: true, composer: textarea });
  const { frame: embedFrame, contentWindow: embedWin, posted: embedPosted } = makeIframe({
    sandbox: "",
    attrs: {
      "data-t3-composer-embed": "status-bar",
      "data-t3-composer-embed-origin": "https://widgets.example.com",
    },
    pane,
  });
  embedFrame.dataset.t3ComposerEmbedOrigin = "https://widgets.example.com";
  const doc = makeFakeDocument({ panes: [pane], frames: [embedFrame] });
  const win = makeFakeWindow("/env-1/thread-9", "https://t3.example.com");

  const listener = createComposerMessageListener({ windowImpl: win, documentImpl: doc });

  // Wrong origin is ignored.
  listener.onMessage({
    origin: "https://evil.example.com",
    source: embedWin,
    data: { type: "t3:draft_message", text: "blocked", requestId: "e-1" },
  });
  assert.equal(textarea.value, "");
  assert.equal(embedPosted.length, 0);

  // Matching embed origin drafts cleanly into the owning pane.
  listener.onMessage({
    origin: "https://widgets.example.com",
    source: embedWin,
    data: { type: "t3:draft_message", text: "From embed", requestId: "e-2" },
  });
  assert.equal(textarea.value, "From embed");
  assert.deepEqual(embedPosted.at(-1), {
    targetOrigin: "https://widgets.example.com",
    message: {
      type: "t3:composer_result",
      requestId: "e-2",
      ok: true,
      action: "draft",
    },
  });
});

test("createWidgetStateStore exchanges Tailscale token lazily and retries once on 401", async () => {
  const calls = [];
  let tokenCount = 0;
  let getCount = 0;
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method, headers: init.headers });
    if (url.endsWith("/api/v1/auth/tailscale-widget-token")) {
      tokenCount += 1;
      return makeJsonResponse({
        token: `motw_auto_${tokenCount}`,
        expires_at: new Date(Date.now() + 1800_000).toISOString(),
      });
    }
    getCount += 1;
    if (getCount === 1) {
      return makeJsonResponse({ error: "expired" }, 401);
    }
    return makeJsonResponse({ found: true, item: { state: { done: true } } });
  };

  const store = createWidgetStateStore({
    baseUrl: "https://momento.example.com",
    fetchImpl,
  });
  const result = await store.getWidgetState({ threadId: "t-1", frameId: "f-1" });
  assert.equal(result.found, true);
  assert.equal(tokenCount, 2);
  assert.equal(getCount, 2);
  assert.equal(calls.at(-1).headers.Authorization, "Bearer motw_auto_2");
});

test("momento bridge routes t3:open_thread from trusted html_render frames with optional protocol and posts ack", () => {
  const pane = makeFakePane({ chatKey: "hq0:thread-1", active: true });
  const { frame: sandboxFrame, contentWindow: sandboxWin, posted: sandboxPosted } = makeIframe({
    sandbox: "allow-scripts",
    pane,
  });
  const { frame: openUiFrame, contentWindow: openUiWin, posted: openUiPosted } = makeIframe({
    sandbox: "",
    attrs: { "data-t3-openui-frame": "true" },
    pane,
  });
  const { frame: untrustedFrame, contentWindow: untrustedWin, posted: untrustedPosted } = makeIframe({
    sandbox: "allow-scripts allow-same-origin",
    pane,
  });
  const doc = makeFakeDocument({
    panes: [pane],
    frames: [sandboxFrame, openUiFrame, untrustedFrame],
  });
  const win = makeFakeWindow("/hq0/thread-1", "https://t3.example.com");

  const opened = [];
  const bridge = createMomentoBridge({
    store: {
      getWidgetState: async () => ({ found: false, item: null }),
      setWidgetState: async () => ({}),
      deleteWidgetState: async () => ({}),
    },
    windowImpl: win,
    documentImpl: doc,
    openThread: (target) => {
      opened.push(target);
      return { ok: true };
    },
  });

  // Untrusted frame is ignored.
  bridge.onMessage({
    origin: "https://t3.example.com",
    source: untrustedWin,
    data: {
      protocol: "t3.widget.v1",
      type: "t3:open_thread",
      href: "t3-thread://v2/hq0/thread-2",
      requestId: "u-1",
    },
  });
  assert.equal(opened.length, 0);
  assert.equal(untrustedPosted.length, 0);

  // Untrusted cross-origin is ignored.
  bridge.onMessage({
    origin: "https://evil.example.com",
    source: openUiWin,
    data: {
      protocol: "t3.widget.v1",
      type: "t3:open_thread",
      href: "t3-thread://v2/hq0/thread-2",
      requestId: "u-2",
    },
  });
  assert.equal(opened.length, 0);
  assert.equal(openUiPosted.length, 0);

  // Sandboxed html_render frame without protocol field succeeds via href.
  bridge.onMessage({
    origin: "null",
    source: sandboxWin,
    data: {
      type: "t3:open_thread",
      href: "t3-thread://v2/hq0/mcp%3Alaunch%3Aabc123",
      requestId: "hr-1",
    },
  });
  assert.deepEqual(opened, [{ environmentId: "hq0", threadId: "mcp:launch:abc123" }]);
  assert.deepEqual(sandboxPosted.at(-1), {
    targetOrigin: "*",
    message: {
      protocol: "t3.widget.v1",
      type: "t3:open_thread_result",
      requestId: "hr-1",
      ok: true,
    },
  });

  // Same-origin marked openui frame with t3.widget.v1 protocol and explicit IDs succeeds.
  bridge.onMessage({
    origin: "https://t3.example.com",
    source: openUiWin,
    data: {
      protocol: "t3.widget.v1",
      type: "t3:open_thread",
      environmentId: "eu2",
      threadId: "mcp:launch:xyz789",
      requestId: "hr-2",
    },
  });
  assert.deepEqual(opened.at(-1), { environmentId: "eu2", threadId: "mcp:launch:xyz789" });
  assert.deepEqual(openUiPosted.at(-1), {
    targetOrigin: "https://t3.example.com",
    message: {
      protocol: "t3.widget.v1",
      type: "t3:open_thread_result",
      requestId: "hr-2",
      ok: true,
    },
  });

  // Unsafe href from trusted html_render frame returns ok: false ack and does not navigate.
  bridge.onMessage({
    origin: "null",
    source: sandboxWin,
    data: {
      protocol: "t3.widget.v1",
      type: "t3:open_thread",
      href: "https://evil.example.com/phish",
      requestId: "hr-3",
    },
  });
  assert.equal(opened.length, 2);
  assert.equal(sandboxPosted.at(-1).targetOrigin, "*");
  assert.equal(sandboxPosted.at(-1).message.protocol, "t3.widget.v1");
  assert.equal(sandboxPosted.at(-1).message.type, "t3:open_thread_result");
  assert.equal(sandboxPosted.at(-1).message.requestId, "hr-3");
  assert.equal(sandboxPosted.at(-1).message.ok, false);
  assert.equal(typeof sandboxPosted.at(-1).message.error, "string");
});
