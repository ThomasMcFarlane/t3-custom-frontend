import {
  ALLOWED_WIDGET_SCOPES,
  DEFAULT_WIDGETS_STORAGE_KEY,
  RUNTIME_CONFIG_PATH,
  WIDGET_PROTOCOL,
  buildComposerResultMessage,
  buildOpenRightPanelResultMessage,
  claimComposerMessageEvent,
  deliverComposerMessage,
  deriveWidgetScope,
  executeOpenThreadRequest,
  expandWidgetUrlTemplate,
  extractDefaultWidgetsFromPayload,
  findIframeElement,
  getHostOpenThreadHandler,
  getHostRightPanelBridge,
  getSharedComposerBridge,
  isEmbedWidgetFrame,
  isTrustedComposerFrame,
  mergeDefaultWidgetLists,
  normaliseRequestId,
  validateDefaultWidgetEntry,
} from "./t3-composer-bridge.mjs";
import {
  ALLOWED_ATTENTION_MODES,
  getAttentionFeedRegistry,
  getHostThreadIdResolver,
  getWidgetAttentionStore,
} from "./widget-attention.mjs";
import {
  getVoiceDockStore,
} from "./voice-dock.mjs";
import {
  buildApprovalResultMessage,
  buildHostApprovalsMessage,
  getHostApprovalsStore,
  isHostApprovalsReadyMessage,
} from "./host-approvals.mjs";
import {
  extractMomentoOriginFromWidget,
  isMomentoBottomPillWidget,
} from "./momento-api-client.mjs";
import {
  NativeBottomPill,
} from "./native-bottom-pill.mjs";
import {
  injectHtmlRenderThreadLinkBridge,
} from "./html-render-thread-links.mjs";

export {
  ALLOWED_WIDGET_SCOPES,
  DEFAULT_WIDGETS_STORAGE_KEY,
  RUNTIME_CONFIG_PATH,
  WIDGET_PROTOCOL,
  deriveWidgetScope,
  expandWidgetUrlTemplate,
  extractDefaultWidgetsFromPayload,
  mergeDefaultWidgetLists,
  validateDefaultWidgetEntry,
};
export const PINNED_WIDGET_STORAGE_PREFIX = "t3code:composer-widgets:v1:";
export const MIN_WIDGET_HEIGHT = 28;
export const DEFAULT_EMBED_HEIGHT = 40;
export const MAX_EXPANDED_PANE_HEIGHT_RATIO = 0.8;
export const OVERLAY_TOP_CLEARANCE_PX = 12;
export const DEFAULT_PINNED_HEIGHT = 160;
export const MAX_PERSISTED_ENTRY_BYTES = 128 * 1024;
export const MAX_PROCESSED_DIRECTIVES = 500;
export const MAX_EMBED_STATE_CACHE_ENTRIES = 200;
export const DEFAULT_UNTAGGED_STATE_GRACE_MS = 1500;
export const HOST_THEME_CSS_VARS = Object.freeze([
  "--background",
  "--card",
  "--popover",
  "--muted",
  "--secondary",
  "--sidebar",
  "--sidebar-border",
  "--surface-2",
  "--border",
  "--foreground",
  "--muted-foreground",
  "--primary",
  "--success",
  "--info",
  "--warning",
  "--destructive",
  "--radius",
  "--font-sans",
  "--font-mono",
  "--bg-elevated",
  "--bg-hover",
  "--accent",
  "--text",
  "--text-muted",
  "--danger",
  "--shadow-2",
]);

const HOST_THEME_CSS_VAR_SOURCES = Object.freeze({
  "--card": ["--card", "--background"],
  "--surface-2": ["--surface-2", "--secondary", "--muted"],
  "--bg-elevated": ["--bg-elevated", "--card", "--background"],
  "--bg-hover": ["--bg-hover", "--accent", "--muted", "--secondary"],
  // T3's `--accent` is a neutral hover fill; map Ergon's `--accent` to T3's brand `--primary`.
  "--accent": ["--primary"],
  "--text": ["--text", "--foreground"],
  "--text-muted": ["--text-muted", "--muted-foreground"],
  "--danger": ["--danger", "--destructive", "--error"],
});

const EMPTY_LIST = Object.freeze([]);
const SAFE_ICON_URL_PATTERN = /^(?:https?:\/\/|data:image\/(?:png|svg\+xml|webp|x-icon|vnd\.microsoft\.icon);base64,)/i;
const utf8Encoder = new TextEncoder();

export function parseAllowedWidgetUrl(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return { url: parsed.href, origin: parsed.origin };
  } catch {
    return null;
  }
}

export function resolveWidgetId(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.id === "string" && raw.id.trim()) return raw.id.trim();
  if (typeof raw.widgetId === "string" && raw.widgetId.trim()) return raw.widgetId.trim();
  return null;
}

export function normalisePinnedWidget(rawWidget, { now = () => Date.now() } = {}) {
  if (!rawWidget || typeof rawWidget !== "object" || Array.isArray(rawWidget)) return null;

  const widgetId = resolveWidgetId(rawWidget) ?? "pinned-widget";
  const hasUrlInput = rawWidget.url !== undefined && rawWidget.url !== null && String(rawWidget.url).trim() !== "";
  const hasHtmlInput = typeof rawWidget.html === "string" && rawWidget.html.trim().length > 0;

  let kind;
  let url = null;
  let origin = null;
  let html = null;

  if (hasUrlInput) {
    const parsed = parseAllowedWidgetUrl(String(rawWidget.url));
    if (!parsed) return null;
    kind = "url";
    url = parsed.url;
    origin = parsed.origin;
  } else if (hasHtmlInput) {
    kind = "html";
    html = rawWidget.html;
  } else {
    return null;
  }

  const rawTitle = typeof rawWidget.title === "string" ? rawWidget.title.trim() : "";
  const title = rawTitle || (kind === "html" ? "Pinned widget" : null);

  const defaultHeight = kind === "url" ? DEFAULT_EMBED_HEIGHT : DEFAULT_PINNED_HEIGHT;
  const numericHeight = Number(rawWidget.height);
  const height = Number.isFinite(numericHeight) && numericHeight > 0
    ? Math.max(MIN_WIDGET_HEIGHT, Math.round(numericHeight))
    : defaultHeight;

  const collapsed = typeof rawWidget.collapsed === "boolean"
    ? rawWidget.collapsed
    : typeof rawWidget.expanded === "boolean"
      ? !rawWidget.expanded
      : false;

  const rawUpdatedAt = Number(rawWidget.updatedAt);
  const updatedAt = Number.isFinite(rawUpdatedAt) && rawUpdatedAt > 0
    ? Math.round(rawUpdatedAt)
    : now();

  if (kind === "url") {
    return Object.freeze({
      widgetId,
      id: widgetId,
      kind,
      title,
      url,
      origin,
      height,
      collapsed,
      updatedAt,
    });
  }

  return Object.freeze({
    widgetId,
    id: widgetId,
    kind,
    title,
    html,
    height,
    collapsed,
    updatedAt,
  });
}

export function deriveProjectKey(projectKey, workspacePath) {
  if (typeof projectKey === "string" && projectKey.trim()) {
    return projectKey.trim();
  }
  if (typeof workspacePath !== "string" || !workspacePath.trim()) return null;
  const normalised = workspacePath.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  const worktreeMatch = normalised.match(/\/\.worktrees\/([^/]+)\/[^/]+\/([^/]+)(?:\/|$)/);
  if (worktreeMatch) {
    return `${worktreeMatch[1]}/${worktreeMatch[2]}`;
  }
  const repoMatch = normalised.match(/\/repositories\/([^/.][^/]*)\/([^/]+?)(?:\.git)?(?:\/|$)/);
  if (repoMatch) {
    return `${repoMatch[1]}/${repoMatch[2]}`;
  }
  return null;
}

export function buildEmbedUrl(baseUrl, {
  chatKey = "",
  threadId = "",
  workspacePath = "",
  projectKey = "",
  projectName = "",
  threadTitle = "",
  scope = null,
  theme = "dark",
  parentOrigin = null,
} = {}) {
  const parsed = new URL(baseUrl);
  const project = projectKey || projectName || "";
  const resolvedScope = deriveWidgetScope({ scope, threadTitle });
  if (!parsed.searchParams.has("scope")) {
    parsed.searchParams.set("scope", resolvedScope);
  }
  if (!parsed.searchParams.has("thread")) {
    parsed.searchParams.set("thread", threadId ?? "");
  }
  parsed.searchParams.set("thread_id", threadId ?? "");
  parsed.searchParams.set("chat_key", chatKey ?? "");
  parsed.searchParams.set("workspace", workspacePath ?? "");
  parsed.searchParams.set("project", project);
  parsed.searchParams.set("title", threadTitle ?? "");
  parsed.searchParams.set("theme", theme === "light" ? "light" : "dark");
  const resolvedParentOrigin = typeof parentOrigin === "string" && parentOrigin.trim() && parentOrigin !== "null"
    ? parentOrigin.trim()
    : typeof globalThis.window?.location?.origin === "string"
      && globalThis.window.location.origin.trim()
      && globalThis.window.location.origin !== "null"
      ? globalThis.window.location.origin.trim()
      : null;
  if (resolvedParentOrigin && !parsed.searchParams.has("parentOrigin")) {
    parsed.searchParams.set("parentOrigin", resolvedParentOrigin);
  }
  return parsed.href;
}

export function readHostThemeCssVars(
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
) {
  const root = documentImpl?.documentElement ?? null;
  if (!root || typeof windowImpl?.getComputedStyle !== "function") return null;
  let computed;
  try {
    computed = windowImpl.getComputedStyle(root);
  } catch {
    return null;
  }
  if (!computed || typeof computed.getPropertyValue !== "function") return null;
  const vars = {};
  let count = 0;
  for (const name of HOST_THEME_CSS_VARS) {
    const sources = HOST_THEME_CSS_VAR_SOURCES[name] ?? [name];
    let value = "";
    for (const source of sources) {
      const candidate = computed.getPropertyValue(source)?.trim?.() ?? "";
      if (candidate) {
        value = candidate;
        break;
      }
    }
    if (value) {
      vars[name] = value;
      count += 1;
    }
  }
  return count > 0 ? vars : null;
}

const SAFE_EMBED_ICON_URL_PATTERN =
  /^(?:https?:\/\/|\/(?![\/\\])|data:image\/(?:png|jpeg|jpg|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,)/i;
const ICON_CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const RAW_THREAD_ID_PREFIX_PATTERN = /^(?:mcp:launch:|thread:delegated-task:|node:delegated-task:|t3-thread:\/\/)/i;
const RAW_OPAQUE_THREAD_ID_PATTERN = /^(?:mcp|thread|node):[^\s]{6,}$/i;
const FORBIDDEN_MAP_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isSafeMapKey(key) {
  return typeof key === "string" && key.length > 0 && !FORBIDDEN_MAP_KEYS.has(key);
}

export function isRawThreadIdentifier(value, { threadId = null, chatKey = null } = {}) {
  if (typeof value !== "string") return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (threadId && trimmed === String(threadId).trim()) return true;
  if (chatKey && trimmed === String(chatKey).trim()) return true;
  if (RAW_THREAD_ID_PREFIX_PATTERN.test(trimmed)) return true;
  if (RAW_OPAQUE_THREAD_ID_PATTERN.test(trimmed)) return true;
  return false;
}

export function cleanHumanThreadTitle(title, { threadId = null, chatKey = null } = {}) {
  if (typeof title !== "string") return null;
  const trimmed = title.trim();
  if (!trimmed || isRawThreadIdentifier(trimmed, { threadId, chatKey })) return null;
  return trimmed;
}

export function resolveEmbedSafeIconUrl(rawUrl, hostOrigin = null) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || ICON_CONTROL_CHAR_PATTERN.test(trimmed) || !SAFE_EMBED_ICON_URL_PATTERN.test(trimmed)) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith("data:")) {
    const pathEnd = trimmed.search(/[?#]/);
    const pathOnly = pathEnd === -1 ? trimmed : trimmed.slice(0, pathEnd);
    const basename = pathOnly.slice(pathOnly.lastIndexOf("/") + 1).toLowerCase();
    if (basename === "project-favicon-missing") {
      return null;
    }
  }
  if (trimmed.startsWith("/")) {
    const origin = typeof hostOrigin === "string" && /^https?:\/\/[^/\s]+$/i.test(hostOrigin.trim())
      ? hostOrigin.trim().replace(/\/+$/, "")
      : null;
    return origin ? `${origin}${trimmed}` : null;
  }
  return trimmed;
}

function projectFaviconCacheKey(project) {
  if (!project || typeof project !== "object") return "";
  return `${project.environmentId ?? ""}\0${project.workspaceRoot ?? ""}\0${project.faviconPath ?? ""}`;
}

function repoSlugsForProjectEntry(project) {
  if (!project || typeof project !== "object") return [];
  const repo = project.repositoryIdentity;
  const identityOwnerName =
    typeof repo?.owner === "string" && repo.owner.trim() && typeof repo?.name === "string" && repo.name.trim()
      ? `${repo.owner.trim()}/${repo.name.trim()}`
      : null;
  const topLevelOwnerName =
    typeof project.owner === "string" && project.owner.trim() && typeof project.name === "string" && project.name.trim()
      ? `${project.owner.trim()}/${project.name.trim()}`
      : null;
  const candidates = [
    repo?.nameWithOwner,
    identityOwnerName,
    repo?.slug,
    topLevelOwnerName,
    deriveProjectKey(null, project.workspaceRoot),
  ];
  const out = [];
  const seen = new Set();
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim();
    if (!trimmed || !isSafeMapKey(trimmed)) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(trimmed);
  }
  return out;
}

function resolveProjectEntryIconUrl(project, { faviconCache = null, resolvedFavicons = null, hostOrigin = null } = {}) {
  if (!project || typeof project !== "object") return null;
  if (resolvedFavicons && typeof resolvedFavicons.get === "function") {
    const resolved = resolvedFavicons.get(projectFaviconCacheKey(project));
    const safe = resolveEmbedSafeIconUrl(resolved, hostOrigin);
    if (safe) return safe;
  }
  if (faviconCache && typeof faviconCache.peek === "function") {
    try {
      const cached = faviconCache.peek({
        environmentId: project.environmentId,
        cwd: project.workspaceRoot,
        faviconPath: project.faviconPath,
      });
      const safe = resolveEmbedSafeIconUrl(cached, hostOrigin);
      if (safe) return safe;
    } catch {
      // Ignore favicon cache errors.
    }
  }
  return resolveEmbedSafeIconUrl(project.iconUrl, hostOrigin);
}

export function buildThreadTitlesMap(threadShells) {
  if (!Array.isArray(threadShells) || threadShells.length === 0) return null;
  const titles = {};
  let count = 0;
  for (const thread of threadShells) {
    if (!thread || typeof thread !== "object") continue;
    const rawId = thread.id ?? thread.threadId;
    const threadId = typeof rawId === "string" ? rawId.trim() : "";
    if (!threadId || !isSafeMapKey(threadId)) continue;
    const envId = typeof thread.environmentId === "string" ? thread.environmentId.trim() : "";
    const chatKey = envId ? `${envId}:${threadId}` : null;
    const title = cleanHumanThreadTitle(thread.title, { threadId, chatKey });
    if (!title) continue;
    if (chatKey && isSafeMapKey(chatKey)) {
      titles[chatKey] = title;
      count += 1;
    }
    if (!Object.prototype.hasOwnProperty.call(titles, threadId)) {
      titles[threadId] = title;
      count += 1;
    }
  }
  return count > 0 ? titles : null;
}

export function buildProjectIconsMetadata(
  projects,
  {
    faviconCache = null,
    resolvedFavicons = null,
    hostOrigin = null,
    activeProject = null,
    activeProjectKey = null,
    activeProjectName = null,
  } = {},
) {
  const projectIcons = {};
  const projectIconsLower = new Map();
  const projectMetaById = new Map();
  let iconCount = 0;

  const list = Array.isArray(projects) ? projects : [];
  const resolvedEntries = [];

  for (const project of list) {
    if (!project || typeof project !== "object") continue;
    const slugs = repoSlugsForProjectEntry(project);
    const projectName = typeof project.title === "string" && project.title.trim() ? project.title.trim() : null;
    const projectKey = slugs[0] ?? projectName ?? null;
    const iconUrl = resolveProjectEntryIconUrl(project, { faviconCache, resolvedFavicons, hostOrigin });
    if (project.id) {
      projectMetaById.set(String(project.id), { projectKey, projectName, projectIconUrl: iconUrl });
    }
    if (iconUrl) {
      resolvedEntries.push({ slugs, projectName, iconUrl });
    }
  }

  // Pass 1: primary canonical owner/repo slug always wins (avoid duplicating
  // multi-KB icon URIs across secondary aliases).
  for (const entry of resolvedEntries) {
    const primarySlug = entry.slugs[0];
    if (primarySlug && !Object.prototype.hasOwnProperty.call(projectIcons, primarySlug)) {
      projectIcons[primarySlug] = entry.iconUrl;
      projectIconsLower.set(primarySlug.toLowerCase(), entry.iconUrl);
      iconCount += 1;
    }
  }

  // Pass 2: project display names fill any non-colliding key.
  for (const entry of resolvedEntries) {
    if (entry.projectName && isSafeMapKey(entry.projectName)) {
      if (!Object.prototype.hasOwnProperty.call(projectIcons, entry.projectName)) {
        projectIcons[entry.projectName] = entry.iconUrl;
        if (!projectIconsLower.has(entry.projectName.toLowerCase())) {
          projectIconsLower.set(entry.projectName.toLowerCase(), entry.iconUrl);
        }
        iconCount += 1;
      }
    }
  }

  let projectIconUrl = resolveProjectEntryIconUrl(activeProject, {
    faviconCache,
    resolvedFavicons,
    hostOrigin,
  });
  if (!projectIconUrl && typeof activeProjectKey === "string" && activeProjectKey.trim()) {
    const trimmedKey = activeProjectKey.trim();
    projectIconUrl = (Object.prototype.hasOwnProperty.call(projectIcons, trimmedKey) ? projectIcons[trimmedKey] : null)
      ?? projectIconsLower.get(trimmedKey.toLowerCase())
      ?? null;
  }
  if (!projectIconUrl && typeof activeProjectName === "string" && activeProjectName.trim()) {
    const trimmedName = activeProjectName.trim();
    projectIconUrl = (Object.prototype.hasOwnProperty.call(projectIcons, trimmedName) ? projectIcons[trimmedName] : null)
      ?? projectIconsLower.get(trimmedName.toLowerCase())
      ?? null;
  }

  return {
    projectIconUrl: projectIconUrl ?? null,
    projectIcons: iconCount > 0 ? projectIcons : null,
    projectMetaById,
  };
}

function serialiseStringRecordSignature(record) {
  if (!record || typeof record !== "object") return "";
  const keys = Object.keys(record).sort();
  if (keys.length === 0) return "";
  return JSON.stringify(keys.map((key) => [key, record[key]]));
}

function sanitiseStringRecord(record, valueTransform = (v) => (typeof v === "string" && v.trim() ? v.trim() : null)) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  const out = {};
  let count = 0;
  for (const [key, value] of Object.entries(record)) {
    if (!isSafeMapKey(key)) continue;
    const nextValue = valueTransform(value, key);
    if (!nextValue) continue;
    out[key] = nextValue;
    count += 1;
  }
  return count > 0 ? out : null;
}

export function buildWidgetContextMessage({
  chatKey = null,
  threadId = null,
  environmentId = null,
  workspacePath = null,
  projectKey = null,
  projectName = null,
  projectIconUrl = null,
  threadTitle = null,
  threadTitles = null,
  projectIcons = null,
  scope = null,
  theme = "dark",
  expanded = false,
  maxHeight = null,
  voiceSupported = true,
  rightPanelAvailable = false,
  voiceDockActive = false,
  voiceJoined = false,
  voiceJoinMode = null,
  voiceDockWidth = null,
  pinnedWidgetIds = null,
  pinned = null,
  cssVars = null,
} = {}) {
  const resolvedScope = deriveWidgetScope({ scope, threadTitle });
  const resolvedVoiceJoinMode = voiceJoinMode === "side" || voiceJoinMode === "inset" || voiceJoinMode === "none"
    ? voiceJoinMode
    : (voiceJoined ? "side" : "none");
  const resolvedVoiceJoined = resolvedVoiceJoinMode !== "none";
  const resolvedVoiceDockWidth = resolvedVoiceJoinMode === "inset"
    && typeof voiceDockWidth === "number"
    && Number.isFinite(voiceDockWidth)
    && voiceDockWidth > 0
    ? Math.min(240, Math.max(64, Math.round(voiceDockWidth)))
    : null;
  const hostOrigin = typeof globalThis.window?.location?.origin === "string"
    ? globalThis.window.location.origin
    : null;
  const safeProjectIconUrl = resolveEmbedSafeIconUrl(projectIconUrl, hostOrigin);
  const safeThreadTitles = sanitiseStringRecord(threadTitles, (value, key) =>
    cleanHumanThreadTitle(value, { chatKey: key, threadId: key }),
  );
  const safeProjectIcons = sanitiseStringRecord(projectIcons, (value) =>
    resolveEmbedSafeIconUrl(value, hostOrigin),
  );
  const payload = {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_context",
    chatKey: chatKey ?? null,
    threadId: threadId ?? null,
    environmentId: environmentId ?? null,
    workspacePath: workspacePath ?? null,
    projectKey: projectKey ?? null,
    projectName: projectName ?? null,
    threadTitle: threadTitle ?? null,
    scope: resolvedScope,
    theme: theme === "light" ? "light" : "dark",
    expanded: Boolean(expanded),
    voiceDockActive: Boolean(voiceDockActive),
    voiceJoined: resolvedVoiceJoined,
    voiceJoinMode: resolvedVoiceJoinMode,
    rightPanelAvailable: Boolean(rightPanelAvailable),
    capabilities: {
      voice: Boolean(voiceSupported),
      rightPanel: Boolean(rightPanelAvailable),
    },
  };
  if (resolvedVoiceDockWidth !== null) {
    payload.voiceDockWidth = resolvedVoiceDockWidth;
  }
  if (safeProjectIconUrl) {
    payload.projectIconUrl = safeProjectIconUrl;
  }
  if (safeThreadTitles) {
    payload.threadTitles = safeThreadTitles;
  }
  if (safeProjectIcons) {
    payload.projectIcons = safeProjectIcons;
  }
  if (Array.isArray(pinnedWidgetIds)) {
    payload.pinnedWidgetIds = pinnedWidgetIds.filter((id) => typeof id === "string" && id.trim().length > 0);
  }
  if (typeof pinned === "boolean") {
    payload.pinned = pinned;
  }
  if (typeof maxHeight === "number" && Number.isFinite(maxHeight) && maxHeight > 0) {
    payload.maxHeight = Math.round(maxHeight);
  }
  if (cssVars && typeof cssVars === "object" && !Array.isArray(cssVars) && Object.keys(cssVars).length > 0) {
    payload.cssVars = cssVars;
  }
  return payload;
}

