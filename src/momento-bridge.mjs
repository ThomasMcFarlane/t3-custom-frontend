import {
  ALLOWED_ICON_MEDIA_TYPES,
  getMomentoStore,
  parseProjectKey,
  validateMutation,
  validateWidgetStateId,
  validateWidgetStateValue,
} from "./momento-live.mjs";
import {
  createComposerBridge,
  findIframeElement,
} from "./t3-composer-bridge.mjs";

export const BRIDGE_PROTOCOL = "momento.bridge.v1";
export const DEFAULT_WIDGET_STATE_DEBOUNCE_MS = 250;

const ALLOWED_ICON_DATA_URL_PATTERN = new RegExp(
  `^data:(${ALLOWED_ICON_MEDIA_TYPES.map((type) => type.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")});base64,`,
);

/**
 * Build a read-only map of project icons safe for sandboxed OpenUI iframes.
 * Excludes host-origin blob object URLs and exposes self-contained data URLs only.
 */
function sanitiseProjectIconsForBridge(projectIcons) {
  const out = {};
  if (!projectIcons || typeof projectIcons !== "object") return out;
  for (const [key, entry] of Object.entries(projectIcons)) {
    if (!entry || typeof entry !== "object") continue;
    const dataUrl = typeof entry.dataUrl === "string" && ALLOWED_ICON_DATA_URL_PATTERN.test(entry.dataUrl)
      ? entry.dataUrl
      : null;
    if (!dataUrl) continue;
    out[key] = {
      project: key,
      iconUrl: typeof entry.iconUrl === "string" ? entry.iconUrl : null,
      iconEtag: typeof entry.iconEtag === "string" ? entry.iconEtag : null,
      mediaType: typeof entry.mediaType === "string" ? entry.mediaType : null,
      iconDataUrl: dataUrl,
    };
  }
  return out;
}

/**
 * Strip any host-internal or sensitive fields before posting state to a sandboxed frame.
 */
export function sanitiseStateForBridge(state) {
  const projectIcons = sanitiseProjectIconsForBridge(state?.projectIcons);
  const rawSnapshot = state?.snapshot ?? null;
  let snapshot = rawSnapshot;
  if (rawSnapshot && typeof rawSnapshot === "object") {
    const activeProjectKey = rawSnapshot.project ?? state?.project ?? null;
    const activeIcon = activeProjectKey ? projectIcons[activeProjectKey] ?? null : null;
    snapshot = {
      ...rawSnapshot,
      ...(activeIcon ? { iconDataUrl: activeIcon.iconDataUrl } : {}),
      ...(Array.isArray(rawSnapshot.projects)
        ? {
            projects: rawSnapshot.projects.map((entry) => {
              const icon = entry?.key ? projectIcons[entry.key] ?? null : null;
              return icon ? { ...entry, iconDataUrl: icon.iconDataUrl } : entry;
            }),
          }
        : {}),
    };
  }
  return {
    protocol: BRIDGE_PROTOCOL,
    type: "momento:state",
    configured: Boolean(state?.configured),
    connectionState: state?.connectionState ?? "unconfigured",
    project: state?.project ?? null,
    lastEventId: state?.lastEventId ?? null,
    lastError: state?.lastError ?? null,
    snapshot,
    projectIcons,
  };
}

export function sanitiseEventForBridge(frame) {
  return {
    protocol: BRIDGE_PROTOCOL,
    type: "momento:event",
    event: {
      id: frame?.id ?? null,
      event: frame?.event ?? "message",
      data: frame?.data ?? null,
    },
  };
}

function getSandboxTokens(frame) {
  if (!frame) return null;
  if (typeof frame.sandbox?.contains === "function") {
    return {
      has: (token) => Boolean(frame.sandbox.contains(token)),
    };
  }
  const attr = typeof frame.sandbox === "string"
    ? frame.sandbox
    : typeof frame.getAttribute === "function"
      ? frame.getAttribute("sandbox")
      : null;
  if (typeof attr !== "string") return null;
  const tokens = new Set(attr.trim().split(/\s+/).filter(Boolean));
  return {
    has: (token) => tokens.has(token),
  };
}

