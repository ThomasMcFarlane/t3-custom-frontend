export const WIDGET_PROTOCOL = "t3.widget.v1";
export const MAX_COMPOSER_TEXT_LENGTH = 65536;
export const ALLOWED_COMPOSER_MODES = Object.freeze(["replace", "append"]);

const T3_THREAD_HREF_PATTERN = /^t3-thread:\/\/v2\/([^/?#]+)\/([^/?#]+)$/;
const UNSAFE_SEGMENT_PATTERN = /[/\\\u0000-\u001f\u007f]/;

export function normaliseRequestId(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function validateThreadSegment(raw, { forbidColon = false } = {}) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") return null;
  if (UNSAFE_SEGMENT_PATTERN.test(trimmed)) return null;
  if (forbidColon && trimmed.includes(":")) return null;
  return trimmed;
}

export function parseT3ThreadHref(href) {
  if (typeof href !== "string") {
    return { ok: false, error: "invalid t3-thread://v2/ href" };
  }
  const trimmed = href.trim();
  const match = T3_THREAD_HREF_PATTERN.exec(trimmed);
  if (!match) {
    return { ok: false, error: "invalid t3-thread://v2/ href" };
  }
  let rawEnv;
  let rawThread;
  try {
    rawEnv = decodeURIComponent(match[1]);
    rawThread = decodeURIComponent(match[2]);
  } catch {
    return { ok: false, error: "invalid t3-thread://v2/ href encoding" };
  }
  const environmentId = validateThreadSegment(rawEnv, { forbidColon: true });
  const threadId = validateThreadSegment(rawThread);
  if (!environmentId || !threadId) {
    return { ok: false, error: "invalid t3-thread://v2/ href segments" };
  }
  return { ok: true, environmentId, threadId };
}

export function parseOpenThreadTarget(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { ok: false, error: "open_thread payload must be an object" };
  }
  const hasEnv = typeof data.environmentId === "string" && data.environmentId.trim().length > 0;
  const hasThread = typeof data.threadId === "string" && data.threadId.trim().length > 0;
  if (hasEnv && hasThread) {
    const environmentId = validateThreadSegment(data.environmentId, { forbidColon: true });
    const threadId = validateThreadSegment(data.threadId);
    if (!environmentId || !threadId) {
      return { ok: false, error: "invalid environmentId or threadId" };
    }
    return { ok: true, environmentId, threadId };
  }
  if (typeof data.href === "string" && data.href.trim().length > 0) {
    return parseT3ThreadHref(data.href);
  }
  return {
    ok: false,
    error: "open_thread requires a valid t3-thread://v2/<environmentId>/<threadId> href or environmentId and threadId",
  };
}

let registeredOpenThreadHandler = null;

export function setHostOpenThreadHandler(handler) {
  const next = typeof handler === "function" ? handler : null;
  registeredOpenThreadHandler = next;
  return () => {
    if (registeredOpenThreadHandler === next) {
      registeredOpenThreadHandler = null;
    }
  };
}

export function getHostOpenThreadHandler() {
  return registeredOpenThreadHandler;
}

export function buildOpenThreadResultMessage({ requestId = null, ok, error = null } = {}) {
  const payload = {
    protocol: WIDGET_PROTOCOL,
    type: "t3:open_thread_result",
    requestId: normaliseRequestId(requestId),
    ok: Boolean(ok),
  };
  if (!payload.ok) {
    payload.error = typeof error === "string" && error.trim() ? error.trim() : "open_thread failed";
  }
  return payload;
}

export function executeOpenThreadRequest(data, openThread = getHostOpenThreadHandler()) {
  const requestId = normaliseRequestId(data?.requestId);
  const parsed = parseOpenThreadTarget(data);
  if (!parsed.ok) {
    return buildOpenThreadResultMessage({ requestId, ok: false, error: parsed.error });
  }
  if (typeof openThread !== "function") {
    return buildOpenThreadResultMessage({
      requestId,
      ok: false,
      error: "open_thread handler is not available",
    });
  }
  try {
    const result = openThread({
      environmentId: parsed.environmentId,
      threadId: parsed.threadId,
    });
    if (result && typeof result === "object" && result.ok === false) {
      return buildOpenThreadResultMessage({
        requestId,
        ok: false,
        error: result.error ?? "open_thread failed",
      });
    }
    return buildOpenThreadResultMessage({ requestId, ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error ?? "open_thread failed");
    return buildOpenThreadResultMessage({ requestId, ok: false, error: message });
  }
}

const COMPOSER_SELECTORS = Object.freeze([
  "textarea:not([disabled]):not([readonly])",
  '[contenteditable="true"]:not([aria-disabled="true"])',
  '[contenteditable=""]:not([aria-disabled="true"])',
  '[role="textbox"][contenteditable]:not([contenteditable="false"])',
]);

const SUBMIT_BUTTON_SELECTORS = Object.freeze([
  'button[type="submit"]:not([disabled])',
  'button[data-testid*="send" i]:not([disabled])',
  'button[aria-label*="send" i]:not([disabled])',
  'button[title*="send" i]:not([disabled])',
]);

const MAX_REMEMBERED_SEND_IDS = 200;

export function validateComposerPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "composer payload must be an object" };
  }
  const text = payload.text;
  if (typeof text !== "string" || text.trim().length === 0) {
    return { ok: false, error: "text must be a non-empty string" };
  }
  if (text.length > MAX_COMPOSER_TEXT_LENGTH) {
    return {
      ok: false,
      error: `text exceeds maximum length of ${MAX_COMPOSER_TEXT_LENGTH} characters`,
    };
  }
  const mode = payload.mode === undefined || payload.mode === null ? "replace" : payload.mode;
  if (typeof mode !== "string" || !ALLOWED_COMPOSER_MODES.includes(mode)) {
    return { ok: false, error: `mode must be one of: ${ALLOWED_COMPOSER_MODES.join(", ")}` };
  }
  const requestId = typeof payload.requestId === "string" && payload.requestId.trim()
    ? payload.requestId.trim()
    : null;
  return { ok: true, value: { text, mode, requestId } };
}