export function enrichHostApprovalsWithContext(approvals, context = {}) {
  if (!Array.isArray(approvals) || approvals.length === 0) return EMPTY_LIST;
  const hostOrigin = typeof globalThis.window?.location?.origin === "string"
    ? globalThis.window.location.origin
    : null;
  const threadTitles = context?.threadTitles && typeof context.threadTitles === "object" ? context.threadTitles : null;
  const projectIcons = context?.projectIcons && typeof context.projectIcons === "object" ? context.projectIcons : null;
  const threadProjectMeta = context?.threadProjectMeta instanceof Map ? context.threadProjectMeta : null;
  const activeChatKey = typeof context?.chatKey === "string" ? context.chatKey : null;
  const activeThreadTitle = cleanHumanThreadTitle(context?.threadTitle, {
    chatKey: activeChatKey,
    threadId: context?.threadId ?? null,
  });
  const activeProjectKey = typeof context?.projectKey === "string" && context.projectKey.trim()
    ? context.projectKey.trim()
    : null;
  const activeProjectName = typeof context?.projectName === "string" && context.projectName.trim()
    ? context.projectName.trim()
    : null;
  const activeProjectIconUrl = resolveEmbedSafeIconUrl(context?.projectIconUrl, hostOrigin);

  return approvals.map((item) => {
    if (!item || typeof item !== "object") return item;
    const itemChatKey = typeof item.chatKey === "string" ? item.chatKey : null;
    const itemThreadId = typeof item.threadId === "string" ? item.threadId : null;
    const isSameChat = Boolean(activeChatKey && itemChatKey === activeChatKey);

    const resolvedTitle =
      cleanHumanThreadTitle(item.threadTitle, { threadId: itemThreadId, chatKey: itemChatKey })
      ?? (itemChatKey && threadTitles ? cleanHumanThreadTitle(threadTitles[itemChatKey], { threadId: itemThreadId, chatKey: itemChatKey }) : null)
      ?? (itemThreadId && threadTitles ? cleanHumanThreadTitle(threadTitles[itemThreadId], { threadId: itemThreadId, chatKey: itemChatKey }) : null)
      ?? (isSameChat ? activeThreadTitle : null);

    const threadProj =
      (itemChatKey ? threadProjectMeta?.get(itemChatKey) : null)
      ?? (itemThreadId ? threadProjectMeta?.get(itemThreadId) : null)
      ?? null;

    const resolvedProjectKey =
      (typeof item.projectKey === "string" && item.projectKey.trim() ? item.projectKey.trim() : null)
      ?? threadProj?.projectKey
      ?? (isSameChat ? activeProjectKey : null);
    const resolvedProjectName =
      (typeof item.projectName === "string" && item.projectName.trim() ? item.projectName.trim() : null)
      ?? threadProj?.projectName
      ?? (isSameChat ? activeProjectName : null);
    const resolvedProjectIconUrl =
      resolveEmbedSafeIconUrl(item.projectIconUrl, hostOrigin)
      ?? resolveEmbedSafeIconUrl(threadProj?.projectIconUrl, hostOrigin)
      ?? (resolvedProjectKey && projectIcons ? resolveEmbedSafeIconUrl(projectIcons[resolvedProjectKey], hostOrigin) : null)
      ?? (resolvedProjectName && projectIcons ? resolveEmbedSafeIconUrl(projectIcons[resolvedProjectName], hostOrigin) : null)
      ?? (isSameChat ? activeProjectIconUrl : null);

    if (
      resolvedTitle === (item.threadTitle ?? null)
      && (resolvedProjectKey ?? undefined) === item.projectKey
      && (resolvedProjectName ?? undefined) === item.projectName
      && (resolvedProjectIconUrl ?? undefined) === item.projectIconUrl
    ) {
      return item;
    }

    return Object.freeze({
      ...item,
      threadTitle: resolvedTitle,
      ...(resolvedProjectKey ? { projectKey: resolvedProjectKey } : {}),
      ...(resolvedProjectName ? { projectName: resolvedProjectName } : {}),
      ...(resolvedProjectIconUrl ? { projectIconUrl: resolvedProjectIconUrl } : {}),
    });
  });
}

export function normaliseVoiceSlotRect(raw) {
  if (!raw || typeof raw !== "object") return null;
  const { left, top, width, height } = raw;
  if (
    typeof left !== "number"
    || typeof top !== "number"
    || typeof width !== "number"
    || typeof height !== "number"
  ) {
    return null;
  }
  if (!Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null;
  }
  if (left < 0 || top < 0 || width <= 0 || width > 400 || height <= 0 || height > 120) return null;
  return Object.freeze({
    left: Math.round(left * 100) / 100,
    top: Math.round(top * 100) / 100,
    width: Math.round(width * 100) / 100,
    height: Math.round(height * 100) / 100,
  });
}

function voiceSlotRectEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

export function parseWidgetStateMessage(data, prev = null) {
  if (!data || typeof data !== "object") return null;
  if (data.protocol !== WIDGET_PROTOCOL || data.type !== "t3:widget_state") return null;

  const base = prev ?? {
    visible: true,
    height: DEFAULT_EMBED_HEIGHT,
    collapsedHeight: DEFAULT_EMBED_HEIGHT,
    pillWidth: null,
    voiceSlotRect: null,
    expanded: false,
    title: null,
    badge: null,
    iconUrl: null,
  };

  const visible = typeof data.visible === "boolean" ? data.visible : base.visible;
  let expanded = base.expanded;
  if (typeof data.expanded === "boolean") {
    expanded = data.expanded;
  } else if (typeof data.collapsed === "boolean") {
    expanded = !data.collapsed;
  }

  let height = base.height;
  if (data.height !== undefined && data.height !== null) {
    const numeric = Number(data.height);
    if (Number.isFinite(numeric) && numeric > 0) {
      height = Math.max(MIN_WIDGET_HEIGHT, Math.round(numeric));
    }
  }
  const MAX_COLLAPSED_HEIGHT = 360;
  const baseCollapsedHeight = Number.isFinite(base.collapsedHeight) && base.collapsedHeight > 0
    ? Math.min(MAX_COLLAPSED_HEIGHT, base.collapsedHeight)
    : DEFAULT_EMBED_HEIGHT;
  const collapsedHeight = !expanded && data.height !== undefined && data.height !== null && Number.isFinite(Number(data.height)) && Number(data.height) > 0
    ? Math.min(MAX_COLLAPSED_HEIGHT, height)
    : baseCollapsedHeight;

  let pillWidth = Number.isFinite(base.pillWidth) && base.pillWidth > 0 ? base.pillWidth : null;
  if (data.pillWidth === null || data.pillWidth === 0) {
    pillWidth = null;
  } else if (typeof data.pillWidth === "number" && Number.isFinite(data.pillWidth) && data.pillWidth > 0) {
    pillWidth = Math.min(960, Math.max(80, Math.round(data.pillWidth)));
  }

  const baseVoiceSlotRect = normaliseVoiceSlotRect(base.voiceSlotRect);
  let voiceSlotRect = expanded ? baseVoiceSlotRect : null;
  if (!expanded || data.voiceSlotRect === null) {
    voiceSlotRect = null;
  } else if (data.voiceSlotRect !== undefined) {
    voiceSlotRect = normaliseVoiceSlotRect(data.voiceSlotRect);
  }

  const title = typeof data.title === "string"
    ? (data.title.trim() || null)
    : data.title === null ? null : base.title;
  const badge = typeof data.badge === "string"
    ? (data.badge.trim() || null)
    : data.badge === null ? null : base.badge;
  let iconUrl = base.iconUrl;
  if (data.iconUrl === null) {
    iconUrl = null;
  } else if (typeof data.iconUrl === "string") {
    const trimmed = data.iconUrl.trim();
    iconUrl = trimmed && SAFE_ICON_URL_PATTERN.test(trimmed) ? trimmed : null;
  }

  if (
    visible === base.visible &&
    height === base.height &&
    collapsedHeight === baseCollapsedHeight &&
    pillWidth === (Number.isFinite(base.pillWidth) && base.pillWidth > 0 ? base.pillWidth : null) &&
    voiceSlotRectEqual(voiceSlotRect, baseVoiceSlotRect) &&
    expanded === base.expanded &&
    title === base.title &&
    badge === base.badge &&
    iconUrl === base.iconUrl
  ) {
    return base;
  }

  return { visible, height, collapsedHeight, pillWidth, voiceSlotRect, expanded, title, badge, iconUrl };
}

export function detectDocumentTheme(
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
) {
  const root = documentImpl?.documentElement ?? null;
  if (root) {
    const dataTheme = typeof root.getAttribute === "function" ? root.getAttribute("data-theme") : null;
    if (dataTheme === "light" || dataTheme === "dark") return dataTheme;
    if (root.classList?.contains?.("dark")) return "dark";
    if (root.classList?.contains?.("light")) return "light";
    if (typeof windowImpl?.getComputedStyle === "function") {
      try {
        const computed = windowImpl.getComputedStyle(root);
        const rawScheme = (
          typeof computed?.colorScheme === "string" && computed.colorScheme.trim()
            ? computed.colorScheme
            : computed?.getPropertyValue?.("color-scheme") ?? ""
        ).trim().toLowerCase();
        const tokens = rawScheme.split(/\s+/).filter(Boolean);
        const hasLight = tokens.includes("light");
        const hasDark = tokens.includes("dark");
        if (hasDark && !hasLight) return "dark";
        if (hasLight && !hasDark) return "light";
      } catch {
        // Ignore getComputedStyle errors in restricted runtimes.
      }
    }
  }
  if (typeof windowImpl?.matchMedia === "function") {
    try {
      return windowImpl.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    } catch {
      // Ignore matchMedia errors in restricted runtimes.
    }
  }
  return "dark";
}

function computeThemeSignature(theme, documentImpl, windowImpl) {
  const root = documentImpl?.documentElement ?? null;
  const themeId = root?.getAttribute?.("data-theme-id") ?? "";
  const dataTheme = root?.getAttribute?.("data-theme") ?? "";
  const className = typeof root?.className === "string" ? root.className : "";
  const cssVars = readHostThemeCssVars(documentImpl, windowImpl);
  return `${theme}\0${themeId}\0${dataTheme}\0${className}\0${JSON.stringify(cssVars)}`;
}

export function createThemeStore({
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
} = {}) {
  let theme = detectDocumentTheme(documentImpl, windowImpl);
  let signature = computeThemeSignature(theme, documentImpl, windowImpl);
  let revision = 0;
  const listeners = new Set();
  let observer = null;
  let mediaQuery = null;

  function sync() {
    const next = detectDocumentTheme(documentImpl, windowImpl);
    const nextSignature = computeThemeSignature(next, documentImpl, windowImpl);
    if (next === theme && nextSignature === signature) return;
    theme = next;
    signature = nextSignature;
    revision += 1;
    for (const listener of listeners) listener();
  }

  function attach() {
    if (observer || mediaQuery) return;
    const root = documentImpl?.documentElement ?? null;
    const ObserverCtor = windowImpl?.MutationObserver ?? globalThis.MutationObserver;
    if (root && typeof ObserverCtor === "function") {
      observer = new ObserverCtor(sync);
      observer.observe(root, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-theme-id"] });
    }
    if (typeof windowImpl?.matchMedia === "function") {
      try {
        mediaQuery = windowImpl.matchMedia("(prefers-color-scheme: dark)");
        mediaQuery.addEventListener?.("change", sync);
      } catch {
        mediaQuery = null;
      }
    }
    sync();
  }

  function detach() {
    observer?.disconnect?.();
    observer = null;
    mediaQuery?.removeEventListener?.("change", sync);
    mediaQuery = null;
  }

  function subscribe(listener) {
    if (listeners.size === 0) attach();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) detach();
    };
  }

  function getSnapshot() {
    return theme;
  }

  function getRevision() {
    return revision;
  }

  return { subscribe, getSnapshot, getRevision, sync };
}

export const VOICE_JOIN_MEDIA_QUERY = "(min-width: 481px)";

export function detectDesktopVoiceJoin(windowImpl = globalThis.window ?? null) {
  if (typeof windowImpl?.matchMedia === "function") {
    try {
      return Boolean(windowImpl.matchMedia(VOICE_JOIN_MEDIA_QUERY).matches);
    } catch {
      // Fall through to innerWidth check when matchMedia throws.
    }
  }
  if (typeof windowImpl?.innerWidth === "number" && Number.isFinite(windowImpl.innerWidth)) {
    return windowImpl.innerWidth >= 481;
  }
  return true;
}

export function createViewportJoinStore({
  windowImpl = globalThis.window ?? null,
} = {}) {
  let matches = detectDesktopVoiceJoin(windowImpl);
  const listeners = new Set();
  let mediaQuery = null;
  let resizeAttached = false;

  function sync() {
    const next = detectDesktopVoiceJoin(windowImpl);
    if (next === matches) return;
    matches = next;
    for (const listener of listeners) listener();
  }

  function attach() {
    if (mediaQuery || resizeAttached) return;
    if (typeof windowImpl?.matchMedia === "function") {
      try {
        mediaQuery = windowImpl.matchMedia(VOICE_JOIN_MEDIA_QUERY);
        if (typeof mediaQuery.addEventListener === "function") {
          mediaQuery.addEventListener("change", sync);
        } else if (typeof mediaQuery.addListener === "function") {
          mediaQuery.addListener(sync);
        }
      } catch {
        mediaQuery = null;
      }
    }
    if (!mediaQuery && typeof windowImpl?.addEventListener === "function") {
      windowImpl.addEventListener("resize", sync);
      resizeAttached = true;
    }
    sync();
  }

  function detach() {
    if (mediaQuery) {
      if (typeof mediaQuery.removeEventListener === "function") {
        mediaQuery.removeEventListener("change", sync);
      } else if (typeof mediaQuery.removeListener === "function") {
        mediaQuery.removeListener(sync);
      }
      mediaQuery = null;
    }
    if (resizeAttached) {
      windowImpl?.removeEventListener?.("resize", sync);
      resizeAttached = false;
    }
  }

  function subscribe(listener) {
    if (listeners.size === 0) attach();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) detach();
    };
  }

  function getSnapshot() {
    return matches;
  }

  return { subscribe, getSnapshot, sync };
}

function resolveOwningChatKey(source, documentImpl) {
  const frame = findIframeElement(source, documentImpl);
  const directPane = frame?.closest?.("[data-t3-split-chat]") ?? null;
  const directKey = directPane?.dataset?.t3SplitChat
    ?? (typeof directPane?.getAttribute === "function" ? directPane.getAttribute("data-t3-split-chat") : null);
  return typeof directKey === "string" && directKey.trim() ? directKey.trim() : null;
}

function getDefaultStorage(windowImpl) {
  try {
    const candidate = windowImpl?.localStorage ?? globalThis.localStorage ?? null;
    if (
      candidate &&
      typeof candidate.getItem === "function" &&
      typeof candidate.setItem === "function" &&
      typeof candidate.removeItem === "function"
    ) {
      return candidate;
    }
  } catch {
    // Storage unavailable in restricted runtimes.
  }
  return null;
}

function byteLength(text) {
  return utf8Encoder.encode(text).byteLength;
}

function serialiseWidgetForStorage(widget) {
  if (widget.kind === "url") {
    return {
      widgetId: widget.widgetId,
      kind: "url",
      title: widget.title,
      url: widget.url,
      height: widget.height,
      collapsed: widget.collapsed,
      updatedAt: widget.updatedAt,
    };
  }
  return {
    widgetId: widget.widgetId,
    kind: "html",
    title: widget.title,
    html: widget.html,
    height: widget.height,
    collapsed: widget.collapsed,
    updatedAt: widget.updatedAt,
  };
}

export function createPinnedWidgetStore({
  windowImpl = globalThis.window ?? null,
  documentImpl = globalThis.document ?? null,
  storage = getDefaultStorage(windowImpl),
  storagePrefix = PINNED_WIDGET_STORAGE_PREFIX,
  maxEntryBytes = MAX_PERSISTED_ENTRY_BYTES,
  maxProcessedDirectives = MAX_PROCESSED_DIRECTIVES,
  isTrustedFrame = (source, event) => isTrustedComposerFrame(source, documentImpl, event, windowImpl),
  attentionStore = null,
  attentionFeedRegistry = null,
  now = () => Date.now(),
} = {}) {
  const widgetsByChat = new Map();
  const processedDirectivesByChat = new Map();
  const hydratedChats = new Set();
  const listeners = new Set();
  let listening = false;

  function notify() {
    for (const listener of listeners) listener();
  }

  function storageKeyFor(chatKey) {
    return `${storagePrefix}${chatKey}`;
  }

  function hydrateChat(chatKey) {
    if (!chatKey || hydratedChats.has(chatKey)) return;
    hydratedChats.add(chatKey);
    if (!storage) return;

    let raw = null;
    try {
      raw = storage.getItem(storageKeyFor(chatKey));
    } catch {
      return;
    }
    if (typeof raw !== "string" || !raw.trim()) return;

    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object") return;

    const rawWidgets = Array.isArray(parsed.widgets) ? parsed.widgets : [];
    const seenIds = new Set();
    const restored = [];
    for (const entry of rawWidgets) {
      const normalised = normalisePinnedWidget(entry, { now });
      if (!normalised || seenIds.has(normalised.widgetId)) continue;
      seenIds.add(normalised.widgetId);
      restored.push(normalised);
    }
    if (restored.length > 0) {
      widgetsByChat.set(chatKey, Object.freeze(restored));
    }

    if (Array.isArray(parsed.processedDirectives)) {
      const ids = parsed.processedDirectives.filter((item) => typeof item === "string" && item.length > 0);
      if (ids.length > 0) {
        processedDirectivesByChat.set(chatKey, new Set(ids.slice(-maxProcessedDirectives)));
      }
    }
  }

  function persistChat(chatKey) {
    if (!chatKey || !storage) return;
    const widgets = widgetsByChat.get(chatKey) ?? EMPTY_LIST;
    const processedSet = processedDirectivesByChat.get(chatKey);
    const processed = processedSet ? [...processedSet].slice(-maxProcessedDirectives) : [];

    if (widgets.length === 0 && processed.length === 0) {
      try {
        storage.removeItem(storageKeyFor(chatKey));
      } catch {
        // Ignore storage removal errors.
      }
      return;
    }

    const fitWidgets = [];
    for (const widget of widgets) {
      const candidate = serialiseWidgetForStorage(widget);
      const nextPayload = JSON.stringify({
        v: 1,
        widgets: [...fitWidgets, candidate],
        processedDirectives: processed,
      });
      if (byteLength(nextPayload) <= maxEntryBytes) {
        fitWidgets.push(candidate);
      }
    }

    let payload = JSON.stringify({
      v: 1,
      widgets: fitWidgets,
      processedDirectives: processed,
    });
    if (byteLength(payload) > maxEntryBytes) {
      payload = JSON.stringify({
        v: 1,
        widgets: fitWidgets,
        processedDirectives: processed.slice(-50),
      });
    }
    if (byteLength(payload) > maxEntryBytes) return;

    try {
      storage.setItem(storageKeyFor(chatKey), payload);
    } catch {
      // Ignore quota or restricted storage errors.
    }
  }

  function getForChat(chatKey) {
    if (!chatKey) return EMPTY_LIST;
    hydrateChat(chatKey);
    return widgetsByChat.get(chatKey) ?? EMPTY_LIST;
  }

  function applyPinMutation(chatKey, rawWidget) {
    const nextItem = normalisePinnedWidget(rawWidget, { now });
    if (!nextItem) return false;

    const current = widgetsByChat.get(chatKey) ?? EMPTY_LIST;
    const existingIndex = current.findIndex((item) => item.widgetId === nextItem.widgetId);
    const nextList = existingIndex >= 0
      ? current.map((item, idx) => (idx === existingIndex ? nextItem : item))
      : [...current, nextItem];
    widgetsByChat.set(chatKey, Object.freeze(nextList));

    if (rawWidget.attentionFeed && typeof rawWidget.attentionFeed === "object") {
      attentionFeedRegistry?.register?.(rawWidget.attentionFeed);
    }
    return true;
  }

  function applyUnpinMutation(chatKey, targetId = null) {
    const current = widgetsByChat.get(chatKey);
    if (!current || current.length === 0) return false;

    if (!targetId) {
      widgetsByChat.delete(chatKey);
      for (const item of current) {
        attentionStore?.clearSourceForChat?.(item.widgetId, chatKey);
      }
      return true;
    }

    const nextList = current.filter((item) => item.widgetId !== targetId);
    if (nextList.length === current.length) return false;
    if (nextList.length === 0) {
      widgetsByChat.delete(chatKey);
    } else {
      widgetsByChat.set(chatKey, Object.freeze(nextList));
    }
    attentionStore?.clearSourceForChat?.(targetId, chatKey);
    return true;
  }

  function pin(chatKey, rawWidget) {
    if (!chatKey || !rawWidget || typeof rawWidget !== "object") return false;
    hydrateChat(chatKey);
    if (!applyPinMutation(chatKey, rawWidget)) return false;
    persistChat(chatKey);
    notify();
    return true;
  }

  function unpin(chatKey, id = null) {
    if (!chatKey) return false;
    hydrateChat(chatKey);
    const targetId = typeof id === "string" && id.trim() ? id.trim() : null;
    if (!applyUnpinMutation(chatKey, targetId)) return false;
    persistChat(chatKey);
    notify();
    return true;
  }

  function toggleCollapsed(chatKey, id) {
    if (!chatKey || !id) return false;
    hydrateChat(chatKey);
    const current = widgetsByChat.get(chatKey);
    if (!current || current.length === 0) return false;
    let changed = false;
    const nextList = current.map((item) => {
      if (item.widgetId !== id) return item;
      changed = true;
      return Object.freeze({ ...item, collapsed: !item.collapsed, updatedAt: now() });
    });
    if (!changed) return false;
    widgetsByChat.set(chatKey, Object.freeze(nextList));
    persistChat(chatKey);
    notify();
    return true;
  }

  function applyDirectives(chatKey, directives) {
    if (!chatKey || !Array.isArray(directives) || directives.length === 0) return false;
    hydrateChat(chatKey);

    let processedSet = processedDirectivesByChat.get(chatKey);
    if (!processedSet) {
      processedSet = new Set();
      processedDirectivesByChat.set(chatKey, processedSet);
    }

    let widgetsChanged = false;
    let processedChanged = false;

    for (const directive of directives) {
      if (!directive || typeof directive !== "object") continue;
      const key = typeof directive.key === "string" ? directive.key.trim() : "";
      if (!key || processedSet.has(key)) continue;

      processedSet.add(key);
      processedChanged = true;

      if (directive.action === "pin") {
        if (applyPinMutation(chatKey, directive.payload)) {
          widgetsChanged = true;
        }
      } else if (directive.action === "unpin") {
        const targetId = resolveWidgetId(directive.payload);
        if (applyUnpinMutation(chatKey, targetId)) {
          widgetsChanged = true;
        }
      }
    }

    if (processedSet.size > maxProcessedDirectives) {
      const trimmed = [...processedSet].slice(-maxProcessedDirectives);
      processedDirectivesByChat.set(chatKey, new Set(trimmed));
    }

    if (processedChanged || widgetsChanged) {
      persistChat(chatKey);
    }
    if (widgetsChanged) {
      notify();
    }
    return widgetsChanged;
  }

  function onMessage(event) {
    const data = event?.data;
    if (!data || typeof data !== "object") return;
    if (data.protocol !== WIDGET_PROTOCOL) return;
    if (data.type !== "t3:pin_widget" && data.type !== "t3:unpin_widget") return;

    const source = event.source;
    if (!source || source === windowImpl) return;
    if (!isTrustedFrame(source, event)) return;
    // Mounted t3.widget.v1 embed/right-panel iframes handle pin/unpin inside
    // their own origin- and widget-scoped handlers rather than this store listener.
    if (isEmbedWidgetFrame(source, documentImpl)) return;

    const chatKey = resolveOwningChatKey(source, documentImpl);
    if (!chatKey) return;

    if (data.type === "t3:pin_widget") {
      pin(chatKey, data);
      return;
    }

    const targetId = resolveWidgetId(data);
    unpin(chatKey, targetId);
  }

  function start() {
    if (listening) return;
    listening = true;
    windowImpl?.addEventListener?.("message", onMessage);
  }

  function stop() {
    if (!listening) return;
    listening = false;
    windowImpl?.removeEventListener?.("message", onMessage);
  }

  function subscribe(listener) {
    if (listeners.size === 0) start();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) stop();
    };
  }

  return {
    subscribe,
    getForChat,
    pin,
    unpin,
    toggleCollapsed,
    applyDirectives,
    onMessage,
    start,
    stop,
  };
}