function hasOpenUiFrameMarker(frame) {
  if (!frame) return false;
  if (typeof frame.getAttribute === "function" && frame.getAttribute("data-t3-openui-frame") === "true") {
    return true;
  }
  return frame.dataset?.t3OpenuiFrame === "true";
}

function isHostSameOrigin(origin, windowImpl) {
  const hostOrigin = windowImpl?.location?.origin;
  return typeof hostOrigin === "string" && hostOrigin.length > 0 && hostOrigin !== "null" && origin === hostOrigin;
}

export function isHostIframeWindow(
  source,
  documentImpl = globalThis.document ?? null,
  event = null,
  windowImpl = globalThis.window ?? null,
) {
  if (!source || !documentImpl?.querySelectorAll) return false;
  const frames = documentImpl.querySelectorAll("iframe");
  for (const frame of frames) {
    if (frame.contentWindow !== source) continue;
    const sandbox = getSandboxTokens(frame);
    const isOpaqueSandboxed = Boolean(
      sandbox && sandbox.has("allow-scripts") && !sandbox.has("allow-same-origin"),
    );
    const hasMarker = hasOpenUiFrameMarker(frame);
    if (!isOpaqueSandboxed && !hasMarker) return false;

    if (event) {
      const origin = event.origin;
      if (isOpaqueSandboxed) {
        return origin === "null";
      }
      if (sandbox?.has("allow-same-origin")) {
        return isHostSameOrigin(origin, windowImpl);
      }
      return isHostSameOrigin(origin, windowImpl);
    }
    return true;
  }
  return false;
}

function parseThreadIdFromChatKey(key) {
  if (typeof key !== "string" || key.length > 1024) return null;
  const separator = key.indexOf(":");
  if (separator <= 0 || separator === key.length - 1) return null;
  const threadId = key.slice(separator + 1).trim();
  return threadId.length > 0 ? threadId : null;
}

function parseThreadIdFromPathname(pathname) {
  if (typeof pathname !== "string") return null;
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  try {
    const decoded = decodeURIComponent(segments[1]).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return segments[1].trim() || null;
  }
}

export function resolveHostThreadId({
  source = null,
  frame = null,
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
  getThreadId = null,
} = {}) {
  const iframe = frame ?? findIframeElement(source, documentImpl);
  const owningPane = iframe?.closest?.("[data-t3-split-chat]") ?? null;
  const owningKey = owningPane?.dataset?.t3SplitChat ?? owningPane?.getAttribute?.("data-t3-split-chat") ?? null;
  const owningThreadId = parseThreadIdFromChatKey(owningKey);
  if (owningThreadId) return owningThreadId;

  if (typeof getThreadId === "function") {
    const resolved = getThreadId(source, iframe);
    if (typeof resolved === "string" && resolved.trim()) {
      return parseThreadIdFromChatKey(resolved) ?? resolved.trim();
    }
  }

  const workspace = documentImpl?.querySelector?.("[data-t3-split-active]") ?? null;
  const activeKey = workspace?.dataset?.t3SplitActive ?? workspace?.getAttribute?.("data-t3-split-active") ?? null;
  const activeThreadId = parseThreadIdFromChatKey(activeKey);
  if (activeThreadId) return activeThreadId;

  const activePane = documentImpl?.querySelector?.("[data-t3-split-chat][data-split-active]") ?? null;
  const activePaneKey = activePane?.dataset?.t3SplitChat ?? activePane?.getAttribute?.("data-t3-split-chat") ?? null;
  const activePaneThreadId = parseThreadIdFromChatKey(activePaneKey);
  if (activePaneThreadId) return activePaneThreadId;

  return parseThreadIdFromPathname(windowImpl?.location?.pathname ?? "");
}

function readAttr(element, attrName, datasetKey) {
  if (!element) return null;
  const fromAttr = typeof element.getAttribute === "function" ? element.getAttribute(attrName) : null;
  if (typeof fromAttr === "string" && fromAttr.trim()) return fromAttr.trim();
  const fromDataset = datasetKey ? element.dataset?.[datasetKey] : null;
  if (typeof fromDataset === "string" && fromDataset.trim()) return fromDataset.trim();
  return null;
}

