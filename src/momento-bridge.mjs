import {
  WIDGET_PROTOCOL,
  createComposerBridge,
  executeOpenThreadRequest,
  findIframeElement,
} from "./t3-composer-bridge.mjs";

export const BRIDGE_PROTOCOL = "momento.bridge.v1";
export const DEFAULT_WIDGET_STATE_DEBOUNCE_MS = 250;
export const DEFAULT_MOMENTO_BASE_URL = "https://momento.dynacom.dev";
export const TAILSCALE_WIDGET_TOKEN_ENDPOINT = "/api/v1/auth/tailscale-widget-token";
export const MOMENTO_CLIENT_HEADER_VALUE = "t3-infinity";
export const DEFAULT_AUTO_TOKEN_TTL_SECONDS = 1800;
export const TOKEN_REFRESH_LEAD_MS = 2 * 60 * 1000;
export const MAX_WIDGET_STATE_ID_LENGTH = 256;
export const MAX_WIDGET_STATE_BYTES = 65536;

const utf8Encoder = new TextEncoder();

export function normaliseBaseUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function validateWidgetStateId(value, fieldName = "id") {
  if (typeof value !== "string") {
    return { ok: false, error: `${fieldName} must be a non-empty string` };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: `${fieldName} must be a non-empty string` };
  }
  if (trimmed.length > MAX_WIDGET_STATE_ID_LENGTH) {
    return {
      ok: false,
      error: `${fieldName} exceeds maximum length of ${MAX_WIDGET_STATE_ID_LENGTH} characters`,
    };
  }
  return { ok: true, value: trimmed };
}

export function validateWidgetStateValue(value) {
  if (value === undefined) {
    return { ok: false, error: "state must be a JSON-serialisable value" };
  }
  let serialised;
  try {
    serialised = JSON.stringify(value);
  } catch {
    return { ok: false, error: "state must be a JSON-serialisable value" };
  }
  if (typeof serialised !== "string") {
    return { ok: false, error: "state must be a JSON-serialisable value" };
  }
  const bytes = utf8Encoder.encode(serialised).byteLength;
  if (bytes > MAX_WIDGET_STATE_BYTES) {
    return {
      ok: false,
      error: `state exceeds maximum size of ${MAX_WIDGET_STATE_BYTES} bytes`,
    };
  }
  return { ok: true, value, bytes };
}

function readOptionalInt(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return Number.NaN;
  return value;
}

async function readJsonResponse(response) {
  const raw = await response.text();
  let parsed = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    const message = parsed?.error?.message
      ?? (typeof parsed?.error === "string" ? parsed.error : null)
      ?? parsed?.message
      ?? `HTTP ${response.status}`;
    const err = new Error(message);
    err.status = response.status;
    if (typeof parsed?.error?.code === "string") err.code = parsed.error.code;
    else if (typeof parsed?.code === "string") err.code = parsed.code;
    throw err;
  }
  return parsed ?? {};
}

function assertWidgetStateClientConfig({ baseUrl, token, fetchImpl }) {
  const cleanUrl = normaliseBaseUrl(baseUrl);
  if (!cleanUrl) throw new Error("Momento base URL is not configured");
  if (!token) throw new Error("Momento widget token is not configured");
  if (typeof fetchImpl !== "function") throw new Error("Fetch API is unavailable");
  return cleanUrl;
}

/**
 * Exchange Tailscale identity for a short-lived multi-project widget token.
 * Held strictly in memory; never written to storage or exposed to iframes.
 */