let sharedThemeStore = null;
export function getThemeStore() {
  if (!sharedThemeStore) sharedThemeStore = createThemeStore();
  return sharedThemeStore;
}

let sharedViewportJoinStore = null;
export function getViewportJoinStore() {
  if (!sharedViewportJoinStore) sharedViewportJoinStore = createViewportJoinStore();
  return sharedViewportJoinStore;
}

let sharedPinnedStore = null;
export function getPinnedWidgetStore() {
  if (!sharedPinnedStore) {
    sharedPinnedStore = createPinnedWidgetStore({
      attentionStore: getWidgetAttentionStore(),
      attentionFeedRegistry: getAttentionFeedRegistry(),
    });
  }
  return sharedPinnedStore;
}

function readWindowRuntimeConfig(windowImpl) {
  try {
    const raw = windowImpl?.__T3_INFINITY_CONFIG__;
    if (raw === undefined || raw === null) return EMPTY_LIST;
    return extractDefaultWidgetsFromPayload(raw);
  } catch {
    return EMPTY_LIST;
  }
}

function readStorageRuntimeConfig(storage, storageKey) {
  if (!storage || !storageKey) return EMPTY_LIST;
  let raw = null;
  try {
    raw = storage.getItem(storageKey);
  } catch {
    return EMPTY_LIST;
  }
  if (typeof raw !== "string" || !raw.trim()) return EMPTY_LIST;
  try {
    return extractDefaultWidgetsFromPayload(JSON.parse(raw));
  } catch {
    return EMPTY_LIST;
  }
}

export function createRuntimeConfigStore({
  windowImpl = globalThis.window ?? null,
  storage = getDefaultStorage(windowImpl),
  fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
  configUrl = RUNTIME_CONFIG_PATH,
  storageKey = DEFAULT_WIDGETS_STORAGE_KEY,
  attentionFeedRegistry = null,
} = {}) {
  const listeners = new Set();
  let serverWidgets = EMPTY_LIST;
  let snapshot = EMPTY_LIST;
  let snapshotSignature = "[]";
  let loadPromise = null;

  function registerAttentionFeeds(widgets) {
    if (!attentionFeedRegistry?.register || !Array.isArray(widgets)) return;
    for (const widget of widgets) {
      if (typeof widget?.attentionFeed !== "string" || !widget.attentionFeed.trim()) continue;
      const expandedFeedUrl = expandWidgetUrlTemplate(widget.attentionFeed, {});
      if (!expandedFeedUrl) continue;
      attentionFeedRegistry.register({
        id: widget.widgetId,
        url: expandedFeedUrl,
      });
    }
  }

  function recompute(shouldNotify = false) {
    const windowWidgets = readWindowRuntimeConfig(windowImpl);
    const storageWidgets = readStorageRuntimeConfig(storage, storageKey);
    const merged = mergeDefaultWidgetLists(serverWidgets, windowWidgets, storageWidgets);
    const nextSignature = JSON.stringify(merged);
    if (nextSignature === snapshotSignature) {
      registerAttentionFeeds(snapshot);
      return false;
    }
    snapshot = merged.length > 0 ? merged : EMPTY_LIST;
    snapshotSignature = nextSignature;
    registerAttentionFeeds(snapshot);
    if (shouldNotify) {
      for (const listener of listeners) listener();
    }
    return true;
  }

  function load() {
    if (loadPromise) return loadPromise;
    if (typeof fetchImpl !== "function" || !configUrl) {
      loadPromise = Promise.resolve(snapshot);
      return loadPromise;
    }
    loadPromise = Promise.resolve()
      .then(() => fetchImpl(configUrl, { cache: "no-store" }))
      .then((response) => {
        if (!response || !response.ok) return null;
        return response.json();
      })
      .then((payload) => {
        if (payload !== null && payload !== undefined) {
          serverWidgets = extractDefaultWidgetsFromPayload(payload);
          recompute(true);
        }
        return snapshot;
      })
      .catch(() => snapshot);
    return loadPromise;
  }

  function refresh() {
    return recompute(true);
  }

  function subscribe(listener) {
    listeners.add(listener);
    void load();
    return () => {
      listeners.delete(listener);
    };
  }

  function getSnapshot() {
    return snapshot;
  }

  recompute(false);

  return {
    load,
    refresh,
    subscribe,
    getSnapshot,
  };
}

let sharedRuntimeConfigStore = null;
export function getRuntimeConfigStore() {
  if (!sharedRuntimeConfigStore) {
    sharedRuntimeConfigStore = createRuntimeConfigStore({
      attentionFeedRegistry: getAttentionFeedRegistry(),
    });
  }
  return sharedRuntimeConfigStore;
}

export function createEmbedWidgetStateCache({ maxEntries = MAX_EMBED_STATE_CACHE_ENTRIES } = {}) {
  const limit = Number.isFinite(Number(maxEntries)) && Number(maxEntries) > 0
    ? Math.floor(Number(maxEntries))
    : MAX_EMBED_STATE_CACHE_ENTRIES;
  const entries = new Map();
  const listeners = new Set();
  let version = 0;

  function notify() {
    version += 1;
    for (const listener of listeners) listener();
  }

  function cacheKeyFor(chatKey, widgetId) {
    if (typeof chatKey !== "string" || !chatKey || typeof widgetId !== "string" || !widgetId) return null;
    return `${chatKey}\0${widgetId}`;
  }

  function get(chatKey, widgetId) {
    const key = cacheKeyFor(chatKey, widgetId);
    if (!key || !entries.has(key)) return null;
    const value = entries.get(key);
    entries.delete(key);
    entries.set(key, value);
    return value;
  }

  function set(chatKey, widgetId, state) {
    const key = cacheKeyFor(chatKey, widgetId);
    if (!key || !state || typeof state !== "object") return null;
    const numericHeight = Number(state.height);
    const height = Number.isFinite(numericHeight) && numericHeight > 0
      ? Math.max(MIN_WIDGET_HEIGHT, Math.round(numericHeight))
      : DEFAULT_EMBED_HEIGHT;
    const prev = entries.get(key) ?? null;
    const expanded = Boolean(state.expanded);
    const numericCollapsed = Number(state.collapsedHeight);
    const collapsedHeight = Number.isFinite(numericCollapsed) && numericCollapsed > 0
      ? Math.max(MIN_WIDGET_HEIGHT, Math.round(numericCollapsed))
      : (!expanded ? height : (prev?.collapsedHeight ?? DEFAULT_EMBED_HEIGHT));
    const pillWidth = typeof state.pillWidth === "number"
      && Number.isFinite(state.pillWidth)
      && state.pillWidth > 0
      ? Math.min(960, Math.max(80, Math.round(state.pillWidth)))
      : null;
    const voiceSlotRect = expanded ? normaliseVoiceSlotRect(state.voiceSlotRect) : null;
    const snapshot = Object.freeze({
      visible: Boolean(state.visible),
      height,
      collapsedHeight,
      pillWidth,
      voiceSlotRect,
      expanded,
      title: typeof state.title === "string" && state.title.trim() ? state.title.trim() : null,
      badge: typeof state.badge === "string" && state.badge.trim() ? state.badge.trim() : null,
      iconUrl: typeof state.iconUrl === "string" && state.iconUrl.trim() ? state.iconUrl.trim() : null,
    });
    const changed = !prev
      || prev.visible !== snapshot.visible
      || prev.height !== snapshot.height
      || prev.collapsedHeight !== snapshot.collapsedHeight
      || prev.pillWidth !== snapshot.pillWidth
      || !voiceSlotRectEqual(prev.voiceSlotRect ?? null, snapshot.voiceSlotRect)
      || prev.expanded !== snapshot.expanded
      || prev.title !== snapshot.title
      || prev.badge !== snapshot.badge
      || prev.iconUrl !== snapshot.iconUrl;
    if (entries.has(key)) entries.delete(key);
    entries.set(key, snapshot);
    while (entries.size > limit) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
    if (changed) notify();
    return snapshot;
  }

  function remove(chatKey, widgetId) {
    const key = cacheKeyFor(chatKey, widgetId);
    if (!key) return false;
    const removed = entries.delete(key);
    if (removed) notify();
    return removed;
  }

  function clear() {
    if (entries.size === 0) return;
    entries.clear();
    notify();
  }

  function size() {
    return entries.size;
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function getVersion() {
    return version;
  }

  return {
    get,
    set,
    delete: remove,
    clear,
    size,
    subscribe,
    getVersion,
  };
}

let sharedEmbedStateCache = null;
export function getEmbedWidgetStateCache() {
  if (!sharedEmbedStateCache) {
    sharedEmbedStateCache = createEmbedWidgetStateCache();
  }
  return sharedEmbedStateCache;
}

export function createWarmEmbedHostRegistry() {
  const chatToPane = new Map();
  const slotByPane = new Map();
  const listeners = new Set();
  const paneMappingListeners = new Set();
  let version = 0;
  let paneMappingDirty = false;
  let paneMappingMicrotaskScheduled = false;

  function notify() {
    version += 1;
    for (const listener of listeners) listener();
  }

  function flushPaneMapping() {
    if (!paneMappingDirty) return false;
    paneMappingDirty = false;
    for (const listener of [...paneMappingListeners]) listener();
    return true;
  }

  function schedulePaneMappingNotification() {
    paneMappingDirty = true;
    if (paneMappingMicrotaskScheduled) return;
    paneMappingMicrotaskScheduled = true;
    queueMicrotask(() => {
      paneMappingMicrotaskScheduled = false;
      flushPaneMapping();
    });
  }

  function syncPanes(paneEntries) {
    const nextChatToPane = new Map();
    const activePaneIds = new Set();
    if (Array.isArray(paneEntries)) {
      for (const entry of paneEntries) {
        if (!entry || typeof entry.paneId !== "string" || !entry.paneId) continue;
        activePaneIds.add(entry.paneId);
        if (Array.isArray(entry.chatKeys)) {
          for (const key of entry.chatKeys) {
            if (typeof key === "string" && key) {
              nextChatToPane.set(key, entry.paneId);
            }
          }
        }
      }
    }

    let mappingChanged = nextChatToPane.size !== chatToPane.size;
    if (!mappingChanged) {
      for (const [key, paneId] of nextChatToPane) {
        if (chatToPane.get(key) !== paneId) {
          mappingChanged = true;
          break;
        }
      }
    }

    chatToPane.clear();
    for (const [key, paneId] of nextChatToPane) {
      chatToPane.set(key, paneId);
    }

    let prunedSlot = false;
    for (const [paneId, slot] of [...slotByPane.entries()]) {
      if (!activePaneIds.has(paneId) || (slot?.chatKey && nextChatToPane.get(slot.chatKey) !== paneId)) {
        slotByPane.delete(paneId);
        prunedSlot = true;
      }
    }

    if (mappingChanged || prunedSlot) {
      schedulePaneMappingNotification();
    }
  }

  function getPaneIdForChat(chatKey) {
    if (typeof chatKey !== "string" || !chatKey) return null;
    return chatToPane.get(chatKey) ?? null;
  }

  function registerSlot(
    paneId,
    {
      chatKey,
      context,
      widgets,
      openThread,
      placeholders,
      transcriptOpen = false,
      onCloseTranscript = null,
      slotEl = null,
      voiceDockEl = null,
      insetVoiceDock = null,
    } = {},
  ) {
    if (!paneId) return;
    const prev = slotByPane.get(paneId);
    const nextPlaceholders = placeholders instanceof Map
      ? new Map(placeholders)
      : (prev?.chatKey === chatKey && prev?.placeholders ? prev.placeholders : new Map());
    slotByPane.set(paneId, {
      chatKey: chatKey ?? null,
      context: context ?? null,
      widgets: Array.isArray(widgets) ? widgets : EMPTY_LIST,
      openThread,
      placeholders: nextPlaceholders,
      transcriptOpen: Boolean(transcriptOpen),
      onCloseTranscript: typeof onCloseTranscript === "function" ? onCloseTranscript : null,
      slotEl: slotEl ?? null,
      voiceDockEl: voiceDockEl ?? null,
      insetVoiceDock: insetVoiceDock && typeof insetVoiceDock === "object" ? insetVoiceDock : null,
    });
    notify();
  }

  function unregisterSlot(paneId, chatKey) {
    if (!paneId) return;
    const current = slotByPane.get(paneId);
    if (!current || current.chatKey !== chatKey) return;
    slotByPane.delete(paneId);
    notify();
  }

  function setPlaceholder(paneId, chatKey, widgetId, element) {
    if (!paneId || !widgetId) return;
    const current = slotByPane.get(paneId);
    if (!current || current.chatKey !== chatKey) return;
    const prevEl = current.placeholders.get(widgetId) ?? null;
    if (element) {
      if (prevEl === element) return;
      current.placeholders.set(widgetId, element);
      notify();
    } else if (prevEl) {
      current.placeholders.delete(widgetId);
      notify();
    }
  }

  function getSlot(paneId) {
    return slotByPane.get(paneId) ?? null;
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function subscribePaneMapping(listener) {
    paneMappingListeners.add(listener);
    return () => {
      paneMappingListeners.delete(listener);
    };
  }

  function getVersion() {
    return version;
  }

  return {
    syncPanes,
    flushPaneMapping,
    getPaneIdForChat,
    registerSlot,
    unregisterSlot,
    setPlaceholder,
    getSlot,
    subscribe,
    subscribePaneMapping,
    getVersion,
  };
}

let sharedWarmEmbedHostRegistry = null;
export function getWarmEmbedHostRegistry() {
  if (!sharedWarmEmbedHostRegistry) {
    sharedWarmEmbedHostRegistry = createWarmEmbedHostRegistry();
  }
  return sharedWarmEmbedHostRegistry;
}

export function mergeDefaultAndPinnedWidgets(defaultWidgets, pinnedWidgets, context = {}) {
  const defaults = Array.isArray(defaultWidgets) ? defaultWidgets : EMPTY_LIST;
  const pinned = Array.isArray(pinnedWidgets) ? pinnedWidgets : EMPTY_LIST;
  if (defaults.length === 0) return pinned;

  const scope = deriveWidgetScope(context);
  const resolvedProjectKey = deriveProjectKey(context.projectKey, context.workspacePath);
  const expansionContext = {
    ...context,
    scope,
    projectKey: resolvedProjectKey,
    project: resolvedProjectKey || context.projectName || "",
  };

  const pinnedById = new Map();
  for (const widget of pinned) {
    if (widget?.widgetId) pinnedById.set(widget.widgetId, widget);
  }

  const merged = [];
  const usedIds = new Set();

  for (const def of defaults) {
    if (!def || typeof def !== "object" || !def.widgetId) continue;
    if (Array.isArray(def.scopes) && !def.scopes.includes(scope)) continue;

    const pinnedOverride = pinnedById.get(def.widgetId);
    if (pinnedOverride) {
      merged.push(pinnedOverride);
      usedIds.add(def.widgetId);
      continue;
    }

    const expandedUrl = expandWidgetUrlTemplate(def.url, expansionContext);
    const normalised = normalisePinnedWidget({
      widgetId: def.widgetId,
      kind: "url",
      title: def.title,
      url: expandedUrl,
      height: def.height,
      collapsed: Boolean(def.defaultCollapsed),
      updatedAt: 1,
    });
    if (!normalised) continue;

    merged.push(Object.freeze({
      ...normalised,
      isDefault: true,
      urlTemplate: def.url,
      defaultCollapsed: Boolean(def.defaultCollapsed),
      attentionFeed: def.attentionFeed ?? null,
      scopes: def.scopes ?? null,
    }));
    usedIds.add(def.widgetId);
  }

  for (const widget of pinned) {
    if (!widget?.widgetId || usedIds.has(widget.widgetId)) continue;
    merged.push(widget);
    usedIds.add(widget.widgetId);
  }

  return merged.length > 0 ? Object.freeze(merged) : EMPTY_LIST;
}

function safePostToEmbed(iframeWindow, widgetOrigin, message) {
  if (!iframeWindow || iframeWindow.closed || typeof iframeWindow.postMessage !== "function") return;
  try {
    iframeWindow.postMessage(message, widgetOrigin);
  } catch {
    // Ignore postMessage errors during iframe teardown.
  }
}

export function handleEmbedWidgetMessage(event, {
  iframeWindow,
  widgetOrigin,
  widgetId = null,
  chatKey = null,
  scope = "thread",
  onReady = null,
  onState = null,
  onUnpin = null,
  isDefault = false,
  attentionStore = null,
  attentionFeedRegistry = null,
  voiceDockStore = null,
  hostApprovalsStore = null,
  resolveThreadId = null,
  composerBridge = null,
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
  openThread = undefined,
  allowSilentCrossThread = false,
  allowVoice = false,
  allowVoiceAction = undefined,
  allowHostApprovals = false,
  allowRightPanel = false,
  openRightPanel = undefined,
  onUserInteract = null,
} = {}) {
  if (!iframeWindow || event?.source !== iframeWindow) return false;
  if (event.origin !== widgetOrigin) return false;
  const data = event.data;
  if (!data || typeof data !== "object" || data.protocol !== WIDGET_PROTOCOL) return false;

  if (data.type === "t3:widget_ready") {
    onReady?.(data);
    return true;
  }

  if (data.type === "t3:widget_state") {
    onState?.(data);
    return true;
  }

  if (data.type === "t3:unpin_widget") {
    if (!isDefault && typeof onUnpin === "function") {
      const targetId = resolveWidgetId(data);
      if (!targetId || targetId === widgetId) {
        onUserInteract?.("unpin_widget", data);
        onUnpin();
        return true;
      }
    }
    return false;
  }

  if (data.type === "t3:widget_attention") {
    const store = attentionStore ?? getWidgetAttentionStore();
    const sourceId = widgetId ?? "embed-widget";
    const registry = attentionFeedRegistry ?? getAttentionFeedRegistry();
    const activeResolve = resolveThreadId ?? getHostThreadIdResolver();
    const backedByGlobalFeed = Boolean(
      widgetId && registry?.getFeeds?.().some((feed) => feed?.id === widgetId),
    );
    if (backedByGlobalFeed) {
      // Global AttentionFeedFrame is the sole authoritative writer of
      // needs_input entries for this sourceId. Scoped EmbedWidgetFrames must
      // never wipe cross-project entries or re-inject stale needs_input items
      // from warm/Inbox panes; only explicit state:"none" clears are applied.
      if (Array.isArray(data.items)) {
        const mode = data.mode === undefined || data.mode === null ? "replace" : data.mode;
        if (!ALLOWED_ATTENTION_MODES.includes(mode)) return true;
        const clearItems = data.items.filter(
          (item) => item && typeof item === "object" && item.state === "none",
        );
        if (clearItems.length > 0) {
          store?.applyMessage?.(sourceId, { ...data, mode: "patch", items: clearItems }, {
            defaultChatKey: chatKey,
            resolveThreadId: activeResolve,
          });
        }
        return true;
      }
      if (data.state === "none") {
        store?.applyMessage?.(sourceId, data, {
          defaultChatKey: chatKey,
          resolveThreadId: activeResolve,
        });
      }
      return true;
    }
    store?.applyMessage?.(sourceId, data, {
      defaultChatKey: chatKey,
      resolveThreadId: activeResolve,
    });
    return true;
  }

  if (
    data.type === "t3:send_message" ||
    data.type === "t3:draft_message" ||
    data.type === "t3:composer_submit"
  ) {
    if (!claimComposerMessageEvent(event)) return true;
    onUserInteract?.(data.type, data);
    const requestId = normaliseRequestId(data.requestId);
    const outcome = deliverComposerMessage({
      action: data.type === "t3:draft_message" ? "draft" : "send",
      source: iframeWindow,
      data,
      owningChatKey: chatKey,
      composerBridge: composerBridge ?? getSharedComposerBridge(),
      documentImpl,
      windowImpl,
      openThread: openThread === undefined ? getHostOpenThreadHandler() : openThread,
      allowSilentCrossThread: Boolean(allowSilentCrossThread),
      resolveThreadId: resolveThreadId ?? getHostThreadIdResolver(),
    });

    const sendAck = (result) => {
      safePostToEmbed(
        iframeWindow,
        widgetOrigin,
        buildComposerResultMessage({
          protocol: WIDGET_PROTOCOL,
          requestId,
          result,
        }),
      );
    };

    if (outcome && typeof outcome.then === "function") {
      outcome.then(sendAck).catch((err) => {
        sendAck({ ok: false, error: err?.message || "Delivery failed" });
      });
    } else {
      sendAck(outcome);
    }
    return true;
  }

  if (data.type === "t3:open_thread") {
    const resolver = resolveThreadId ?? getHostThreadIdResolver();
    const response = openThread === undefined
      ? executeOpenThreadRequest(data, undefined, { resolveThreadId: resolver })
      : executeOpenThreadRequest(data, openThread, { resolveThreadId: resolver });
    safePostToEmbed(iframeWindow, widgetOrigin, response);
    return true;
  }

  if (data.type === "t3:voice_target") {
    if (!allowVoice) return false;
    if (data.active === true) {
      onUserInteract?.("voice_target", data);
    }
    const store = voiceDockStore ?? getVoiceDockStore();
    return Boolean(store?.handleVoiceTargetMessage?.(data, {
      iframeWindow,
      origin: widgetOrigin,
      chatKey,
      widgetId,
      surface: "composer-embed",
    }));
  }

  if (data.type === "t3:voice_request") {
    if (!allowVoice) return false;
    onUserInteract?.("voice_request", data);
    const store = voiceDockStore ?? getVoiceDockStore();
    const res = store?.handleVoiceRequestMessage?.(data, {
      iframeWindow,
      origin: widgetOrigin,
      chatKey,
      widgetId,
      surface: "composer-embed",
    });
    return Boolean(res?.handled);
  }

  if (data.type === "t3:voice_action") {
    if (!allowVoiceAction) return false;
    const store = voiceDockStore ?? getVoiceDockStore();
    const res = store?.handleVoiceActionMessage?.(data, {
      chatKey,
    });
    return Boolean(res?.handled);
  }

  if (data.type === "t3:approval_decision") {
    if (!allowHostApprovals) return false;
    onUserInteract?.("approval_decision", data);
    const store = hostApprovalsStore ?? getHostApprovalsStore();
    const sendResult = (result) => {
      safePostToEmbed(iframeWindow, widgetOrigin, result);
    };
    const outcome = store?.submitApprovalDecision?.({
      owningChatKey: chatKey,
      owningScope: scope,
      targetChatKey: data.chatKey,
      requestId: data.requestId,
      decision: data.decision,
      feedback: data.feedback,
    });
    if (outcome && typeof outcome.then === "function") {
      outcome.then(sendResult).catch((err) => {
        sendResult(buildApprovalResultMessage({
          requestId: data.requestId,
          ok: false,
          error: err?.message || "Failed to submit approval decision.",
        }));
      });
    } else if (outcome) {
      sendResult(outcome);
    }
    return true;
  }

  if (data.type === "t3:open_right_panel") {
    const requestId = normaliseRequestId(data.requestId);
    if (!allowRightPanel) {
      safePostToEmbed(
        iframeWindow,
        widgetOrigin,
        buildOpenRightPanelResultMessage({
          requestId,
          ok: false,
          error: "right panel opening is not allowed for this widget",
        }),
      );
      return true;
    }
    const rawUrl = typeof data.url === "string" && data.url.trim() ? data.url.trim() : null;
    const rawPath = typeof data.path === "string" && data.path.trim() ? data.path.trim() : null;
    let href = null;
    if (rawUrl) {
      const parsedUrl = parseAllowedWidgetUrl(rawUrl);
      if (!parsedUrl || parsedUrl.origin !== widgetOrigin) {
        safePostToEmbed(
          iframeWindow,
          widgetOrigin,
          buildOpenRightPanelResultMessage({
            requestId,
            ok: false,
            error: "open_right_panel url must match widget origin",
          }),
        );
        return true;
      }
      href = parsedUrl.url;
    } else if (rawPath) {
      if (!rawPath.startsWith("/") || rawPath.startsWith("//")) {
        safePostToEmbed(
          iframeWindow,
          widgetOrigin,
          buildOpenRightPanelResultMessage({
            requestId,
            ok: false,
            error: "open_right_panel path must start with a single '/'",
          }),
        );
        return true;
      }
      const candidateHref = `${widgetOrigin}${rawPath}`;
      const parsedCandidate = parseAllowedWidgetUrl(candidateHref);
      if (!parsedCandidate || parsedCandidate.origin !== widgetOrigin) {
        safePostToEmbed(
          iframeWindow,
          widgetOrigin,
          buildOpenRightPanelResultMessage({
            requestId,
            ok: false,
            error: "open_right_panel path must stay on widget origin",
          }),
        );
        return true;
      }
      href = parsedCandidate.url;
    } else {
      safePostToEmbed(
        iframeWindow,
        widgetOrigin,
        buildOpenRightPanelResultMessage({
          requestId,
          ok: false,
          error: "open_right_panel requires a path or same-origin url",
        }),
      );
      return true;
    }
    const openerFn = openRightPanel === undefined
      ? getHostRightPanelBridge()?.open
      : openRightPanel;
    let ok = false;
    let error = null;
    if (typeof openerFn !== "function") {
      error = "right panel bridge unavailable";
    } else {
      try {
        ok = Boolean(openerFn({ chatKey, href }));
        if (!ok) {
          error = "right panel could not open target route";
        }
      } catch (err) {
        ok = false;
        error = err?.message || "open_right_panel failed";
      }
    }
    onUserInteract?.("open_right_panel", data);
    safePostToEmbed(
      iframeWindow,
      widgetOrigin,
      buildOpenRightPanelResultMessage({ requestId, ok, error }),
    );
    return true;
  }

  return false;
}

function getStableEmbedBaseUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return "";
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return rawUrl;
  }
}

