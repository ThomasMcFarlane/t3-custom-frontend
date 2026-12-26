export const WIDGET_PROTOCOL = "t3.widget.v1";
export const RUNTIME_CONFIG_PATH = "/t3-infinity-config.json";
export const DEFAULT_WIDGETS_STORAGE_KEY = "t3-infinity.defaultWidgets";
export const RIGHT_PANELS_STORAGE_KEY = "t3-infinity.rightPanels";
export const ALLOWED_WIDGET_SCOPES = Object.freeze(["inbox", "project", "thread"]);
export const TIMELINE_MARKER_MESSAGE_TYPES = Object.freeze(["timeline_marker", "t3:timeline_marker"]);
export const MAX_COMPOSER_TEXT_LENGTH = 65536;
export const ALLOWED_COMPOSER_MODES = Object.freeze(["replace", "append"]);

export const SAFE_ICON_URL_PATTERN =
  /^(?:https?:\/\/|data:image\/(?:png|jpeg|jpg|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,)/i;
const SAFE_MARKER_ICON_URL_PATTERN = SAFE_ICON_URL_PATTERN;
const UNSAFE_MARKER_ID_PATTERN = /[\u0000-\u001f\u007f]/;
const ORCHESTRATOR_SCOPE_TITLE_PATTERN = /\bOrchestrator$/i;
const INBOX_SCOPE_TITLE_PATTERN = /^inbox(?:\s+orchestrator)?$/i;
const WIDGET_URL_TEMPLATE_TOKEN_PATTERN = /\{(scope|project|thread|threadId|environmentId|chatKey|theme|origin)\}/g;

export function isSafeHttpUrlTemplate(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || UNSAFE_MARKER_ID_PATTERN.test(trimmed)) return null;
  const probe = trimmed.replace(WIDGET_URL_TEMPLATE_TOKEN_PATTERN, "placeholder");
  try {
    const parsed = new URL(probe);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return trimmed;
  } catch {
    return null;
  }
}

export function deriveWidgetScope({
  scope = null,
  threadTitle = null,
  isInbox = false,
  isOrchestrator = false,
} = {}) {
  if (typeof scope === "string" && ALLOWED_WIDGET_SCOPES.includes(scope)) {
    return scope;
  }
  if (isInbox) return "inbox";
  if (isOrchestrator) return "project";
  const title = typeof threadTitle === "string" ? threadTitle.trim() : "";
  if (INBOX_SCOPE_TITLE_PATTERN.test(title)) return "inbox";
  if (ORCHESTRATOR_SCOPE_TITLE_PATTERN.test(title)) return "project";
  return "thread";
}

export function expandWidgetUrlTemplate(templateUrl, context = {}) {
  if (typeof templateUrl !== "string") return null;
  const trimmed = templateUrl.trim();
  if (!trimmed) return null;
  if (!trimmed.includes("{")) return trimmed;

  const scope = deriveWidgetScope(context);
  const project = context.project ?? context.projectKey ?? context.projectName ?? "";
  const theme = context.theme === "light" ? "light" : "dark";
  const origin = context.origin ?? globalThis.window?.location?.origin ?? "";
  const replacements = {
    scope,
    project: String(project ?? ""),
    thread: String(context.threadId ?? ""),
    threadId: String(context.threadId ?? ""),
    environmentId: String(context.environmentId ?? ""),
    chatKey: String(context.chatKey ?? ""),
    theme,
    origin: String(origin ?? ""),
  };

  return trimmed.replace(WIDGET_URL_TEMPLATE_TOKEN_PATTERN, (_, key) =>
    encodeURIComponent(replacements[key] ?? ""));
}

export function validateDefaultWidgetEntry(rawEntry) {
  if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) return null;

  const rawId = typeof rawEntry.widgetId === "string" ? rawEntry.widgetId.trim() : "";
  if (!rawId || rawId.length > 256 || UNSAFE_MARKER_ID_PATTERN.test(rawId)) return null;

  if (rawEntry.kind !== undefined && rawEntry.kind !== "url") return null;

  const safeUrl = isSafeHttpUrlTemplate(rawEntry.url);
  if (!safeUrl) return null;

  if (rawEntry.title !== undefined && rawEntry.title !== null && typeof rawEntry.title !== "string") {
    return null;
  }
  const title = typeof rawEntry.title === "string" ? rawEntry.title.trim() : "";

  let attentionFeed;
  if (rawEntry.attentionFeed !== undefined && rawEntry.attentionFeed !== null) {
    if (typeof rawEntry.attentionFeed !== "string") return null;
    const trimmedFeed = rawEntry.attentionFeed.trim();
    if (trimmedFeed) {
      const safeFeed = isSafeHttpUrlTemplate(trimmedFeed);
      if (!safeFeed) return null;
      attentionFeed = safeFeed;
    }
  }

  let defaultCollapsed;
  if (rawEntry.defaultCollapsed !== undefined && rawEntry.defaultCollapsed !== null) {
    if (typeof rawEntry.defaultCollapsed !== "boolean") return null;
    defaultCollapsed = rawEntry.defaultCollapsed;
  }

  let height;
  if (rawEntry.height !== undefined && rawEntry.height !== null) {
    const numericHeight = Number(rawEntry.height);
    if (Number.isFinite(numericHeight) && numericHeight > 0) {
      height = Math.round(numericHeight);
    }
  }

  let scopes;
  if (rawEntry.scopes !== undefined && rawEntry.scopes !== null) {
    if (!Array.isArray(rawEntry.scopes)) return null;
    const seen = new Set();
    const validScopes = [];
    for (const scope of rawEntry.scopes) {
      if (typeof scope !== "string") continue;
      const trimmedScope = scope.trim();
      if (ALLOWED_WIDGET_SCOPES.includes(trimmedScope) && !seen.has(trimmedScope)) {
        seen.add(trimmedScope);
        validScopes.push(trimmedScope);
      }
    }
    scopes = Object.freeze(validScopes);
  }

  const entry = {
    widgetId: rawId,
    kind: "url",
    title,
    url: safeUrl,
  };
  if (attentionFeed !== undefined) entry.attentionFeed = attentionFeed;
  if (defaultCollapsed !== undefined) entry.defaultCollapsed = defaultCollapsed;
  if (height !== undefined) entry.height = height;
  if (scopes !== undefined) entry.scopes = scopes;
  return Object.freeze(entry);
}

export function extractDefaultWidgetsFromPayload(payload) {
  let rawEntries = [];
  if (Array.isArray(payload)) {
    rawEntries = payload;
  } else if (payload && typeof payload === "object") {
    if (Array.isArray(payload.globalWidgets)) {
      rawEntries = rawEntries.concat(payload.globalWidgets);
    }
    if (Array.isArray(payload.defaultWidgets)) {
      rawEntries = rawEntries.concat(payload.defaultWidgets);
    }
  } else {
    return Object.freeze([]);
  }

  const byId = new Map();
  for (const raw of rawEntries) {
    const validated = validateDefaultWidgetEntry(raw);
    if (!validated) continue;
    byId.set(validated.widgetId, validated);
  }
  return Object.freeze([...byId.values()]);
}

export function mergeDefaultWidgetLists(...lists) {
  const order = [];
  const byId = new Map();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const validated = validateDefaultWidgetEntry(raw);
      if (!validated) continue;
      if (!byId.has(validated.widgetId)) {
        order.push(validated.widgetId);
      }
      byId.set(validated.widgetId, validated);
    }
  }
  return Object.freeze(order.map((id) => byId.get(id)));
}