export async function fetchTailscaleWidgetToken({
  baseUrl = DEFAULT_MOMENTO_BASE_URL,
  ttlSeconds = DEFAULT_AUTO_TOKEN_TTL_SECONDS,
  fetchImpl = globalThis.fetch,
  signal,
} = {}) {
  const cleanUrl = normaliseBaseUrl(baseUrl);
  if (!cleanUrl) throw new Error("Momento base URL is not configured");
  if (typeof fetchImpl !== "function") throw new Error("Fetch API is unavailable");

  const response = await fetchImpl(`${cleanUrl}${TAILSCALE_WIDGET_TOKEN_ENDPOINT}`, {
    method: "POST",
    credentials: "omit",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Momento-Client": MOMENTO_CLIENT_HEADER_VALUE,
    },
    body: JSON.stringify({
      project: null,
      ttl_seconds: ttlSeconds,
    }),
    signal,
  });
  const data = await readJsonResponse(response);
  const rawToken = typeof data?.token === "string" ? data.token.trim() : "";
  if (!rawToken) {
    throw new Error("Widget token exchange returned an empty token");
  }
  return {
    token: rawToken,
    expiresAt: typeof data.expires_at === "string" ? data.expires_at : null,
  };
}

export async function getWidgetState({
  baseUrl,
  token,
  threadId,
  frameId,
  fetchImpl = globalThis.fetch,
}) {
  const cleanUrl = assertWidgetStateClientConfig({ baseUrl, token, fetchImpl });
  const validThread = validateWidgetStateId(threadId, "threadId");
  if (!validThread.ok) throw new Error(validThread.error);
  const validFrame = validateWidgetStateId(frameId, "frameId");
  if (!validFrame.ok) throw new Error(validFrame.error);

  const params = new URLSearchParams({
    thread_id: validThread.value,
    frame_id: validFrame.value,
  });
  const response = await fetchImpl(`${cleanUrl}/api/v1/widget-states?${params.toString()}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Momento-Schema-Version": "3",
    },
  });
  return readJsonResponse(response);
}

export async function listWidgetStates({
  baseUrl,
  token,
  threadId,
  fetchImpl = globalThis.fetch,
}) {
  const cleanUrl = assertWidgetStateClientConfig({ baseUrl, token, fetchImpl });
  const validThread = validateWidgetStateId(threadId, "threadId");
  if (!validThread.ok) throw new Error(validThread.error);

  const params = new URLSearchParams({
    thread_id: validThread.value,
  });
  const response = await fetchImpl(`${cleanUrl}/api/v1/widget-states?${params.toString()}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Momento-Schema-Version": "3",
    },
  });
  return readJsonResponse(response);
}

export async function setWidgetState({
  baseUrl,
  token,
  threadId,
  frameId,
  project,
  state: widgetState,
  expectedRevision,
  keepalive = false,
  fetchImpl = globalThis.fetch,
}) {
  const cleanUrl = assertWidgetStateClientConfig({ baseUrl, token, fetchImpl });
  const validThread = validateWidgetStateId(threadId, "threadId");
  if (!validThread.ok) throw new Error(validThread.error);
  const validFrame = validateWidgetStateId(frameId, "frameId");
  if (!validFrame.ok) throw new Error(validFrame.error);
  const validState = validateWidgetStateValue(widgetState);
  if (!validState.ok) throw new Error(validState.error);

  const parsedRevision = readOptionalInt(expectedRevision);
  if (Number.isNaN(parsedRevision)) {
    throw new Error("expectedRevision must be a non-negative integer");
  }

  let cleanProject;
  if (project !== undefined) {
    if (project === null) {
      cleanProject = null;
    } else if (typeof project === "string") {
      const trimmed = project.trim();
      cleanProject = trimmed.length > 0 ? trimmed : null;
    } else {
      throw new Error("project must be a string or null");
    }
  }

  const body = {
    thread_id: validThread.value,
    frame_id: validFrame.value,
    ...(cleanProject !== undefined ? { project: cleanProject } : {}),
    state: validState.value,
    ...(parsedRevision !== null ? { expected_revision: parsedRevision } : {}),
  };

  const response = await fetchImpl(`${cleanUrl}/api/v1/widget-states`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      "Momento-Schema-Version": "3",
    },
    body: JSON.stringify(body),
    ...(keepalive ? { keepalive: true } : {}),
  });
  return readJsonResponse(response);
}