function resolveExplicitUrlScope(widget) {
  const candidateUrl = widget?.isDefault ? widget.urlTemplate : widget?.url;
  if (typeof candidateUrl !== "string" || !candidateUrl.trim()) return null;
  try {
    const parsed = new URL(candidateUrl);
    const rawScope = parsed.searchParams.get("scope");
    if (!rawScope) return null;
    const trimmed = rawScope.trim();
    if (!trimmed || trimmed.includes("{") || trimmed.includes("}")) return null;
    return trimmed;
  } catch {
    return null;
  }
}

function buildDefaultEmbedState(widget) {
  const defaultHeight = widget.height ?? DEFAULT_EMBED_HEIGHT;
  return {
    // Default/global dock widgets stay hidden until the embed reports visible: true via t3:widget_state.
    visible: !widget.isDefault,
    height: defaultHeight,
    collapsedHeight: defaultHeight,
    expanded: widget.isDefault ? false : !widget.collapsed,
    title: widget.title ?? null,
    badge: null,
    iconUrl: null,
  };
}

export function EmbedWidgetFrame({
  React,
  jsx,
  widget,
  context,
  onVisibilityChange,
  onUnpin,
  onToggle = null,
  openThread,
  onUserInteract = null,
  embedStateCache = getEmbedWidgetStateCache(),
  voiceDockStore = getVoiceDockStore(),
  hostApprovalsStore = getHostApprovalsStore(),
  rightPanelBridge = undefined,
  forceHidden = false,
  suspendContext = false,
  maxHeight = null,
  now = () => Date.now(),
  untaggedStateGraceMs = DEFAULT_UNTAGGED_STATE_GRACE_MS,
}) {
  const { useCallback, useEffect, useRef, useState } = React;
  const iframeRef = useRef(null);
  const iframeWindowRef = useRef(null);
  const setIframeEl = useCallback((el) => {
    iframeRef.current = el;
    if (el?.contentWindow) {
      iframeWindowRef.current = el.contentWindow;
    }
  }, []);
  const stateKey = `${context.chatKey ?? ""}\0${widget.widgetId}`;

  const resolveThreadState = (targetChatKey) => {
    if (widget.isDefault && targetChatKey) {
      const cached = embedStateCache?.get?.(targetChatKey, widget.widgetId);
      if (cached) return cached;
    }
    return buildDefaultEmbedState(widget);
  };

  const [stateRecord, setStateRecord] = useState(() => ({
    key: stateKey,
    state: resolveThreadState(context.chatKey),
  }));
  const state = stateRecord.key === stateKey
    ? stateRecord.state
    : resolveThreadState(context.chatKey);
  const stateRecordRef = useRef(null);
  stateRecordRef.current = { key: stateKey, state };

  useEffect(() => {
    setStateRecord((prev) => {
      if (prev.key === stateKey) return prev;
      return { key: stateKey, state: resolveThreadState(context.chatKey) };
    });
  }, [stateKey]);

  const frameBaseKey = widget.isDefault
    ? (typeof widget.urlTemplate === "string" && widget.urlTemplate.trim()
        ? widget.urlTemplate.trim()
        : getStableEmbedBaseUrl(widget.url))
    : widget.url;
  const frameIdentityKey = widget.isDefault
    ? "default"
    : `${context.chatKey ?? ""}|${context.threadId ?? ""}|${context.scope ?? ""}|${context.projectKey ?? ""}`;
  const [frameSrc, setFrameSrc] = useState(() => ({
    baseKey: frameBaseKey,
    identityKey: frameIdentityKey,
    src: buildEmbedUrl(widget.url, context),
  }));

  useEffect(() => {
    setFrameSrc((prev) => {
      if (prev.baseKey === frameBaseKey && prev.identityKey === frameIdentityKey) return prev;
      return { baseKey: frameBaseKey, identityKey: frameIdentityKey, src: buildEmbedUrl(widget.url, context) };
    });
  }, [
    frameBaseKey,
    frameIdentityKey,
    widget.url,
  ]);

  const nowRef = useRef(now);
  nowRef.current = now;
  const lastChatKeyRef = useRef(context.chatKey ?? null);
  const lastSwitchedAtRef = useRef(null);
  const hasSeenTaggedStateRef = useRef(false);
  const pendingUntaggedRef = useRef(null);

  const clearPendingUntagged = () => {
    const pending = pendingUntaggedRef.current;
    if (!pending) return;
    pendingUntaggedRef.current = null;
    if (pending.timerId !== null && pending.timerId !== undefined) {
      clearTimeout(pending.timerId);
    }
  };

  const isSwitchingDefaultChat = Boolean(
    widget.isDefault && context.chatKey && lastChatKeyRef.current && context.chatKey !== lastChatKeyRef.current,
  );
  if (isSwitchingDefaultChat) {
    lastSwitchedAtRef.current = nowRef.current();
    lastChatKeyRef.current = context.chatKey;
  } else if (context.chatKey && !lastChatKeyRef.current) {
    lastChatKeyRef.current = context.chatKey;
  }

  useEffect(() => () => {
    clearPendingUntagged();
  }, [context.chatKey]);

  const voiceTargetChatKeyRef = useRef(context.chatKey ?? null);
  useEffect(() => {
    const prevChatKey = voiceTargetChatKeyRef.current;
    voiceTargetChatKeyRef.current = context.chatKey ?? null;
    if (prevChatKey && context.chatKey && prevChatKey !== context.chatKey) {
      voiceDockStore?.clearBottomPillTargetForThreadSwitch?.(context.chatKey, iframeRef.current?.contentWindow ?? null);
      if (widget.isDefault && embedStateCache) {
        for (const targetKey of [prevChatKey, context.chatKey]) {
          const cached = embedStateCache.get?.(targetKey, widget.widgetId);
          if (cached?.expanded) {
            const collapsedH = Number.isFinite(cached.collapsedHeight) && cached.collapsedHeight > 0
              ? Math.min(360, cached.collapsedHeight)
              : DEFAULT_EMBED_HEIGHT;
            embedStateCache.set?.(targetKey, widget.widgetId, {
              ...cached,
              expanded: false,
              height: collapsedH,
              collapsedHeight: collapsedH,
            });
          }
        }
      }
      if (widget.isDefault) {
        setStateRecord((prev) => {
          if (prev.key !== stateKey || !prev.state?.expanded) return prev;
          const collapsedH = Number.isFinite(prev.state.collapsedHeight) && prev.state.collapsedHeight > 0
            ? Math.min(360, prev.state.collapsedHeight)
            : DEFAULT_EMBED_HEIGHT;
          return {
            key: stateKey,
            state: {
              ...prev.state,
              expanded: false,
              height: collapsedH,
              collapsedHeight: collapsedH,
            },
          };
        });
      }
    }
  }, [context.chatKey, voiceDockStore, widget.isDefault, widget.widgetId, embedStateCache, stateKey]);

  useEffect(() => () => {
    const win = iframeWindowRef.current ?? iframeRef.current?.contentWindow ?? null;
    iframeWindowRef.current = null;
    voiceDockStore?.clearTargetForIframe?.(win, { reason: "unmount" });
  }, [voiceDockStore]);

  const approvalFrameIdRef = useRef(null);
  if (!approvalFrameIdRef.current) {
    approvalFrameIdRef.current = Symbol(`embed-approval-frame:${widget.widgetId}`);
  }
  const [frameCapabilities, setFrameCapabilities] = useState(() => ({
    src: frameSrc.src,
    hostApprovals: false,
  }));
  const hostApprovalsSupported = Boolean(
    widget.isDefault && frameCapabilities.src === frameSrc.src && frameCapabilities.hostApprovals,
  );
  const frameSrcRef = useRef(frameSrc.src);
  frameSrcRef.current = frameSrc.src;
  const approvalLoadStateRef = useRef({
    src: frameSrc.src,
    hasLoadedOnce: false,
    readyForNextLoad: false,
    readyConsumedForCurrentLoad: false,
  });
  if (approvalLoadStateRef.current.src !== frameSrc.src) {
    approvalLoadStateRef.current = {
      src: frameSrc.src,
      hasLoadedOnce: false,
      readyForNextLoad: false,
      readyConsumedForCurrentLoad: false,
    };
  }

  useEffect(() => {
    if (!widget.isDefault) return;
    const isActiveFrame = !forceHidden && !suspendContext && Boolean(state.visible);
    hostApprovalsStore?.setFrameStatus?.(approvalFrameIdRef.current, {
      chatKey: context.chatKey,
      ready: hostApprovalsSupported,
      active: isActiveFrame,
    });
  }, [
    hostApprovalsStore,
    widget.isDefault,
    context.chatKey,
    hostApprovalsSupported,
    forceHidden,
    suspendContext,
    state.visible,
  ]);

  useEffect(() => {
    if (!widget.isDefault) return undefined;
    const frameId = approvalFrameIdRef.current;
    return () => {
      hostApprovalsStore?.removeFrame?.(frameId);
    };
  }, [hostApprovalsStore, widget.isDefault]);

  const [rightPanelAvailabilityRevision, setRightPanelAvailabilityRevision] = useState(0);
  const activeRightPanelBridge = rightPanelBridge === undefined
    ? getHostRightPanelBridge()
    : rightPanelBridge;

  useEffect(() => {
    if (!widget.isDefault || typeof activeRightPanelBridge?.subscribe !== "function") {
      return undefined;
    }
    return activeRightPanelBridge.subscribe(() => {
      setRightPanelAvailabilityRevision((n) => n + 1);
    });
  }, [widget.isDefault, activeRightPanelBridge]);

  const rightPanelAvailable = Boolean(
    widget.isDefault
    && activeRightPanelBridge?.isAvailable?.({
      chatKey: context.chatKey,
      origin: widget.origin,
    }),
  );
  void rightPanelAvailabilityRevision;

  const hostCssVars = readHostThemeCssVars();
  const hostCssVarsKey = JSON.stringify(hostCssVars);
  const explicitUrlScope = resolveExplicitUrlScope(widget);
  const effectiveExpanded = widget.isDefault
    ? (isSwitchingDefaultChat ? false : state.expanded)
    : !widget.collapsed;
  const effectiveVoiceJoinMode = !widget.isDefault
    ? "none"
    : effectiveExpanded
      ? (context.voiceJoinMode === "inset" ? "inset" : "none")
      : (context.voiceJoinMode === "side" || (context.voiceJoinMode == null && context.voiceJoined) ? "side" : "none");
  const effectiveVoiceJoined = effectiveVoiceJoinMode !== "none";
  const effectiveVoiceDockWidth = effectiveVoiceJoinMode === "inset"
    && typeof context.voiceDockWidth === "number"
    && Number.isFinite(context.voiceDockWidth)
    && context.voiceDockWidth > 0
    ? Math.min(240, Math.max(64, Math.round(context.voiceDockWidth)))
    : null;
  const pinnedWidgetIds = Array.isArray(context.pinnedWidgetIds) ? context.pinnedWidgetIds : null;
  const pinnedWidgetIdsKey = pinnedWidgetIds ? pinnedWidgetIds.join("\0") : "";
  const useMemoHook = typeof React?.useMemo === "function" ? React.useMemo : (fn) => fn();
  const scopedThreadTitles = widget.isDefault ? context.threadTitles : null;
  const scopedProjectIcons = widget.isDefault ? context.projectIcons : null;
  const threadTitlesSignature = widget.isDefault
    ? (typeof context.threadTitlesSignature === "string"
      ? context.threadTitlesSignature
      : serialiseStringRecordSignature(scopedThreadTitles))
    : "";
  const projectIconsSignature = widget.isDefault
    ? (typeof context.projectIconsSignature === "string"
      ? context.projectIconsSignature
      : serialiseStringRecordSignature(scopedProjectIcons))
    : "";
  const threadProjectMetaSignature = widget.isDefault && typeof context.threadProjectMetaSignature === "string"
    ? context.threadProjectMetaSignature
    : "";
  const isPinnedWidget = !widget.isDefault
    || Boolean(pinnedWidgetIds && pinnedWidgetIds.includes(widget.widgetId));
  const contextPayload = useMemoHook(() => ({
    ...buildWidgetContextMessage({
      ...context,
      threadTitles: scopedThreadTitles,
      projectIcons: scopedProjectIcons,
      expanded: effectiveExpanded,
      maxHeight,
      voiceSupported: Boolean(widget.isDefault),
      rightPanelAvailable,
      voiceDockActive: Boolean(context.voiceDockActive),
      voiceJoined: effectiveVoiceJoined,
      voiceJoinMode: effectiveVoiceJoinMode,
      voiceDockWidth: effectiveVoiceDockWidth,
      pinnedWidgetIds,
      pinned: isPinnedWidget,
      cssVars: hostCssVars,
    }),
    ...(explicitUrlScope ? { scope: explicitUrlScope } : {}),
  }), [
    widget.isDefault,
    context.chatKey,
    context.threadId,
    context.environmentId,
    context.workspacePath,
    context.projectKey,
    context.projectName,
    context.projectIconUrl,
    context.threadTitle,
    context.scope,
    context.theme,
    context.voiceDockActive,
    threadTitlesSignature,
    projectIconsSignature,
    effectiveExpanded,
    maxHeight,
    rightPanelAvailable,
    effectiveVoiceJoined,
    effectiveVoiceJoinMode,
    effectiveVoiceDockWidth,
    pinnedWidgetIdsKey,
    isPinnedWidget,
    hostCssVarsKey,
    explicitUrlScope,
  ]);
  const latestPayloadRef = useRef(contextPayload);
  latestPayloadRef.current = contextPayload;
  const latestApprovalContextRef = useRef(context);
  latestApprovalContextRef.current = context;
  const suspendContextRef = useRef(suspendContext);
  suspendContextRef.current = suspendContext;

  const postHostApprovals = useCallback((targetChatKey, approvalsList) => {
    if (suspendContextRef.current || !targetChatKey) return;
    const target = iframeRef.current?.contentWindow;
    if (target) iframeWindowRef.current = target;
    const enriched = enrichHostApprovalsWithContext(approvalsList, latestApprovalContextRef.current);
    safePostToEmbed(
      target,
      widget.origin,
      buildHostApprovalsMessage({ chatKey: targetChatKey, approvals: enriched }),
    );
  }, [widget.origin]);

  const postContext = useCallback(() => {
    if (suspendContextRef.current) return;
    const target = iframeRef.current?.contentWindow;
    if (target) iframeWindowRef.current = target;
    if (!target || target.closed || typeof target.postMessage !== "function") return;
    try {
      target.postMessage(latestPayloadRef.current, widget.origin);
    } catch {
      // Ignore postMessage errors during iframe teardown.
    }
  }, [widget.origin]);

  useEffect(() => {
    if (suspendContext) return;
    postContext();
  }, [
    postContext,
    suspendContext,
    context.chatKey,
    context.threadId,
    context.environmentId,
    context.workspacePath,
    context.projectKey,
    context.projectName,
    context.projectIconUrl,
    context.threadTitle,
    threadTitlesSignature,
    projectIconsSignature,
    context.scope,
    context.theme,
    context.voiceDockActive,
    effectiveVoiceJoinMode,
    effectiveVoiceDockWidth,
    effectiveExpanded,
    pinnedWidgetIdsKey,
    hostCssVarsKey,
    maxHeight,
    rightPanelAvailable,
  ]);

  useEffect(() => {
    if (!widget.isDefault || !hostApprovalsSupported || suspendContext || !context.chatKey) return undefined;
    const pushLatest = () => {
      const latest = hostApprovalsStore?.getApprovalsForScope
        ? hostApprovalsStore.getApprovalsForScope(context.chatKey, context.scope)
        : (hostApprovalsStore?.getApprovalsForChat?.(context.chatKey) ?? EMPTY_LIST);
      postHostApprovals(context.chatKey, latest);
    };
    pushLatest();
    return hostApprovalsStore?.subscribeApprovals?.(pushLatest);
  }, [
    widget.isDefault,
    hostApprovalsSupported,
    suspendContext,
    context.chatKey,
    context.scope,
    context.projectKey,
    context.projectName,
    context.projectIconUrl,
    context.threadTitle,
    threadTitlesSignature,
    projectIconsSignature,
    threadProjectMetaSignature,
    hostApprovalsStore,
    postHostApprovals,
  ]);

  useEffect(() => {
    onVisibilityChange?.(widget.widgetId, state.visible, context.chatKey);
    return () => {
      if (!widget.isDefault) {
        onVisibilityChange?.(widget.widgetId, false, context.chatKey);
      }
    };
  }, [widget.widgetId, widget.isDefault, state.visible, context.chatKey, onVisibilityChange]);

  const openThreadRef = useRef(openThread);
  openThreadRef.current = openThread;
  const onUnpinRef = useRef(onUnpin);
  onUnpinRef.current = onUnpin;
  const onUserInteractRef = useRef(onUserInteract);
  onUserInteractRef.current = onUserInteract;
  const forceHiddenRef = useRef(Boolean(forceHidden));
  forceHiddenRef.current = Boolean(forceHidden);
  const activeContextRef = useRef({
    chatKey: context.chatKey,
    scope: context.scope,
    stateKey,
    widget,
    embedStateCache,
    untaggedStateGraceMs,
  });
  activeContextRef.current = {
    chatKey: context.chatKey,
    scope: context.scope,
    stateKey,
    widget,
    embedStateCache,
    untaggedStateGraceMs,
  };

  useEffect(() => {
    const notifyUserInteract = (kind, data) => {
      if (forceHiddenRef.current || suspendContextRef.current) return;
      onUserInteractRef.current?.(kind, data);
    };

    const applyWidgetState = (data, { activeChatKey, activeStateKey, activeWidget, cache }) => {
      const prev = stateRecordRef.current;
      const hadLiveState = Boolean(prev && prev.key === activeStateKey);
      const base = hadLiveState
        ? prev.state
        : (activeWidget.isDefault && activeChatKey
          ? (cache?.get?.(activeChatKey, activeWidget.widgetId) ?? buildDefaultEmbedState(activeWidget))
          : buildDefaultEmbedState(activeWidget));
      const next = parseWidgetStateMessage(data, base);
      if (!next) return;
      const isUserExpandToggle = Boolean(
        hadLiveState
        && base.visible
        && next.visible
        && Boolean(base.expanded) !== Boolean(next.expanded),
      );
      const nextRecord = { key: activeStateKey, state: next };
      stateRecordRef.current = nextRecord;
      if (next !== base || !prev || prev.key !== activeStateKey) {
        setStateRecord(nextRecord);
      }
      if (activeWidget.isDefault && activeChatKey) {
        cache?.set?.(activeChatKey, activeWidget.widgetId, next);
      }
      if (isUserExpandToggle) {
        notifyUserInteract("widget_state_toggle", data);
      }
    };

    const onMessage = (event) => {
      const {
        chatKey: activeChatKey,
        scope: activeScope,
        stateKey: activeStateKey,
        widget: activeWidget,
        embedStateCache: cache,
        untaggedStateGraceMs: graceMs,
      } = activeContextRef.current;
      const currentIframeWindow = iframeRef.current?.contentWindow ?? null;
      if (currentIframeWindow) iframeWindowRef.current = currentIframeWindow;
      handleEmbedWidgetMessage(event, {
        iframeWindow: currentIframeWindow,
        widgetOrigin: activeWidget.origin,
        widgetId: activeWidget.widgetId,
        chatKey: activeChatKey,
        scope: activeScope,
        onReady: (readyData) => {
          postContext();
          if (activeWidget.isDefault) {
            const supportsApprovals = isHostApprovalsReadyMessage(readyData);
            const currentSrc = frameSrcRef.current;
            const loadState = approvalLoadStateRef.current;
            if (loadState.src === currentSrc) {
              if (!loadState.hasLoadedOnce || loadState.readyConsumedForCurrentLoad) {
                loadState.readyForNextLoad = true;
              } else {
                loadState.readyConsumedForCurrentLoad = true;
              }
            }
            setFrameCapabilities((prev) => (
              prev.src === currentSrc
              && prev.hostApprovals === supportsApprovals
                ? prev
                : { src: currentSrc, hostApprovals: supportsApprovals }
            ));
            if (supportsApprovals && !suspendContextRef.current && activeChatKey) {
              const latestApprovals = hostApprovalsStore?.getApprovalsForScope
                ? hostApprovalsStore.getApprovalsForScope(activeChatKey, activeScope)
                : (hostApprovalsStore?.getApprovalsForChat?.(activeChatKey) ?? EMPTY_LIST);
              postHostApprovals(activeChatKey, latestApprovals);
            }
          }
        },
        onState: (data) => {
          const messageChatKey = typeof data?.chatKey === "string" && data.chatKey.trim()
            ? data.chatKey.trim()
            : null;
          if (messageChatKey) {
            hasSeenTaggedStateRef.current = true;
            clearPendingUntagged();
            if (activeChatKey && messageChatKey !== activeChatKey) {
              if (activeWidget.isDefault) {
                const cachedPrev = cache?.get?.(messageChatKey, activeWidget.widgetId) ?? buildDefaultEmbedState(activeWidget);
                const nextOther = parseWidgetStateMessage(data, cachedPrev);
                if (nextOther) {
                  cache?.set?.(messageChatKey, activeWidget.widgetId, nextOther);
                }
              }
              return;
            }
          } else if (activeWidget.isDefault && lastSwitchedAtRef.current !== null) {
            if (hasSeenTaggedStateRef.current) {
              clearPendingUntagged();
              return;
            }
            const elapsed = nowRef.current() - lastSwitchedAtRef.current;
            if (elapsed < graceMs) {
              clearPendingUntagged();
              const remainingMs = Math.max(0, graceMs - elapsed);
              const expectedChatKey = activeChatKey;
              const expectedStateKey = activeStateKey;
              const timerId = setTimeout(() => {
                pendingUntaggedRef.current = null;
                if (hasSeenTaggedStateRef.current) return;
                const latest = activeContextRef.current;
                if (latest.chatKey !== expectedChatKey || latest.stateKey !== expectedStateKey) {
                  return;
                }
                applyWidgetState(data, {
                  activeChatKey: latest.chatKey,
                  activeStateKey: latest.stateKey,
                  activeWidget: latest.widget,
                  cache: latest.embedStateCache,
                });
              }, remainingMs);
              pendingUntaggedRef.current = {
                chatKey: expectedChatKey,
                stateKey: expectedStateKey,
                data,
                timerId,
              };
              return;
            }
            clearPendingUntagged();
          }
          applyWidgetState(data, { activeChatKey, activeStateKey, activeWidget, cache });
        },
        onUnpin: onUnpinRef.current,
        isDefault: Boolean(activeWidget.isDefault),
        openThread: openThreadRef.current,
        allowSilentCrossThread: Boolean(activeWidget.isDefault),
        allowVoice: Boolean(activeWidget.isDefault),
        allowVoiceAction: false,
        allowHostApprovals: Boolean(activeWidget.isDefault),
        allowRightPanel: Boolean(activeWidget.isDefault),
        openRightPanel: activeRightPanelBridge?.open,
        onUserInteract: notifyUserInteract,
        voiceDockStore,
        hostApprovalsStore,
      });
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
    };
  }, [widget.origin, widget.widgetId, postContext, postHostApprovals, voiceDockStore, hostApprovalsStore, activeRightPanelBridge]);

  const handleIframeLoad = useCallback(() => {
    if (widget.isDefault) {
      const currentSrc = frameSrcRef.current;
      const loadState = approvalLoadStateRef.current;
      if (loadState.src !== currentSrc) {
        approvalLoadStateRef.current = {
          src: currentSrc,
          hasLoadedOnce: true,
          readyForNextLoad: false,
          readyConsumedForCurrentLoad: false,
        };
        setFrameCapabilities((prev) => (
          prev.src === currentSrc && !prev.hostApprovals
            ? prev
            : { src: currentSrc, hostApprovals: false }
        ));
      } else if (loadState.readyForNextLoad) {
        loadState.hasLoadedOnce = true;
        loadState.readyForNextLoad = false;
        loadState.readyConsumedForCurrentLoad = true;
      } else {
        loadState.hasLoadedOnce = true;
        loadState.readyConsumedForCurrentLoad = false;
        setFrameCapabilities((prev) => (
          prev.src === currentSrc && !prev.hostApprovals
            ? prev
            : { src: currentSrc, hostApprovals: false }
        ));
      }
    }
    postContext();
  }, [widget.isDefault, postContext]);

  const effectiveVisible = !forceHidden && state.visible;
  const accessibleTitle = state.title ?? widget.title ?? widget.widgetId;
  const canUnpin = !widget.isDefault && typeof onUnpin === "function";
  const canToggle = !widget.isDefault && typeof onToggle === "function";
  const colorScheme = context.theme === "light" ? "light" : "dark";

  if (!widget.isDefault && widget.collapsed && canToggle) {
    return jsx("div", {
      className: "t3-composer-pinned-card",
      "data-t3-composer-embed-id": widget.widgetId,
      "data-collapsed": "true",
      "data-pinned": "true",
      children: jsx("div", {
        className: "t3-composer-pinned-header",
        children: [
          jsx("button", {
            type: "button",
            className: "t3-composer-pinned-toggle",
            "aria-expanded": false,
            onClick: onToggle,
            children: [
              jsx("span", {
                className: "t3-composer-pinned-chevron",
                "aria-hidden": true,
                children: "▸",
              }, "chevron"),
              jsx("span", {
                className: "t3-composer-pinned-title",
                children: accessibleTitle,
              }, "title"),
            ],
          }, "toggle"),
          canUnpin && jsx("button", {
            type: "button",
            className: "t3-composer-pinned-unpin",
            title: "Unpin widget",
            "aria-label": `Unpin ${accessibleTitle}`,
            onClick: onUnpin,
            children: "×",
          }, "unpin"),
        ],
      }, "header"),
    });
  }

  const isLegacyMomentoPill = isMomentoBottomPillWidget(widget);

  return jsx("div", {
    className: "t3-composer-embed-item",
    "data-t3-composer-embed-id": widget.widgetId,
    "data-pill-kind": isLegacyMomentoPill ? "legacy-iframe" : undefined,
    "data-t3-pill-container": isLegacyMomentoPill ? `legacy-iframe:${widget.widgetId}` : undefined,
    "data-pinned": !widget.isDefault ? "true" : undefined,
    "data-visible": effectiveVisible ? "true" : "false",
    "aria-hidden": !effectiveVisible || undefined,
    inert: !effectiveVisible || undefined,
    children: [
      jsx("iframe", {
        ref: setIframeEl,
        className: "t3-composer-embed-frame",
        src: frameSrc.src,
        title: accessibleTitle,
        referrerPolicy: "no-referrer",
        "data-t3-composer-embed": widget.widgetId,
        "data-t3-composer-embed-origin": widget.origin,
        onLoad: handleIframeLoad,
        style: {
          height: effectiveVisible ? `${Math.max(MIN_WIDGET_HEIGHT, state.height)}px` : "0px",
          colorScheme,
          backgroundColor: "transparent",
        },
      }, "frame"),
      canUnpin && jsx("button", {
        type: "button",
        className: "t3-composer-embed-unpin",
        title: "Unpin widget",
        "aria-label": `Unpin ${accessibleTitle}`,
        onClick: onUnpin,
        children: "×",
      }, "unpin"),
      canToggle && jsx("button", {
        type: "button",
        className: "t3-composer-embed-collapse",
        title: "Collapse widget",
        "aria-label": `Collapse ${accessibleTitle}`,
        onClick: onToggle,
        children: "▾",
      }, "collapse"),
    ],
  });
}