export function findIframeElement(source, documentImpl = globalThis.document ?? null) {
  if (!source || !documentImpl?.querySelectorAll) return null;
  const frames = documentImpl.querySelectorAll("iframe");
  for (const frame of frames) {
    if (frame?.contentWindow === source) return frame;
  }
  return null;
}

export function findOwningPane(source, documentImpl = globalThis.document ?? null) {
  const frame = findIframeElement(source, documentImpl);
  const directPane = frame?.closest?.("[data-t3-split-chat]") ?? null;
  if (directPane) return directPane;

  const activePane = documentImpl?.querySelector?.("[data-t3-split-chat][data-split-active]") ?? null;
  if (activePane) return activePane;

  const workspace = documentImpl?.querySelector?.("[data-t3-split-active]") ?? null;
  const activeKey = workspace?.dataset?.t3SplitActive ?? workspace?.getAttribute?.("data-t3-split-active") ?? null;
  if (activeKey && documentImpl?.querySelectorAll) {
    const panes = documentImpl.querySelectorAll("[data-t3-split-chat]");
    for (const pane of panes) {
      const key = pane?.dataset?.t3SplitChat ?? pane?.getAttribute?.("data-t3-split-chat") ?? null;
      if (key === activeKey) return pane;
    }
  }
  return null;
}

function isHiddenOrInert(element) {
  if (!element) return true;
  if (element.hidden || element.inert) return true;
  if (typeof element.getAttribute === "function") {
    if (element.getAttribute("data-split-hidden") !== null) return true;
    if (element.getAttribute("aria-hidden") === "true") return true;
  }
  if (typeof element.closest === "function" && element.closest("[hidden], [inert], [data-split-hidden]")) {
    return true;
  }
  return false;
}

function queryComposerInRoot(root) {
  if (!root) return null;
  for (const selector of COMPOSER_SELECTORS) {
    if (typeof root.querySelectorAll === "function") {
      const matches = root.querySelectorAll(selector);
      for (const candidate of matches) {
        if (!isHiddenOrInert(candidate)) return candidate;
      }
    } else if (typeof root.querySelector === "function") {
      const candidate = root.querySelector(selector);
      if (candidate && !isHiddenOrInert(candidate)) return candidate;
    }
  }
  return null;
}

export function findComposer(source, documentImpl = globalThis.document ?? null) {
  const frame = findIframeElement(source, documentImpl);
  const directPane = frame?.closest?.("[data-t3-split-chat]") ?? null;
  if (directPane) {
    if (isHiddenOrInert(directPane)) return null;
    const inDirectPane = queryComposerInRoot(directPane);
    return inDirectPane ? { composer: inDirectPane, pane: directPane } : null;
  }

  const owningPane = findOwningPane(source, documentImpl);
  if (owningPane) {
    if (isHiddenOrInert(owningPane)) return null;
    const inPane = queryComposerInRoot(owningPane);
    return inPane ? { composer: inPane, pane: owningPane } : null;
  }

  const inDoc = queryComposerInRoot(documentImpl);
  if (inDoc) return { composer: inDoc, pane: documentImpl };
  return null;
}

function combineText(existing, incoming, mode) {
  if (mode !== "append" || !existing) return incoming;
  return /\s$/.test(existing) ? `${existing}${incoming}` : `${existing}\n${incoming}`;
}