export async function deleteWidgetState({
  baseUrl,
  token,
  threadId,
  frameId,
  fetchImpl = globalThis.fetch,
}) {
  const cleanUrl = assertWidgetStateClientConfig({ baseUrl, token, fetchImpl });
  const validThread = validateWidgetStateId(threadId, "threadId");
  if (!validThread.ok) throw new Error(validThread.error);
  const validFrame = validateWidgetStateId(frameId, "frameId");
  if (!validFrame.ok) throw new Error(validFrame.error);

  const params = new URLSearchParams({
    thread_id: validThread.value,
    frame_id: validFrame.value,
  });
  const response = await fetchImpl(`${cleanUrl}/api/v1/widget-states?${params.toString()}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Momento-Schema-Version": "3",
    },
  });
  return readJsonResponse(response);
}

/**
 * Thin headless widget-state client with zero-touch in-memory Tailscale token exchange.
 * Lazily acquires a token on first widget-state call and retries once on HTTP 401.
 */
export function createWidgetStateStore({
  baseUrl = normaliseBaseUrl(globalThis.__t3MomentoConfig?.baseUrl ?? "") ?? DEFAULT_MOMENTO_BASE_URL,
  token: initialToken = null,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
} = {}) {
  let cachedToken = typeof initialToken === "string" && initialToken.trim() ? initialToken.trim() : null;
  let expiresAtMs = null;
  let inFlightToken = null;
  const fixedToken = Boolean(cachedToken);

  function isTokenFresh() {
    if (!cachedToken) return false;
    if (fixedToken || expiresAtMs === null) return true;
    return now() < expiresAtMs - TOKEN_REFRESH_LEAD_MS;
  }

  async function ensureToken(forceRefresh = false) {
    if (!forceRefresh && isTokenFresh()) return cachedToken;
    if (fixedToken && !forceRefresh) return cachedToken;
    if (inFlightToken) return inFlightToken;

    inFlightToken = (async () => {
      try {
        const result = await fetchTailscaleWidgetToken({ baseUrl, fetchImpl });
        cachedToken = result.token;
        const parsedExp = result.expiresAt ? Date.parse(result.expiresAt) : Number.NaN;
        expiresAtMs = Number.isFinite(parsedExp)
          ? parsedExp
          : now() + DEFAULT_AUTO_TOKEN_TTL_SECONDS * 1000;
        return cachedToken;
      } finally {
        inFlightToken = null;
      }
    })();
    return inFlightToken;
  }

  async function withAuthRetry(operation) {
    const token = await ensureToken(false);
    try {
      return await operation(token);
    } catch (error) {
      if (error?.status === 401 && !fixedToken) {
        cachedToken = null;
        expiresAtMs = null;
        const freshToken = await ensureToken(true);
        return operation(freshToken);
      }
      throw error;
    }
  }

  return {
    getWidgetState: ({ threadId, frameId }) =>
      withAuthRetry((token) => getWidgetState({ baseUrl, token, threadId, frameId, fetchImpl })),
    listWidgetStates: ({ threadId }) =>
      withAuthRetry((token) => listWidgetStates({ baseUrl, token, threadId, fetchImpl })),
    setWidgetState: ({ threadId, frameId, project, state, expectedRevision, keepalive }) =>
      withAuthRetry((token) =>
        setWidgetState({
          baseUrl,
          token,
          threadId,
          frameId,
          project,
          state,
          expectedRevision,
          keepalive,
          fetchImpl,
        })),
    deleteWidgetState: ({ threadId, frameId }) =>
      withAuthRetry((token) => deleteWidgetState({ baseUrl, token, threadId, frameId, fetchImpl })),
  };
}

let sharedWidgetStateStore = null;
export function getWidgetStateStore() {
  if (!sharedWidgetStateStore) {
    sharedWidgetStateStore = createWidgetStateStore();
  }
  return sharedWidgetStateStore;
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
  if (key.slice(0, separator).toLowerCase() === "draft") return null;
  const threadId = key.slice(separator + 1).trim();
  return threadId.length > 0 ? threadId : null;
}

function parseThreadIdFromPathname(pathname) {
  if (typeof pathname !== "string") return null;
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  if (segments[0].toLowerCase() === "draft") return null;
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
  if (typeof owningKey === "string" && /^draft:/i.test(owningKey.trim())) return null;
  const owningThreadId = parseThreadIdFromChatKey(owningKey);
  if (owningThreadId) return owningThreadId;

  if (typeof getThreadId === "function") {
    const resolved = getThreadId(source, iframe);
    if (typeof resolved === "string" && resolved.trim()) {
      const trimmed = resolved.trim();
      if (/^draft:/i.test(trimmed)) return null;
      return parseThreadIdFromChatKey(trimmed) ?? trimmed;
    }
  }

  const workspace = documentImpl?.querySelector?.("[data-t3-split-active]") ?? null;
  const activeKey = workspace?.dataset?.t3SplitActive ?? workspace?.getAttribute?.("data-t3-split-active") ?? null;
  if (typeof activeKey === "string" && /^draft:/i.test(activeKey.trim())) return null;
  const activeThreadId = parseThreadIdFromChatKey(activeKey);
  if (activeThreadId) return activeThreadId;

  const activePane = documentImpl?.querySelector?.("[data-t3-split-chat][data-split-active]") ?? null;
  const activePaneKey = activePane?.dataset?.t3SplitChat ?? activePane?.getAttribute?.("data-t3-split-chat") ?? null;
  if (typeof activePaneKey === "string" && /^draft:/i.test(activePaneKey.trim())) return null;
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
  store = getWidgetStateStore(),
  windowImpl = globalThis.window ?? null,
  documentImpl = globalThis.document ?? null,
  isTrustedFrame = (source, event) => isHostIframeWindow(source, documentImpl, event, windowImpl),
  getThreadId = null,
  openThread = undefined,
  composerBridge = null,
  handleTopLevelComposer = true,
  widgetStateDebounceMs = DEFAULT_WIDGET_STATE_DEBOUNCE_MS,
  scheduleTimeout = globalThis.setTimeout?.bind(globalThis),
  clearScheduledTimeout = globalThis.clearTimeout?.bind(globalThis),
} = {}) {
  const pendingWidgetSaves = new Map();
  const activeComposer = composerBridge ?? createComposerBridge({ documentImpl, windowImpl });
  let started = false;

  function safePost(source, origin, message) {
    if (!source || source.closed || typeof source.postMessage !== "function") {
      return false;
    }
    try {
      source.postMessage(message, targetOriginFor(origin));
      return true;
    } catch {
      return false;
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

  function handleOpenThreadMessage(source, origin, data) {
    const response = openThread === undefined
      ? executeOpenThreadRequest(data)
      : executeOpenThreadRequest(data, openThread);
    safePost(source, origin, response);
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

    postActionResult(source, origin, requestId, {
      ok: false,
      error: "Unsupported action",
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

    const isTopLevelComposer = handleTopLevelComposer
      && (data.type === "t3:draft_message" || data.type === "t3:send_message");
    const isOpenThread = data.type === "t3:open_thread"
      && (data.protocol === undefined || data.protocol === null || data.protocol === WIDGET_PROTOCOL);
    const isBridgeProtocol = data.protocol === BRIDGE_PROTOCOL;
    if (!isTopLevelComposer && !isOpenThread && !isBridgeProtocol) return;

    const source = event.source;
    if (!source || source === windowImpl) return;
    if (!isAllowedOrigin(event)) return;
    if (!isTrustedFrame(source, event)) return;

    const origin = event.origin;

    if (isOpenThread) {
      handleOpenThreadMessage(source, origin, data);
      return;
    }

    if (isTopLevelComposer) {
      handleTopLevelComposerMessage(source, origin, data);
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
  }

  function stop() {
    if (!started) return;
    started = false;
    flushPendingWidgetStates();
    windowImpl?.removeEventListener?.("message", onMessage);
    windowImpl?.removeEventListener?.("pagehide", flushPendingWidgetStates);
    windowImpl?.removeEventListener?.("beforeunload", flushPendingWidgetStates);
  }

  return {
    start,
    stop,
    onMessage,
    flushPendingWidgetStates,
  };
}

let activeBridge = null;
export function installMomentoBridge(store = getWidgetStateStore(), options = {}) {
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