function buildFallbackDefaultWidget(def, context) {
  if (!def || typeof def !== "object" || !def.widgetId) return null;
  const expandedUrl = expandWidgetUrlTemplate(def.url, {
    ...context,
    scope: context?.scope ?? "thread",
    project: context?.projectKey || context?.projectName || "",
  });
  const normalised = normalisePinnedWidget({
    widgetId: def.widgetId,
    kind: "url",
    title: def.title,
    url: expandedUrl,
    height: def.height,
    collapsed: Boolean(def.defaultCollapsed),
    updatedAt: 1,
  });
  if (!normalised) return null;
  return Object.freeze({
    ...normalised,
    isDefault: true,
    urlTemplate: def.url,
    defaultCollapsed: Boolean(def.defaultCollapsed),
    attentionFeed: def.attentionFeed ?? null,
    scopes: def.scopes ?? null,
  });
}

export function computeWarmOverlayMaxHeight({
  paneHeight = 0,
  placeholderBottom = null,
  hostTop = null,
} = {}) {
  const ratioMax = Number.isFinite(paneHeight) && paneHeight > 0
    ? Math.max(MIN_WIDGET_HEIGHT, Math.floor(paneHeight * MAX_EXPANDED_PANE_HEIGHT_RATIO))
    : 560;
  if (
    Number.isFinite(placeholderBottom)
    && Number.isFinite(hostTop)
    && placeholderBottom > hostTop
  ) {
    const available = placeholderBottom - hostTop;
    const clearance = available > MIN_WIDGET_HEIGHT + OVERLAY_TOP_CLEARANCE_PX
      ? OVERLAY_TOP_CLEARANCE_PX
      : 0;
    const boundedAvailable = Math.max(MIN_WIDGET_HEIGHT, Math.floor(available - clearance));
    return Math.min(ratioMax, boundedAvailable);
  }
  return ratioMax;
}