export function validateRightPanelEntry(rawEntry) {
  if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) return null;

  const rawId = typeof rawEntry.id === "string"
    ? rawEntry.id.trim()
    : typeof rawEntry.widgetId === "string"
      ? rawEntry.widgetId.trim()
      : "";
  if (!rawId || rawId.length > 256 || UNSAFE_MARKER_ID_PATTERN.test(rawId)) return null;

  const safeUrl = isSafeHttpUrlTemplate(rawEntry.url);
  if (!safeUrl) return null;

  if (rawEntry.title !== undefined && rawEntry.title !== null && typeof rawEntry.title !== "string") {
    return null;
  }
  const title = (typeof rawEntry.title === "string" ? rawEntry.title.trim() : "") || rawId;

  let icon;
  let untruncatedIconUrl;
  if (rawEntry.icon !== undefined && rawEntry.icon !== null) {
    if (typeof rawEntry.icon !== "string") return null;
    const trimmedIcon = rawEntry.icon.trim();
    if (trimmedIcon && !UNSAFE_MARKER_ID_PATTERN.test(trimmedIcon) && !/^javascript:/i.test(trimmedIcon)) {
      if (SAFE_ICON_URL_PATTERN.test(trimmedIcon)) {
        untruncatedIconUrl = trimmedIcon;
      } else {
        icon = trimmedIcon.slice(0, 256);
      }
    }
  }

  let iconUrl;
  const rawIconUrlCandidate = rawEntry.iconUrl ?? untruncatedIconUrl ?? null;
  if (rawIconUrlCandidate !== undefined && rawIconUrlCandidate !== null) {
    if (typeof rawIconUrlCandidate !== "string") return null;
    const trimmedIconUrl = rawIconUrlCandidate.trim();
    if (
      trimmedIconUrl
      && !UNSAFE_MARKER_ID_PATTERN.test(trimmedIconUrl)
      && SAFE_ICON_URL_PATTERN.test(trimmedIconUrl)
    ) {
      iconUrl = trimmedIconUrl;
    }
  }

  let scopes;
  if (rawEntry.scopes !== undefined && rawEntry.scopes !== null) {
    if (!Array.isArray(rawEntry.scopes)) return null;
    const seen = new Set();
    const validScopes = [];
    for (const scope of rawEntry.scopes) {
      if (typeof scope !== "string") continue;
      const trimmedScope = scope.trim();
      if (ALLOWED_WIDGET_SCOPES.includes(trimmedScope) && !seen.has(trimmedScope)) {
        seen.add(trimmedScope);
        validScopes.push(trimmedScope);
      }
    }
    scopes = Object.freeze(validScopes);
  }

  const entry = {
    id: rawId,
    title,
    url: safeUrl,
  };
  if (icon !== undefined) entry.icon = icon;
  if (iconUrl !== undefined) entry.iconUrl = iconUrl;
  if (scopes !== undefined) entry.scopes = scopes;
  return Object.freeze(entry);
}

export function extractRightPanelsFromPayload(payload) {
  let rawEntries = [];
  if (Array.isArray(payload)) {
    rawEntries = payload;
  } else if (payload && typeof payload === "object") {
    if (Array.isArray(payload.rightPanels)) {
      rawEntries = rawEntries.concat(payload.rightPanels);
    }
    if (Array.isArray(payload.defaultRightPanels)) {
      rawEntries = rawEntries.concat(payload.defaultRightPanels);
    }
  } else {
    return Object.freeze([]);
  }

  const byId = new Map();
  for (const raw of rawEntries) {
    const validated = validateRightPanelEntry(raw);
    if (!validated) continue;
    byId.set(validated.id, validated);
  }
  return Object.freeze([...byId.values()]);
}

export function mergeRightPanelLists(...lists) {
  const order = [];
  const byId = new Map();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const validated = validateRightPanelEntry(raw);
      if (!validated) continue;
      if (!byId.has(validated.id)) {
        order.push(validated.id);
      }
      byId.set(validated.id, validated);
    }
  }
  return Object.freeze(order.map((id) => byId.get(id)));
}

export function parseTimelineMarkerMessage(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  if (data.protocol !== WIDGET_PROTOCOL) return null;
  if (!TIMELINE_MARKER_MESSAGE_TYPES.includes(data.type)) return null;
  const sourceId = typeof data.sourceId === "string" ? data.sourceId.trim() : "";
  if (!sourceId || sourceId.length > 256 || UNSAFE_MARKER_ID_PATTERN.test(sourceId)) return null;
  const label = typeof data.label === "string" && data.label.trim()
    ? data.label.replace(/\s+/g, " ").trim().slice(0, 120)
    : sourceId;
  const rawState = typeof data.state === "string" ? data.state.trim().toLowerCase() : "seen";
  const state = rawState === "needs" || rawState === "needs_input"
    ? "needs"
    : rawState === "new"
      ? "new"
      : "seen";
  const summary = typeof data.summary === "string"
    ? data.summary.replace(/\s+/g, " ").trim().slice(0, 400)
    : "";
  const timestamp = typeof data.timestamp === "string"
    ? data.timestamp.replace(/\s+/g, " ").trim().slice(0, 64)
    : "";
  const projectKey = typeof data.projectKey === "string" && data.projectKey.trim()
    ? data.projectKey.trim().slice(0, 256)
    : null;
  const rawIconUrl = typeof data.iconUrl === "string" ? data.iconUrl.trim() : "";
  const iconUrl = rawIconUrl && SAFE_MARKER_ICON_URL_PATTERN.test(rawIconUrl) ? rawIconUrl : null;
  return {
    sourceId,
    label,
    state,
    summary,
    timestamp,
    projectKey,
    iconUrl,
  };
}

export function resolveHtmlRenderRowContext(source, documentImpl = globalThis.document ?? null) {
  const frame = findIframeElement(source, documentImpl);
  if (!frame) return null;
  const host = frame.closest?.("[data-html-render-attachment-id], [data-html-render-row-id]") ?? null;
  const attachmentId =
    host?.dataset?.htmlRenderAttachmentId
    ?? (typeof host?.getAttribute === "function" ? host.getAttribute("data-html-render-attachment-id") : null)
    ?? null;
  const rowId =
    host?.dataset?.htmlRenderRowId
    ?? (typeof host?.getAttribute === "function" ? host.getAttribute("data-html-render-row-id") : null)
    ?? null;
  const timelineEl = frame.closest?.("[data-thread-find-key]") ?? null;
  const paneEl = frame.closest?.("[data-t3-split-chat]") ?? null;
  const threadKey =
    timelineEl?.dataset?.threadFindKey
    ?? (typeof timelineEl?.getAttribute === "function" ? timelineEl.getAttribute("data-thread-find-key") : null)
    ?? paneEl?.dataset?.t3SplitChat
    ?? (typeof paneEl?.getAttribute === "function" ? paneEl.getAttribute("data-t3-split-chat") : null)
    ?? null;
  if (!attachmentId && !rowId) return null;
  return { attachmentId, rowId, threadKey };
}

const timelineMarkerListeners = new Set();

export function subscribeTimelineMarkerEvents(listener) {
  if (typeof listener !== "function") return () => {};
  timelineMarkerListeners.add(listener);
  return () => {
    timelineMarkerListeners.delete(listener);
  };
}

export function emitTimelineMarkerEvent(payload) {
  for (const listener of timelineMarkerListeners) {
    try {
      listener(payload);
    } catch {
      // Isolate subscriber errors.
    }
  }
}