export function resolveHostFrameId({
  source = null,
  frame = null,
  payload = null,
  documentImpl = globalThis.document ?? null,
} = {}) {
  const explicit = payload?.frame_id ?? payload?.frameId;
  if (typeof explicit === "string" && explicit.trim()) {
    return explicit.trim();
  }

  const iframe = frame ?? findIframeElement(source, documentImpl);
  if (!iframe) return null;

  const fromDataFrame = readAttr(iframe, "data-frame-id", "frameId");
  if (fromDataFrame) return fromDataFrame;

  const fromAttachment = readAttr(iframe, "data-attachment-id", "attachmentId");
  if (fromAttachment) return fromAttachment;

  const fromId = readAttr(iframe, "id", null) ?? (typeof iframe.id === "string" && iframe.id.trim() ? iframe.id.trim() : null);
  if (fromId) return fromId;

  const fromName = readAttr(iframe, "name", null) ?? (typeof iframe.name === "string" && iframe.name.trim() ? iframe.name.trim() : null);
  if (fromName) return fromName;

  const scope = iframe.closest?.("[data-t3-split-chat]") ?? documentImpl;
  const frames = scope?.querySelectorAll?.("iframe");
  if (frames) {
    let index = 0;
    for (const candidate of frames) {
      if (candidate === iframe) return `iframe-${index}`;
      index += 1;
    }
  }
  return "iframe-0";
}

function targetOriginFor(origin) {
  if (!origin || origin === "null") return "*";
  return origin;
}

function formatErrorFields(error) {
  const message = error instanceof Error ? error.message : String(error ?? "Request failed");
  const fields = { error: message };
  if (typeof error?.status === "number") fields.status = error.status;
  if (typeof error?.code === "string" && error.code) fields.code = error.code;
  return fields;
}