function WarmEmbedOverlayItem({
  React,
  jsx,
  widget,
  context,
  layerRef,
  placeholderEl,
  forceHidden,
  suspendContext,
  openThread,
  onUserInteract = null,
  embedStateCache,
  voiceDockStore,
  now,
  untaggedStateGraceMs,
  box,
}) {
  const { useCallback, useEffect, useRef, useState } = React;
  const useLayoutEffectHook = React.useLayoutEffect ?? useEffect;
  const [rect, setRect] = useState(null);
  const [measuredMaxHeight, setMeasuredMaxHeight] = useState(null);
  const lastWidthRef = useRef(0);
  const [reportedVisible, setReportedVisible] = useState(() => {
    const cached = embedStateCache?.get?.(context.chatKey, widget.widgetId);
    return Boolean(cached?.visible);
  });

  useEffect(() => {
    const cached = embedStateCache?.get?.(context.chatKey, widget.widgetId);
    setReportedVisible(Boolean(cached?.visible));
  }, [context.chatKey, widget.widgetId, embedStateCache]);

  const handleVisibilityChange = useCallback((_widgetId, visible) => {
    setReportedVisible(Boolean(visible));
  }, []);

  const cachedState = embedStateCache?.get?.(context.chatKey, widget.widgetId) ?? null;
  const itemVisible = !forceHidden && (cachedState ? cachedState.visible : reportedVisible);

  useLayoutEffectHook(() => {
    const measureRect = () => {
      const layerEl = layerRef.current;
      if (
        !placeholderEl
        || !layerEl
        || placeholderEl.isConnected === false
        || typeof placeholderEl.getBoundingClientRect !== "function"
        || typeof layerEl.getBoundingClientRect !== "function"
      ) {
        setRect((prev) => (prev === null ? prev : null));
        return;
      }
      const containerEl = layerEl.closest?.(".t3-split-root") ?? layerEl;
      if (typeof containerEl.getBoundingClientRect !== "function") {
        setRect((prev) => (prev === null ? prev : null));
        return;
      }
      const pRect = placeholderEl.getBoundingClientRect();
      const lRect = containerEl.getBoundingClientRect();
      const rawWidth = Math.max(0, Math.round(pRect.width * 100) / 100);
      const rawHeight = Math.max(0, Math.round(pRect.height * 100) / 100);
      if (rawWidth > 0) {
        lastWidthRef.current = rawWidth;
      }

      const clipHost = placeholderEl.closest?.("[data-t3-split-chat]")
        ?? null;
      const hRect = clipHost && typeof clipHost.getBoundingClientRect === "function"
        ? clipHost.getBoundingClientRect()
        : null;
      const paneHeight = hRect && hRect.height > 0 ? hRect.height : lRect.height;
      const maxOverlayHeight = computeWarmOverlayMaxHeight({
        paneHeight,
        placeholderBottom: pRect.bottom,
        hostTop: hRect?.top,
      });
      setMeasuredMaxHeight((prev) => (prev === maxOverlayHeight ? prev : maxOverlayHeight));

      if (rawWidth <= 0 || rawHeight <= 0) {
        setRect((prev) => (prev === null ? prev : null));
        return;
      }

      const isExpanded = Boolean(cachedState?.expanded);
      const requestedHeight = isExpanded && Number.isFinite(cachedState?.height) && cachedState.height > 0
        ? cachedState.height
        : rawHeight;
      const clampedBaseHeight = Math.min(maxOverlayHeight, rawHeight);
      const overlayHeight = Math.round(Math.min(maxOverlayHeight, Math.max(clampedBaseHeight, requestedHeight)) * 100) / 100;

      const pLeft = Number.isFinite(pRect.left) ? pRect.left : 0;
      const pTop = Number.isFinite(pRect.top) ? pRect.top : 0;
      const pRight = Number.isFinite(pRect.right) ? pRect.right : (pLeft + rawWidth);
      const pBottom = Number.isFinite(pRect.bottom) ? pRect.bottom : (pTop + rawHeight);
      const lLeft = Number.isFinite(lRect.left) ? lRect.left : 0;
      const lTop = Number.isFinite(lRect.top) ? lRect.top : 0;
      const lHeight = Number.isFinite(lRect.height) ? lRect.height : 0;
      const lBottom = Number.isFinite(lRect.bottom) ? lRect.bottom : (lTop + lHeight);
      const overlayTop = pBottom - overlayHeight;

      let clipPath = null;
      if (hRect) {
        const hLeft = Number.isFinite(hRect.left) ? hRect.left : 0;
        const hTop = Number.isFinite(hRect.top) ? hRect.top : 0;
        const hRight = Number.isFinite(hRect.right) ? hRect.right : (hLeft + (Number.isFinite(hRect.width) ? hRect.width : 0));
        const hBottom = Number.isFinite(hRect.bottom) ? hRect.bottom : (hTop + (Number.isFinite(hRect.height) ? hRect.height : 0));
        const visLeft = Math.max(pLeft, hLeft);
        const visRight = Math.min(pRight, hRight);
        const visTop = Math.max(overlayTop, hTop);
        const visBottom = Math.min(pBottom, hBottom);
        if (visRight <= visLeft || visBottom <= visTop) {
          setRect((prev) => (prev === null ? prev : null));
          return;
        }
        const clipTop = Math.max(0, Math.round((visTop - overlayTop) * 100) / 100);
        const clipRight = Math.max(0, Math.round((pRight - visRight) * 100) / 100);
        const clipBottom = Math.max(0, Math.round((pBottom - visBottom) * 100) / 100);
        const clipLeft = Math.max(0, Math.round((visLeft - pLeft) * 100) / 100);
        if (clipTop > 0 || clipRight > 0 || clipBottom > 0 || clipLeft > 0) {
          clipPath = `inset(${clipTop}px ${clipRight}px ${clipBottom}px ${clipLeft}px)`;
        }
      }

      const next = {
        left: Math.round((pLeft - lLeft) * 100) / 100,
        bottom: Math.round((lBottom - pBottom) * 100) / 100,
        width: rawWidth,
        height: overlayHeight,
        maxOverlayHeight,
        clipPath,
      };
      setRect((prev) => (
        prev
        && prev.left === next.left
        && prev.bottom === next.bottom
        && prev.width === next.width
        && prev.height === next.height
        && prev.maxOverlayHeight === next.maxOverlayHeight
        && prev.clipPath === next.clipPath
          ? prev
          : next
      ));
    };

    measureRect();

    let rafId = null;
    const win = globalThis.window;
    const raf = win?.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    const caf = win?.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
    const scheduleMeasure = () => {
      if (typeof raf !== "function") {
        measureRect();
        return;
      }
      if (rafId !== null) return;
      rafId = raf(() => {
        rafId = null;
        measureRect();
      });
    };

    const paneHost = placeholderEl?.closest?.("[data-t3-split-chat]")
      ?? placeholderEl?.closest?.(".t3-split-root")
      ?? null;

    let resizeObserver = null;
    const ResizeObserverCtor = win?.ResizeObserver ?? globalThis.ResizeObserver;
    if (typeof ResizeObserverCtor === "function") {
      resizeObserver = new ResizeObserverCtor(scheduleMeasure);
      if (placeholderEl) {
        let cur = placeholderEl;
        let depth = 0;
        while (cur && depth < 32) {
          resizeObserver.observe(cur);
          if (paneHost && cur === paneHost) break;
          const parent = cur.parentElement ?? null;
          if (!parent || parent === globalThis.document?.documentElement) break;
          cur = parent;
          depth += 1;
        }
      }
      const splitRootEl = layerRef.current?.closest?.(".t3-split-root") ?? null;
      if (splitRootEl) resizeObserver.observe(splitRootEl);
    }

    const mutationTarget = paneHost ?? placeholderEl?.parentElement ?? null;
    let mutationObserver = null;
    const MutationObserverCtor = win?.MutationObserver ?? globalThis.MutationObserver;
    if (mutationTarget && typeof MutationObserverCtor === "function") {
      mutationObserver = new MutationObserverCtor((records) => {
        const layerEl = layerRef.current;
        if (layerEl && Array.isArray(records) && records.length > 0) {
          const hasExternalMutation = records.some((record) => !layerEl.contains?.(record?.target));
          if (!hasExternalMutation) return;
        }
        scheduleMeasure();
      });
      mutationObserver.observe(mutationTarget, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["style", "class", "hidden", "data-state", "data-voice-dock-active", "data-voice-joined", "data-voice-join-mode"],
      });
    }

    const eventTarget = mutationTarget;
    eventTarget?.addEventListener?.("scroll", scheduleMeasure, { capture: true, passive: true });
    eventTarget?.addEventListener?.("transitionend", scheduleMeasure, { capture: true, passive: true });
    win?.addEventListener?.("resize", scheduleMeasure);
    return () => {
      if (rafId !== null && typeof caf === "function") {
        caf(rafId);
        rafId = null;
      }
      resizeObserver?.disconnect?.();
      mutationObserver?.disconnect?.();
      eventTarget?.removeEventListener?.("scroll", scheduleMeasure, { capture: true });
      eventTarget?.removeEventListener?.("transitionend", scheduleMeasure, { capture: true });
      win?.removeEventListener?.("resize", scheduleMeasure);
    };
  }, [
    placeholderEl,
    layerRef,
    context.chatKey,
    context.voiceJoinMode,
    itemVisible,
    cachedState?.expanded,
    cachedState?.height,
    box?.x,
    box?.y,
    box?.width,
    box?.height,
  ]);

  const hasMeasuredRect = Boolean(
    placeholderEl
    && placeholderEl.isConnected !== false
    && rect
    && rect.width > 0
    && rect.height > 0,
  );
  const effectiveVisible = itemVisible && hasMeasuredRect;
  const hiddenWidth = lastWidthRef.current > 0 ? `${lastWidthRef.current}px` : "100%";
  const overlayStyle = effectiveVisible
    ? {
        left: `${rect.left}px`,
        bottom: `${rect.bottom}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        ...(rect.clipPath ? { clipPath: rect.clipPath } : {}),
        pointerEvents: "auto",
      }
    : {
        left: "0px",
        bottom: "0px",
        width: hiddenWidth,
        height: "0px",
        pointerEvents: "none",
      };

  const isLegacyMomentoPill = isMomentoBottomPillWidget(widget);

  return jsx("div", {
    className: "t3-warm-embed-item",
    "data-t3-warm-embed-widget": widget.widgetId,
    "data-pill-kind": isLegacyMomentoPill ? "legacy-iframe" : undefined,
    "data-t3-pill-container": isLegacyMomentoPill ? `legacy-iframe:${widget.widgetId}` : undefined,
    "data-visible": effectiveVisible ? "true" : "false",
    "data-expanded": effectiveVisible && cachedState?.expanded ? "true" : "false",
    "aria-hidden": !effectiveVisible || undefined,
    inert: !effectiveVisible || undefined,
    style: overlayStyle,
    children: jsx(EmbedWidgetFrame, {
      React,
      jsx,
      widget,
      context,
      onVisibilityChange: handleVisibilityChange,
      onUnpin: null,
      openThread,
      onUserInteract,
      embedStateCache,
      voiceDockStore,
      forceHidden,
      suspendContext,
      maxHeight: rect?.maxOverlayHeight ?? measuredMaxHeight ?? null,
      now,
      untaggedStateGraceMs,
    }, "frame"),
  });
}

export function isIframeFocusedInContainer(containerEl, doc = globalThis.document) {
  if (!containerEl || !doc) return false;
  const activeEl = doc.activeElement ?? null;
  if (!activeEl || typeof activeEl !== "object") return false;
  if (String(activeEl.tagName || "").toUpperCase() !== "IFRAME") return false;
  if (activeEl.isConnected === false) return false;
  return typeof containerEl.contains === "function" && containerEl.contains(activeEl);
}

export function WarmComposerEmbedLayer({
  React,
  jsx,
  paneId,
  chatKey = null,
  paneVisible = true,
  modalOpen = false,
  box = null,
  onActivate = null,
  warmEmbedRegistry = getWarmEmbedHostRegistry(),
  runtimeConfigStore = getRuntimeConfigStore(),
  themeStore = getThemeStore(),
  embedStateCache = getEmbedWidgetStateCache(),
  voiceDockStore = getVoiceDockStore(),
  now = () => Date.now(),
  untaggedStateGraceMs = DEFAULT_UNTAGGED_STATE_GRACE_MS,
}) {
  const { useCallback, useEffect, useRef, useSyncExternalStore } = React;
  const layerRef = useRef(null);
  const onActivateRef = useRef(onActivate);
  onActivateRef.current = onActivate;

  const subscribeConfig = useCallback((listener) => runtimeConfigStore.subscribe(listener), [runtimeConfigStore]);
  const getConfigSnapshot = useCallback(() => runtimeConfigStore.getSnapshot(), [runtimeConfigStore]);
  const defaultWidgets = useSyncExternalStore(subscribeConfig, getConfigSnapshot, getConfigSnapshot);

  const subscribeTheme = useCallback((listener) => themeStore.subscribe(listener), [themeStore]);
  const getThemeSnapshot = useCallback(
    () => `${themeStore.getSnapshot()}:${themeStore.getRevision?.() ?? 0}`,
    [themeStore],
  );
  const themeSnapshot = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeSnapshot);
  const theme = themeSnapshot.startsWith("light:") ? "light" : "dark";

  const subscribeRegistry = useCallback(
    (listener) => (warmEmbedRegistry?.subscribe ? warmEmbedRegistry.subscribe(listener) : () => {}),
    [warmEmbedRegistry],
  );
  const getRegistryVersion = useCallback(
    () => (warmEmbedRegistry?.getVersion ? warmEmbedRegistry.getVersion() : 0),
    [warmEmbedRegistry],
  );
  useSyncExternalStore(subscribeRegistry, getRegistryVersion, getRegistryVersion);

  const subscribeCache = useCallback(
    (listener) => (embedStateCache?.subscribe ? embedStateCache.subscribe(listener) : () => {}),
    [embedStateCache],
  );
  const getCacheVersion = useCallback(
    () => (embedStateCache?.getVersion ? embedStateCache.getVersion() : 0),
    [embedStateCache],
  );
  useSyncExternalStore(subscribeCache, getCacheVersion, getCacheVersion);

  const slot = warmEmbedRegistry?.getSlot?.(paneId) ?? null;
  const slotMatchesChat = Boolean(slot && slot.chatKey === chatKey);
  const isPaneActive = Boolean(paneVisible && !modalOpen);
  const hasActivate = typeof onActivate === "function";
  if (typeof useEffect === "function") {
    useEffect(() => {
      if (!isPaneActive || !hasActivate) return undefined;
      const win = globalThis.window;
      const doc = globalThis.document;
      if (!win || typeof win.addEventListener !== "function" || !doc) return undefined;
      let timerId = null;
      const clearTimer = () => {
        if (timerId !== null) {
          clearTimeout(timerId);
          timerId = null;
        }
      };
      const checkActiveIframe = () => {
        if (isIframeFocusedInContainer(layerRef.current, doc)) {
          onActivateRef.current?.();
          return true;
        }
        return false;
      };
      const onWindowBlur = () => {
        if (checkActiveIframe()) return;
        clearTimer();
        timerId = setTimeout(() => {
          timerId = null;
          checkActiveIframe();
        }, 0);
      };
      const onWindowFocus = () => {
        clearTimer();
        checkActiveIframe();
      };
      win.addEventListener("blur", onWindowBlur);
      win.addEventListener("focus", onWindowFocus);
      return () => {
        clearTimer();
        win.removeEventListener("blur", onWindowBlur);
        win.removeEventListener("focus", onWindowFocus);
      };
    }, [isPaneActive, hasActivate, paneId, chatKey]);
  }
  const handleEmbedUserInteract = useCallback(() => {
    if (!isPaneActive || !isIframeFocusedInContainer(layerRef.current)) return;
    onActivateRef.current?.();
  }, [isPaneActive]);
  const showHostedTranscript = Boolean(isPaneActive && slotMatchesChat && slot.transcriptOpen);
  const showHostedInsetVoice = Boolean(isPaneActive && slotMatchesChat && slot.insetVoiceDock?.active);
  const widgetsList = Array.isArray(defaultWidgets) ? defaultWidgets : EMPTY_LIST;
  if (widgetsList.length === 0 && !showHostedTranscript && !showHostedInsetVoice) {
    return null;
  }

  const separator = typeof chatKey === "string" ? chatKey.indexOf(":") : -1;
  const fallbackEnvironmentId = separator > 0 ? chatKey.slice(0, separator) : null;
  const fallbackThreadId = separator > 0 && separator < chatKey.length - 1 ? chatKey.slice(separator + 1) : null;
  const fallbackContext = {
    chatKey,
    threadId: fallbackThreadId,
    environmentId: fallbackEnvironmentId,
    workspacePath: null,
    projectKey: null,
    projectName: null,
    projectIconUrl: null,
    threadTitle: null,
    threadTitles: null,
    projectIcons: null,
    scope: "thread",
    theme,
    voiceDockActive: false,
    voiceJoined: false,
    voiceJoinMode: "none",
  };

  const layerStyle = {
    pointerEvents: "none",
  };

  return jsx("div", {
    ref: layerRef,
    className: "t3-warm-embed-pane",
    "data-t3-warm-embed-pane": paneId,
    "data-t3-warm-embed-chat": chatKey ?? undefined,
    "data-pane-visible": isPaneActive ? "true" : "false",
    "aria-hidden": !isPaneActive || undefined,
    inert: !isPaneActive || undefined,
    onPointerDownCapture: typeof onActivate === "function" ? onActivate : undefined,
    onFocusCapture: typeof onActivate === "function" ? onActivate : undefined,
    style: layerStyle,
    children: [
      ...widgetsList.map((def) => {
        const activeWidget = slotMatchesChat
          ? (slot.widgets.find((item) => item?.widgetId === def.widgetId && item?.isDefault) ?? null)
          : null;
        const effectiveContext = slotMatchesChat && slot.context ? slot.context : fallbackContext;
        const widget = activeWidget ?? buildFallbackDefaultWidget(def, effectiveContext);
        if (!widget) return null;
        const placeholderEl = slotMatchesChat ? (slot.placeholders?.get?.(def.widgetId) ?? null) : null;
        const forceHidden = !isPaneActive || !activeWidget;
        const suspendContext = !slotMatchesChat || !activeWidget;
        return jsx(WarmEmbedOverlayItem, {
          React,
          jsx,
          widget,
          context: effectiveContext,
          layerRef,
          placeholderEl,
          forceHidden,
          suspendContext,
          openThread: slot?.openThread,
          onUserInteract: hasActivate ? handleEmbedUserInteract : null,
          embedStateCache,
          voiceDockStore,
          now,
          untaggedStateGraceMs,
          box,
        }, `embed:default:${def.widgetId}`);
      }),
      showHostedInsetVoice
        ? jsx(HostedInsetVoiceDock, {
          React,
          jsx,
          chatKey,
          voiceDockStore,
          layerRef,
          voiceSlotRect: slot.insetVoiceDock.voiceSlotRect ?? null,
          dockWidth: slot.insetVoiceDock.dockWidth ?? 136,
          transcriptOpen: Boolean(slot.insetVoiceDock.transcriptOpen),
          onToggleTranscript: slot.insetVoiceDock.onToggleTranscript,
          onCloseTranscript: slot.insetVoiceDock.onCloseTranscript,
          onMeasureWidth: slot.insetVoiceDock.onMeasureWidth,
          overlayVersion: getCacheVersion(),
          box,
        }, "hosted-inset-voice-dock")
        : null,
      showHostedTranscript
        ? jsx(VoiceTranscriptPopover, {
          React,
          jsx,
          chatKey,
          voiceDockStore,
          onClose: slot.onCloseTranscript,
          layerRef,
          anchorEl: slot.slotEl ?? slot.voiceDockEl ?? null,
          overlayVersion: getCacheVersion(),
          box,
        }, "voice-transcript-popover")
        : null,
    ],
  });
}

const COLOR_SCHEME_META_TAG = '<meta name="color-scheme" content="light dark">';
const HAS_COLOR_SCHEME_META_PATTERN = /<meta\b[^>]*\bname\s*=\s*(?:"color-scheme"|'color-scheme'|color-scheme)(?=[\s/>])/i;
const HEAD_OPEN_TAG_PATTERN = /<head\b[^>]*>/i;
const DOCTYPE_TAG_PATTERN = /^\s*<!doctype\b[^>]*>/i;

export function injectDefaultColorSchemeMeta(html) {
  if (typeof html !== "string" || !html) return html;
  if (HAS_COLOR_SCHEME_META_PATTERN.test(html)) return html;
  const headMatch = HEAD_OPEN_TAG_PATTERN.exec(html);
  if (headMatch) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${html.slice(0, insertAt)}${COLOR_SCHEME_META_TAG}${html.slice(insertAt)}`;
  }
  const doctypeMatch = DOCTYPE_TAG_PATTERN.exec(html);
  if (doctypeMatch) {
    const insertAt = doctypeMatch.index + doctypeMatch[0].length;
    return `${html.slice(0, insertAt)}${COLOR_SCHEME_META_TAG}${html.slice(insertAt)}`;
  }
  return `${COLOR_SCHEME_META_TAG}${html}`;
}

function PinnedWidgetCard({ jsx, widget, theme = "dark", onToggle, onUnpin }) {
  const colorScheme = theme === "light" ? "light" : "dark";
  const srcDoc = injectHtmlRenderThreadLinkBridge(injectDefaultColorSchemeMeta(widget.html));
  return jsx("div", {
    className: "t3-composer-pinned-card",
    "data-t3-pinned-widget": widget.widgetId,
    "data-collapsed": widget.collapsed ? "true" : "false",
    children: [
      jsx("div", {
        className: "t3-composer-pinned-header",
        children: [
          jsx("button", {
            type: "button",
            className: "t3-composer-pinned-toggle",
            "aria-expanded": !widget.collapsed,
            title: widget.collapsed ? "Expand pinned widget" : "Collapse pinned widget",
            onClick: onToggle,
            children: [
              jsx("span", {
                className: "t3-composer-pinned-chevron",
                "aria-hidden": true,
                children: widget.collapsed ? "▸" : "▾",
              }, "chevron"),
              jsx("span", {
                className: "t3-composer-pinned-title",
                children: widget.title,
              }, "title"),
            ],
          }, "toggle"),
          jsx("button", {
            type: "button",
            className: "t3-composer-pinned-unpin",
            title: "Unpin widget",
            "aria-label": `Unpin ${widget.title}`,
            onClick: onUnpin,
            children: "×",
          }, "unpin"),
        ],
      }, "header"),
      !widget.collapsed && jsx("iframe", {
        className: "t3-composer-pinned-frame",
        sandbox: "allow-scripts",
        referrerPolicy: "no-referrer",
        title: widget.title,
        srcDoc,
        style: {
          height: `${Math.max(MIN_WIDGET_HEIGHT, widget.height)}px`,
          colorScheme,
          backgroundColor: "transparent",
        },
      }, "frame"),
    ],
  });
}

const INTERACTIVE_VOICE_TAGS = new Set(["BUTTON", "A", "INPUT", "TEXTAREA", "SELECT"]);

// Module-level capture-phase Escape interceptor for open voice transcript popovers.
// Installed eagerly on module load (before React mounts the upstream composer's own
// window capture keydown handler) so pressing Escape closes the popover and prevents
// upstream's handler from cancelling active dictation.
const activeVoiceTranscriptCloseHandlers = new Set();
let installedVoiceEscapeWin = null;

function handleGlobalVoiceTranscriptEscape(event) {
  if (event?.key !== "Escape" || activeVoiceTranscriptCloseHandlers.size === 0) return;
  event.preventDefault?.();
  event.stopImmediatePropagation?.();
  event.stopPropagation?.();
  for (const close of [...activeVoiceTranscriptCloseHandlers]) {
    try {
      close();
    } catch {
      // Ignore individual handler failures.
    }
  }
}

export function ensureVoiceTranscriptEscapeListener(win = globalThis.window) {
  if (!win || typeof win.addEventListener !== "function") return false;
  if (installedVoiceEscapeWin === win) return true;
  if (installedVoiceEscapeWin && typeof installedVoiceEscapeWin.removeEventListener === "function") {
    installedVoiceEscapeWin.removeEventListener("keydown", handleGlobalVoiceTranscriptEscape, true);
  }
  win.addEventListener("keydown", handleGlobalVoiceTranscriptEscape, true);
  installedVoiceEscapeWin = win;
  return true;
}

ensureVoiceTranscriptEscapeListener();

export function registerVoiceTranscriptEscapeHandler(closeFn, win = globalThis.window) {
  if (typeof closeFn !== "function") return () => {};
  ensureVoiceTranscriptEscapeListener(win);
  activeVoiceTranscriptCloseHandlers.add(closeFn);
  return () => {
    activeVoiceTranscriptCloseHandlers.delete(closeFn);
  };
}

export function shouldToggleVoiceTranscriptClick(target, dockEl = null) {
  let node = target;
  while (node && node !== dockEl) {
    const tag = typeof node.tagName === "string" ? node.tagName.toUpperCase() : "";
    if (INTERACTIVE_VOICE_TAGS.has(tag)) return false;
    const role = typeof node.getAttribute === "function" ? node.getAttribute("role") : null;
    if (role === "button") return false;
    const ce = typeof node.getAttribute === "function" ? node.getAttribute("contenteditable") : null;
    if (ce === "" || ce === "true") return false;
    node = node.parentNode ?? node.parentElement ?? null;
  }
  return true;
}

export function formatVoiceTranscriptDisplay(status) {
  const transcript = typeof status?.transcript === "string" ? status.transcript.trim() : "";
  if (transcript) {
    return { text: transcript, isPlaceholder: false };
  }
  const phase = typeof status?.phase === "string" ? status.phase : "idle";
  if (phase === "transcribing") {
    return { text: "Transcribing…", isPlaceholder: true };
  }
  if (phase === "post-processing") {
    return { text: "Refining transcript…", isPlaceholder: true };
  }
  if (phase === "preparing") {
    return { text: "Starting microphone…", isPlaceholder: true };
  }
  if (phase === "error") {
    const err = typeof status?.error === "string" && status.error.trim()
      ? status.error.trim()
      : "Voice input error";
    return { text: err, isPlaceholder: true };
  }
  if (status?.download) {
    const label = typeof status.download.label === "string" && status.download.label.trim()
      ? status.download.label.trim()
      : "Downloading speech model…";
    return { text: label, isPlaceholder: true };
  }
  return { text: "Listening…", isPlaceholder: true };
}