const T3_THREAD_HREF_PATTERN = /^t3-thread:\/\/v2\/([^/?#]+)\/([^/?#]+)$/;
const T3_WEB_THREAD_HREF_PATTERN = /^https:\/\/t3\.dynacom\.dev\/(?:v2\/)?([^/?#]+)\/([^/?#]+)\/?(?:[?#].*)?$/;
const RESERVED_WEB_ENV_SEGMENTS = new Set([
  "v2",
  "settings",
  "login",
  "auth",
  "api",
  "assets",
  "oauth",
  "callback",
  "health",
]);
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
  const threadMatch = T3_THREAD_HREF_PATTERN.exec(trimmed);
  const webMatch = threadMatch ? null : T3_WEB_THREAD_HREF_PATTERN.exec(trimmed);
  const match = threadMatch ?? webMatch;
  if (!match) {
    return { ok: false, error: "invalid t3-thread://v2/ href" };
  }
  const rawEnvSegment = match[1];
  const rawThreadSegment = match[2];
  let decodedEnv;
  let decodedThread;
  try {
    decodedEnv = decodeURIComponent(rawEnvSegment);
    decodedThread = decodeURIComponent(rawThreadSegment);
  } catch {
    return { ok: false, error: "invalid t3-thread://v2/ href encoding" };
  }
  const environmentId = validateThreadSegment(decodedEnv, { forbidColon: true });
  const validatedDecodedThread = validateThreadSegment(decodedThread);
  if (!environmentId || !validatedDecodedThread) {
    return { ok: false, error: "invalid t3-thread://v2/ href segments" };
  }
  if (BARE_THREAD_ID_PREFIXES.has(environmentId.toLowerCase())) {
    return { ok: false, error: "invalid t3-thread://v2/ href environment" };
  }
  if (webMatch && RESERVED_WEB_ENV_SEGMENTS.has(environmentId.toLowerCase())) {
    return { ok: false, error: "invalid t3-thread://v2/ href environment" };
  }
  // T3 delegated-task thread IDs literally embed "%3A" alongside raw colons
  // (e.g. "thread:delegated-task:command%3Amcp%3A..."). When the segment
  // already contains literal colons and "%3A", preserve the literal "%3A"
  // rather than decoding it into ":" (which breaks thread lookup).
  const hasLiteralColonAndEncodedColon =
    rawThreadSegment.includes(":") && /%3a/i.test(rawThreadSegment);
  const validatedRawThread = hasLiteralColonAndEncodedColon
    ? validateThreadSegment(rawThreadSegment)
    : null;
  const threadId = validatedRawThread ?? validatedDecodedThread;
  return { ok: true, environmentId, threadId };
}

const BARE_THREAD_ID_PREFIXES = new Set([
  "mcp",
  "thread",
  "draft",
]);

export function parseChatKey(key) {
  if (typeof key !== "string" || key.length > 1024) return null;
  const trimmed = key.trim();
  const separator = trimmed.indexOf(":");
  if (separator <= 0 || separator === trimmed.length - 1) return null;
  const environmentId = validateThreadSegment(trimmed.slice(0, separator), { forbidColon: true });
  const threadId = validateThreadSegment(trimmed.slice(separator + 1));
  if (!environmentId || !threadId) return null;
  // Bare T3 thread IDs (e.g. "mcp:launch:<hex>", "thread:delegated-task:...")
  // contain colons and must never be split into environmentId="mcp"/"thread".
  if (BARE_THREAD_ID_PREFIXES.has(environmentId.toLowerCase())) return null;
  return { environmentId, threadId, chatKey: `${environmentId}:${threadId}` };
}

export function parseThreadTarget(data, { allowBareThreadId = false } = {}) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { ok: false, error: "thread target payload must be an object" };
  }
  const hasChatKey = typeof data.chatKey === "string" && data.chatKey.trim().length > 0;
  const hrefCandidates = [];
  if (typeof data.href === "string" && data.href.trim().length > 0) {
    hrefCandidates.push(data.href);
  }
  if (typeof data.threadLink === "string" && data.threadLink.trim().length > 0 && data.threadLink !== data.href) {
    hrefCandidates.push(data.threadLink);
  }
  if (hasChatKey) {
    const parsed = parseChatKey(data.chatKey);
    if (parsed) return { ok: true, ...parsed };
    if (hrefCandidates.length === 0) {
      return { ok: false, error: "invalid chatKey" };
    }
  }
  const hasEnv = typeof data.environmentId === "string" && data.environmentId.trim().length > 0;
  const hasThread = typeof data.threadId === "string" && data.threadId.trim().length > 0;
  if (hasEnv && hasThread) {
    const environmentId = validateThreadSegment(data.environmentId, { forbidColon: true });
    const threadId = validateThreadSegment(data.threadId);
    if (!environmentId || !threadId || BARE_THREAD_ID_PREFIXES.has(environmentId.toLowerCase())) {
      return { ok: false, error: "invalid environmentId or threadId" };
    }
    return { ok: true, environmentId, threadId, chatKey: `${environmentId}:${threadId}` };
  }
  const hasThreadKey = typeof data.threadKey === "string" && data.threadKey.trim().length > 0;
  if (hrefCandidates.length > 0) {
    let lastHrefResult = null;
    for (const candidate of hrefCandidates) {
      const parsedHref = parseT3ThreadHref(candidate);
      if (parsedHref.ok) {
        return {
          ok: true,
          environmentId: parsedHref.environmentId,
          threadId: parsedHref.threadId,
          chatKey: `${parsedHref.environmentId}:${parsedHref.threadId}`,
        };
      }
      lastHrefResult = parsedHref;
    }
    if (!hasThreadKey && !(allowBareThreadId && hasThread && !hasEnv)) {
      return lastHrefResult;
    }
  }
  if (hasThreadKey) {
    const parsed = parseChatKey(data.threadKey);
    if (parsed) return { ok: true, ...parsed };
    if (allowBareThreadId) {
      const bareThreadId = validateThreadSegment(data.threadKey);
      if (bareThreadId) return { ok: true, environmentId: null, threadId: bareThreadId, chatKey: null };
    }
  }
  if (allowBareThreadId && hasThread && !hasEnv) {
    const threadId = validateThreadSegment(data.threadId);
    if (!threadId) return { ok: false, error: "invalid threadId" };
    return { ok: true, environmentId: null, threadId, chatKey: null };
  }
  return {
    ok: false,
    error: "thread target requires chatKey, environmentId and threadId, or a valid t3-thread://v2/ href",
  };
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
    const parsedHref = parseT3ThreadHref(data.href);
    if (parsedHref.ok) return parsedHref;
    const hasFallback = (
      (typeof data.chatKey === "string" && data.chatKey.trim().length > 0)
      || (typeof data.threadKey === "string" && data.threadKey.trim().length > 0)
      || (typeof data.threadId === "string" && data.threadId.trim().length > 0)
    );
    if (!hasFallback) return parsedHref;
  }
  const rawKey = (typeof data.chatKey === "string" && data.chatKey.trim())
    || (typeof data.threadKey === "string" && data.threadKey.trim())
    || null;
  if (rawKey) {
    const parsedKey = parseChatKey(rawKey);
    if (parsedKey) {
      return { ok: true, environmentId: parsedKey.environmentId, threadId: parsedKey.threadId };
    }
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

let registeredRightPanelBridge = null;

export function setHostRightPanelBridge(bridge) {
  const next = bridge && typeof bridge === "object" ? bridge : null;
  registeredRightPanelBridge = next;
  return () => {
    if (registeredRightPanelBridge === next) {
      registeredRightPanelBridge = null;
    }
  };
}

export function getHostRightPanelBridge() {
  return registeredRightPanelBridge;
}

export function buildOpenRightPanelResultMessage({
  protocol = WIDGET_PROTOCOL,
  requestId = null,
  ok = false,
  error = null,
} = {}) {
  const payload = {
    protocol: typeof protocol === "string" && protocol ? protocol : WIDGET_PROTOCOL,
    type: "t3:open_right_panel_result",
    requestId: normaliseRequestId(requestId),
    ok: Boolean(ok),
  };
  if (!payload.ok) {
    payload.error = typeof error === "string" && error.trim() ? error.trim() : "open_right_panel failed";
  }
  return payload;
}

const registeredDirectSendHandlers = new Set();

export function setHostDirectSendHandler(handler) {
  if (typeof handler !== "function") {
    registeredDirectSendHandlers.clear();
    return () => {};
  }
  registeredDirectSendHandlers.add(handler);
  return () => {
    registeredDirectSendHandlers.delete(handler);
  };
}

export function getHostDirectSendHandler() {
  let latest = null;
  for (const handler of registeredDirectSendHandlers) {
    latest = handler;
  }
  return latest;
}

const registeredDraftChatKeys = new Map();

export function registerHostDraftChatKey(chatKey) {
  if (typeof chatKey !== "string" || !chatKey.trim()) {
    return () => {};
  }
  const key = chatKey.trim();
  registeredDraftChatKeys.set(key, (registeredDraftChatKeys.get(key) ?? 0) + 1);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const count = registeredDraftChatKeys.get(key) ?? 0;
    if (count <= 1) {
      registeredDraftChatKeys.delete(key);
    } else {
      registeredDraftChatKeys.set(key, count - 1);
    }
  };
}

export function isHostDraftChatKey(chatKey) {
  if (typeof chatKey !== "string" || !chatKey.trim()) return false;
  const trimmed = chatKey.trim();
  if (trimmed.length > 1024) return false;
  if (/^draft:/i.test(trimmed) && trimmed.length > 6) return true;
  return (registeredDraftChatKeys.get(trimmed) ?? 0) > 0;
}

let generatedIdCounter = 0;
function makeDirectSendId(prefix) {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  generatedIdCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${generatedIdCounter.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

const AMBIGUOUS_DELIVERY_ERROR_TAGS = new Set([
  "RpcClientError",
  "EnvironmentRpcUnavailableError",
]);

function isAmbiguousDeliveryError(value) {
  if (!value || typeof value !== "object") return false;
  if (value.ambiguous === true) return true;
  return typeof value._tag === "string" && AMBIGUOUS_DELIVERY_ERROR_TAGS.has(value._tag);
}

const directSendSenderIds = new WeakMap();
let nextDirectSendSenderId = 1;

function getDirectSendSenderKey(source) {
  if (!source || (typeof source !== "object" && typeof source !== "function")) {
    return "anon";
  }
  let id = directSendSenderIds.get(source);
  if (!id) {
    id = `s${nextDirectSendSenderId++}`;
    directSendSenderIds.set(source, id);
  }
  return id;
}

function buildDirectSendKey(source, targetChatKey, requestId) {
  if (!requestId) return null;
  return `${getDirectSendSenderKey(source)}|${targetChatKey ?? ""}|${requestId}`;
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

export function executeOpenThreadRequest(
  data,
  openThread = getHostOpenThreadHandler(),
  { resolveThreadId = null } = {},
) {
  const requestId = normaliseRequestId(data?.requestId);
  let parsed = parseOpenThreadTarget(data);
  if (!parsed.ok) {
    const fallback = parseThreadTarget(data, {
      allowBareThreadId: typeof resolveThreadId === "function",
    });
    if (fallback.ok) {
      if (fallback.environmentId && fallback.threadId) {
        parsed = { ok: true, environmentId: fallback.environmentId, threadId: fallback.threadId };
      } else if (fallback.threadId && typeof resolveThreadId === "function") {
        const resolved = resolveThreadId(fallback.threadId);
        const parsedResolved = typeof resolved === "string"
          ? parseChatKey(resolved)
          : resolved && typeof resolved === "object"
            ? parseChatKey(`${resolved.environmentId}:${resolved.threadId}`)
            : null;
        if (parsedResolved) {
          parsed = {
            ok: true,
            environmentId: parsedResolved.environmentId,
            threadId: parsedResolved.threadId,
          };
        } else {
          parsed = { ok: false, error: "target thread could not be resolved" };
        }
      }
    }
  }
  if (parsed.ok && typeof resolveThreadId === "function") {
    const exactMatch = resolveThreadId(`${parsed.environmentId}:${parsed.threadId}`);
    if (!exactMatch) {
      const resolvedByThread = resolveThreadId(parsed.threadId);
      const parsedResolved = typeof resolvedByThread === "string"
        ? parseChatKey(resolvedByThread)
        : resolvedByThread && typeof resolvedByThread === "object"
          ? parseChatKey(`${resolvedByThread.environmentId}:${resolvedByThread.threadId}`)
          : null;
      if (parsedResolved) {
        parsed = {
          ok: true,
          environmentId: parsedResolved.environmentId,
          threadId: parsedResolved.threadId,
        };
      }
    }
  }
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
  '[contenteditable="true"]:not([aria-disabled="true"])',
  '[contenteditable=""]:not([aria-disabled="true"])',
  '[role="textbox"][contenteditable]:not([contenteditable="false"])',
  'textarea:not([disabled]):not([readonly]):not(.xterm-helper-textarea)',
]);

const SUBMIT_BUTTON_SELECTORS = Object.freeze([
  'button[type="submit"]:not([disabled])',
  'button[data-testid*="send" i]:not([disabled])',
  'button[aria-label*="send" i]:not([disabled])',
  'button[title*="send" i]:not([disabled])',
]);

const DISABLED_SUBMIT_BUTTON_SELECTORS = Object.freeze([
  'button[type="submit"][disabled]',
  'button[data-testid*="send" i][disabled]',
  'button[aria-label*="send" i][disabled]',
  'button[title*="send" i][disabled]',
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

export function findComposerForChatKey(chatKey, documentImpl = globalThis.document ?? null) {
  if (!chatKey || !documentImpl?.querySelectorAll) return null;
  const panes = documentImpl.querySelectorAll("[data-t3-split-chat]");
  for (const pane of panes) {
    const key = pane?.dataset?.t3SplitChat
      ?? (typeof pane?.getAttribute === "function" ? pane.getAttribute("data-t3-split-chat") : null);
    if (key !== chatKey) continue;
    if (isHiddenOrInert(pane)) return null;
    const composer = queryComposerInRoot(pane);
    return composer ? { composer, pane } : null;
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

function readComposerText(composer) {
  if (!composer) return "";
  const tag = String(composer.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "INPUT") {
    return typeof composer.value === "string" ? composer.value : "";
  }
  if (typeof composer.innerText === "string") return composer.innerText;
  if (typeof composer.textContent === "string") return composer.textContent;
  return "";
}

function normaliseComparableText(str) {
  return String(str ?? "").replace(/\s+/g, "");
}

function applyComposerTextInternal(composer, text, mode = "replace", windowImpl = globalThis.window ?? null) {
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
    return { nextValue, usedExecCommand: false, isTextControl: true };
  }

  const existing = readComposerText(composer);
  const nextValue = combineText(existing, text, mode);

  // TipTap/ProseMirror, Lexical, and other contenteditable editors reconcile
  // DOM mutations asynchronously against their own editor state and ignore raw
  // textContent assignments. Use native execCommand("insertText" / "delete")
  // when available so beforeinput/input listeners update editor and React
  // prompt state cleanly.
  const doc = composer.ownerDocument ?? windowImpl?.document ?? globalThis.document ?? null;
  if (doc && typeof doc.execCommand === "function") {
    try {
      const sel = windowImpl?.getSelection?.() ?? doc.getSelection?.() ?? null;
      if (sel && typeof doc.createRange === "function") {
        const range = doc.createRange();
        range.selectNodeContents(composer);
        if (mode === "append") {
          range.collapse(false);
        }
        sel.removeAllRanges();
        sel.addRange(range);
      }
      if (mode === "replace" && text === "") {
        if (doc.execCommand("delete", false)) {
          return { nextValue: "", usedExecCommand: true, isTextControl: false };
        }
      } else {
        const payload =
          mode === "append" && existing
            ? /\s$/.test(existing)
              ? text
              : `\n${text}`
            : text;
        if (doc.execCommand("insertText", false, payload)) {
          return { nextValue, usedExecCommand: true, isTextControl: false };
        }
      }
    } catch {
      // Fall through to direct textContent + InputEvent fallback.
    }
  }

  composer.textContent = nextValue;
  composer.dispatchEvent?.(makeEvent(InputEventCtor, EventCtor, "input", {
    bubbles: true,
    cancelable: true,
    inputType: "insertText",
    data: text,
  }));
  return { nextValue, usedExecCommand: false, isTextControl: false };
}

export function applyComposerText(composer, text, mode = "replace", windowImpl = globalThis.window ?? null) {
  return applyComposerTextInternal(composer, text, mode, windowImpl).nextValue;
}

function collectSubmitScopes(composer, pane) {
  const scopes = [];
  const form = composer?.closest?.("form") ?? null;
  if (form) scopes.push(form);
  if (pane && pane !== form) scopes.push(pane);
  if (composer?.parentElement && !scopes.includes(composer.parentElement)) {
    scopes.push(composer.parentElement);
  }
  return scopes;
}

function findSubmitButton(composer, pane) {
  for (const scope of collectSubmitScopes(composer, pane)) {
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

function findDisabledSubmitButton(composer, pane) {
  for (const scope of collectSubmitScopes(composer, pane)) {
    for (const selector of DISABLED_SUBMIT_BUTTON_SELECTORS) {
      if (typeof scope.querySelectorAll === "function") {
        const matches = scope.querySelectorAll(selector);
        for (const button of matches) {
          if (!isHiddenOrInert(button) && button.disabled) return button;
        }
      } else if (typeof scope.querySelector === "function") {
        const button = scope.querySelector(selector);
        if (button && !isHiddenOrInert(button) && button.disabled) return button;
      }
    }
  }
  return null;
}

function dispatchEnterSubmit(composer, windowImpl = globalThis.window ?? null) {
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

export function triggerComposerSubmit(composer, pane, windowImpl = globalThis.window ?? null) {
  const button = findSubmitButton(composer, pane);
  if (button && typeof button.click === "function") {
    button.click();
    return "button";
  }

  return dispatchEnterSubmit(composer, windowImpl);
}

function getPaneChatKey(pane) {
  if (!pane || typeof pane !== "object") return null;
  const raw = pane.dataset?.t3SplitChat ?? pane.getAttribute?.("data-t3-split-chat") ?? null;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

function isComposerAttached(composer, pane, documentImpl = null, pinnedChatKey = null) {
  if (!composer) return false;
  if (composer.isConnected === false) return false;
  if (pane && pane.isConnected === false) return false;
  if (documentImpl && typeof documentImpl.contains === "function") {
    try {
      if (!documentImpl.contains(composer)) return false;
      if (pane && !documentImpl.contains(pane)) return false;
    } catch {
      // Ignore mock DOMs whose contains() rejects synthetic nodes.
    }
  }
  if (pinnedChatKey) {
    const paneKey = getPaneChatKey(pane);
    if (paneKey !== pinnedChatKey) return false;
  }
  return true;
}

function waitForComposerClear(composer, timeoutMs = 250, shouldStop = () => false) {
  if (!readComposerText(composer).trim()) return Promise.resolve();
  return new Promise((resolve) => {
    const start = Date.now();
    const check = () => {
      if (shouldStop() || !readComposerText(composer).trim() || Date.now() - start >= timeoutMs) {
        resolve();
        return;
      }
      setTimeout(check, 16);
    };
    setTimeout(check, 16);
  });
}

function scheduleDraftRestore(
  composer,
  savedDraft,
  windowImpl,
  timeoutMs = 600,
  shouldSkip = () => false,
  onDone = null,
) {
  if (!savedDraft) {
    onDone?.();
    return () => {};
  }
  let finished = false;
  let timer = null;
  const finish = () => {
    if (finished) return;
    finished = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    onDone?.();
  };
  const start = Date.now();
  const check = () => {
    timer = null;
    if (finished) return;
    if (shouldSkip()) {
      finish();
      return;
    }
    const current = readComposerText(composer).trim();
    if (!current) {
      applyComposerTextInternal(composer, savedDraft, "replace", windowImpl);
      finish();
      return;
    }
    if (Date.now() - start >= timeoutMs) {
      finish();
      return;
    }
    timer = setTimeout(check, 20);
  };
  timer = setTimeout(check, 20);
  return finish;
}

function waitForEnabledSubmitAndClick(
  composer,
  pane,
  windowImpl,
  {
    expectedText = "",
    originalText = "",
    restoreDraftOnSuccess = false,
    timeoutMs = 1500,
    onSuccess = null,
    onScheduleRestore = null,
    onFailure = null,
    isAttached = () => true,
    canRestoreOnFailure = () => true,
    hasPendingQueue = () => false,
  } = {},
) {
  const expectedNorm = normaliseComparableText(expectedText);
  return new Promise((resolve) => {
    const start = Date.now();
    const finishSuccess = () => {
      onSuccess?.();
      const shouldRestore = typeof restoreDraftOnSuccess === "function"
        ? Boolean(restoreDraftOnSuccess())
        : Boolean(restoreDraftOnSuccess);
      const draftToRestore = typeof originalText === "function" ? originalText() : originalText;
      if (shouldRestore && draftToRestore.trim() && !hasPendingQueue()) {
        if (typeof onScheduleRestore === "function") {
          onScheduleRestore(draftToRestore);
        } else {
          scheduleDraftRestore(composer, draftToRestore, windowImpl, 600, () => !isAttached() || hasPendingQueue());
        }
      }
      resolve({ ok: true, action: "send" });
    };
    const finishFailure = (error, { restore = true } = {}) => {
      onFailure?.();
      const draftToRestore = typeof originalText === "function" ? originalText() : originalText;
      if (restore && isAttached() && canRestoreOnFailure()) {
        applyComposerTextInternal(composer, draftToRestore, "replace", windowImpl);
      }
      resolve({ ok: false, error });
    };
    // Yield past the current turn so ProseMirror/TipTap MutationObserver and
    // React state updates commit the inserted text before we click submit.
    const tick = () => {
      if (!isAttached()) {
        finishFailure("composer_not_found", { restore: false });
        return;
      }
      const elapsed = Date.now() - start;
      const currentNorm = normaliseComparableText(readComposerText(composer));
      const textReady = !expectedNorm || currentNorm === expectedNorm;
      const enabled = findSubmitButton(composer, pane);
      if (textReady && enabled && typeof enabled.click === "function") {
        enabled.click();
        finishSuccess();
        return;
      }
      if (elapsed >= timeoutMs) {
        if (!textReady) {
          finishFailure("composer_update_failed");
          return;
        }
        if (findDisabledSubmitButton(composer, pane)) {
          finishFailure("submit_unavailable");
          return;
        }
        dispatchEnterSubmit(composer, windowImpl);
        finishSuccess();
        return;
      }
      setTimeout(tick, 16);
    };
    setTimeout(tick, 20);
  });
}

export function createComposerBridge({
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
} = {}) {
  const seenSendRequestIds = new Set();
  const directSendEntries = new Map();

  function getDirectSendEntry(requestId) {
    if (!requestId) return null;
    return directSendEntries.get(requestId) ?? null;
  }

  function setDirectSendEntry(requestId, entry) {
    if (!requestId) return;
    directSendEntries.set(requestId, entry);
    if (directSendEntries.size > MAX_REMEMBERED_SEND_IDS) {
      const oldest = directSendEntries.keys().next().value;
      if (oldest !== undefined) directSendEntries.delete(oldest);
    }
  }

  function deleteDirectSendEntry(requestId) {
    if (!requestId) return;
    directSendEntries.delete(requestId);
  }
  const composerQueues = new WeakMap();
  const composerGenerations = new WeakMap();

  function bumpComposerGeneration(composer) {
    const next = (composerGenerations.get(composer) ?? 0) + 1;
    composerGenerations.set(composer, next);
    return next;
  }

  function rememberSendId(requestId) {
    if (!requestId) return;
    seenSendRequestIds.add(requestId);
    if (seenSendRequestIds.size > MAX_REMEMBERED_SEND_IDS) {
      const oldest = seenSendRequestIds.values().next().value;
      if (oldest !== undefined) seenSendRequestIds.delete(oldest);
    }
  }

  function forgetSendId(requestId) {
    if (!requestId) return;
    seenSendRequestIds.delete(requestId);
  }

  function locateComposer(source, targetChatKey) {
    if (targetChatKey) {
      return findComposerForChatKey(targetChatKey, documentImpl);
    }
    return findComposer(source, documentImpl);
  }

  function maybeReleaseQueue(composer, qs) {
    if (qs.pendingCount <= 0 && !qs.restorePending) {
      if (composerQueues.get(composer) === qs) {
        composerQueues.delete(composer);
      }
    }
  }

  function scheduleQueueDraftRestore(composer, pane, pinnedChatKey, qs, savedDraft, { allowHiddenPane = false } = {}) {
    if (!savedDraft || !savedDraft.trim()) return;
    qs.cancelPendingRestore?.();
    qs.restorePending = true;
    const isStillValid = () => {
      if (allowHiddenPane) {
        if (!composer || composer.isConnected === false) return false;
        if (pinnedChatKey && getPaneChatKey(pane) !== pinnedChatKey) return false;
        return true;
      }
      return isComposerAttached(composer, pane, documentImpl, pinnedChatKey);
    };
    const cancel = scheduleDraftRestore(
      composer,
      savedDraft,
      windowImpl,
      600,
      () => !isStillValid() || qs.pendingCount > 0 || qs.draftOverwritten,
      () => {
        if (qs.cancelPendingRestore === cancel) {
          qs.cancelPendingRestore = null;
        }
        qs.restorePending = false;
        maybeReleaseQueue(composer, qs);
      },
    );
    qs.cancelPendingRestore = cancel;
  }

  function draft({ source, targetChatKey = null, text, mode, requestId } = {}) {
    const valid = validateComposerPayload({ text, mode, requestId });
    if (!valid.ok) return { ok: false, error: valid.error };

    const located = locateComposer(source, targetChatKey);
    if (!located) return { ok: false, error: "composer_not_found" };

    const pinnedChatKey = targetChatKey || getPaneChatKey(located.pane) || null;
    const existingQueue = composerQueues.get(located.composer);
    const matchingQueue =
      existingQueue && (existingQueue.pinnedChatKey ?? null) === (pinnedChatKey ?? null)
        ? existingQueue
        : null;
    if (existingQueue && !matchingQueue) {
      existingQueue.cancelPendingRestore?.();
    }
    bumpComposerGeneration(located.composer);
    let nextDraft;
    if (
      matchingQueue &&
      valid.value.mode === "append" &&
      String(matchingQueue.lastSentText ?? "").trim() &&
      normaliseComparableText(readComposerText(located.composer)) ===
        normaliseComparableText(matchingQueue.lastSentText)
    ) {
      const combined = combineText(matchingQueue.originalDraft || "", valid.value.text, "append");
      nextDraft = applyComposerText(located.composer, combined, "replace", windowImpl);
    } else {
      nextDraft = applyComposerText(located.composer, valid.value.text, valid.value.mode, windowImpl);
    }
    if (matchingQueue) {
      matchingQueue.draftOverwritten = true;
      matchingQueue.originalDraft = nextDraft;
      matchingQueue.shouldRestoreDraft = Boolean(matchingQueue.originalDraft.trim());
      matchingQueue.cancelPendingRestore?.();
    }
    return { ok: true, action: "draft" };
  }

  function executeSendNow(located, valid, queueState, pinnedChatKey) {
    if (!isComposerAttached(located.composer, located.pane, documentImpl, pinnedChatKey)) {
      forgetSendId(valid.value.requestId);
      return { ok: false, error: "composer_not_found" };
    }
    if (queueState) {
      queueState.draftOverwritten = false;
      queueState.cancelPendingRestore?.();
    }
    const gen = bumpComposerGeneration(located.composer);
    const originalText = queueState ? queueState.originalDraft : readComposerText(located.composer);
    const preSendText = readComposerText(located.composer);
    const appendConsumedOriginalDraft =
      valid.value.mode === "append" &&
      Boolean(originalText.trim()) &&
      normaliseComparableText(preSendText) === normaliseComparableText(originalText);
    if (queueState && valid.value.mode === "replace" && originalText.trim()) {
      queueState.shouldRestoreDraft = true;
    }
    const { nextValue, usedExecCommand, isTextControl } = applyComposerTextInternal(
      located.composer,
      valid.value.text,
      valid.value.mode,
      windowImpl,
    );
    if (queueState) {
      queueState.lastSentText = nextValue;
    }

    const isAttached = () =>
      isComposerAttached(located.composer, located.pane, documentImpl, pinnedChatKey);
    const canRestoreOnFailure = () =>
      composerGenerations.get(located.composer) === gen && !queueState?.draftOverwritten;
    const hasPendingQueue = () =>
      Boolean(queueState && queueState.pendingCount > 1) ||
      Boolean(queueState?.draftOverwritten) ||
      composerGenerations.get(located.composer) !== gen;
    const onSendSuccess = () => {
      if (queueState && appendConsumedOriginalDraft) {
        queueState.originalDraft = "";
        queueState.shouldRestoreDraft = false;
      }
    };
    const shouldRestoreDraft = () =>
      Boolean(queueState ? queueState.shouldRestoreDraft : valid.value.mode === "replace");
    const getDraftToRestore = () =>
      (queueState ? queueState.originalDraft : originalText);
    const onScheduleRestore = queueState
      ? (draftToRestore) => {
          scheduleQueueDraftRestore(located.composer, located.pane, pinnedChatKey, queueState, draftToRestore);
        }
      : null;
    const shouldYieldAsync =
      usedExecCommand ||
      (!isTextControl && typeof (located.composer.ownerDocument ?? windowImpl?.document ?? globalThis.document)?.execCommand === "function");

    // Contenteditable editors (TipTap/ProseMirror, Lexical) commit execCommand
    // changes asynchronously, so always yield before clicking submit even if
    // the button was already enabled by a pre-existing user draft.
    if (shouldYieldAsync) {
      return waitForEnabledSubmitAndClick(located.composer, located.pane, windowImpl, {
        expectedText: nextValue,
        originalText: getDraftToRestore,
        restoreDraftOnSuccess: shouldRestoreDraft,
        onSuccess: onSendSuccess,
        onScheduleRestore,
        onFailure: () => forgetSendId(valid.value.requestId),
        isAttached,
        canRestoreOnFailure,
        hasPendingQueue,
      });
    }

    const immediateButton = findSubmitButton(located.composer, located.pane);
    if (immediateButton && typeof immediateButton.click === "function") {
      immediateButton.click();
      onSendSuccess();
      return { ok: true, action: "send" };
    }
    if (findDisabledSubmitButton(located.composer, located.pane)) {
      return waitForEnabledSubmitAndClick(located.composer, located.pane, windowImpl, {
        expectedText: nextValue,
        originalText: getDraftToRestore,
        restoreDraftOnSuccess: shouldRestoreDraft,
        onSuccess: onSendSuccess,
        onScheduleRestore,
        onFailure: () => forgetSendId(valid.value.requestId),
        isAttached,
        canRestoreOnFailure,
        hasPendingQueue,
      });
    }
    dispatchEnterSubmit(located.composer, windowImpl);
    onSendSuccess();
    return { ok: true, action: "send" };
  }

  function restoreHiddenPaneDraftIfNeeded(located, pinnedChatKey, existingQueue) {
    if (
      !existingQueue ||
      existingQueue.pendingCount !== 1 ||
      existingQueue.draftOverwritten ||
      !existingQueue.shouldRestoreDraft ||
      !existingQueue.originalDraft.trim()
    ) {
      return;
    }
    if (!located?.composer || located.composer.isConnected === false) return;
    if (pinnedChatKey && getPaneChatKey(located.pane) !== pinnedChatKey) return;
    if (!readComposerText(located.composer).trim()) {
      applyComposerTextInternal(located.composer, existingQueue.originalDraft, "replace", windowImpl);
    } else {
      scheduleQueueDraftRestore(
        located.composer,
        located.pane,
        pinnedChatKey,
        existingQueue,
        existingQueue.originalDraft,
        { allowHiddenPane: true },
      );
    }
  }

  function send({ source, targetChatKey = null, text, mode, requestId } = {}) {
    const valid = validateComposerPayload({ text, mode, requestId });
    if (!valid.ok) return { ok: false, error: valid.error };

    if (valid.value.requestId && seenSendRequestIds.has(valid.value.requestId)) {
      return { ok: false, error: "duplicate_request" };
    }

    const located = locateComposer(source, targetChatKey);
    if (!located) return { ok: false, error: "composer_not_found" };

    const pinnedChatKey = targetChatKey || getPaneChatKey(located.pane) || null;
    if (!isComposerAttached(located.composer, located.pane, documentImpl, pinnedChatKey)) {
      return { ok: false, error: "composer_not_found" };
    }

    if (valid.value.requestId) {
      rememberSendId(valid.value.requestId);
    }

    const existingQueue = composerQueues.get(located.composer);
    const sameChatQueue =
      existingQueue && (existingQueue.pinnedChatKey ?? null) === (pinnedChatKey ?? null)
        ? existingQueue
        : null;
    if (existingQueue && !sameChatQueue) {
      existingQueue.cancelPendingRestore?.();
    }
    const canInheritRestoreQueue = Boolean(
      sameChatQueue &&
      sameChatQueue.pendingCount === 0 &&
      sameChatQueue.restorePending &&
      (() => {
        const currentText = readComposerText(located.composer).trim();
        if (!currentText) return true;
        const lastSent = String(sameChatQueue.lastSentText ?? "").trim();
        return Boolean(lastSent) && normaliseComparableText(currentText) === normaliseComparableText(lastSent);
      })(),
    );
    if (sameChatQueue && sameChatQueue.pendingCount === 0 && sameChatQueue.restorePending && !canInheritRestoreQueue) {
      sameChatQueue.cancelPendingRestore?.();
    }
    if (sameChatQueue && (sameChatQueue.pendingCount > 0 || canInheritRestoreQueue)) {
      sameChatQueue.pendingCount += 1;
      sameChatQueue.cancelPendingRestore?.();
      const prevTail = sameChatQueue.tail ?? Promise.resolve();
      const chained = prevTail
        .catch(() => {})
        .then(async () => {
          const freshLocated = pinnedChatKey
            ? findComposerForChatKey(pinnedChatKey, documentImpl)
            : located;
          if (!freshLocated || !isComposerAttached(freshLocated.composer, freshLocated.pane, documentImpl, pinnedChatKey)) {
            forgetSendId(valid.value.requestId);
            restoreHiddenPaneDraftIfNeeded(located, pinnedChatKey, sameChatQueue);
            return { ok: false, error: "composer_not_found" };
          }
          if (!sameChatQueue.draftOverwritten) {
            await waitForComposerClear(
              freshLocated.composer,
              250,
              () => !isComposerAttached(freshLocated.composer, freshLocated.pane, documentImpl, pinnedChatKey) || sameChatQueue.draftOverwritten,
            );
          }
          if (!isComposerAttached(freshLocated.composer, freshLocated.pane, documentImpl, pinnedChatKey)) {
            forgetSendId(valid.value.requestId);
            restoreHiddenPaneDraftIfNeeded(located, pinnedChatKey, sameChatQueue);
            return { ok: false, error: "composer_not_found" };
          }
          return executeSendNow(freshLocated, valid, sameChatQueue, pinnedChatKey);
        })
        .finally(() => {
          sameChatQueue.pendingCount -= 1;
          maybeReleaseQueue(located.composer, sameChatQueue);
        });
      sameChatQueue.tail = chained;
      return chained;
    }

    const queueState = {
      pendingCount: 1,
      tail: null,
      pinnedChatKey,
      originalDraft: readComposerText(located.composer),
      shouldRestoreDraft: false,
      draftOverwritten: false,
      restorePending: false,
      cancelPendingRestore: null,
      lastSentText: "",
    };
    const outcome = executeSendNow(located, valid, queueState, pinnedChatKey);
    if (outcome && typeof outcome.then === "function") {
      composerQueues.set(located.composer, queueState);
      const tracked = outcome.finally(() => {
        queueState.pendingCount -= 1;
        maybeReleaseQueue(located.composer, queueState);
      });
      queueState.tail = tracked;
      return tracked;
    }
    return outcome;
  }

  return {
    draft,
    send,
    hasSeenSendId: (requestId) => Boolean(requestId && seenSendRequestIds.has(requestId)),
    rememberSendId,
    forgetSendId,
    getDirectSendEntry,
    setDirectSendEntry,
    deleteDirectSendEntry,
  };
}

let sharedComposerBridge = null;
export function getSharedComposerBridge() {
  if (!sharedComposerBridge) {
    sharedComposerBridge = createComposerBridge();
  }
  return sharedComposerBridge;
}

function hasExplicitComposerTarget(data) {
  if (!data || typeof data !== "object") return false;
  return Boolean(
    (typeof data.chatKey === "string" && data.chatKey.trim().length > 0) ||
    (typeof data.environmentId === "string" && data.environmentId.trim().length > 0) ||
    (typeof data.threadId === "string" && data.threadId.trim().length > 0) ||
    (typeof data.href === "string" && data.href.trim().length > 0) ||
    (typeof data.threadLink === "string" && data.threadLink.trim().length > 0),
  );
}

function waitForTargetComposer(targetChatKey, {
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
  timeoutMs = 5000,
  pollIntervalMs = 50,
} = {}) {
  const immediate = findComposerForChatKey(targetChatKey, documentImpl);
  if (immediate) return Promise.resolve(immediate);

  return new Promise((resolve) => {
    let settled = false;
    let observer = null;
    let nextCheckTimer = null;
    let timeoutTimer = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      observer?.disconnect?.();
      observer = null;
      if (nextCheckTimer !== null) clearTimeout(nextCheckTimer);
      if (timeoutTimer !== null) clearTimeout(timeoutTimer);
      resolve(result);
    };

    const scheduleCheck = () => {
      if (settled) return;
      nextCheckTimer = setTimeout(() => {
        nextCheckTimer = null;
        if (settled) return;
        const located = findComposerForChatKey(targetChatKey, documentImpl);
        if (located) {
          finish(located);
        } else {
          scheduleCheck();
        }
      }, Math.max(10, pollIntervalMs));
    };

    const check = () => {
      const located = findComposerForChatKey(targetChatKey, documentImpl);
      if (located) finish(located);
    };

    const ObserverCtor = windowImpl?.MutationObserver ?? globalThis.MutationObserver;
    const root = documentImpl?.body ?? documentImpl?.documentElement ?? null;
    if (root && typeof ObserverCtor === "function") {
      try {
        observer = new ObserverCtor(check);
        observer.observe(root, { childList: true, subtree: true, attributes: true });
      } catch {
        observer = null;
      }
    }

    scheduleCheck();
    timeoutTimer = setTimeout(() => finish(null), Math.max(50, timeoutMs));
  });
}

export function deliverComposerMessage({
  action,
  source = null,
  data = null,
  owningChatKey = null,
  composerBridge = null,
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
  openThread = getHostOpenThreadHandler(),
  directSend = getHostDirectSendHandler(),
  allowSilentCrossThread = false,
  resolveThreadId = null,
  mountTimeoutMs = 5000,
  pollIntervalMs = 50,
} = {}) {
  const bridge = composerBridge ?? createComposerBridge({ documentImpl, windowImpl });
  const isSend =
    action === "send" ||
    data?.type === "t3:send_message" ||
    data?.type === "t3:composer_submit";
  const requestId = normaliseRequestId(data?.requestId);
  const valid = validateComposerPayload({ text: data?.text, mode: data?.mode, requestId });
  if (!valid.ok) {
    return { ok: false, error: valid.error };
  }

  const runDirectSend = (envId, tid, fallbackToDomFn) => {
    const reqId = valid.value.requestId;
    const directTargetKey = `${envId}:${tid}`;
    const entryKey = buildDirectSendKey(source, directTargetKey, reqId);
    const prevEntry = entryKey ? bridge.getDirectSendEntry?.(entryKey) : null;
    if (prevEntry) {
      if (prevEntry.text !== valid.value.text) {
        return { ok: false, error: "duplicate_request" };
      }
      if (prevEntry.status === "pending" && prevEntry.promise) {
        return prevEntry.promise;
      }
      if (prevEntry.status === "ok" && prevEntry.result) {
        return Promise.resolve(prevEntry.result);
      }
    } else if (reqId && bridge.hasSeenSendId?.(reqId)) {
      return { ok: false, error: "duplicate_request" };
    }

    const commandId = prevEntry?.status === "ambiguous_error" && prevEntry.commandId
      ? prevEntry.commandId
      : makeDirectSendId("cmd");
    const messageId = prevEntry?.status === "ambiguous_error" && prevEntry.messageId
      ? prevEntry.messageId
      : makeDirectSendId("msg");

    const promise = Promise.resolve()
      .then(() => directSend({
        environmentId: envId,
        threadId: tid,
        text: valid.value.text,
        mode: valid.value.mode,
        requestId: reqId,
        commandId,
        messageId,
      }))
      .then((res) => {
        if (res && typeof res === "object" && res.fallbackToDom === true && typeof fallbackToDomFn === "function") {
          bridge.deleteDirectSendEntry?.(entryKey);
          return fallbackToDomFn();
        }
        if (res && typeof res === "object" && res.ok === true) {
          const okResult = { ok: true, action: "send" };
          if (entryKey) {
            bridge.setDirectSendEntry?.(entryKey, {
              status: "ok",
              result: okResult,
              text: valid.value.text,
              commandId,
              messageId,
            });
          }
          return okResult;
        }
        const error = res && typeof res === "object" && typeof res.error === "string" && res.error.trim()
          ? res.error.trim()
          : "Delivery failed";
        if (entryKey) {
          if (isAmbiguousDeliveryError(res)) {
            bridge.setDirectSendEntry?.(entryKey, {
              status: "ambiguous_error",
              text: valid.value.text,
              commandId,
              messageId,
            });
          } else {
            bridge.deleteDirectSendEntry?.(entryKey);
          }
        }
        return { ok: false, error };
      })
      .catch((err) => {
        const error = err instanceof Error && err.message ? err.message : String(err ?? "Delivery failed");
        if (entryKey) {
          if (isAmbiguousDeliveryError(err)) {
            bridge.setDirectSendEntry?.(entryKey, {
              status: "ambiguous_error",
              text: valid.value.text,
              commandId,
              messageId,
            });
          } else {
            bridge.deleteDirectSendEntry?.(entryKey);
          }
        }
        return { ok: false, error };
      });

    if (entryKey) {
      bridge.setDirectSendEntry?.(entryKey, {
        status: "pending",
        promise,
        text: valid.value.text,
        commandId,
        messageId,
      });
    }
    return promise;
  };

  if (!hasExplicitComposerTarget(data)) {
    const domSend = () => bridge.send({
      source,
      text: valid.value.text,
      mode: valid.value.mode,
      requestId: valid.value.requestId,
    });
    if (
      isSend &&
      typeof directSend === "function" &&
      owningChatKey &&
      !isHostDraftChatKey(owningChatKey)
    ) {
      const parsedOwner = parseChatKey(owningChatKey);
      if (parsedOwner) {
        return runDirectSend(parsedOwner.environmentId, parsedOwner.threadId, domSend);
      }
    }
    return isSend
      ? domSend()
      : bridge.draft({ source, text: valid.value.text, mode: valid.value.mode, requestId: valid.value.requestId });
  }

  const parsedTarget = parseThreadTarget(data, { allowBareThreadId: typeof resolveThreadId === "function" });
  if (!parsedTarget.ok) {
    return { ok: false, error: parsedTarget.error };
  }

  let environmentId = parsedTarget.environmentId;
  let threadId = parsedTarget.threadId;
  let targetChatKey = parsedTarget.chatKey;

  if (!targetChatKey && threadId && typeof resolveThreadId === "function") {
    const resolved = resolveThreadId(threadId);
    const parsedResolved = typeof resolved === "string"
      ? parseChatKey(resolved)
      : resolved && typeof resolved === "object"
        ? parseChatKey(`${resolved.environmentId}:${resolved.threadId}`)
        : null;
    if (parsedResolved) {
      environmentId = parsedResolved.environmentId;
      threadId = parsedResolved.threadId;
      targetChatKey = parsedResolved.chatKey;
    }
  } else if (environmentId && threadId && typeof resolveThreadId === "function") {
    const exactMatch = resolveThreadId(`${environmentId}:${threadId}`);
    if (!exactMatch) {
      const resolvedByThread = resolveThreadId(threadId);
      const parsedResolved = typeof resolvedByThread === "string"
        ? parseChatKey(resolvedByThread)
        : resolvedByThread && typeof resolvedByThread === "object"
          ? parseChatKey(`${resolvedByThread.environmentId}:${resolvedByThread.threadId}`)
          : null;
      if (parsedResolved) {
        environmentId = parsedResolved.environmentId;
        threadId = parsedResolved.threadId;
        targetChatKey = parsedResolved.chatKey;
      }
    }
  }

  if (!targetChatKey || !environmentId || !threadId) {
    return { ok: false, error: "target thread could not be resolved" };
  }

  const isSameThread = Boolean(owningChatKey && owningChatKey === targetChatKey);
  const canUseDirectSend =
    isSend &&
    typeof directSend === "function" &&
    !isHostDraftChatKey(targetChatKey) &&
    (isSameThread || Boolean(allowSilentCrossThread));

  // Prefer native host RPC delivery when available and permitted: sends directly
  // without DOM execCommand, focus stealing, draft clobbering, or iframe reloads.
  // Sandboxed cards targeting a different thread keep visible openThread navigation.
  if (canUseDirectSend) {
    const domFallback = isSameThread
      ? () => bridge.send({
          source,
          targetChatKey,
          text: valid.value.text,
          mode: valid.value.mode,
          requestId: valid.value.requestId,
        })
      : null;
    return runDirectSend(environmentId, threadId, domFallback);
  }

  // If the target matches the owning pane or is already mounted and visible, deliver directly.
  if (owningChatKey && owningChatKey === targetChatKey) {
    return isSend
      ? bridge.send({ source, targetChatKey, text: valid.value.text, mode: valid.value.mode, requestId: valid.value.requestId })
      : bridge.draft({ source, targetChatKey, text: valid.value.text, mode: valid.value.mode, requestId: valid.value.requestId });
  }

  const alreadyMounted = findComposerForChatKey(targetChatKey, documentImpl);
  if (alreadyMounted) {
    return isSend
      ? bridge.send({
          source,
          targetChatKey,
          text: valid.value.text,
          mode: valid.value.mode,
          requestId: valid.value.requestId,
        })
      : bridge.draft({
          source,
          targetChatKey,
          text: valid.value.text,
          mode: valid.value.mode,
          requestId: valid.value.requestId,
        });
  }

  // Cross-thread delivery: navigate in-app to the target thread and deliver once its composer mounts.
  if (typeof openThread !== "function") {
    return { ok: false, error: "open_thread handler is not available" };
  }

  try {
    const navResult = openThread({ environmentId, threadId });
    if (navResult && typeof navResult === "object" && navResult.ok === false) {
      return { ok: false, error: navResult.error ?? "open_thread failed" };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error ?? "open_thread failed");
    return { ok: false, error: message };
  }

  return waitForTargetComposer(targetChatKey, {
    documentImpl,
    windowImpl,
    timeoutMs: mountTimeoutMs,
    pollIntervalMs,
  }).then((located) => {
    if (!located) {
      return { ok: false, error: "composer_not_found" };
    }
    return isSend
      ? bridge.send({
          source,
          targetChatKey,
          text: valid.value.text,
          mode: valid.value.mode,
          requestId: valid.value.requestId,
        })
      : bridge.draft({
          source,
          targetChatKey,
          text: valid.value.text,
          mode: valid.value.mode,
          requestId: valid.value.requestId,
        });
  });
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

const handledComposerEvents = new WeakSet();

export function claimComposerMessageEvent(event) {
  if (!event || typeof event !== "object") return true;
  if (handledComposerEvents.has(event)) return false;
  handledComposerEvents.add(event);
  return true;
}

export function buildComposerResultMessage({
  protocol = WIDGET_PROTOCOL,
  requestId = null,
  result = null,
} = {}) {
  const safeResult = result && typeof result === "object" && !Array.isArray(result)
    ? result
    : { ok: false, error: "Delivery failed" };
  const ok = safeResult.ok === true;
  const payload = {
    ...safeResult,
    ...(protocol ? { protocol } : {}),
    type: "t3:composer_result",
    requestId: normaliseRequestId(requestId),
    ok,
  };
  if (!ok && (typeof payload.error !== "string" || !payload.error.trim())) {
    payload.error = "Delivery failed";
  }
  return payload;
}

export function isEmbedWidgetFrame(source, documentImpl = globalThis.document ?? null) {
  const frame = findIframeElement(source, documentImpl);
  if (!frame) return false;
  const embedOrigin = frame.dataset?.t3ComposerEmbedOrigin
    ?? (typeof frame.getAttribute === "function" ? frame.getAttribute("data-t3-composer-embed-origin") : null);
  return typeof embedOrigin === "string" && embedOrigin.length > 0 && embedOrigin !== "null";
}

export function createComposerMessageListener({
  windowImpl = globalThis.window ?? null,
  documentImpl = globalThis.document ?? null,
  composerBridge = null,
  openThread = undefined,
  resolveThreadId = null,
  isTrustedFrame = (source, event) => isTrustedComposerFrame(source, documentImpl, event, windowImpl),
} = {}) {
  const bridge = composerBridge ?? createComposerBridge({ documentImpl, windowImpl });
  let started = false;

  function replyResult(source, origin, requestId, outcome, protocol = null) {
    if (typeof source.postMessage === "function" && !source.closed) {
      try {
        const payload = buildComposerResultMessage({
          protocol,
          requestId,
          result: outcome,
        });
        source.postMessage(payload, composerTargetOriginFor(origin));
      } catch {
        // Ignore postMessage failures when the frame has detached.
      }
    }
  }

  function onMessage(event) {
    const data = event?.data;
    if (!data || typeof data !== "object") return;

    if (data.protocol === WIDGET_PROTOCOL && TIMELINE_MARKER_MESSAGE_TYPES.includes(data.type)) {
      const source = event.source;
      if (!source || source === windowImpl) return;
      if (!isTrustedFrame(source, event)) return;
      const marker = parseTimelineMarkerMessage(data);
      if (!marker) return;
      const rowContext = resolveHtmlRenderRowContext(source, documentImpl);
      if (!rowContext) return;
      emitTimelineMarkerEvent({ marker, ...rowContext });
      return;
    }

    if (
      data.type !== "t3:draft_message" &&
      data.type !== "t3:send_message" &&
      data.type !== "t3:composer_submit"
    ) return;

    const source = event.source;
    if (!source || source === windowImpl) return;
    if (!isTrustedFrame(source, event)) return;
    // Mounted t3.widget.v1 embed iframes handle protocol-tagged composer messages
    // inside EmbedWidgetFrame / RightPanelSurfaceFrame to avoid double-handling.
    if (data.protocol === WIDGET_PROTOCOL && isEmbedWidgetFrame(source, documentImpl)) return;
    if (!claimComposerMessageEvent(event)) return;

    const requestId = normaliseRequestId(data.requestId);
    const replyProtocol = data.protocol === WIDGET_PROTOCOL ? WIDGET_PROTOCOL : null;
    const outcome = deliverComposerMessage({
      action: data.type === "t3:draft_message" ? "draft" : "send",
      source,
      data,
      composerBridge: bridge,
      documentImpl,
      windowImpl,
      openThread: openThread === undefined ? getHostOpenThreadHandler() : openThread,
      resolveThreadId,
    });

    if (outcome && typeof outcome.then === "function") {
      outcome
        .then((resolved) => replyResult(source, event.origin, requestId, resolved, replyProtocol))
        .catch((err) => {
          replyResult(source, event.origin, requestId, {
            ok: false,
            error: err?.message || "Delivery failed",
          }, WIDGET_PROTOCOL);
        });
      return;
    }

    replyResult(source, event.origin, requestId, outcome, replyProtocol);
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