export function createMomentoBridge({
  store = getMomentoStore(),
  windowImpl = globalThis.window ?? null,
  documentImpl = globalThis.document ?? null,
  isTrustedFrame = (source, event) => isHostIframeWindow(source, documentImpl, event, windowImpl),
  getThreadId = null,
  composerBridge = null,
  widgetStateDebounceMs = DEFAULT_WIDGET_STATE_DEBOUNCE_MS,
  scheduleTimeout = globalThis.setTimeout?.bind(globalThis),
  clearScheduledTimeout = globalThis.clearTimeout?.bind(globalThis),
} = {}) {
  const subscribers = new Map();
  const pendingWidgetSaves = new Map();
  const activeComposer = composerBridge ?? createComposerBridge({ documentImpl, windowImpl });
  let unsubStore = null;
  let unsubEvents = null;
  let started = false;

  function pruneClosed() {
    for (const [source] of subscribers) {
      if (source?.closed) subscribers.delete(source);
    }
  }

  function safePost(source, origin, message) {
    if (!source || source.closed || typeof source.postMessage !== "function") {
      subscribers.delete(source);
      return false;
    }
    try {
      source.postMessage(message, targetOriginFor(origin));
      return true;
    } catch {
      subscribers.delete(source);
      return false;
    }
  }

  function matchesProject(subscriber, stateProject) {
    if (!subscriber.project) return true;
    return subscriber.project === stateProject;
  }

  function broadcastState() {
    pruneClosed();
    const state = store.getSnapshot();
    const payload = sanitiseStateForBridge(state);
    for (const [source, sub] of subscribers) {
      if (matchesProject(sub, state.project)) {
        safePost(source, sub.origin, payload);
      }
    }
  }

  function broadcastEvent(frame) {
    pruneClosed();
    const state = store.getSnapshot();
    const payload = sanitiseEventForBridge(frame);
    for (const [source, sub] of subscribers) {
      if (matchesProject(sub, state.project)) {
        safePost(source, sub.origin, payload);
      }
    }
  }

  function postActionResult(source, origin, requestId, body) {
    safePost(source, origin, {
      protocol: BRIDGE_PROTOCOL,
      type: "momento:action_result",
      requestId,
      ...body,
    });
  }

  function resolveWidgetContext(source, payload) {
    const frame = findIframeElement(source, documentImpl);
    const threadId = resolveHostThreadId({ source, frame, documentImpl, windowImpl, getThreadId });
    const frameId = resolveHostFrameId({ source, frame, payload, documentImpl });
    return { threadId, frameId };
  }

  async function executeWidgetStateSave(entry, { keepalive = false } = {}) {
    try {
      const result = await store.setWidgetState({
        threadId: entry.threadId,
        frameId: entry.frameId,
        project: entry.project,
        state: entry.state,
        expectedRevision: entry.expectedRevision,
        keepalive,
      });
      for (const waiter of entry.waiters) {
        postActionResult(waiter.source, waiter.origin, waiter.requestId, {
          ok: true,
          result,
        });
      }
    } catch (error) {
      const errFields = formatErrorFields(error);
      for (const waiter of entry.waiters) {
        postActionResult(waiter.source, waiter.origin, waiter.requestId, {
          ok: false,
          ...errFields,
        });
      }
    }
  }

  function flushPendingWidgetStates() {
    const entries = Array.from(pendingWidgetSaves.entries());
    pendingWidgetSaves.clear();
    for (const [, entry] of entries) {
      if (entry.timer !== null) {
        clearScheduledTimeout?.(entry.timer);
        entry.timer = null;
      }
      void executeWidgetStateSave(entry, { keepalive: true });
    }
  }

  async function handleWidgetStateReady(source, origin, data) {
    const payload = data.payload && typeof data.payload === "object"
      ? { frame_id: data.frame_id ?? data.frameId ?? data.payload.frame_id ?? data.payload.frameId }
      : { frame_id: data.frame_id ?? data.frameId };
    const { threadId, frameId } = resolveWidgetContext(source, payload);
    const validThread = validateWidgetStateId(threadId, "threadId");
    const validFrame = validateWidgetStateId(frameId, "frameId");
    if (!validThread.ok || !validFrame.ok) {
      safePost(source, origin, {
        protocol: BRIDGE_PROTOCOL,
        type: "momento:widget_state",
        frame_id: frameId ?? null,
        thread_id: threadId ?? null,
        found: false,
        item: null,
        error: !validThread.ok ? validThread.error : validFrame.error,
      });
      return;
    }

    try {
      const result = await store.getWidgetState({
        threadId: validThread.value,
        frameId: validFrame.value,
      });
      safePost(source, origin, {
        protocol: BRIDGE_PROTOCOL,
        type: "momento:widget_state",
        frame_id: validFrame.value,
        thread_id: validThread.value,
        found: Boolean(result?.found),
        item: result?.item ?? null,
      });
    } catch (error) {
      safePost(source, origin, {
        protocol: BRIDGE_PROTOCOL,
        type: "momento:widget_state",
        frame_id: validFrame.value,
        thread_id: validThread.value,
        found: false,
        item: null,
        ...formatErrorFields(error),
      });
    }
  }

  async function handleWidgetStateAction(source, origin, requestId, action, payload) {
    const safePayload = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    const { threadId, frameId } = resolveWidgetContext(source, safePayload);
    const validThread = validateWidgetStateId(threadId, "threadId");
    if (!validThread.ok) {
      postActionResult(source, origin, requestId, { ok: false, error: validThread.error });
      return;
    }
    const validFrame = validateWidgetStateId(frameId, "frameId");
    if (!validFrame.ok) {
      postActionResult(source, origin, requestId, { ok: false, error: validFrame.error });
      return;
    }

    const saveKey = `${validThread.value}\0${validFrame.value}`;

    if (action === "widget_state_get") {
      try {
        const result = await store.getWidgetState({
          threadId: validThread.value,
          frameId: validFrame.value,
        });
        postActionResult(source, origin, requestId, { ok: true, result });
      } catch (error) {
        postActionResult(source, origin, requestId, { ok: false, ...formatErrorFields(error) });
      }
      return;
    }

    if (action === "widget_state_delete") {
      const pending = pendingWidgetSaves.get(saveKey);
      if (pending) {
        if (pending.timer !== null) {
          clearScheduledTimeout?.(pending.timer);
        }
        pendingWidgetSaves.delete(saveKey);
        for (const waiter of pending.waiters) {
          postActionResult(waiter.source, waiter.origin, waiter.requestId, {
            ok: false,
            error: "superseded_by_delete",
          });
        }
      }
      try {
        const result = await store.deleteWidgetState({
          threadId: validThread.value,
          frameId: validFrame.value,
        });
        postActionResult(source, origin, requestId, { ok: true, result });
      } catch (error) {
        postActionResult(source, origin, requestId, { ok: false, ...formatErrorFields(error) });
      }
      return;
    }

    // widget_state_set
    const validState = validateWidgetStateValue(safePayload.state);
    if (!validState.ok) {
      postActionResult(source, origin, requestId, { ok: false, error: validState.error });
      return;
    }

    const rawExpectedRevision = safePayload.expected_revision ?? safePayload.expectedRevision;
    if (
      rawExpectedRevision !== undefined &&
      rawExpectedRevision !== null &&
      (typeof rawExpectedRevision !== "number" || !Number.isInteger(rawExpectedRevision) || rawExpectedRevision < 0)
    ) {
      postActionResult(source, origin, requestId, {
        ok: false,
        error: "expected_revision must be a non-negative integer",
      });
      return;
    }

    const project = safePayload.project;
    if (project !== undefined && project !== null && typeof project !== "string") {
      postActionResult(source, origin, requestId, {
        ok: false,
        error: "project must be a string or null",
      });
      return;
    }

    const waiter = { source, origin, requestId };
    const existing = pendingWidgetSaves.get(saveKey);
    const waiters = existing ? [...existing.waiters, waiter] : [waiter];
    if (existing?.timer !== null && existing?.timer !== undefined) {
      clearScheduledTimeout?.(existing.timer);
    }

    const entry = {
      timer: null,
      threadId: validThread.value,
      frameId: validFrame.value,
      project,
      state: validState.value,
      expectedRevision: rawExpectedRevision ?? undefined,
      waiters,
    };

    if (safePayload.immediate === true || widgetStateDebounceMs <= 0 || typeof scheduleTimeout !== "function") {
      pendingWidgetSaves.delete(saveKey);
      await executeWidgetStateSave(entry);
      return;
    }

    entry.timer = scheduleTimeout(() => {
      pendingWidgetSaves.delete(saveKey);
      entry.timer = null;
      void executeWidgetStateSave(entry);
    }, widgetStateDebounceMs);
    pendingWidgetSaves.set(saveKey, entry);
  }

  function handleComposerBridgeAction(source, origin, requestId, action, payload) {
    const safePayload = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    const outcome = action === "t3_send_message"
      ? activeComposer.send({
          source,
          text: safePayload.text,
          mode: safePayload.mode,
          requestId,
        })
      : activeComposer.draft({
          source,
          text: safePayload.text,
          mode: safePayload.mode,
          requestId,
        });
    postActionResult(
      source,
      origin,
      requestId,
      outcome.ok ? { ok: true, result: outcome } : { ok: false, error: outcome.error },
    );
  }

  function handleTopLevelComposerMessage(source, origin, data) {
    const requestId = typeof data.requestId === "string" && data.requestId.trim()
      ? data.requestId.trim()
      : null;
    const outcome = data.type === "t3:send_message"
      ? activeComposer.send({
          source,
          text: data.text,
          mode: data.mode,
          requestId,
        })
      : activeComposer.draft({
          source,
          text: data.text,
          mode: data.mode,
          requestId,
        });
    safePost(source, origin, {
      type: "t3:composer_result",
      requestId,
      ...outcome,
    });
  }

  async function handleAction(source, origin, data) {
    const requestId = typeof data.requestId === "string" && data.requestId.trim()
      ? data.requestId.trim()
      : null;
    if (!requestId) {
      postActionResult(source, origin, null, {
        ok: false,
        error: "action requires a non-empty requestId",
      });
      return;
    }

    if (
      data.action === "widget_state_get" ||
      data.action === "widget_state_set" ||
      data.action === "widget_state_delete"
    ) {
      await handleWidgetStateAction(source, origin, requestId, data.action, data.payload);
      return;
    }

    if (data.action === "t3_draft_message" || data.action === "t3_send_message") {
      handleComposerBridgeAction(source, origin, requestId, data.action, data.payload);
      return;
    }

    const validation = validateMutation(data.action, data.payload);
    if (!validation.ok) {
      postActionResult(source, origin, requestId, {
        ok: false,
        error: validation.error,
      });
      return;
    }

    const outcome = await store.mutate(data.action, data.payload);
    postActionResult(source, origin, requestId, {
      ok: Boolean(outcome?.ok),
      ...(outcome?.ok ? { result: outcome.result } : { error: outcome?.error ?? "Mutation failed" }),
    });
  }

  function isAllowedOrigin(event) {
    const origin = event?.origin;
    if (origin === "null") return true;
    return isHostSameOrigin(origin, windowImpl);
  }

  function onMessage(event) {
    const data = event?.data;
    if (!data || typeof data !== "object") return;

    const isTopLevelComposer = data.type === "t3:draft_message" || data.type === "t3:send_message";
    const isBridgeProtocol = data.protocol === BRIDGE_PROTOCOL;
    if (!isTopLevelComposer && !isBridgeProtocol) return;

    const source = event.source;
    if (!source || source === windowImpl) return;
    if (!isAllowedOrigin(event)) return;
    if (!isTrustedFrame(source, event)) return;

    const origin = event.origin;

    if (isTopLevelComposer) {
      handleTopLevelComposerMessage(source, origin, data);
      return;
    }

    if (data.type === "subscribe") {
      const requestedProject = data.project ? parseProjectKey(data.project)?.key ?? null : null;
      subscribers.set(source, { origin, project: requestedProject });
      const state = store.getSnapshot();
      if (matchesProject({ project: requestedProject }, state.project)) {
        safePost(source, origin, sanitiseStateForBridge(state));
      }
      return;
    }

    if (data.type === "unsubscribe") {
      subscribers.delete(source);
      return;
    }

    if (data.type === "widget_state_ready") {
      void handleWidgetStateReady(source, origin, data);
      return;
    }

    if (data.type === "action") {
      void handleAction(source, origin, data);
    }
  }

  function start() {
    if (started) return;
    started = true;
    windowImpl?.addEventListener?.("message", onMessage);
    windowImpl?.addEventListener?.("pagehide", flushPendingWidgetStates);
    windowImpl?.addEventListener?.("beforeunload", flushPendingWidgetStates);
    unsubStore = store.subscribe(broadcastState);
    unsubEvents = store.subscribeEvents(broadcastEvent);
  }

  function stop() {
    if (!started) return;
    started = false;
    windowImpl?.removeEventListener?.("message", onMessage);
    windowImpl?.removeEventListener?.("pagehide", flushPendingWidgetStates);
    windowImpl?.removeEventListener?.("beforeunload", flushPendingWidgetStates);
    for (const entry of pendingWidgetSaves.values()) {
      if (entry.timer !== null) {
        clearScheduledTimeout?.(entry.timer);
      }
    }
    pendingWidgetSaves.clear();
    unsubStore?.();
    unsubEvents?.();
    unsubStore = null;
    unsubEvents = null;
    subscribers.clear();
  }

  return {
    start,
    stop,
    onMessage,
    flushPendingWidgetStates,
    subscriberCount: () => {
      pruneClosed();
      return subscribers.size;
    },
  };
}

let activeBridge = null;
export function installMomentoBridge(store = getMomentoStore(), options = {}) {
  if (activeBridge) {
    activeBridge.stop();
  }
  activeBridge = createMomentoBridge({ store, ...options });
  activeBridge.start();
  return () => {
    activeBridge?.stop();
    activeBridge = null;
  };
}