export function VoiceTranscriptPopover({
  React,
  jsx,
  chatKey,
  voiceDockStore,
  onClose,
  layerRef = null,
  anchorEl = null,
  overlayVersion = 0,
  box = null,
}) {
  const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React;
  const useLayoutEffectHook = React.useLayoutEffect ?? useEffect;
  const subscribeStatus = useCallback(
    (listener) => (voiceDockStore?.subscribeVoiceStatus ? voiceDockStore.subscribeVoiceStatus(listener) : () => {}),
    [voiceDockStore],
  );
  const getStatusSnapshot = useCallback(
    () => (voiceDockStore?.getVoiceStatus ? voiceDockStore.getVoiceStatus(chatKey) : null),
    [voiceDockStore, chatKey],
  );
  const status = useSyncExternalStore(subscribeStatus, getStatusSnapshot, getStatusSnapshot);
  const display = formatVoiceTranscriptDisplay(status);
  const isRecording = status?.phase === "recording";

  const bodyRef = useRef(null);
  const stickToBottomRef = useRef(true);
  const [overlayStyle, setOverlayStyle] = useState(null);

  const handleBodyScroll = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom <= 12;
  }, []);

  useLayoutEffectHook(() => {
    const el = bodyRef.current;
    if (el && stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [display.text]);

  useLayoutEffectHook(() => {
    if (!layerRef) {
      setOverlayStyle(null);
      return undefined;
    }
    const measure = () => {
      const layerEl = layerRef.current;
      if (!layerEl || typeof layerEl.getBoundingClientRect !== "function") {
        setOverlayStyle(null);
        return;
      }
      const containerEl = layerEl.closest?.(".t3-split-root") ?? layerEl;
      if (typeof containerEl.getBoundingClientRect !== "function") {
        setOverlayStyle(null);
        return;
      }
      const lRect = containerEl.getBoundingClientRect();
      const paneHost = anchorEl?.closest?.("[data-t3-split-chat]") ?? containerEl;
      const hRect = typeof paneHost.getBoundingClientRect === "function"
        ? paneHost.getBoundingClientRect()
        : lRect;

      let anchorTop = Number.POSITIVE_INFINITY;
      let anchorRect = null;
      if (anchorEl && typeof anchorEl.getBoundingClientRect === "function") {
        const aRect = anchorEl.getBoundingClientRect();
        if (aRect.height > 0 && Number.isFinite(aRect.top)) {
          anchorTop = Math.min(anchorTop, aRect.top);
        }
        if (aRect.width > 0 && Number.isFinite(aRect.left)) {
          anchorRect = aRect;
        }
      }
      const visibleOverlays = typeof layerEl.querySelectorAll === "function"
        ? layerEl.querySelectorAll('.t3-warm-embed-item[data-visible="true"]')
        : [];
      for (const itemEl of visibleOverlays) {
        if (typeof itemEl.getBoundingClientRect !== "function") continue;
        const oRect = itemEl.getBoundingClientRect();
        if (oRect.height > 0 && Number.isFinite(oRect.top)) {
          anchorTop = Math.min(anchorTop, oRect.top);
        }
      }
      if (!Number.isFinite(anchorTop)) {
        anchorTop = hRect.bottom - 56;
      }

      const paneLeft = Math.round((hRect.left - lRect.left) * 100) / 100;
      const paneWidth = Math.max(0, Math.round(hRect.width * 100) / 100);
      const colLeft = anchorRect ? Math.round((anchorRect.left - lRect.left) * 100) / 100 : paneLeft;
      const colWidth = anchorRect ? Math.max(0, Math.round(anchorRect.width * 100) / 100) : paneWidth;
      const effectiveWidth = colWidth > 0 ? Math.min(paneWidth, colWidth) : paneWidth;
      const centerX = Math.round((colLeft + colWidth / 2) * 100) / 100;
      const maxWidth = Math.max(160, Math.min(440, Math.floor(effectiveWidth - 16)));
      const gap = 8;
      const topMargin = 8;
      const availableAbove = Math.floor((anchorTop - gap) - (hRect.top + topMargin));

      let next;
      if (availableAbove >= 96) {
        const bottom = Math.max(gap, Math.round((lRect.bottom - anchorTop + gap) * 100) / 100);
        next = {
          left: `${centerX}px`,
          bottom: `${bottom}px`,
          top: "auto",
          maxWidth: `${maxWidth}px`,
          maxHeight: `${Math.min(220, availableAbove)}px`,
        };
      } else {
        const top = Math.max(topMargin, Math.round((hRect.top - lRect.top + topMargin) * 100) / 100);
        const clampedMaxHeight = Math.min(220, Math.max(96, Math.floor(hRect.height * 0.45)));
        next = {
          left: `${centerX}px`,
          top: `${top}px`,
          bottom: "auto",
          maxWidth: `${maxWidth}px`,
          maxHeight: `${clampedMaxHeight}px`,
        };
      }
      setOverlayStyle((prev) => (
        prev
        && prev.left === next.left
        && prev.top === next.top
        && prev.bottom === next.bottom
        && prev.maxWidth === next.maxWidth
        && prev.maxHeight === next.maxHeight
          ? prev
          : next
      ));
    };

    measure();

    let rafId = null;
    const win = globalThis.window;
    const raf = win?.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    const caf = win?.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
    const scheduleMeasure = () => {
      if (typeof raf !== "function") {
        measure();
        return;
      }
      if (rafId !== null) return;
      rafId = raf(() => {
        rafId = null;
        measure();
      });
    };

    let ro = null;
    const RO = win?.ResizeObserver ?? globalThis.ResizeObserver;
    if (typeof RO === "function") {
      ro = new RO(scheduleMeasure);
      const layerEl = layerRef.current;
      const containerEl = layerEl?.closest?.(".t3-split-root") ?? layerEl;
      if (containerEl) ro.observe(containerEl);
      if (anchorEl) {
        ro.observe(anchorEl);
        // Observe ancestors up to the pane root so composer growth (which moves
        // the slot vertically without changing the slot's own dimensions) repositions
        // the popover immediately.
        let anc = anchorEl.parentElement ?? anchorEl.parentNode ?? null;
        let depth = 0;
        while (anc && anc !== containerEl && depth < 12) {
          if (anc.nodeType === 1 || typeof anc.getBoundingClientRect === "function") {
            ro.observe(anc);
          }
          anc = anc.parentElement ?? anc.parentNode ?? null;
          depth += 1;
        }
      }
      if (typeof layerEl?.querySelectorAll === "function") {
        for (const itemEl of layerEl.querySelectorAll(".t3-warm-embed-item")) {
          ro.observe(itemEl);
        }
      }
    }
    // Observe inline style / visibility mutations on warm overlay items because
    // WarmEmbedOverlayItem repositions via `style.bottom` in its own rAF without
    // changing the item's width or height (so ResizeObserver does not fire).
    let mo = null;
    const MO = win?.MutationObserver ?? globalThis.MutationObserver;
    if (typeof MO === "function") {
      const layerEl = layerRef.current;
      if (layerEl) {
        const observedItems = new Set();
        const observeOverlayItems = () => {
          if (typeof layerEl.querySelectorAll !== "function") return;
          for (const itemEl of layerEl.querySelectorAll(".t3-warm-embed-item")) {
            if (observedItems.has(itemEl)) continue;
            observedItems.add(itemEl);
            mo.observe(itemEl, { attributes: true, attributeFilter: ["style", "data-visible"] });
            if (ro) ro.observe(itemEl);
          }
        };
        mo = new MO((records) => {
          for (const rec of records) {
            if (rec?.type === "childList") {
              observeOverlayItems();
              break;
            }
          }
          scheduleMeasure();
        });
        observeOverlayItems();
        mo.observe(layerEl, { childList: true });
      }
    }
    win?.addEventListener?.("resize", scheduleMeasure);
    return () => {
      if (rafId !== null && typeof caf === "function") caf(rafId);
      ro?.disconnect();
      mo?.disconnect();
      win?.removeEventListener?.("resize", scheduleMeasure);
    };
  }, [layerRef, anchorEl, overlayVersion, box]);

  // Register with the module-level capture Escape interceptor only while the
  // popover is actually mounted and visible (so an open modal receives Escape
  // first when WarmEmbedOverlayLayer hides the popover).
  useEffect(() => registerVoiceTranscriptEscapeHandler(() => {
    if (typeof onClose === "function") onClose();
  }), [onClose]);

  return jsx("div", {
    className: "t3-voice-transcript-popover",
    "data-t3-voice-transcript-popover": "true",
    "data-t3-voice-transcript-hosted": layerRef ? "true" : "false",
    "data-voice-phase": status?.phase ?? "idle",
    style: overlayStyle ?? undefined,
    onClick: (event) => {
      event?.stopPropagation?.();
    },
    children: [
      jsx("div", {
        className: "t3-voice-transcript-header",
        children: [
          jsx("span", {
            className: "t3-voice-transcript-title",
            children: [
              isRecording && jsx("span", {
                className: "t3-voice-transcript-dot",
                "aria-hidden": true,
              }, "dot"),
              "Live transcript",
            ],
          }, "title"),
          jsx("button", {
            type: "button",
            className: "t3-voice-transcript-close",
            title: "Hide live transcript",
            "aria-label": "Hide live transcript",
            onClick: (event) => {
              event?.stopPropagation?.();
              onClose?.();
            },
            children: "×",
          }, "close"),
        ],
      }, "header"),
      jsx("div", {
        ref: bodyRef,
        className: "t3-voice-transcript-body",
        role: "status",
        "aria-live": "polite",
        "aria-atomic": "false",
        "data-placeholder": display.isPlaceholder ? "true" : "false",
        onScroll: handleBodyScroll,
        children: display.text,
      }, "body"),
    ],
  });
}

export function measureNaturalVoiceDockWidth(dockEl, { maxFrameWidth = null } = {}) {
  if (!dockEl) return null;
  const children = dockEl.children;
  if (!children || children.length === 0) return null;
  // Temporarily lift any slot-imposed max-width / width constraint so we measure the
  // voice pill's true unconstrained natural width instead of feeding the squeezed slot
  // width back into voiceDockWidth (which causes oscillation or sticky truncation).
  const style = dockEl.style;
  const hasStyle = Boolean(style && typeof style === "object");
  const prevMaxWidth = hasStyle ? style.maxWidth : undefined;
  const prevWidth = hasStyle ? style.width : undefined;
  let totalWidth = 0;
  let visibleCount = 0;
  try {
    if (hasStyle) {
      style.maxWidth = "none";
      style.width = "max-content";
    }
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (!child) continue;
      const sw = typeof child.scrollWidth === "number" && Number.isFinite(child.scrollWidth) ? child.scrollWidth : 0;
      const innerSw = child.firstElementChild
        && typeof child.firstElementChild.scrollWidth === "number"
        && Number.isFinite(child.firstElementChild.scrollWidth)
        ? child.firstElementChild.scrollWidth
        : 0;
      const rw = typeof child.getBoundingClientRect === "function"
        ? (Number.isFinite(child.getBoundingClientRect()?.width) ? child.getBoundingClientRect().width : 0)
        : 0;
      const w = Math.max(sw, innerSw, rw);
      if (w > 0) {
        totalWidth += w;
        visibleCount += 1;
      }
    }
  } finally {
    if (hasStyle) {
      style.maxWidth = prevMaxWidth ?? "";
      style.width = prevWidth ?? "";
    }
  }
  if (visibleCount === 0 || totalWidth <= 0) return null;
  const gapWidth = Math.max(0, visibleCount - 1) * 6;
  const padded = Math.ceil(totalWidth + gapWidth + 8);
  const frameCap = typeof maxFrameWidth === "number" && Number.isFinite(maxFrameWidth) && maxFrameWidth > 0
    ? Math.max(64, Math.min(240, Math.floor(maxFrameWidth - 260)))
    : 240;
  return Math.min(frameCap, Math.max(64, padded));
}

export function computeInsetVoiceDockStyle({
  overlayRect = null,
  layerRect = null,
  voiceSlotRect = null,
} = {}) {
  if (!overlayRect || !layerRect) return null;
  const oWidth = Number(overlayRect.width);
  const oHeight = Number(overlayRect.height);
  if (!Number.isFinite(oWidth) || !Number.isFinite(oHeight) || oWidth <= 0 || oHeight <= 0) {
    return null;
  }
  const slot = normaliseVoiceSlotRect(voiceSlotRect);
  if (!slot) {
    return null;
  }
  const oLeft = (Number.isFinite(overlayRect.left) ? overlayRect.left : 0)
    - (Number.isFinite(layerRect.left) ? layerRect.left : 0);
  const oTop = (Number.isFinite(overlayRect.top) ? overlayRect.top : 0)
    - (Number.isFinite(layerRect.top) ? layerRect.top : 0);
  const round2 = (v) => Math.round(v * 100) / 100;

  const clampedH = Math.max(1, Math.min(36, oHeight, slot.height));
  const clampedW = Math.max(1, Math.min(oWidth, slot.width));
  const clampedSlotLeft = Math.max(0, Math.min(Math.max(0, oWidth - clampedW), slot.left));
  const clampedSlotTop = Math.max(0, Math.min(Math.max(0, oHeight - clampedH), slot.top));
  const maxW = Math.max(1, Math.min(oWidth - clampedSlotLeft, clampedW));
  return {
    left: `${round2(oLeft + clampedSlotLeft)}px`,
    top: `${round2(oTop + clampedSlotTop)}px`,
    bottom: "auto",
    height: `${round2(clampedH)}px`,
    maxWidth: `${round2(maxW)}px`,
  };
}

function HostedInsetVoiceDock({
  React,
  jsx,
  chatKey,
  voiceDockStore,
  layerRef,
  voiceSlotRect = null,
  dockWidth = 136,
  transcriptOpen = false,
  onToggleTranscript = null,
  onCloseTranscript = null,
  onMeasureWidth = null,
  overlayVersion = 0,
  box = null,
}) {
  const { useCallback, useEffect, useRef, useState } = React;
  const useLayoutEffectHook = React.useLayoutEffect ?? useEffect;
  const dockElRef = useRef(null);
  const [dockEl, setDockEl] = useState(null);
  const [dockStyle, setDockStyle] = useState(null);
  const onToggleRef = useRef(onToggleTranscript);
  onToggleRef.current = onToggleTranscript;
  const onCloseRef = useRef(onCloseTranscript);
  onCloseRef.current = onCloseTranscript;
  const onMeasureWidthRef = useRef(onMeasureWidth);
  onMeasureWidthRef.current = onMeasureWidth;

  const setRef = useCallback((el) => {
    dockElRef.current = el;
    setDockEl((prev) => (prev === el ? prev : el));
  }, []);

  useLayoutEffectHook(() => {
    if (!dockEl || !chatKey || !voiceDockStore?.registerDockHost) return undefined;
    voiceDockStore.registerDockHost(chatKey, dockEl);
    return () => {
      if (typeof voiceDockStore.unregisterDockHost === "function") {
        voiceDockStore.unregisterDockHost(chatKey, dockEl);
      } else {
        voiceDockStore.registerDockHost(chatKey, null);
      }
    };
  }, [chatKey, dockEl, voiceDockStore]);

  // Native DOM click listener for portalled upstream dictation pill.
  useEffect(() => {
    if (!dockEl || typeof dockEl.addEventListener !== "function") return undefined;
    const onNativeClick = (event) => {
      if (!shouldToggleVoiceTranscriptClick(event?.target, dockEl)) return;
      onToggleRef.current?.();
    };
    dockEl.addEventListener("click", onNativeClick);
    return () => {
      dockEl.removeEventListener("click", onNativeClick);
    };
  }, [dockEl]);

  const handleKeyDown = useCallback((event) => {
    const key = event?.key;
    if (key === "Escape") {
      event?.preventDefault?.();
      event?.stopPropagation?.();
      onCloseRef.current?.();
      return;
    }
    if ((key === "Enter" || key === " ") && shouldToggleVoiceTranscriptClick(event?.target, dockElRef.current)) {
      event?.preventDefault?.();
      onToggleRef.current?.();
    }
  }, []);

  useLayoutEffectHook(() => {
    const measure = () => {
      const layerEl = layerRef?.current;
      if (!layerEl) return;
      const containerEl = layerEl.closest?.(".t3-split-root") ?? layerEl;
      if (typeof containerEl?.getBoundingClientRect !== "function") return;
      const lRect = containerEl.getBoundingClientRect();

      let overlayRect = null;
      if (typeof layerEl.querySelectorAll === "function") {
        for (const itemEl of layerEl.querySelectorAll(".t3-warm-embed-item")) {
          if (itemEl.getAttribute?.("data-visible") !== "true") continue;
          if (typeof itemEl.getBoundingClientRect !== "function") continue;
          const r = itemEl.getBoundingClientRect();
          if (r && r.width > 0 && r.height > 0) {
            overlayRect = r;
            break;
          }
        }
      }
      if (!overlayRect) {
        setDockStyle((prev) => (prev === null ? prev : null));
        return;
      }

      const naturalWidth = measureNaturalVoiceDockWidth(dockElRef.current, {
        maxFrameWidth: overlayRect.width,
      });
      if (naturalWidth !== null) {
        onMeasureWidthRef.current?.(naturalWidth);
      }

      const next = computeInsetVoiceDockStyle({
        overlayRect,
        layerRect: lRect,
        voiceSlotRect,
      });
      setDockStyle((prev) => (
        prev && next
        && prev.left === next.left
        && prev.top === next.top
        && prev.bottom === next.bottom
        && prev.height === next.height
        && prev.maxWidth === next.maxWidth
          ? prev
          : next
      ));
    };

    measure();

    let rafId = null;
    const win = globalThis.window;
    const raf = win?.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    const caf = win?.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
    const scheduleMeasure = () => {
      if (typeof raf !== "function") {
        measure();
        return;
      }
      if (rafId !== null) return;
      rafId = raf(() => {
        rafId = null;
        measure();
      });
    };

    let ro = null;
    const RO = win?.ResizeObserver ?? globalThis.ResizeObserver;
    const layerEl = layerRef?.current;
    if (typeof RO === "function" && layerEl) {
      ro = new RO(scheduleMeasure);
      const containerEl = layerEl.closest?.(".t3-split-root") ?? layerEl;
      if (containerEl) ro.observe(containerEl);
      if (dockElRef.current) ro.observe(dockElRef.current);
      if (typeof layerEl.querySelectorAll === "function") {
        for (const itemEl of layerEl.querySelectorAll(".t3-warm-embed-item")) {
          ro.observe(itemEl);
        }
      }
    }

    let mo = null;
    const MO = win?.MutationObserver ?? globalThis.MutationObserver;
    if (typeof MO === "function" && layerEl) {
      const observedItems = new Set();
      const observeOverlayItems = () => {
        if (typeof layerEl.querySelectorAll !== "function") return;
        for (const itemEl of layerEl.querySelectorAll(".t3-warm-embed-item")) {
          if (observedItems.has(itemEl)) continue;
          observedItems.add(itemEl);
          mo.observe(itemEl, { attributes: true, attributeFilter: ["style", "data-visible"] });
          if (ro) ro.observe(itemEl);
        }
      };
      mo = new MO((records) => {
        for (const rec of records) {
          if (rec?.type === "childList") {
            observeOverlayItems();
            break;
          }
        }
        scheduleMeasure();
      });
      observeOverlayItems();
      mo.observe(layerEl, { childList: true });
      if (dockElRef.current) {
        mo.observe(dockElRef.current, { childList: true, subtree: true, characterData: true });
      }
    }
    win?.addEventListener?.("resize", scheduleMeasure);
    return () => {
      if (rafId !== null && typeof caf === "function") caf(rafId);
      ro?.disconnect();
      mo?.disconnect();
      win?.removeEventListener?.("resize", scheduleMeasure);
    };
  }, [layerRef, dockEl, voiceSlotRect, overlayVersion, box]);

  const positioned = Boolean(dockStyle);
  return jsx("div", {
    ref: setRef,
    className: "t3-composer-voice-dock",
    "data-t3-voice-dock-slot": chatKey ?? "",
    "data-voice-dock-active": "true",
    "data-voice-dock-hosted": "true",
    "data-voice-join-mode": "inset",
    "data-positioned": positioned ? "true" : "false",
    "data-transcript-open": transcriptOpen ? "true" : "false",
    tabIndex: positioned ? 0 : -1,
    "aria-hidden": positioned ? undefined : true,
    "aria-expanded": transcriptOpen,
    "aria-label": "Toggle live voice transcript",
    title: transcriptOpen ? "Hide live transcript" : "Click to show live transcript",
    style: dockStyle ?? { visibility: "hidden", pointerEvents: "none", left: 0, top: 0 },
    onKeyDown: handleKeyDown,
  });
}