function makeEvent(ctor, fallbackCtor, type, init) {
  if (typeof ctor === "function") {
    try {
      return new ctor(type, init);
    } catch {
      // Fall through to fallback constructor.
    }
  }
  if (typeof fallbackCtor === "function") {
    try {
      const event = new fallbackCtor(type, init);
      if (init && typeof init === "object") {
        for (const [key, value] of Object.entries(init)) {
          if (!(key in event)) {
            try {
              event[key] = value;
            } catch {
              // Ignore read-only properties.
            }
          }
        }
      }
      return event;
    } catch {
      return { type, ...init };
    }
  }
  return { type, ...init };
}

export function applyComposerText(composer, text, mode = "replace", windowImpl = globalThis.window ?? null) {
  composer.focus?.();
  const tag = String(composer.tagName ?? "").toUpperCase();
  const isTextControl = tag === "TEXTAREA" || tag === "INPUT";
  const EventCtor = windowImpl?.Event ?? globalThis.Event;
  const InputEventCtor = windowImpl?.InputEvent ?? globalThis.InputEvent;

  if (isTextControl) {
    const existing = typeof composer.value === "string" ? composer.value : "";
    const nextValue = combineText(existing, text, mode);
    const proto = tag === "TEXTAREA"
      ? windowImpl?.HTMLTextAreaElement?.prototype ?? globalThis.HTMLTextAreaElement?.prototype
      : windowImpl?.HTMLInputElement?.prototype ?? globalThis.HTMLInputElement?.prototype;
    const nativeSetter = proto ? Object.getOwnPropertyDescriptor(proto, "value")?.set : null;
    if (typeof nativeSetter === "function") {
      nativeSetter.call(composer, nextValue);
    } else {
      composer.value = nextValue;
    }
    composer.dispatchEvent?.(makeEvent(InputEventCtor, EventCtor, "input", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: text,
    }));
    composer.dispatchEvent?.(makeEvent(EventCtor, null, "change", {
      bubbles: true,
    }));
    return nextValue;
  }

  const existing = typeof composer.textContent === "string"
    ? composer.textContent
    : typeof composer.innerText === "string"
      ? composer.innerText
      : "";
  const nextValue = combineText(existing, text, mode);
  composer.textContent = nextValue;
  composer.dispatchEvent?.(makeEvent(InputEventCtor, EventCtor, "input", {
    bubbles: true,
    cancelable: true,
    inputType: "insertText",
    data: text,
  }));
  return nextValue;
}

function findSubmitButton(composer, pane) {
  const scopes = [];
  const form = composer?.closest?.("form") ?? null;
  if (form) scopes.push(form);
  if (pane && pane !== form) scopes.push(pane);
  if (composer?.parentElement && !scopes.includes(composer.parentElement)) {
    scopes.push(composer.parentElement);
  }

  for (const scope of scopes) {
    for (const selector of SUBMIT_BUTTON_SELECTORS) {
      if (typeof scope.querySelectorAll === "function") {
        const matches = scope.querySelectorAll(selector);
        for (const button of matches) {
          if (!isHiddenOrInert(button) && !button.disabled) return button;
        }
      } else if (typeof scope.querySelector === "function") {
        const button = scope.querySelector(selector);
        if (button && !isHiddenOrInert(button) && !button.disabled) return button;
      }
    }
  }
  return null;
}

export function triggerComposerSubmit(composer, pane, windowImpl = globalThis.window ?? null) {
  const button = findSubmitButton(composer, pane);
  if (button && typeof button.click === "function") {
    button.click();
    return "button";
  }

  const EventCtor = windowImpl?.Event ?? globalThis.Event;
  const KeyboardEventCtor = windowImpl?.KeyboardEvent ?? globalThis.KeyboardEvent;
  composer.dispatchEvent?.(makeEvent(KeyboardEventCtor, EventCtor, "keydown", {
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    which: 13,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    bubbles: true,
    cancelable: true,
  }));
  return "enter";
}

export function createComposerBridge({
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
} = {}) {
  const seenSendRequestIds = new Set();

  function rememberSendId(requestId) {
    if (!requestId) return;
    seenSendRequestIds.add(requestId);
    if (seenSendRequestIds.size > MAX_REMEMBERED_SEND_IDS) {
      const oldest = seenSendRequestIds.values().next().value;
      if (oldest !== undefined) seenSendRequestIds.delete(oldest);
    }
  }

  function draft({ source, text, mode, requestId } = {}) {
    const valid = validateComposerPayload({ text, mode, requestId });
    if (!valid.ok) return { ok: false, error: valid.error };

    const located = findComposer(source, documentImpl);
    if (!located) return { ok: false, error: "composer_not_found" };

    applyComposerText(located.composer, valid.value.text, valid.value.mode, windowImpl);
    return { ok: true, action: "draft" };
  }

  function send({ source, text, mode, requestId } = {}) {
    const valid = validateComposerPayload({ text, mode, requestId });
    if (!valid.ok) return { ok: false, error: valid.error };

    if (valid.value.requestId && seenSendRequestIds.has(valid.value.requestId)) {
      return { ok: false, error: "duplicate_request" };
    }

    const located = findComposer(source, documentImpl);
    if (!located) return { ok: false, error: "composer_not_found" };

    if (valid.value.requestId) {
      rememberSendId(valid.value.requestId);
    }

    applyComposerText(located.composer, valid.value.text, valid.value.mode, windowImpl);
    triggerComposerSubmit(located.composer, located.pane, windowImpl);
    return { ok: true, action: "send" };
  }

  return {
    draft,
    send,
  };
}