export function ComposerWidgetSlot({
  React,
  jsx,
  chatKey = null,
  environmentId = null,
  threadId = null,
  workspacePath = null,
  projectKey = null,
  projectName = null,
  projectIconUrl: explicitProjectIconUrl = null,
  threadTitle = null,
  threadTitles: explicitThreadTitles = null,
  projectIcons: explicitProjectIcons = null,
  activeProject = null,
  projectsAtom = null,
  threadShellsAtom = null,
  useAtomValue = null,
  faviconCache = null,
  faviconAtomFamily = null,
  atomRegistry = null,
  themeStore = getThemeStore(),
  pinnedStore = getPinnedWidgetStore(),
  runtimeConfigStore = getRuntimeConfigStore(),
  embedStateCache = getEmbedWidgetStateCache(),
  warmEmbedRegistry = getWarmEmbedHostRegistry(),
  voiceDockStore = getVoiceDockStore(),
  hostApprovalsStore = getHostApprovalsStore(),
  viewportJoinStore = getViewportJoinStore(),
  openThread = undefined,
  now = () => Date.now(),
  untaggedStateGraceMs = DEFAULT_UNTAGGED_STATE_GRACE_MS,
}) {
  const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React;
  const useMemoHook = typeof React.useMemo === "function" ? React.useMemo : (factory) => factory();
  const useLayoutEffectHook = React.useLayoutEffect ?? useEffect;

  const projects = typeof useAtomValue === "function" && projectsAtom
    ? useAtomValue(projectsAtom)
    : EMPTY_LIST;
  const threadShells = typeof useAtomValue === "function" && threadShellsAtom
    ? useAtomValue(threadShellsAtom)
    : EMPTY_LIST;

  const [faviconRevision, setFaviconRevision] = useState(0);
  const resolvedFaviconsRef = useRef(new Map());

  useEffect(() => {
    if (!faviconCache || typeof faviconCache.hydrate !== "function") return undefined;
    let cancelled = false;
    Promise.resolve(faviconCache.hydrate())
      .then(() => {
        if (!cancelled) setFaviconRevision((n) => n + 1);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [faviconCache]);

  const faviconTargets = useMemoHook(() => {
    const list = Array.isArray(projects) ? projects : EMPTY_LIST;
    const byKey = new Map();
    const candidates = activeProject ? [activeProject, ...list] : list;
    for (const proj of candidates) {
      if (!proj || typeof proj !== "object" || !proj.environmentId || !proj.workspaceRoot) continue;
      const key = projectFaviconCacheKey(proj);
      if (key && !byKey.has(key)) byKey.set(key, proj);
    }
    return [...byKey.values()];
  }, [projects, activeProject]);

  const faviconTargetsSignature = useMemoHook(
    () => faviconTargets.map(projectFaviconCacheKey).join("\n"),
    [faviconTargets],
  );

  useEffect(() => {
    if (
      faviconTargets.length === 0
      || typeof faviconAtomFamily !== "function"
      || !atomRegistry
      || typeof atomRegistry.subscribe !== "function"
    ) {
      return undefined;
    }
    let cancelled = false;
    const unsubs = [];
    const hostOrigin = typeof globalThis.window?.location?.origin === "string"
      ? globalThis.window.location.origin
      : null;

    const recordUrl = (key, rawValue) => {
      if (cancelled) return;
      const rawUrl = typeof rawValue === "string"
        ? rawValue
        : typeof rawValue?.dataUrl === "string"
          ? rawValue.dataUrl
          : null;
      const nextUrl = resolveEmbedSafeIconUrl(rawUrl, hostOrigin);
      const prevUrl = resolvedFaviconsRef.current.get(key) ?? null;
      if (nextUrl === prevUrl) return;
      if (nextUrl) {
        resolvedFaviconsRef.current.set(key, nextUrl);
      } else {
        resolvedFaviconsRef.current.delete(key);
      }
      setFaviconRevision((n) => n + 1);
    };

    for (const proj of faviconTargets) {
      const key = projectFaviconCacheKey(proj);
      try {
        const atom = faviconAtomFamily({
          environmentId: proj.environmentId,
          cwd: proj.workspaceRoot,
          faviconPath: proj.faviconPath ?? null,
        });
        if (!atom) continue;
        if (typeof atomRegistry.get === "function") {
          recordUrl(key, atomRegistry.get(atom));
        }
        const unsub = atomRegistry.subscribe(atom, (nextValue) => {
          recordUrl(key, nextValue);
        });
        if (typeof unsub === "function") unsubs.push(unsub);
      } catch {
        // Ignore individual favicon atom errors.
      }
    }
    return () => {
      cancelled = true;
      for (const unsub of unsubs) {
        try {
          unsub();
        } catch {
          // Ignore unsubscribe errors.
        }
      }
    };
  }, [faviconTargetsSignature, faviconAtomFamily, atomRegistry]);

  const subscribeTheme = useCallback((listener) => themeStore.subscribe(listener), [themeStore]);
  const getThemeSnapshot = useCallback(
    () => `${themeStore.getSnapshot()}:${themeStore.getRevision?.() ?? 0}`,
    [themeStore],
  );
  const themeSnapshot = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeSnapshot);
  const theme = themeSnapshot.startsWith("light:") ? "light" : "dark";

  const subscribePinned = useCallback((listener) => pinnedStore.subscribe(listener), [pinnedStore]);
  const getPinnedSnapshot = useCallback(() => pinnedStore.getForChat(chatKey), [pinnedStore, chatKey]);
  const pinnedWidgets = useSyncExternalStore(subscribePinned, getPinnedSnapshot, getPinnedSnapshot);

  const subscribeConfig = useCallback((listener) => runtimeConfigStore.subscribe(listener), [runtimeConfigStore]);
  const getConfigSnapshot = useCallback(() => runtimeConfigStore.getSnapshot(), [runtimeConfigStore]);
  const defaultWidgets = useSyncExternalStore(subscribeConfig, getConfigSnapshot, getConfigSnapshot);

  const subscribeCache = useCallback(
    (listener) => (embedStateCache?.subscribe ? embedStateCache.subscribe(listener) : () => {}),
    [embedStateCache],
  );
  const getCacheVersion = useCallback(
    () => (embedStateCache?.getVersion ? embedStateCache.getVersion() : 0),
    [embedStateCache],
  );
  useSyncExternalStore(subscribeCache, getCacheVersion, getCacheVersion);

  const subscribeVoiceDock = useCallback(
    (listener) => (voiceDockStore?.subscribe ? voiceDockStore.subscribe(listener) : () => {}),
    [voiceDockStore],
  );
  const getVoiceDockVersion = useCallback(
    () => (voiceDockStore?.getVersion ? voiceDockStore.getVersion() : 0),
    [voiceDockStore],
  );
  useSyncExternalStore(subscribeVoiceDock, getVoiceDockVersion, getVoiceDockVersion);
  const voiceDockActive = Boolean(voiceDockStore?.isVoiceDockActive?.(chatKey));
  const subscribeViewportJoin = useCallback(
    (listener) => (viewportJoinStore?.subscribe ? viewportJoinStore.subscribe(listener) : () => {}),
    [viewportJoinStore],
  );
  const getViewportJoinSnapshot = useCallback(
    () => (viewportJoinStore?.getSnapshot ? Boolean(viewportJoinStore.getSnapshot()) : true),
    [viewportJoinStore],
  );
  const isDesktopViewport = useSyncExternalStore(
    subscribeViewportJoin,
    getViewportJoinSnapshot,
    getViewportJoinSnapshot,
  );
  const slotElementRef = useRef(null);
  const voiceDockElementRef = useRef(null);
  const [voiceDockEl, setVoiceDockEl] = useState(null);
  const [measuredVoiceDockWidth, setMeasuredVoiceDockWidth] = useState(136);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const closeTranscript = useCallback(() => {
    setTranscriptOpen(false);
  }, []);
  const toggleTranscript = useCallback(() => {
    setTranscriptOpen((prev) => !prev);
  }, []);
  const handleVoiceDockWidthMeasure = useCallback((width) => {
    if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) return;
    const clamped = Math.min(240, Math.max(64, Math.round(width)));
    setMeasuredVoiceDockWidth((prev) => (prev === clamped ? prev : clamped));
  }, []);
  useEffect(() => {
    setTranscriptOpen(false);
  }, [chatKey]);
  useEffect(() => {
    if (!voiceDockActive) {
      setTranscriptOpen(false);
    }
  }, [voiceDockActive]);

  const voiceDockRef = useCallback((el) => {
    const prev = voiceDockElementRef.current;
    voiceDockElementRef.current = el;
    setVoiceDockEl((cur) => (cur === el ? cur : el));
    if (!chatKey || !voiceDockStore?.registerDockHost) return;
    if (el) {
      voiceDockStore.registerDockHost(chatKey, el);
    } else if (prev) {
      if (typeof voiceDockStore.unregisterDockHost === "function") {
        voiceDockStore.unregisterDockHost(chatKey, prev);
      } else {
        voiceDockStore.registerDockHost(chatKey, null);
      }
    }
  }, [chatKey, voiceDockStore]);

  // Measure the natural compact width of the inline voice dock when active so
  // Momento can reserve the exact .ast-voice-slot width when expanded.
  useEffect(() => {
    if (!voiceDockEl || !voiceDockActive) return undefined;
    const readWidth = () => {
      const natural = measureNaturalVoiceDockWidth(voiceDockEl);
      if (natural !== null) {
        handleVoiceDockWidthMeasure(natural);
      }
    };
    readWidth();
    const RO = globalThis.window?.ResizeObserver ?? globalThis.ResizeObserver;
    const ro = typeof RO === "function" ? new RO(readWidth) : null;
    if (ro) ro.observe(voiceDockEl);
    const MO = globalThis.window?.MutationObserver ?? globalThis.MutationObserver;
    const mo = typeof MO === "function" ? new MO(readWidth) : null;
    if (mo) mo.observe(voiceDockEl, { childList: true, subtree: true, characterData: true });
    return () => {
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [voiceDockEl, voiceDockActive, handleVoiceDockWidthMeasure]);

  // Attach a native DOM click listener because the upstream dictation pill is
  // portalled into .t3-composer-voice-dock from the composer's React tree;
  // React synthetic onClick on this div never sees clicks on portalled children.
  useEffect(() => {
    if (!voiceDockEl || !voiceDockActive || typeof voiceDockEl.addEventListener !== "function") {
      return undefined;
    }
    const onNativeClick = (event) => {
      if (!shouldToggleVoiceTranscriptClick(event?.target, voiceDockEl)) return;
      setTranscriptOpen((prev) => !prev);
    };
    voiceDockEl.addEventListener("click", onNativeClick);
    return () => {
      voiceDockEl.removeEventListener("click", onNativeClick);
    };
  }, [voiceDockEl, voiceDockActive]);

  const handleVoiceDockKeyDown = useCallback((event) => {
    if (!voiceDockActive) return;
    const key = event?.key;
    if (key === "Escape") {
      event?.preventDefault?.();
      event?.stopPropagation?.();
      setTranscriptOpen(false);
      return;
    }
    if ((key === "Enter" || key === " ") && shouldToggleVoiceTranscriptClick(event?.target, voiceDockElementRef.current)) {
      event?.preventDefault?.();
      setTranscriptOpen((prev) => !prev);
    }
  }, [voiceDockActive]);

  const [embedVisibility, setEmbedVisibility] = useState(() => ({}));
  const handleVisibilityChange = useCallback((widgetId, visible, targetChatKey = chatKey) => {
    const visKey = `${targetChatKey ?? ""}\0${widgetId}`;
    setEmbedVisibility((prev) => {
      const next = Boolean(visible);
      if (prev[visKey] === next) return prev;
      return { ...prev, [visKey]: next };
    });
  }, [chatKey]);
  const handleNativeVisibilityChange = useCallback((widgetId, visible, targetChatKey = chatKey) => {
    const visKey = `${targetChatKey ?? ""}\0native:${widgetId}`;
    setEmbedVisibility((prev) => {
      const next = Boolean(visible);
      if (prev[visKey] === next) return prev;
      return { ...prev, [visKey]: next };
    });
  }, [chatKey]);

  const placeholderRefs = useRef(new Map());
  const subscribePaneId = useCallback(
    (listener) => (warmEmbedRegistry?.subscribePaneMapping ? warmEmbedRegistry.subscribePaneMapping(listener) : () => {}),
    [warmEmbedRegistry],
  );
  const getPaneIdSnapshot = useCallback(
    () => warmEmbedRegistry?.getPaneIdForChat?.(chatKey) ?? null,
    [warmEmbedRegistry, chatKey],
  );
  const hostedPaneId = useSyncExternalStore(subscribePaneId, getPaneIdSnapshot, getPaneIdSnapshot);

  const resolvedProjectKey = deriveProjectKey(projectKey, workspacePath);
  const scope = deriveWidgetScope({ threadTitle });
  const pinnedWidgetIds = pinnedWidgets.map((widget) => widget.widgetId);
  const pinnedWidgetIdsKey = pinnedWidgetIds.join("\0");

  const hostOrigin = typeof globalThis.window?.location?.origin === "string"
    ? globalThis.window.location.origin
    : null;

  const {
    threadTitles,
    threadTitlesSignature,
  } = useMemoHook(() => {
    const computed = explicitThreadTitles && typeof explicitThreadTitles === "object"
      ? explicitThreadTitles
      : buildThreadTitlesMap(threadShells);
    return {
      threadTitles: computed,
      threadTitlesSignature: serialiseStringRecordSignature(computed),
    };
  }, [explicitThreadTitles, threadShells]);

  const {
    projectIcons,
    projectIconUrl,
    projectIconsSignature,
    projectMetaById,
  } = useMemoHook(() => {
    const meta = buildProjectIconsMetadata(projects, {
      faviconCache,
      resolvedFavicons: resolvedFaviconsRef.current,
      hostOrigin,
      activeProject,
      activeProjectKey: resolvedProjectKey,
      activeProjectName: projectName,
    });
    const mergedIcons = explicitProjectIcons && typeof explicitProjectIcons === "object"
      ? explicitProjectIcons
      : meta.projectIcons;
    const resolvedIconUrl = resolveEmbedSafeIconUrl(explicitProjectIconUrl, hostOrigin)
      ?? meta.projectIconUrl
      ?? (resolvedProjectKey && mergedIcons ? resolveEmbedSafeIconUrl(mergedIcons[resolvedProjectKey], hostOrigin) : null)
      ?? (projectName && mergedIcons ? resolveEmbedSafeIconUrl(mergedIcons[projectName], hostOrigin) : null)
      ?? null;
    return {
      projectIcons: mergedIcons,
      projectIconUrl: resolvedIconUrl,
      projectIconsSignature: serialiseStringRecordSignature(mergedIcons),
      projectMetaById: meta.projectMetaById,
    };
  }, [
    projects,
    faviconCache,
    faviconRevision,
    hostOrigin,
    activeProject,
    resolvedProjectKey,
    projectName,
    explicitProjectIcons,
    explicitProjectIconUrl,
  ]);

  const {
    threadProjectMeta,
    threadProjectMetaSignature,
  } = useMemoHook(() => {
    const map = new Map();
    if (!Array.isArray(threadShells) || threadShells.length === 0 || projectMetaById.size === 0) {
      return { threadProjectMeta: map, threadProjectMetaSignature: "" };
    }
    const sigRows = [];
    for (const thread of threadShells) {
      if (!thread || typeof thread !== "object" || !thread.projectId) continue;
      const projMeta = projectMetaById.get(String(thread.projectId));
      if (!projMeta) continue;
      const tid = typeof (thread.id ?? thread.threadId) === "string" ? (thread.id ?? thread.threadId).trim() : "";
      if (!tid) continue;
      const envId = typeof thread.environmentId === "string" ? thread.environmentId.trim() : "";
      if (envId) {
        const key = `${envId}:${tid}`;
        map.set(key, projMeta);
        sigRows.push([key, projMeta.projectKey ?? "", projMeta.projectName ?? "", projMeta.projectIconUrl ?? ""]);
      }
      if (!map.has(tid)) {
        map.set(tid, projMeta);
        sigRows.push([tid, projMeta.projectKey ?? "", projMeta.projectName ?? "", projMeta.projectIconUrl ?? ""]);
      }
    }
    sigRows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return {
      threadProjectMeta: map,
      threadProjectMetaSignature: sigRows.length > 0 ? JSON.stringify(sigRows) : "",
    };
  }, [threadShells, projectMetaById]);

  const baseContext = {
    chatKey,
    threadId,
    environmentId,
    workspacePath,
    projectKey: resolvedProjectKey,
    projectName,
    projectIconUrl,
    threadTitle,
    threadTitles,
    threadTitlesSignature,
    projectIcons,
    projectIconsSignature,
    threadProjectMeta,
    threadProjectMetaSignature,
    scope,
    theme,
    voiceDockActive,
    pinnedWidgetIds,
  };

  const slotWidgets = mergeDefaultAndPinnedWidgets(defaultWidgets, pinnedWidgets, baseContext);
  const nativeBottomPillWidget = slotWidgets.find((widget) => isMomentoBottomPillWidget(widget)) ?? null;
  const hasNativeBottomPill = Boolean(nativeBottomPillWidget);
  const visibleWidgets = slotWidgets.filter((widget) => {
    if (widget.kind === "html") return true;
    const visKey = `${chatKey ?? ""}\0${widget.widgetId}`;
    if (isMomentoBottomPillWidget(widget)) {
      const nativeVisKey = `${chatKey ?? ""}\0native:${widget.widgetId}`;
      const nativeVisible = embedVisibility[nativeVisKey] === true || Boolean(voiceDockActive);
      const cached = widget.isDefault ? embedStateCache?.get?.(chatKey, widget.widgetId) : null;
      const legacyVisible = cached
        ? cached.visible === true
        : (widget.isDefault ? embedVisibility[visKey] === true : embedVisibility[visKey] !== false);
      return nativeVisible || legacyVisible;
    }
    if (widget.isDefault) {
      const cached = embedStateCache?.get?.(chatKey, widget.widgetId);
      if (cached) return cached.visible === true;
      return embedVisibility[visKey] === true;
    }
    return embedVisibility[visKey] !== false;
  });
  const hasPinnedWidgets = visibleWidgets.some((widget) => !widget.isDefault);
  const hasVisibleWidgets = visibleWidgets.length > 0;
  const hasVisible = hasVisibleWidgets || voiceDockActive;
  let hasExpandedWidget = false;
  for (const widget of visibleWidgets) {
    if (widget.kind === "url" && widget.isDefault) {
      const cached = embedStateCache?.get?.(chatKey, widget.widgetId) ?? null;
      if (cached?.visible && cached?.expanded) {
        hasExpandedWidget = true;
      }
    }
  }
  const isSoleVisibleDefaultWidget = Boolean(
    !hasNativeBottomPill
    && visibleWidgets.length === 1
    && visibleWidgets[0].kind === "url"
    && visibleWidgets[0].isDefault,
  );
  const voiceJoinMode = hasNativeBottomPill
    ? "inline"
    : !voiceDockActive || !isSoleVisibleDefaultWidget
      ? "none"
      : hasExpandedWidget
        ? (hostedPaneId ? "inset" : "none")
        : isDesktopViewport
          ? "side"
          : "none";
  const isVoiceJoinCandidate = voiceJoinMode !== "none" && voiceJoinMode !== "inline";
  const defaultWidgetVoiceSlotRect = isSoleVisibleDefaultWidget && hasExpandedWidget
    ? (embedStateCache?.get?.(chatKey, visibleWidgets[0].widgetId)?.voiceSlotRect ?? null)
    : null;
  const hasReservedVoiceSlot = Boolean(defaultWidgetVoiceSlotRect);
  const isHostedInsetVoice = Boolean(
    !hasNativeBottomPill && hostedPaneId && voiceDockActive && voiceJoinMode === "inset" && hasReservedVoiceSlot,
  );
  const context = {
    ...baseContext,
    voiceJoined: isVoiceJoinCandidate,
    voiceJoinMode,
    voiceDockWidth: voiceJoinMode === "inset" ? measuredVoiceDockWidth : null,
  };

  const hostedDefaultWidgets = hostedPaneId
    ? slotWidgets.filter((widget) => widget.kind === "url" && widget.isDefault)
    : EMPTY_LIST;
  const hostedWidgetSignature = hostedDefaultWidgets
    .map((widget) => `${widget.widgetId}:${widget.urlTemplate ?? widget.url}`)
    .join("\n");

  useLayoutEffectHook(() => {
    if (!hostedPaneId || !warmEmbedRegistry) return;
    return () => {
      warmEmbedRegistry.unregisterSlot(hostedPaneId, chatKey);
    };
  }, [hostedPaneId, warmEmbedRegistry, chatKey]);

  useLayoutEffectHook(() => {
    if (!hostedPaneId || !warmEmbedRegistry) return;
    warmEmbedRegistry.registerSlot(hostedPaneId, {
      chatKey,
      context,
      widgets: hostedDefaultWidgets,
      openThread,
      placeholders: new Map(placeholderRefs.current),
      transcriptOpen: Boolean(voiceDockActive && transcriptOpen),
      onCloseTranscript: closeTranscript,
      slotEl: slotElementRef.current,
      voiceDockEl,
      insetVoiceDock: isHostedInsetVoice
        ? {
          active: true,
          transcriptOpen: Boolean(voiceDockActive && transcriptOpen),
          onToggleTranscript: toggleTranscript,
          onCloseTranscript: closeTranscript,
          onMeasureWidth: handleVoiceDockWidthMeasure,
          dockWidth: measuredVoiceDockWidth,
          voiceSlotRect: defaultWidgetVoiceSlotRect,
        }
        : null,
    });
  }, [
    hostedPaneId,
    warmEmbedRegistry,
    chatKey,
    threadId,
    environmentId,
    workspacePath,
    resolvedProjectKey,
    projectName,
    projectIconUrl,
    threadTitle,
    threadTitlesSignature,
    projectIconsSignature,
    threadProjectMetaSignature,
    scope,
    theme,
    voiceDockActive,
    voiceJoinMode,
    isHostedInsetVoice,
    measuredVoiceDockWidth,
    defaultWidgetVoiceSlotRect,
    transcriptOpen,
    toggleTranscript,
    closeTranscript,
    handleVoiceDockWidthMeasure,
    voiceDockEl,
    pinnedWidgetIdsKey,
    openThread,
    hostedWidgetSignature,
  ]);

  if (slotWidgets.length === 0 && !voiceDockActive) {
    return null;
  }

  let joinedPillWidth = null;
  if (voiceJoinMode === "side") {
    const cached = embedStateCache?.get?.(chatKey, visibleWidgets[0].widgetId) ?? null;
    if (
      cached?.visible
      && !cached?.expanded
      && typeof cached?.pillWidth === "number"
      && Number.isFinite(cached.pillWidth)
      && cached.pillWidth > 0
    ) {
      joinedPillWidth = cached.pillWidth;
    }
  }
  const domVoiceJoinMode = hasNativeBottomPill
    ? "inline"
    : voiceJoinMode === "inset" && hasReservedVoiceSlot
      ? "inset"
      : (voiceJoinMode === "side" && joinedPillWidth ? "side" : "none");
  const voiceJoined = domVoiceJoinMode !== "none";

  const widgetChildren = slotWidgets.flatMap((widget) => {
    const isMomentoPill = isMomentoBottomPillWidget(widget);
    let legacyNode = null;
    if (widget.kind === "url" && widget.isDefault && hostedPaneId) {
      const cached = embedStateCache?.get?.(chatKey, widget.widgetId) ?? null;
      const isVisible = Boolean(cached?.visible);
      const collapsedHeight = Number.isFinite(cached?.collapsedHeight) && cached.collapsedHeight > 0
        ? Math.min(360, cached.collapsedHeight)
        : DEFAULT_EMBED_HEIGHT;
      const reservedHeight = isVisible ? Math.min(360, Math.max(MIN_WIDGET_HEIGHT, collapsedHeight)) : 0;
      legacyNode = jsx("div", {
        ref: (el) => {
          if (el) {
            placeholderRefs.current.set(widget.widgetId, el);
          } else {
            placeholderRefs.current.delete(widget.widgetId);
          }
          warmEmbedRegistry?.setPlaceholder?.(hostedPaneId, chatKey, widget.widgetId, el);
        },
        className: "t3-composer-embed-placeholder",
        "data-t3-composer-embed-placeholder": widget.widgetId,
        "data-t3-composer-embed-id": widget.widgetId,
        "data-pill-kind": isMomentoPill ? "legacy-iframe" : undefined,
        "data-t3-pill-container": isMomentoPill ? `legacy-iframe:${widget.widgetId}` : undefined,
        "data-visible": isVisible ? "true" : "false",
        "aria-hidden": true,
        style: {
          height: `${reservedHeight}px`,
        },
      }, `embed-placeholder:${widget.widgetId}`);
    } else if (widget.kind === "url") {
      legacyNode = jsx(EmbedWidgetFrame, {
        React,
        jsx,
        widget,
        context,
        onVisibilityChange: handleVisibilityChange,
        onUnpin: widget.isDefault ? null : () => pinnedStore.unpin(chatKey, widget.widgetId),
        onToggle: widget.isDefault ? null : () => pinnedStore.toggleCollapsed(chatKey, widget.widgetId),
        openThread,
        embedStateCache,
        voiceDockStore,
        hostApprovalsStore,
        now,
        untaggedStateGraceMs,
      }, widget.isDefault ? `embed:default:${widget.widgetId}` : `embed:${chatKey}:${widget.widgetId}`);
    }

    if (isMomentoPill) {
      const isPrimaryNative = widget === nativeBottomPillWidget;
      const nativeNode = jsx(NativeBottomPill, {
        React,
        jsx,
        widgetId: widget.widgetId,
        momentoOrigin: extractMomentoOriginFromWidget(widget),
        context,
        hostApprovalsStore,
        openThread,
        voiceDockActive: isPrimaryNative ? voiceDockActive : false,
        voiceDockRef: isPrimaryNative ? voiceDockRef : null,
        transcriptOpen: isPrimaryNative ? transcriptOpen : false,
        onVoiceDockKeyDown: isPrimaryNative ? handleVoiceDockKeyDown : null,
        onVisibilityChange: handleNativeVisibilityChange,
      }, `native-pill:${widget.widgetId}`);
      // Stack original Momento iframe pill ABOVE NativeBottomPill so the iframe's
      // upward-growing warm overlay never covers the native pill below it.
      return legacyNode ? [legacyNode, nativeNode] : [nativeNode];
    }

    if (legacyNode) {
      return [legacyNode];
    }

    return [jsx(PinnedWidgetCard, {
      jsx,
      widget,
      theme,
      onToggle: () => pinnedStore.toggleCollapsed(chatKey, widget.widgetId),
      onUnpin: () => pinnedStore.unpin(chatKey, widget.widgetId),
    }, `pinned:${widget.widgetId}`)];
  });

  return jsx("div", {
    ref: slotElementRef,
    className: "t3-composer-widget-slot",
    "data-t3-composer-widget-slot": "true",
    "data-has-visible": hasVisible ? "true" : "false",
    "data-has-widgets": hasVisibleWidgets ? "true" : "false",
    "data-has-pinned": hasPinnedWidgets ? "true" : "false",
    "data-has-expanded": hasExpandedWidget ? "true" : "false",
    "data-voice-dock-active": voiceDockActive ? "true" : "false",
    "data-voice-joined": voiceJoined ? "true" : "false",
    "data-voice-join-mode": domVoiceJoinMode,
    children: [
      jsx("div", {
        className: "t3-composer-pill-widgets",
        "data-has-widgets": hasVisibleWidgets ? "true" : "false",
        style: domVoiceJoinMode === "side"
          ? { "--t3-joined-pill-width": `${joinedPillWidth}px` }
          : undefined,
        children: widgetChildren,
      }, "pill-widgets"),
      ...(!isHostedInsetVoice && !hasNativeBottomPill
        ? [jsx("div", {
          ref: voiceDockRef,
          className: "t3-composer-voice-dock",
          "data-t3-voice-dock-slot": chatKey ?? "",
          "data-voice-dock-active": voiceDockActive ? "true" : "false",
          "data-voice-join-mode": domVoiceJoinMode,
          "data-transcript-open": voiceDockActive && transcriptOpen ? "true" : "false",
          tabIndex: voiceDockActive ? 0 : undefined,
          "aria-expanded": voiceDockActive ? transcriptOpen : undefined,
          "aria-label": voiceDockActive ? "Toggle live voice transcript" : undefined,
          title: voiceDockActive ? (transcriptOpen ? "Hide live transcript" : "Click to show live transcript") : undefined,
          onKeyDown: handleVoiceDockKeyDown,
        }, "voice-dock")]
        : []),
      ...(!hostedPaneId && voiceDockActive && transcriptOpen
        ? [jsx(VoiceTranscriptPopover, {
          React,
          jsx,
          chatKey,
          voiceDockStore,
          onClose: closeTranscript,
        }, "voice-transcript-popover")]
        : []),
    ],
  });
}