function getFrameSandboxTokens(frame) {
  if (!frame) return null;
  if (typeof frame.sandbox?.contains === "function") {
    return { has: (token) => Boolean(frame.sandbox.contains(token)) };
  }
  const attr = typeof frame.sandbox === "string"
    ? frame.sandbox
    : typeof frame.getAttribute === "function"
      ? frame.getAttribute("sandbox")
      : null;
  if (typeof attr !== "string") return null;
  const tokens = new Set(attr.trim().split(/\s+/).filter(Boolean));
  return { has: (token) => tokens.has(token) };
}

function isSameHostOrigin(origin, windowImpl) {
  const hostOrigin = windowImpl?.location?.origin;
  return typeof hostOrigin === "string" && hostOrigin.length > 0 && hostOrigin !== "null" && origin === hostOrigin;
}

export function isTrustedComposerFrame(
  source,
  documentImpl = globalThis.document ?? null,
  event = null,
  windowImpl = globalThis.window ?? null,
) {
  const frame = findIframeElement(source, documentImpl);
  if (!frame) return false;

  const embedOrigin = frame.dataset?.t3ComposerEmbedOrigin
    ?? (typeof frame.getAttribute === "function" ? frame.getAttribute("data-t3-composer-embed-origin") : null);
  if (typeof embedOrigin === "string" && embedOrigin.length > 0 && embedOrigin !== "null") {
    return event ? event.origin === embedOrigin : true;
  }

  const sandbox = getFrameSandboxTokens(frame);
  const isOpaqueSandboxed = Boolean(
    sandbox && sandbox.has("allow-scripts") && !sandbox.has("allow-same-origin"),
  );
  const hasMarker = (typeof frame.getAttribute === "function"
    && frame.getAttribute("data-t3-openui-frame") === "true")
    || frame.dataset?.t3OpenuiFrame === "true";

  if (!isOpaqueSandboxed && !hasMarker) return false;
  if (!event) return true;
  if (isOpaqueSandboxed) return event.origin === "null";
  return isSameHostOrigin(event.origin, windowImpl);
}

function composerTargetOriginFor(origin) {
  if (!origin || origin === "null") return "*";
  return origin;
}

export function createComposerMessageListener({
  windowImpl = globalThis.window ?? null,
  documentImpl = globalThis.document ?? null,
  composerBridge = null,
  isTrustedFrame = (source, event) => isTrustedComposerFrame(source, documentImpl, event, windowImpl),
} = {}) {
  const bridge = composerBridge ?? createComposerBridge({ documentImpl, windowImpl });
  let started = false;

  function onMessage(event) {
    const data = event?.data;
    if (!data || typeof data !== "object") return;
    if (data.type !== "t3:draft_message" && data.type !== "t3:send_message") return;

    const source = event.source;
    if (!source || source === windowImpl) return;
    if (!isTrustedFrame(source, event)) return;

    const requestId = typeof data.requestId === "string" && data.requestId.trim()
      ? data.requestId.trim()
      : null;
    const outcome = data.type === "t3:send_message"
      ? bridge.send({ source, text: data.text, mode: data.mode, requestId })
      : bridge.draft({ source, text: data.text, mode: data.mode, requestId });

    if (typeof source.postMessage === "function" && !source.closed) {
      try {
        source.postMessage(
          { type: "t3:composer_result", requestId, ...outcome },
          composerTargetOriginFor(event.origin),
        );
      } catch {
        // Ignore postMessage failures when the frame has detached.
      }
    }
  }

  function start() {
    if (started) return;
    started = true;
    windowImpl?.addEventListener?.("message", onMessage);
  }

  function stop() {
    if (!started) return;
    started = false;
    windowImpl?.removeEventListener?.("message", onMessage);
  }

  return { start, stop, onMessage };
}

let activeComposerListener = null;
export function installComposerBridge(options = {}) {
  if (activeComposerListener) {
    activeComposerListener.stop();
  }
  activeComposerListener = createComposerMessageListener(options);
  activeComposerListener.start();
  return () => {
    activeComposerListener?.stop();
    activeComposerListener = null;
  };
}
