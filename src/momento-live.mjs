export const CONFIG_STORAGE_KEY = "t3code:momento-live:config:v1";
export const TOKEN_STORAGE_KEY = "t3code:momento-live:token:v1";
export const DEFAULT_MOMENTO_BASE_URL = "https://momento.dynacom.dev";
export const TAILSCALE_WIDGET_TOKEN_ENDPOINT = "/api/v1/auth/tailscale-widget-token";
export const MOMENTO_CLIENT_HEADER_VALUE = "t3-custom-frontend";
export const DEFAULT_AUTO_TOKEN_TTL_SECONDS = 1800;
export const TOKEN_REFRESH_LEAD_MS = 2 * 60 * 1000;
export const MIN_TOKEN_REFRESH_DELAY_MS = 10 * 1000;
export const PROJECT_KEY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const ISSUE_ID_PATTERN = /^mo-[0-9a-z]+$/;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const EVENT_ID_PATTERN = /^\d+$/;

export function isValidEventId(value) {
  return typeof value === "string" && EVENT_ID_PATTERN.test(value);
}
export const ALLOWED_MUTATIONS = Object.freeze([
  "transition",
  "claim",
  "answer",
  "unpark",
  "nudge",
  "release",
]);

export const ALLOWED_ICON_MEDIA_TYPES = Object.freeze([
  "image/png",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/svg+xml",
  "image/webp",
]);

export const MAX_ICON_BYTES = 256 * 1024;
export const MAX_WIDGET_STATE_ID_LENGTH = 256;
export const MAX_WIDGET_STATE_BYTES = 65536;

const ALLOWED_ICON_MEDIA_TYPE_SET = new Set(ALLOWED_ICON_MEDIA_TYPES);

export function normaliseIconMediaType(contentType) {
  if (typeof contentType !== "string") return null;
  const mediaType = contentType.split(";")[0].trim().toLowerCase();
  return ALLOWED_ICON_MEDIA_TYPE_SET.has(mediaType) ? mediaType : null;
}

export function resolveIconUrl(baseUrl, iconUrl) {
  const cleanBase = normaliseBaseUrl(baseUrl);
  if (!cleanBase || typeof iconUrl !== "string") return null;
  const trimmed = iconUrl.trim();
  if (!trimmed || trimmed.startsWith("//")) return null;
  try {
    const baseParsed = new URL(cleanBase);
    const resolved = new URL(trimmed, `${baseParsed.origin}/`);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    if (resolved.origin !== baseParsed.origin) return null;
    return resolved.href;
  } catch {
    return null;
  }
}

export function bytesToDataUrl(bytes, mediaType) {
  const cleanType = normaliseIconMediaType(mediaType);
  if (!cleanType) return null;
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (view.byteLength === 0 || view.byteLength > MAX_ICON_BYTES) return null;
  let base64 = "";
  if (typeof Buffer !== "undefined") {
    base64 = Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("base64");
  } else if (typeof globalThis.btoa === "function") {
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < view.length; i += chunkSize) {
      binary += String.fromCharCode(...view.subarray(i, i + chunkSize));
    }
    base64 = globalThis.btoa(binary);
  } else {
    return null;
  }
  return `data:${cleanType};base64,${base64}`;
}

export function createProjectIconCache({
  fetchImpl = globalThis.fetch,
  createObjectUrl = typeof globalThis.URL?.createObjectURL === "function"
    ? (blob) => globalThis.URL.createObjectURL(blob)
    : null,
  revokeObjectUrl = typeof globalThis.URL?.revokeObjectURL === "function"
    ? (url) => globalThis.URL.revokeObjectURL(url)
    : null,
  maxBytes = MAX_ICON_BYTES,
} = {}) {
  const entries = new Map();
  const inFlight = new Map();
  const projectSeq = new Map();
  let generation = 0;

  function bumpProjectSeq(key) {
    const next = (projectSeq.get(key) ?? 0) + 1;
    projectSeq.set(key, next);
    return next;
  }

  function safeRevoke(url) {
    if (!url || typeof revokeObjectUrl !== "function") return;
    try {
      revokeObjectUrl(url);
    } catch {
      // Ignore revoke errors during teardown.
    }
  }

  function snapshot() {
    const out = {};
    for (const [key, entry] of entries) {
      out[key] = { ...entry };
    }
    return out;
  }

  function remove(project) {
    const key = parseProjectKey(project)?.key ?? null;
    if (!key) return false;
    bumpProjectSeq(key);
    const existing = entries.get(key);
    if (!existing) return false;
    safeRevoke(existing.objectUrl);
    entries.delete(key);
    return true;
  }

  function clear() {
    generation += 1;
    inFlight.clear();
    projectSeq.clear();
    for (const entry of entries.values()) {
      safeRevoke(entry.objectUrl);
    }
    entries.clear();
  }

  async function ensure({ baseUrl, token, project, iconUrl, iconEtag, signal } = {}) {
    const key = parseProjectKey(project)?.key ?? null;
    if (!key) return { changed: false, entry: null };

    const cleanIconUrl = typeof iconUrl === "string" && iconUrl.trim() ? iconUrl.trim() : null;
    const cleanEtag = typeof iconEtag === "string" && iconEtag.trim() ? iconEtag.trim() : null;

    if (!cleanIconUrl || !cleanEtag) {
      const removed = remove(key);
      return { changed: removed, entry: null };
    }

    const existing = entries.get(key);
    if (existing && existing.iconEtag === cleanEtag && existing.iconUrl === cleanIconUrl) {
      bumpProjectSeq(key);
      return { changed: false, entry: existing };
    }

    if (!token || typeof fetchImpl !== "function") {
      return { changed: false, entry: existing ?? null };
    }

    const resolvedUrl = resolveIconUrl(baseUrl, cleanIconUrl);
    if (!resolvedUrl) {
      return { changed: false, entry: existing ?? null };
    }

    const flightKey = `${key}\0${cleanEtag}`;
    const existingFlight = inFlight.get(flightKey);
    if (
      existingFlight &&
      projectSeq.get(key) === existingFlight.seq &&
      !existingFlight.signal?.aborted
    ) {
      return existingFlight.promise;
    }

    const currentGen = generation;
    const mySeq = bumpProjectSeq(key);
    const isCurrent = () =>
      currentGen === generation && projectSeq.get(key) === mySeq && !signal?.aborted;

    const promise = (async () => {
      try {
        const response = await fetchImpl(resolvedUrl, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: ALLOWED_ICON_MEDIA_TYPES.join(", "),
          },
          signal,
        });
        if (!isCurrent()) {
          return { changed: false, entry: null };
        }
        if (!response.ok) {
          return { changed: false, entry: entries.get(key) ?? null };
        }
        const mediaType = normaliseIconMediaType(response.headers?.get?.("content-type"));
        if (!mediaType) {
          return { changed: false, entry: entries.get(key) ?? null };
        }
        const buffer = await response.arrayBuffer();
        if (!isCurrent()) {
          return { changed: false, entry: null };
        }
        const bytes = new Uint8Array(buffer);
        if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
          return { changed: false, entry: entries.get(key) ?? null };
        }
        const dataUrl = bytesToDataUrl(bytes, mediaType);
        if (!dataUrl) {
          return { changed: false, entry: entries.get(key) ?? null };
        }
        if (!isCurrent()) {
          return { changed: false, entry: null };
        }
        let objectUrl = null;
        if (typeof createObjectUrl === "function" && typeof Blob === "function") {
          try {
            objectUrl = createObjectUrl(new Blob([bytes], { type: mediaType }));
          } catch {
            objectUrl = null;
          }
        }
        if (!isCurrent()) {
          safeRevoke(objectUrl);
          return { changed: false, entry: null };
        }
        const prev = entries.get(key);
        if (prev?.objectUrl && prev.objectUrl !== objectUrl) {
          safeRevoke(prev.objectUrl);
        }
        const nextEntry = {
          project: key,
          iconUrl: cleanIconUrl,
          iconEtag: cleanEtag,
          mediaType,
          objectUrl,
          dataUrl,
        };
        entries.set(key, nextEntry);
        return { changed: true, entry: nextEntry };
      } catch {
        return { changed: false, entry: entries.get(key) ?? null };
      } finally {
        if (inFlight.get(flightKey)?.seq === mySeq) {
          inFlight.delete(flightKey);
        }
      }
    })();

    inFlight.set(flightKey, { promise, seq: mySeq, signal });
    return promise;
  }

  return {
    get: (project) => {
      const key = parseProjectKey(project)?.key ?? null;
      return key ? entries.get(key) ?? null : null;
    },
    keys: () => Array.from(entries.keys()),
    snapshot,
    ensure,
    remove,
    clear,
    size: () => entries.size,
  };
}

const DEFAULT_BACKOFF_BASE_MS = 1000;
const DEFAULT_BACKOFF_MAX_MS = 30000;
const DEFAULT_REFRESH_DEBOUNCE_MS = 150;

export function parseProjectKey(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!PROJECT_KEY_PATTERN.test(trimmed)) return null;
  const slash = trimmed.indexOf("/");
  return {
    owner: trimmed.slice(0, slash),
    repo: trimmed.slice(slash + 1),
    key: trimmed,
  };
}

export function normaliseBaseUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function backoffDelayMs(
  attempt,
  baseMs = DEFAULT_BACKOFF_BASE_MS,
  maxMs = DEFAULT_BACKOFF_MAX_MS,
) {
  const safeAttempt = Math.max(0, Math.floor(Number(attempt) || 0));
  const delay = baseMs * (2 ** Math.min(safeAttempt, 16));
  return Math.min(maxMs, delay);
}

/**
 * Create an incremental Server-Sent Events parser.
 * Ignores comment lines (keep-alive pings) and emits completed frames.
 */
export function createSseParser(onFrame) {
  let buffer = "";
  let eventType = "message";
  let eventId = null;
  let retryMs = null;
  let dataLines = [];

  function flush() {
    if (dataLines.length === 0 && eventId === null && retryMs === null) {
      eventType = "message";
      return;
    }
    const rawData = dataLines.join("\n");
    let parsedData = rawData;
    if (rawData) {
      try {
        parsedData = JSON.parse(rawData);
      } catch {
        parsedData = rawData;
      }
    }
    const frame = {
      id: eventId,
      event: eventType || "message",
      data: parsedData,
      rawData,
      retry: retryMs,
    };
    eventType = "message";
    eventId = null;
    retryMs = null;
    dataLines = [];
    onFrame(frame);
  }

  function processLine(line) {
    if (line === "") {
      flush();
      return;
    }
    if (line.startsWith(":")) {
      return;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "data") {
      dataLines.push(value);
    } else if (field === "event") {
      eventType = value || "message";
    } else if (field === "id") {
      if (isValidEventId(value)) eventId = value;
    } else if (field === "retry") {
      if (/^\d+$/.test(value)) retryMs = Number.parseInt(value, 10);
    }
  }

  return {
    feed(chunk) {
      if (typeof chunk !== "string" || !chunk) return;
      buffer += chunk;
      let start = 0;
      for (let i = 0; i < buffer.length; i++) {
        const ch = buffer.charCodeAt(i);
        if (ch === 10 || ch === 13) {
          processLine(buffer.slice(start, i));
          if (ch === 13 && buffer.charCodeAt(i + 1) === 10) i++;
          start = i + 1;
        }
      }
      buffer = buffer.slice(start);
    },
    end() {
      if (buffer.length > 0) {
        processLine(buffer);
        buffer = "";
      }
      flush();
    },
  };
}

export function parseSseText(text) {
  const frames = [];
  const parser = createSseParser((frame) => frames.push(frame));
  parser.feed(text);
  parser.end();
  return frames;
}

function safeStorage(kind) {
  try {
    const store = globalThis[kind];
    return store && typeof store.getItem === "function" ? store : null;
  } catch {
    return null;
  }
}

const ORCHESTRATOR_TITLE_PREFIX_RE = /^(.+?)\s+Orchestrator$/i;
const GENERIC_PATH_SEGMENTS = new Set([
  "",
  "home",
  "users",
  "var",
  "opt",
  "srv",
  "tmp",
  "src",
  "app",
  "workspace",
  "workspaces",
  "projects",
  "repositories",
  "repo",
  "repos",
  ".worktrees",
  ".base",
  ".data",
]);

function stripGitSuffix(segment) {
  return typeof segment === "string" ? segment.replace(/\.git$/i, "") : "";
}

/**
 * Extract an `<owner>/<repo>` project key from a local repository, worktree,
 * or git remote path when possible.
 */
export function extractProjectKeyFromPath(pathValue) {
  if (typeof pathValue !== "string") return null;
  const trimmed = pathValue.trim();
  if (!trimmed) return null;

  const direct = parseProjectKey(stripGitSuffix(trimmed));
  if (direct) return direct.key;

  const normalised = trimmed.replaceAll("\\", "/");

  // `.worktrees/<owner>/<task>/<repo>` (including `.worktrees/<owner>/.base/<repo>`)
  const worktreeMatch = normalised.match(/(?:^|\/)\.worktrees\/([^/]+)\/[^/]+\/([^/]+)(?:\/|$)/);
  if (worktreeMatch) {
    const parsed = parseProjectKey(`${worktreeMatch[1]}/${stripGitSuffix(worktreeMatch[2])}`);
    if (parsed) return parsed.key;
  }

  // `repositories/<owner>/<repo>` (excluding `.worktrees` and `.data`)
  const repoDirMatch = normalised.match(
    /(?:^|\/)repositories\/(?!\.worktrees(?:\/|$)|\.data(?:\/|$))([^/]+)\/([^/]+)(?:\/|$)/,
  );
  if (repoDirMatch) {
    const parsed = parseProjectKey(`${repoDirMatch[1]}/${stripGitSuffix(repoDirMatch[2])}`);
    if (parsed) return parsed.key;
  }

  // Git remote URLs such as `https://github.com/<owner>/<repo>.git` or `git@github.com:<owner>/<repo>.git`
  const remoteMatch = normalised.match(/(?:github\.com|gitlab\.com|bitbucket\.org)[:/]([^/]+)\/([^/]+?)(?:\.git)?(?:\/|$)/i);
  if (remoteMatch) {
    const parsed = parseProjectKey(`${remoteMatch[1]}/${stripGitSuffix(remoteMatch[2])}`);
    if (parsed) return parsed.key;
  }

  return null;
}

/**
 * Extract the project or repository name prefix from an orchestrator thread title
 * such as `t3-custom-frontend Orchestrator`.
 */
export function extractOrchestratorProjectName(title) {
  if (typeof title !== "string") return null;
  const match = title.trim().match(ORCHESTRATOR_TITLE_PREFIX_RE);
  if (!match) return null;
  const prefix = match[1].trim();
  return prefix.length > 0 ? prefix : null;
}

function normaliseProjectSlug(value) {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function pathBasename(pathValue) {
  if (typeof pathValue !== "string") return null;
  const segments = pathValue.trim().replaceAll("\\", "/").split("/").filter(Boolean);
  if (segments.length === 0) return null;
  const last = stripGitSuffix(segments[segments.length - 1]);
  if (!last || GENERIC_PATH_SEGMENTS.has(last.toLowerCase())) return null;
  return last;
}

function normaliseKnownProjectKeys(knownProjects) {
  if (!Array.isArray(knownProjects)) return [];
  const seen = new Set();
  const keys = [];
  for (const entry of knownProjects) {
    const raw = typeof entry === "string" ? entry : entry?.key;
    const parsed = parseProjectKey(raw ?? "");
    if (!parsed) continue;
    const lower = parsed.key.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    keys.push(parsed.key);
  }
  return keys;
}

/**
 * Resolve the active Momento `<owner>/<repo>` project key from active thread/project
 * metadata and Momento's known project list. Returns `null` for Inbox / projectless
 * threads or when no tracked Momento project matches.
 */
export function resolveActiveMomentoProject(
  context,
  knownProjects = [],
  { knownProjectsLoaded = false } = {},
) {
  if (!context || typeof context !== "object") return null;

  const knownKeys = normaliseKnownProjectKeys(knownProjects);
  const byExactLower = new Map();
  const byRepoLower = new Map();
  const byRepoSlug = new Map();
  for (const key of knownKeys) {
    const parsed = parseProjectKey(key);
    if (!parsed) continue;
    byExactLower.set(key.toLowerCase(), key);

    const repoLower = parsed.repo.toLowerCase();
    const repoMatches = byRepoLower.get(repoLower) ?? [];
    repoMatches.push(key);
    byRepoLower.set(repoLower, repoMatches);

    const slug = normaliseProjectSlug(parsed.repo);
    if (slug) {
      const slugMatches = byRepoSlug.get(slug) ?? [];
      slugMatches.push(key);
      byRepoSlug.set(slug, slugMatches);
    }
  }

  const orchestratorPrefix = extractOrchestratorProjectName(context.threadTitle ?? context.title);

  // 1. Direct `<owner>/<repo>` candidates from explicit keys, paths, or orchestrator title.
  const directCandidates = [
    parseProjectKey(context.projectKey ?? "")?.key ?? null,
    parseProjectKey(context.repo ?? "")?.key ?? null,
    parseProjectKey(context.projectName ?? "")?.key ?? null,
    extractProjectKeyFromPath(context.workspaceRoot),
    extractProjectKeyFromPath(context.worktreePath),
    extractProjectKeyFromPath(context.cwd),
    extractProjectKeyFromPath(context.repo),
    parseProjectKey(orchestratorPrefix ?? "")?.key ?? null,
  ].filter(Boolean);

  for (const candidate of directCandidates) {
    if (knownKeys.length > 0) {
      const matched = byExactLower.get(candidate.toLowerCase());
      if (matched) return matched;
    } else if (!knownProjectsLoaded) {
      return candidate;
    }
  }

  // 2. Match repo / project names against known Momento projects.
  if (knownKeys.length === 0) return null;

  const nameCandidates = [];
  const pushName = (value) => {
    if (typeof value !== "string") return;
    const trimmed = stripGitSuffix(value.trim());
    if (trimmed) nameCandidates.push(trimmed);
  };

  pushName(context.projectName);
  pushName(context.repo);
  pushName(orchestratorPrefix);
  pushName(pathBasename(context.workspaceRoot));
  pushName(pathBasename(context.worktreePath));
  pushName(pathBasename(context.cwd));

  if (typeof context.breadcrumbText === "string" && context.breadcrumbText.trim()) {
    for (const part of context.breadcrumbText.split(/(?:\s+\/\s+|[›>|·•\n])+/)) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const directInBreadcrumb = parseProjectKey(trimmed);
      if (directInBreadcrumb) {
        const matched = byExactLower.get(directInBreadcrumb.key.toLowerCase());
        if (matched) return matched;
      }
      pushName(trimmed);
    }
  }

  for (const candidate of nameCandidates) {
    const exactRepo = byRepoLower.get(candidate.toLowerCase());
    if (exactRepo && exactRepo.length === 1) return exactRepo[0];
  }

  for (const candidate of nameCandidates) {
    const slug = normaliseProjectSlug(candidate);
    if (!slug) continue;
    const slugMatch = byRepoSlug.get(slug);
    if (slugMatch && slugMatch.length === 1) return slugMatch[0];
  }

  return null;
}

/**
 * Exchange Tailscale identity for a short-lived multi-project Momento widget token.
 * Uses `credentials: "omit"` (ADR 0029, zero cookies/CSRF) and returns token metadata
 * to be held strictly in memory.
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
    throw new Error("Momento auto-connect returned an empty widget token");
  }
  return {
    token: rawToken,
    tokenId: typeof data.token_id === "string" ? data.token_id : null,
    principalId: typeof data.principal_id === "string" ? data.principal_id : null,
    scope: typeof data.scope === "string" ? data.scope : "widget",
    project: data.project ?? null,
    expiresAt: typeof data.expires_at === "string" ? data.expires_at : null,
  };
}

export function readMomentoConfig(
  localStore = safeStorage("localStorage"),
  sessionStore = safeStorage("sessionStorage"),
) {
  const hostDefaults = globalThis.__t3MomentoConfig ?? null;
  let baseUrl = normaliseBaseUrl(hostDefaults?.baseUrl ?? "") ?? DEFAULT_MOMENTO_BASE_URL;
  let baseUrlOverride = false;
  let project = parseProjectKey(hostDefaults?.project ?? "")?.key ?? null;
  let projectMode = project ? "manual" : "auto";
  let expanded = false;
  let token = typeof hostDefaults?.token === "string" ? hostDefaults.token.trim() : "";

  try {
    const raw = localStore?.getItem(CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        const savedUrl = normaliseBaseUrl(parsed.baseUrl ?? "");
        if (savedUrl) {
          baseUrl = savedUrl;
          baseUrlOverride = savedUrl !== DEFAULT_MOMENTO_BASE_URL;
        }
        if (parsed.projectMode === "auto") {
          projectMode = "auto";
          project = null;
        } else if (parsed.projectMode === "manual") {
          projectMode = "manual";
          project = parsed.project === null ? null : parseProjectKey(parsed.project ?? "")?.key ?? null;
        } else if (parsed.project === null) {
          project = null;
        } else {
          const savedProject = parseProjectKey(parsed.project ?? "");
          if (savedProject) {
            project = savedProject.key;
            projectMode = "manual";
          }
        }
        if (typeof parsed.expanded === "boolean") expanded = parsed.expanded;
      }
    }
  } catch {
    // Ignore malformed saved configuration.
  }

  try {
    const savedToken = sessionStore?.getItem(TOKEN_STORAGE_KEY);
    if (typeof savedToken === "string" && savedToken.trim()) {
      token = savedToken.trim();
    }
  } catch {
    // Ignore inaccessible session storage.
  }

  return {
    baseUrl,
    baseUrlOverride,
    project,
    projectMode,
    token,
    authMode: token ? "manual" : "auto",
    expanded,
  };
}

export function writeMomentoConfig(
  { baseUrl, project, projectMode, token, expanded },
  localStore = safeStorage("localStorage"),
  sessionStore = safeStorage("sessionStorage"),
) {
  const cleanUrl = normaliseBaseUrl(baseUrl ?? "");
  const cleanMode = projectMode === "manual" ? "manual" : "auto";
  const cleanProject = cleanMode === "manual" && project ? parseProjectKey(project)?.key ?? null : null;
  try {
    localStore?.setItem(
      CONFIG_STORAGE_KEY,
      JSON.stringify({
        baseUrl: cleanUrl,
        project: cleanProject,
        projectMode: cleanMode,
        expanded: Boolean(expanded),
      }),
    );
  } catch {
    // Storage restrictions affect persistence only.
  }
  if (typeof token === "string") {
    try {
      const trimmed = token.trim();
      if (trimmed) sessionStore?.setItem(TOKEN_STORAGE_KEY, trimmed);
      else sessionStore?.removeItem(TOKEN_STORAGE_KEY);
    } catch {
      // Session storage may be unavailable.
    }
  }
}

export function clearMomentoConfig(
  localStore = safeStorage("localStorage"),
  sessionStore = safeStorage("sessionStorage"),
) {
  try {
    localStore?.removeItem(CONFIG_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
  try {
    sessionStore?.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function formatIssueRef(value, fallbackId) {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object") {
    if (typeof value.ref === "string") return value.ref;
    if (typeof value.id === "string") return value.id;
  }
  return fallbackId ?? "";
}

export function normaliseSnapshot(raw, project = null) {
  if (!raw || typeof raw !== "object") {
    return {
      mode: project ? "project" : "inbox",
      project: project ?? null,
      generatedAt: null,
      summary: {
        activeWorkers: 0,
        inProgress: 0,
        inReview: 0,
        blocked: 0,
        blockedOnOwner: 0,
        deferred: 0,
        readyTodo: 0,
        stale: 0,
      },
      workers: [],
      issues: [],
      blockedIssues: [],
      projects: [],
    };
  }

  // Project mode: GET /api/v1/projects/{owner}/{repo}/orchestrator-status
  if (raw.summary && Array.isArray(raw.workers) && Array.isArray(raw.issues)) {
    const issues = raw.issues.map((item) => ({
      issueId: item.issue_id ?? item.id ?? "",
      ref: formatIssueRef(item.ref, item.issue_id ?? item.id),
      title: String(item.title ?? ""),
      status: String(item.status ?? ""),
      priority: String(item.priority ?? ""),
      assignee: item.assignee ?? null,
      owner: item.owner ?? null,
      progress: typeof item.progress === "number" ? item.progress : null,
      etaAt: item.eta_at ?? item.etaAt ?? item.target_at ?? item.due_at ?? item.lease?.expires_at ?? null,
      description: typeof item.description === "string" && item.description.trim() ? item.description.trim() : null,
      notes: typeof item.notes === "string" && item.notes.trim()
        ? item.notes.trim()
        : typeof item.status_note === "string" && item.status_note.trim()
          ? item.status_note.trim()
          : typeof item.next_step === "string" && item.next_step.trim()
            ? item.next_step.trim()
            : null,
      url: typeof item.url === "string" && item.url.trim() ? item.url.trim() : null,
      prUrl: typeof item.pr_url === "string" && item.pr_url.trim()
        ? item.pr_url.trim()
        : typeof item.pull_request_url === "string" && item.pull_request_url.trim()
          ? item.pull_request_url.trim()
          : null,
      updatedAt: item.updated_at ?? null,
      revision: typeof item.revision === "number" ? item.revision : null,
      lease: item.lease
        ? {
            leaseId: item.lease.lease_id ?? item.lease.id ?? "",
            principal: item.lease.principal ?? "",
            fence: typeof item.lease.fence === "number" ? item.lease.fence : null,
            heartbeatAt: item.lease.heartbeat_at ?? null,
            expiresAt: item.lease.expires_at ?? null,
            t3ThreadLink: item.lease.t3_thread_link ?? null,
          }
        : null,
      staleness: {
        isStale: Boolean(item.staleness?.is_stale),
        reason: item.staleness?.stale_reason ?? null,
        seconds: typeof item.staleness?.stale_seconds === "number" ? item.staleness.stale_seconds : null,
      },
    }));

    const workers = raw.workers.map((worker) => {
      const linkedIssue = worker.issue_id
        ? issues.find((issue) => issue.issueId === worker.issue_id)
        : null;
      return {
        principal: String(worker.principal ?? ""),
        agentSessionId: worker.agent_session_id ?? null,
        provider: worker.provider ?? null,
        model: worker.model ?? null,
        runtimeLabel: worker.runtime_label ?? null,
        t3ThreadLink: worker.t3_thread_link ?? null,
        lastHeartbeatAt: worker.last_heartbeat_at ?? null,
        expiresAt: worker.expires_at ?? null,
        issueId: worker.issue_id ?? null,
        issueRef: formatIssueRef(worker.issue_ref, worker.issue_id),
        issueTitle: worker.issue_title ?? null,
        issueStatus: worker.issue_status ?? null,
        progress: typeof worker.progress === "number" ? worker.progress : null,
        leaseId: linkedIssue?.lease?.leaseId ?? null,
        leaseFence: linkedIssue?.lease?.fence ?? null,
        staleness: {
          isStale: Boolean(worker.staleness?.is_stale),
          reason: worker.staleness?.stale_reason ?? null,
          seconds: typeof worker.staleness?.stale_seconds === "number" ? worker.staleness.stale_seconds : null,
        },
      };
    });

    const blockedIssues = issues.filter((issue) => issue.status === "blocked_on_owner");
    return {
      mode: "project",
      project: raw.project ?? project ?? null,
      iconUrl: typeof raw.icon_url === "string" && raw.icon_url.trim() ? raw.icon_url.trim() : null,
      iconEtag: typeof raw.icon_etag === "string" && raw.icon_etag.trim() ? raw.icon_etag.trim() : null,
      generatedAt: raw.generated_at ?? null,
      summary: {
        activeWorkers: Number(raw.summary.active_worker_count ?? workers.length),
        inProgress: Number(raw.summary.in_progress_count ?? 0),
        inReview: Number(raw.summary.in_review_count ?? 0),
        blocked: Number(raw.summary.blocked_count ?? 0),
        blockedOnOwner: Number(raw.summary.blocked_on_owner_count ?? blockedIssues.length),
        deferred: Number(raw.summary.deferred_count ?? 0),
        readyTodo: Number(raw.summary.ready_todo_count ?? 0),
        stale: Number(raw.summary.stale_count ?? 0),
      },
      workers,
      issues,
      blockedIssues,
      projects: [],
    };
  }

  // Global Inbox mode: GET /api/v1/work/dashboard
  const panelItems = (panel) => {
    if (Array.isArray(panel)) return panel;
    if (panel && typeof panel === "object" && Array.isArray(panel.items)) return panel.items;
    return [];
  };
  const panelTotal = (panel) => {
    if (panel && typeof panel === "object" && !Array.isArray(panel) && typeof panel.total === "number") {
      return panel.total;
    }
    if (Array.isArray(panel)) return panel.length;
    return null;
  };

  const projects = Array.isArray(raw.projects) ? raw.projects : [];
  const totals = raw.statuses ?? raw.totals ?? raw.ongoing ?? {};
  const staleItems = panelItems(raw.stale);
  const staleIds = new Set(
    staleItems
      .map((item) => item?.id ?? item?.issue_id ?? "")
      .filter(Boolean),
  );
  const rawIssues = [
    ...panelItems(raw.needs_input),
    ...panelItems(raw.blocked_on_owner),
    ...panelItems(raw.in_progress),
    ...panelItems(raw.in_review),
    ...panelItems(raw.blocked),
    ...staleItems,
    ...panelItems(raw.ready),
    ...panelItems(raw.deferred),
    ...panelItems(raw.issues),
  ];
  const seenIds = new Set();
  const issues = [];
  for (const item of rawIssues) {
    const id = item?.id ?? item?.issue_id ?? "";
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    issues.push({
      issueId: id,
      project: item.project ?? null,
      ref: formatIssueRef(item.ref, id),
      title: String(item.title ?? ""),
      status: String(item.status ?? ""),
      priority: String(item.priority ?? ""),
      assignee: item.assignee ?? null,
      owner: item.owner ?? null,
      progress: typeof item.progress === "number" ? item.progress : null,
      updatedAt: item.last_activity_at ?? item.updated_at ?? null,
      revision: typeof item.revision === "number" ? item.revision : null,
      lease: null,
      staleness: {
        isStale: Boolean(item.staleness?.is_stale) || staleIds.has(id),
        reason: item.staleness?.stale_reason ?? null,
        seconds: typeof item.staleness?.stale_seconds === "number" ? item.staleness.stale_seconds : null,
      },
    });
  }
  const blockedIssues = issues.filter((issue) => issue.status === "blocked_on_owner");
  const inProgressCount = Number(totals.in_progress ?? panelTotal(raw.in_progress) ?? 0);
  return {
    mode: "inbox",
    project: null,
    generatedAt: raw.reported_at ?? raw.generated_at ?? null,
    summary: {
      activeWorkers: inProgressCount,
      inProgress: inProgressCount,
      inReview: Number(totals.in_review ?? 0),
      blocked: Number(totals.blocked ?? panelTotal(raw.blocked) ?? 0),
      blockedOnOwner: Number(totals.blocked_on_owner ?? panelTotal(raw.needs_input) ?? blockedIssues.length),
      deferred: Number(totals.deferred ?? panelTotal(raw.deferred) ?? 0),
      readyTodo: Number(panelTotal(raw.ready) ?? raw.ready_count ?? 0),
      stale: Number(panelTotal(raw.stale) ?? 0),
    },
    workers: [],
    issues,
    blockedIssues,
    projects: projects.map((entry) => ({
      key: String(entry.key ?? ""),
      percent: typeof entry.percent === "number" ? entry.percent : null,
      statuses: entry.statuses ?? {},
      iconUrl: typeof entry.icon_url === "string" && entry.icon_url.trim() ? entry.icon_url.trim() : null,
      iconEtag: typeof entry.icon_etag === "string" && entry.icon_etag.trim() ? entry.icon_etag.trim() : null,
    })),
  };
}

function readOptionalInt(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return Number.NaN;
  return value;
}

export function validateMutation(action, payload) {
  if (!ALLOWED_MUTATIONS.includes(action)) {
    return { ok: false, error: `Unsupported action: ${String(action)}` };
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "Mutation payload must be an object" };
  }

  const idempotencyKey = payload.idempotencyKey ?? payload.idempotency_key;
  if (idempotencyKey !== undefined && (typeof idempotencyKey !== "string" || !idempotencyKey.trim())) {
    return { ok: false, error: "idempotencyKey must be a non-empty string" };
  }

  const expectedRevision = readOptionalInt(payload.expectedRevision ?? payload.expected_revision);
  if (Number.isNaN(expectedRevision)) {
    return { ok: false, error: "expectedRevision must be a non-negative integer" };
  }

  if (action === "release") {
    const leaseId = String(payload.leaseId ?? payload.lease_id ?? "").trim();
    if (!UUID_PATTERN.test(leaseId)) {
      return { ok: false, error: "release requires a valid leaseId UUID" };
    }
    const fence = readOptionalInt(payload.fence);
    if (Number.isNaN(fence)) {
      return { ok: false, error: "fence must be a non-negative integer" };
    }
    const issueId = payload.issueId ?? payload.issue_id;
    if (issueId !== undefined && !ISSUE_ID_PATTERN.test(String(issueId))) {
      return { ok: false, error: "issueId must match mo-<id>" };
    }
    const note = payload.note !== undefined ? String(payload.note) : undefined;
    return {
      ok: true,
      value: {
        action,
        leaseId,
        fence,
        issueId: issueId ? String(issueId) : null,
        note,
        idempotencyKey: idempotencyKey?.trim() ?? null,
      },
    };
  }

  const issueId = String(payload.issueId ?? payload.issue_id ?? "").trim();
  if (!ISSUE_ID_PATTERN.test(issueId)) {
    return { ok: false, error: `${action} requires a valid issueId (mo-<id>)` };
  }

  if (action === "answer") {
    const decision = typeof payload.decision === "string" ? payload.decision.trim() : "";
    if (!decision) {
      return { ok: false, error: "answer requires a non-empty decision" };
    }
    const evidence = typeof payload.evidence === "string" && payload.evidence.trim()
      ? payload.evidence.trim()
      : undefined;
    return {
      ok: true,
      value: {
        action,
        issueId,
        expectedRevision,
        decision,
        evidence,
        idempotencyKey: idempotencyKey?.trim() ?? null,
      },
    };
  }

  if (action === "nudge") {
    const body = typeof payload.body === "string" ? payload.body.trim() : "";
    const message = body || "Status check requested from T3 live bar.";
    return {
      ok: true,
      value: {
        action,
        issueId,
        body: message,
        idempotencyKey: idempotencyKey?.trim() ?? null,
      },
    };
  }

  if (action === "claim") {
    const ttlMinutes = readOptionalInt(payload.ttlMinutes ?? payload.ttl_minutes);
    if (Number.isNaN(ttlMinutes)) {
      return { ok: false, error: "ttlMinutes must be a non-negative integer" };
    }
    return {
      ok: true,
      value: {
        action,
        issueId,
        expectedRevision,
        ttlMinutes,
        sessionId: typeof payload.sessionId === "string" ? payload.sessionId : undefined,
        t3ThreadLink: typeof payload.t3ThreadLink === "string" ? payload.t3ThreadLink : undefined,
        eta: typeof payload.eta === "string" ? payload.eta : undefined,
        idempotencyKey: idempotencyKey?.trim() ?? null,
      },
    };
  }

  if (action === "unpark") {
    const to = typeof payload.to === "string" && payload.to.trim() ? payload.to.trim() : "todo";
    return {
      ok: true,
      value: {
        action,
        issueId,
        expectedRevision,
        to,
        idempotencyKey: idempotencyKey?.trim() ?? null,
      },
    };
  }

  // action === "transition"
  const to = typeof payload.to === "string" ? payload.to.trim() : "";
  if (!to) {
    return { ok: false, error: "transition requires a target status in `to`" };
  }
  const extra = {};
  for (const field of [
    "owner",
    "eta",
    "pr_url",
    "reason",
    "owner_question",
    "evidence",
    "fence",
    "parked_by",
    "resume_condition",
    "defer_reason",
  ]) {
    if (payload[field] !== undefined) extra[field] = payload[field];
  }
  return {
    ok: true,
    value: {
      action,
      issueId,
      expectedRevision,
      to,
      extra,
      idempotencyKey: idempotencyKey?.trim() ?? null,
    },
  };
}

function makeIdempotencyKey() {
  if (globalThis.crypto?.randomUUID) {
    return `t3-bar-${globalThis.crypto.randomUUID()}`;
  }
  return `t3-bar-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

async function readJsonResponse(response) {
  const text = await response.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { message: text };
    }
  }
  if (!response.ok) {
    const detail = parsed?.error?.message ?? parsed?.message ?? `HTTP ${response.status}`;
    const err = new Error(detail);
    err.status = response.status;
    err.body = parsed;
    if (typeof parsed?.error?.code === "string" && parsed.error.code) {
      err.code = parsed.error.code;
    } else if (response.status === 409) {
      err.code = "conflict";
    }
    throw err;
  }
  return parsed;
}

export async function executeMomentoMutation({
  baseUrl,
  token,
  action,
  payload,
  fetchImpl = globalThis.fetch,
}) {
  const cleanUrl = normaliseBaseUrl(baseUrl);
  if (!cleanUrl) throw new Error("Momento base URL is not configured");
  if (!token) throw new Error("Momento widget token is not configured");
  if (typeof fetchImpl !== "function") throw new Error("Fetch API is unavailable");

  const validation = validateMutation(action, payload);
  if (!validation.ok) throw new Error(validation.error);
  const input = validation.value;

  const baseHeaders = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
    "Momento-Schema-Version": "3",
  };

  async function fetchIssueDetails(issueId) {
    const response = await fetchImpl(`${cleanUrl}/api/v1/issues/${encodeURIComponent(issueId)}`, {
      method: "GET",
      headers: baseHeaders,
    });
    return readJsonResponse(response);
  }

  function extractIssueRevision(detail, issueId) {
    const candidate = detail?.issue?.revision ?? detail?.revision;
    if (typeof candidate === "number" && Number.isFinite(candidate) && Number.isInteger(candidate) && candidate >= 0) {
      return candidate;
    }
    throw new Error(`Unable to determine revision for issue ${issueId}`);
  }

  let endpoint = "";
  let body = {};

  if (input.action === "transition" || input.action === "unpark") {
    let expectedRevision = input.expectedRevision;
    if (expectedRevision === null) {
      const detail = await fetchIssueDetails(input.issueId);
      expectedRevision = extractIssueRevision(detail, input.issueId);
    }
    endpoint = `/api/v1/issues/${encodeURIComponent(input.issueId)}/transition`;
    body = {
      expected_revision: expectedRevision,
      to: input.to,
      ...(input.extra ?? {}),
    };
  } else if (input.action === "claim") {
    endpoint = `/api/v1/issues/${encodeURIComponent(input.issueId)}/claim`;
    body = {};
    if (input.expectedRevision !== null) body.expected_revision = input.expectedRevision;
    if (input.ttlMinutes !== null) body.ttl_minutes = input.ttlMinutes;
    if (input.sessionId) body.session_id = input.sessionId;
    if (input.t3ThreadLink) body.t3_thread_link = input.t3ThreadLink;
    if (input.eta) body.eta = input.eta;
  } else if (input.action === "answer") {
    let expectedRevision = input.expectedRevision;
    if (expectedRevision === null) {
      const detail = await fetchIssueDetails(input.issueId);
      expectedRevision = extractIssueRevision(detail, input.issueId);
    }
    endpoint = `/api/v1/issues/${encodeURIComponent(input.issueId)}/answer`;
    body = {
      expected_revision: expectedRevision,
      decision: input.decision,
    };
    if (input.evidence) body.evidence = input.evidence;
  } else if (input.action === "nudge") {
    endpoint = `/api/v1/issues/${encodeURIComponent(input.issueId)}/comments`;
    body = {
      body: `[nudge] ${input.body}`,
      kind: "reply",
    };
  } else if (input.action === "release") {
    let fence = input.fence;
    if (fence === null && input.issueId) {
      const issue = await fetchIssueDetails(input.issueId);
      fence = issue?.lease?.fence ?? issue?.active_lease?.fence ?? null;
    }
    if (fence === null) {
      throw new Error("release requires a lease fence");
    }
    endpoint = `/api/v1/leases/${encodeURIComponent(input.leaseId)}/release`;
    body = { fence };
    if (input.note) body.note = input.note;
  }

  const response = await fetchImpl(`${cleanUrl}${endpoint}`, {
    method: "POST",
    headers: {
      ...baseHeaders,
      "Content-Type": "application/json",
      "Idempotency-Key": input.idempotencyKey ?? makeIdempotencyKey(),
    },
    body: JSON.stringify(body),
  });
  return readJsonResponse(response);
}

const utf8Encoder = new TextEncoder();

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

function assertWidgetStateClientConfig({ baseUrl, token, fetchImpl }) {
  const cleanUrl = normaliseBaseUrl(baseUrl);
  if (!cleanUrl) throw new Error("Momento base URL is not configured");
  if (!token) throw new Error("Momento widget token is not configured");
  if (typeof fetchImpl !== "function") throw new Error("Fetch API is unavailable");
  return cleanUrl;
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

export function createMomentoStore({
  fetchImpl = globalThis.fetch,
  documentImpl = globalThis.document ?? null,
  localStorageImpl = safeStorage("localStorage"),
  sessionStorageImpl = safeStorage("sessionStorage"),
  scheduleTimeout = globalThis.setTimeout?.bind(globalThis),
  clearScheduledTimeout = globalThis.clearTimeout?.bind(globalThis),
  now = () => Date.now(),
  createObjectUrl = typeof globalThis.URL?.createObjectURL === "function"
    ? (blob) => globalThis.URL.createObjectURL(blob)
    : null,
  revokeObjectUrl = typeof globalThis.URL?.revokeObjectURL === "function"
    ? (url) => globalThis.URL.revokeObjectURL(url)
    : null,
  backoffBaseMs = DEFAULT_BACKOFF_BASE_MS,
  backoffMaxMs = DEFAULT_BACKOFF_MAX_MS,
  refreshDebounceMs = DEFAULT_REFRESH_DEBOUNCE_MS,
  tokenRefreshLeadMs = TOKEN_REFRESH_LEAD_MS,
  minTokenRefreshDelayMs = MIN_TOKEN_REFRESH_DELAY_MS,
} = {}) {
  const initial = readMomentoConfig(localStorageImpl, sessionStorageImpl);
  let manualToken = initial.token;
  let autoToken = "";
  let autoTokenExpiresAt = null;
  let authMode = manualToken ? "manual" : "auto";
  let projectMode = initial.projectMode;
  let manualProject = projectMode === "manual" ? initial.project : null;
  let activeContext = null;
  let knownProjects = [];
  let knownProjectsLoaded = false;

  const iconCache = createProjectIconCache({
    fetchImpl,
    createObjectUrl,
    revokeObjectUrl,
  });

  function currentToken() {
    return authMode === "manual" ? manualToken : autoToken;
  }

  let state = {
    baseUrl: initial.baseUrl,
    project: projectMode === "manual" ? manualProject : null,
    projectMode,
    detectedProject: null,
    knownProjects: [],
    authMode,
    configured: Boolean(initial.baseUrl && currentToken()),
    expanded: initial.expanded,
    connectionState: initial.baseUrl && currentToken() ? "disconnected" : "connecting",
    lastEventId: null,
    lastEvent: null,
    lastError: null,
    snapshot: normaliseSnapshot(null, projectMode === "manual" ? manualProject : null),
    projectIcons: {},
    pendingAction: null,
    lastActionMessage: null,
  };

  const listeners = new Set();
  const eventListeners = new Set();
  const projectSubscriptions = new Map();
  let streamAbort = null;
  let snapshotAbort = null;
  let iconAbort = null;
  let tokenAbort = null;
  let projectsAbort = null;
  let snapshotSeq = 0;
  let reconnectTimer = null;
  let refreshTimer = null;
  let tokenRefreshTimer = null;
  let tokenRefreshPromise = null;
  let reconnectAttempt = 0;
  let active = false;
  let activeConsumers = 0;
  let visibilityBound = false;

  function emit() {
    for (const listener of listeners) listener();
  }

  function update(patch) {
    state = { ...state, ...patch };
    emit();
  }

  function clearTokenRefreshTimer() {
    if (tokenRefreshTimer !== null) {
      clearScheduledTimeout?.(tokenRefreshTimer);
      tokenRefreshTimer = null;
    }
  }

  function clearTimers() {
    if (reconnectTimer !== null) {
      clearScheduledTimeout?.(reconnectTimer);
      reconnectTimer = null;
    }
    if (refreshTimer !== null) {
      clearScheduledTimeout?.(refreshTimer);
      refreshTimer = null;
    }
    for (const sub of projectSubscriptions.values()) {
      if (sub.refreshTimer !== null) {
        clearScheduledTimeout?.(sub.refreshTimer);
        sub.refreshTimer = null;
      }
    }
  }

  function clearAllTimers() {
    clearTimers();
    clearTokenRefreshTimer();
  }

  function abortStream() {
    if (streamAbort) {
      streamAbort.abort();
      streamAbort = null;
    }
  }

  function abortAllProjectSnapshots() {
    for (const sub of projectSubscriptions.values()) {
      sub.snapshotSeq += 1;
      if (sub.snapshotAbort) {
        sub.snapshotAbort.abort();
        sub.snapshotAbort = null;
      }
      if (sub.refreshTimer !== null) {
        clearScheduledTimeout?.(sub.refreshTimer);
        sub.refreshTimer = null;
      }
    }
  }

  function resetAllProjectSnapshots() {
    abortAllProjectSnapshots();
    for (const [projectKey, sub] of projectSubscriptions.entries()) {
      sub.snapshot = normaliseSnapshot(null, projectKey);
      sub.lastError = null;
      sub.loaded = false;
      emitProjectSub(sub);
    }
  }

  function emitProjectSub(sub) {
    for (const listener of sub.listeners) listener();
  }

  function buildProjectSnapshotUrl(projectKey) {
    const parsed = parseProjectKey(projectKey);
    if (!parsed) return null;
    return `${state.baseUrl}/api/v1/projects/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/orchestrator-status`;
  }

  function getOrCreateProjectSubscription(projectKey) {
    const parsed = parseProjectKey(projectKey);
    if (!parsed) return null;
    const key = parsed.key;
    let sub = projectSubscriptions.get(key);
    if (!sub) {
      sub = {
        key,
        refCount: 0,
        listeners: new Set(),
        snapshot: normaliseSnapshot(null, key),
        loaded: false,
        lastError: null,
        snapshotAbort: null,
        snapshotSeq: 0,
        refreshTimer: null,
      };
      projectSubscriptions.set(key, sub);
    }
    return sub;
  }

  async function refreshProjectSnapshot(projectKey, retriedAuth = false) {
    const sub = projectSubscriptions.get(projectKey);
    if (!sub) return null;
    const tok = currentToken();
    const url = buildProjectSnapshotUrl(projectKey);
    if (!state.baseUrl || !tok || !url || typeof fetchImpl !== "function") return null;

    sub.snapshotSeq += 1;
    if (sub.snapshotAbort) {
      sub.snapshotAbort.abort();
      sub.snapshotAbort = null;
    }
    const seq = sub.snapshotSeq;
    const controller = new AbortController();
    sub.snapshotAbort = controller;

    try {
      const response = await fetchImpl(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${tok}`,
          Accept: "application/json",
          "Momento-Schema-Version": "3",
        },
        signal: controller.signal,
      });
      const data = await readJsonResponse(response);
      if (seq !== sub.snapshotSeq || controller.signal.aborted) return null;
      const snapshot = normaliseSnapshot(data, projectKey);
      sub.snapshot = snapshot;
      sub.loaded = true;
      sub.lastError = null;
      emitProjectSub(sub);
      if (snapshot.project) {
        void syncProjectIcons([
          {
            key: snapshot.project,
            iconUrl: snapshot.iconUrl ?? null,
            iconEtag: snapshot.iconEtag ?? null,
          },
        ]);
      }
      return snapshot;
    } catch (error) {
      if (seq !== sub.snapshotSeq || controller.signal.aborted) return null;
      if (error?.status === 401 && authMode === "auto" && !retriedAuth) {
        const refreshed = await refreshAutoToken();
        if (refreshed && seq === sub.snapshotSeq && !controller.signal.aborted) {
          return refreshProjectSnapshot(projectKey, true);
        }
        return null;
      }
      if (error?.status === 401 || error?.status === 403) {
        clearAllTimers();
        abortStream();
        abortSnapshot();
        abortAllProjectSnapshots();
        reconnectAttempt = 0;
        update({
          connectionState: "auth_error",
          lastError: `Authentication failed (HTTP ${error.status}). Check your Momento widget token.`,
        });
        return null;
      }
      sub.lastError = error instanceof Error ? error.message : String(error);
      emitProjectSub(sub);
      return null;
    } finally {
      if (sub.snapshotAbort === controller) {
        sub.snapshotAbort = null;
      }
    }
  }

  function scheduleProjectEventRefresh(projectKey) {
    const sub = projectSubscriptions.get(projectKey);
    if (!sub || sub.refCount <= 0 || sub.refreshTimer !== null) return;
    sub.refreshTimer = scheduleTimeout?.(() => {
      sub.refreshTimer = null;
      void refreshProjectSnapshot(projectKey);
    }, refreshDebounceMs) ?? null;
  }

  function refreshAllSubscribedProjects() {
    for (const [projectKey, sub] of projectSubscriptions.entries()) {
      if (sub.refCount > 0) {
        void refreshProjectSnapshot(projectKey);
      }
    }
  }

  function extractEventProjectKey(frame) {
    const data = frame?.data;
    if (!data || typeof data !== "object") return null;
    const raw = data.project ?? data.project_key ?? data.projectKey ?? data.issue?.project ?? null;
    return typeof raw === "string" ? parseProjectKey(raw)?.key ?? null : null;
  }

  function acquireProject(projectKey) {
    const sub = getOrCreateProjectSubscription(projectKey);
    if (!sub) return () => {};
    sub.refCount += 1;
    const shouldRefresh = sub.refCount === 1 && active && Boolean(currentToken());
    const needsStreamUpgrade =
      active &&
      Boolean(currentToken()) &&
      projectSubscriptions.size > 0 &&
      state.project !== null &&
      Array.from(projectSubscriptions.keys()).some((k) => k !== state.project);

    if (needsStreamUpgrade && streamAbort) {
      // Switch to an unfiltered multi-project SSE stream so all subscribed panes receive live events.
      void openStream();
    } else if (shouldRefresh) {
      void refreshProjectSnapshot(sub.key);
    }

    let released = false;
    return () => {
      if (released) return;
      released = true;
      sub.refCount = Math.max(0, sub.refCount - 1);
      if (sub.refCount === 0 && sub.listeners.size === 0) {
        if (sub.refreshTimer !== null) {
          clearScheduledTimeout?.(sub.refreshTimer);
          sub.refreshTimer = null;
        }
        if (sub.snapshotAbort) {
          sub.snapshotAbort.abort();
          sub.snapshotAbort = null;
        }
        projectSubscriptions.delete(sub.key);
      }
    };
  }

  function subscribeProject(projectKey, listener) {
    const sub = getOrCreateProjectSubscription(projectKey);
    if (!sub) return () => {};
    sub.listeners.add(listener);
    return () => {
      sub.listeners.delete(listener);
      if (sub.refCount === 0 && sub.listeners.size === 0) {
        projectSubscriptions.delete(sub.key);
      }
    };
  }

  function getProjectSnapshot(projectKey) {
    const parsed = parseProjectKey(projectKey);
    if (!parsed) return null;
    const sub = projectSubscriptions.get(parsed.key);
    if (sub) {
      return {
        project: sub.key,
        snapshot: sub.snapshot,
        loaded: sub.loaded,
        lastError: sub.lastError,
      };
    }
    if (state.project === parsed.key) {
      return {
        project: parsed.key,
        snapshot: state.snapshot,
        loaded: true,
        lastError: state.lastError,
      };
    }
    return null;
  }

  function resolveProjectForContext(context) {
    return resolveActiveMomentoProject(context, knownProjects, {
      knownProjectsLoaded,
    });
  }

  function abortSnapshot() {
    snapshotSeq += 1;
    if (snapshotAbort) {
      snapshotAbort.abort();
      snapshotAbort = null;
    }
  }

  function abortIcons() {
    if (iconAbort) {
      iconAbort.abort();
      iconAbort = null;
    }
  }

  function abortTokenFetch() {
    if (tokenAbort) {
      tokenAbort.abort();
      tokenAbort = null;
    }
  }

  function abortProjectsFetch() {
    if (projectsAbort) {
      projectsAbort.abort();
      projectsAbort = null;
    }
  }

  function resetProjectIcons() {
    abortIcons();
    iconCache.clear();
  }

  function formatAutoAuthError(error) {
    if (error?.status) {
      return `Auto-connect failed (HTTP ${error.status}). Retry or open Advanced to use a manual token.`;
    }
    const detail = error instanceof Error ? error.message : String(error);
    return `Auto-connect failed: ${detail}`;
  }

  function scheduleTokenRefresh(expiresAtIso) {
    clearTokenRefreshTimer();
    if (!active || authMode !== "auto" || !expiresAtIso) return;
    const expiresMs = Date.parse(expiresAtIso);
    if (!Number.isFinite(expiresMs)) return;
    const delay = Math.max(minTokenRefreshDelayMs, expiresMs - now() - tokenRefreshLeadMs);
    tokenRefreshTimer = scheduleTimeout?.(() => {
      tokenRefreshTimer = null;
      void refreshAutoToken({ reconnectStream: true });
    }, delay) ?? null;
  }

  async function refreshAutoToken({ reconnectStream = false } = {}) {
    if (authMode !== "auto" || !state.baseUrl || typeof fetchImpl !== "function") {
      return false;
    }
    if (tokenRefreshPromise) {
      return tokenRefreshPromise;
    }
    abortTokenFetch();
    const controller = new AbortController();
    tokenAbort = controller;

    const promise = (async () => {
      try {
        const result = await fetchTailscaleWidgetToken({
          baseUrl: state.baseUrl,
          fetchImpl,
          signal: controller.signal,
        });
        if (controller.signal.aborted || authMode !== "auto") {
          return false;
        }
        autoToken = result.token;
        autoTokenExpiresAt = result.expiresAt;
        scheduleTokenRefresh(autoTokenExpiresAt);
        update({
          configured: true,
          authMode: "auto",
          lastError: null,
        });
        if (reconnectStream && active && documentImpl?.visibilityState !== "hidden") {
          void openStream();
        }
        return true;
      } catch (error) {
        if (controller.signal.aborted || !active || authMode !== "auto") {
          return false;
        }
        autoToken = "";
        autoTokenExpiresAt = null;
        clearAllTimers();
        abortStream();
        abortSnapshot();
        reconnectAttempt = 0;
        update({
          configured: false,
          authMode: "auto",
          connectionState: "auth_error",
          lastError: formatAutoAuthError(error),
        });
        return false;
      } finally {
        if (tokenAbort === controller) {
          tokenAbort = null;
        }
        if (tokenRefreshPromise === promise) {
          tokenRefreshPromise = null;
        }
      }
    })();

    tokenRefreshPromise = promise;
    return promise;
  }

  async function withAutoAuthRetry(operation) {
    let tok = currentToken();
    if (!tok && authMode === "auto") {
      const ok = await refreshAutoToken();
      if (!ok) {
        throw new Error(state.lastError ?? "Momento auto-connect failed");
      }
      tok = currentToken();
    }
    try {
      return await operation(tok);
    } catch (error) {
      if (error?.status === 401 && authMode === "auto") {
        const refreshed = await refreshAutoToken();
        if (refreshed) {
          return await operation(currentToken());
        }
      }
      throw error;
    }
  }

  function applyEffectiveProject({ reconnectIfChanged = true } = {}) {
    const detected = resolveActiveMomentoProject(activeContext, knownProjects, {
      knownProjectsLoaded,
    });
    const effective = projectMode === "manual" ? manualProject : detected;
    const projectChanged = effective !== state.project;
    const detectedChanged = detected !== state.detectedProject;
    const modeChanged = projectMode !== state.projectMode;
    if (!projectChanged && !detectedChanged && !modeChanged) return;

    if (projectChanged) {
      clearTimers();
      abortStream();
      abortSnapshot();
      reconnectAttempt = 0;
      update({
        project: effective,
        projectMode,
        detectedProject: detected,
        lastEventId: null,
        lastError: null,
        snapshot: normaliseSnapshot(null, effective),
      });
      if (reconnectIfChanged && active && currentToken()) {
        void openStream();
      }
    } else {
      update({
        projectMode,
        detectedProject: detected,
      });
    }
  }

  function updateKnownProjects(keys, { reconnectIfChanged = true } = {}) {
    const normalised = normaliseKnownProjectKeys(keys);
    knownProjects = normalised;
    knownProjectsLoaded = true;
    const sameList =
      normalised.length === state.knownProjects.length &&
      normalised.every((key, idx) => key === state.knownProjects[idx]);
    if (!sameList) {
      update({ knownProjects: normalised });
    }
    applyEffectiveProject({ reconnectIfChanged });
  }

  async function fetchKnownProjects({ retriedAuth = false, reconnectIfChanged = true } = {}) {
    const tok = currentToken();
    if (!state.baseUrl || !tok || typeof fetchImpl !== "function") return knownProjects;
    abortProjectsFetch();
    const controller = new AbortController();
    projectsAbort = controller;
    try {
      const response = await fetchImpl(`${state.baseUrl}/api/v1/projects`, {
        method: "GET",
        credentials: "omit",
        headers: {
          Authorization: `Bearer ${tok}`,
          Accept: "application/json",
          "Momento-Schema-Version": "3",
        },
        signal: controller.signal,
      });
      const data = await readJsonResponse(response);
      if (controller.signal.aborted) return knownProjects;
      const rawItems = Array.isArray(data?.items)
        ? data.items
        : Array.isArray(data?.projects)
          ? data.projects
          : Array.isArray(data)
            ? data
            : [];
      const items = rawItems.map((entry) => ({
        key: String(entry?.key ?? ""),
        iconUrl: typeof entry?.icon_url === "string" ? entry.icon_url : null,
        iconEtag: typeof entry?.icon_etag === "string" ? entry.icon_etag : null,
      }));
      updateKnownProjects(items.map((item) => item.key), { reconnectIfChanged });
      return knownProjects;
    } catch (error) {
      if (controller.signal.aborted) return knownProjects;
      if (error?.status === 401 && authMode === "auto" && !retriedAuth) {
        const refreshed = await refreshAutoToken();
        if (refreshed && !controller.signal.aborted) {
          return fetchKnownProjects({ retriedAuth: true, reconnectIfChanged });
        }
      }
      return knownProjects;
    } finally {
      if (projectsAbort === controller) {
        projectsAbort = null;
      }
    }
  }

  async function syncProjectIcons(items, { prune = false, controller: externalController = null } = {}) {
    const tok = currentToken();
    if (!state.baseUrl || !tok || typeof fetchImpl !== "function") return state.projectIcons;
    const list = Array.isArray(items) ? items : [];

    let controller = externalController;
    const ownsController = !controller;
    if (ownsController) {
      abortIcons();
      controller = new AbortController();
      iconAbort = controller;
    }

    let pruned = false;
    if (prune) {
      const incomingKeys = new Set();
      for (const item of list) {
        const key = parseProjectKey(item?.key)?.key ?? null;
        if (key) incomingKeys.add(key);
      }
      for (const cachedKey of iconCache.keys()) {
        if (!incomingKeys.has(cachedKey)) {
          if (iconCache.remove(cachedKey)) {
            pruned = true;
          }
        }
      }
      if (pruned) {
        update({ projectIcons: iconCache.snapshot() });
      }
    }

    const relevant = list.filter(
      (item) =>
        item &&
        typeof item.key === "string" &&
        (item.iconUrl || item.iconEtag || iconCache.get(item.key)),
    );

    const currentBase = state.baseUrl;
    const currentTok = tok;
    try {
      const results = relevant.length > 0
        ? await Promise.all(
            relevant.map((item) =>
              iconCache.ensure({
                baseUrl: currentBase,
                token: currentTok,
                project: item.key,
                iconUrl: item.iconUrl ?? null,
                iconEtag: item.iconEtag ?? null,
                signal: controller.signal,
              }),
            ),
          )
        : [];
      if (controller.signal.aborted) return state.projectIcons;
      if (results.some((r) => r.changed)) {
        const nextIcons = iconCache.snapshot();
        update({ projectIcons: nextIcons });
        return nextIcons;
      }
      return state.projectIcons;
    } finally {
      if (ownsController && iconAbort === controller) {
        iconAbort = null;
      }
    }
  }

  async function refreshProjectIcons(retriedAuth = false) {
    const tok = currentToken();
    if (!state.baseUrl || !tok || typeof fetchImpl !== "function") return state.projectIcons;
    abortIcons();
    const controller = new AbortController();
    iconAbort = controller;
    try {
      const response = await fetchImpl(`${state.baseUrl}/api/v1/projects`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${tok}`,
          Accept: "application/json",
          "Momento-Schema-Version": "3",
        },
        signal: controller.signal,
      });
      const data = await readJsonResponse(response);
      if (controller.signal.aborted) return state.projectIcons;
      const rawItems = Array.isArray(data?.items)
        ? data.items
        : Array.isArray(data?.projects)
          ? data.projects
          : Array.isArray(data)
            ? data
            : [];
      const items = rawItems.map((entry) => ({
        key: String(entry?.key ?? ""),
        iconUrl: typeof entry?.icon_url === "string" ? entry.icon_url : null,
        iconEtag: typeof entry?.icon_etag === "string" ? entry.icon_etag : null,
      }));
      updateKnownProjects(items.map((item) => item.key));
      return await syncProjectIcons(items, { prune: true, controller });
    } catch (error) {
      if (controller.signal.aborted) return state.projectIcons;
      if (error?.status === 401 && authMode === "auto" && !retriedAuth) {
        const refreshed = await refreshAutoToken();
        if (refreshed && !controller.signal.aborted) {
          return refreshProjectIcons(true);
        }
      }
      return state.projectIcons;
    } finally {
      if (iconAbort === controller) {
        iconAbort = null;
      }
    }
  }

  function buildSnapshotUrl() {
    const parsed = parseProjectKey(state.project);
    if (parsed) {
      return `${state.baseUrl}/api/v1/projects/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/orchestrator-status`;
    }
    return `${state.baseUrl}/api/v1/work/dashboard`;
  }

  function buildStreamUrl() {
    // When multiple distinct projects are subscribed (e.g. split panes), open a single
    // unfiltered stream so every pane receives live SSE updates without clobbering each other.
    const activeSubKeys = [];
    for (const [key, sub] of projectSubscriptions.entries()) {
      if (sub.refCount > 0) activeSubKeys.push(key);
    }
    if (activeSubKeys.length > 1) {
      return `${state.baseUrl}/api/v1/events/stream`;
    }
    if (activeSubKeys.length === 1 && state.project && activeSubKeys[0] !== state.project) {
      return `${state.baseUrl}/api/v1/events/stream`;
    }
    const parsed = parseProjectKey(activeSubKeys[0] ?? state.project);
    const params = new URLSearchParams();
    if (parsed) params.set("project", parsed.key);
    const query = params.toString();
    return `${state.baseUrl}/api/v1/events/stream${query ? `?${query}` : ""}`;
  }

  async function refreshSnapshot(retriedAuth = false) {
    const tok = currentToken();
    if (!state.baseUrl || !tok || typeof fetchImpl !== "function") return null;
    abortSnapshot();
    const seq = snapshotSeq;
    const targetProject = state.project;
    const controller = new AbortController();
    snapshotAbort = controller;
    try {
      const response = await fetchImpl(buildSnapshotUrl(), {
        method: "GET",
        headers: {
          Authorization: `Bearer ${tok}`,
          Accept: "application/json",
          "Momento-Schema-Version": "3",
        },
        signal: controller.signal,
      });
      const data = await readJsonResponse(response);
      if (seq !== snapshotSeq || controller.signal.aborted) return null;
      const snapshot = normaliseSnapshot(data, targetProject);
      update({ snapshot, lastError: null });
      if (snapshot.mode === "inbox" && snapshot.projects.length > 0 && !knownProjectsLoaded) {
        updateKnownProjects(snapshot.projects.map((entry) => entry.key));
      }
      const iconItems = snapshot.mode === "project"
        ? (snapshot.project
            ? [{ key: snapshot.project, iconUrl: snapshot.iconUrl ?? null, iconEtag: snapshot.iconEtag ?? null }]
            : [])
        : snapshot.projects.map((entry) => ({
            key: entry.key,
            iconUrl: entry.iconUrl ?? null,
            iconEtag: entry.iconEtag ?? null,
          }));
      if (snapshot.mode === "inbox") {
        void syncProjectIcons(iconItems, { prune: true });
      } else if (iconItems.length > 0) {
        void syncProjectIcons(iconItems);
      }
      return snapshot;
    } catch (error) {
      if (seq !== snapshotSeq || controller.signal.aborted) return null;
      if (error?.status === 401 && authMode === "auto" && !retriedAuth) {
        const refreshed = await refreshAutoToken();
        if (refreshed && seq === snapshotSeq && !controller.signal.aborted) {
          return refreshSnapshot(true);
        }
        return null;
      }
      if (error?.status === 401 || error?.status === 403) {
        clearAllTimers();
        abortStream();
        reconnectAttempt = 0;
        update({
          connectionState: "auth_error",
          lastError: `Authentication failed (HTTP ${error.status}). Check your Momento widget token.`,
        });
        return null;
      }
      update({ lastError: error instanceof Error ? error.message : String(error) });
      return null;
    } finally {
      if (snapshotAbort === controller) {
        snapshotAbort = null;
      }
    }
  }

  function scheduleEventRefresh() {
    if (refreshTimer !== null) return;
    refreshTimer = scheduleTimeout?.(() => {
      refreshTimer = null;
      void refreshSnapshot();
    }, refreshDebounceMs) ?? null;
  }

  function scheduleReconnect(retryHintMs = null) {
    if (!active || !state.baseUrl || !currentToken()) return;
    if (documentImpl?.visibilityState === "hidden") {
      update({ connectionState: "paused" });
      return;
    }
    if (reconnectTimer !== null) return;
    const delay = typeof retryHintMs === "number" && retryHintMs > 0
      ? Math.min(backoffMaxMs, retryHintMs)
      : backoffDelayMs(reconnectAttempt, backoffBaseMs, backoffMaxMs);
    reconnectAttempt += 1;
    update({ connectionState: "reconnecting" });
    reconnectTimer = scheduleTimeout?.(() => {
      reconnectTimer = null;
      void openStream();
    }, delay) ?? null;
  }

  async function openStream(retriedAuth = false) {
    const tok = currentToken();
    if (!active || !state.baseUrl || !tok || typeof fetchImpl !== "function") return;
    if (documentImpl?.visibilityState === "hidden") {
      update({ connectionState: "paused" });
      return;
    }
    abortStream();
    const controller = new AbortController();
    streamAbort = controller;
    update({ connectionState: "connecting" });

    let serverRetryHint = null;
    try {
      const headers = {
        Authorization: `Bearer ${tok}`,
        Accept: "text/event-stream",
        "Momento-Schema-Version": "3",
      };
      if (isValidEventId(state.lastEventId)) {
        headers["Last-Event-ID"] = state.lastEventId;
      }

      const response = await fetchImpl(buildStreamUrl(), {
        method: "GET",
        headers,
        signal: controller.signal,
      });

      if (!response.ok) {
        if (response.status === 401 && authMode === "auto" && !retriedAuth) {
          const refreshed = await refreshAutoToken();
          if (refreshed && active && !controller.signal.aborted) {
            return openStream(true);
          }
          return;
        }
        if (response.status === 401 || response.status === 403) {
          clearAllTimers();
          abortStream();
          abortSnapshot();
          reconnectAttempt = 0;
          update({
            connectionState: "auth_error",
            lastError: `Authentication failed (HTTP ${response.status}). Check your Momento widget token.`,
          });
          return;
        }
        const err = new Error(`Stream failed with HTTP ${response.status}`);
        err.status = response.status;
        throw err;
      }

      reconnectAttempt = 0;
      update({ connectionState: "connected", lastError: null });
      void refreshSnapshot();
      refreshAllSubscribedProjects();

      const reader = response.body?.getReader?.();
      if (!reader) {
        throw new Error("Stream response body is not readable");
      }

      const decoder = new TextDecoder();
      const parser = createSseParser((frame) => {
        if (frame.retry !== null) serverRetryHint = frame.retry;
        const nextId = isValidEventId(frame.id) ? frame.id : state.lastEventId;
        update({
          lastEventId: nextId,
          lastEvent: {
            id: frame.id,
            event: frame.event,
            data: frame.data,
          },
        });
        for (const listener of eventListeners) {
          try {
            listener(frame);
          } catch {
            // Isolate event listener errors.
          }
        }
        scheduleEventRefresh();
        const eventProject = extractEventProjectKey(frame);
        if (eventProject) {
          scheduleProjectEventRefresh(eventProject);
        } else {
          for (const [projectKey, sub] of projectSubscriptions.entries()) {
            if (sub.refCount > 0) scheduleProjectEventRefresh(projectKey);
          }
        }
      });

      while (!controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = typeof value === "string"
          ? value
          : decoder.decode(value, { stream: true });
        parser.feed(text);
      }
      parser.feed(decoder.decode());
      parser.end();

      if (!controller.signal.aborted && active) {
        scheduleReconnect(serverRetryHint);
      }
    } catch (error) {
      if (controller.signal.aborted || !active) return;
      if (error?.status === 401 && authMode === "auto" && !retriedAuth) {
        const refreshed = await refreshAutoToken();
        if (refreshed && active && !controller.signal.aborted) {
          return openStream(true);
        }
        return;
      }
      if (error?.status === 401 || error?.status === 403) {
        clearAllTimers();
        abortStream();
        abortSnapshot();
        reconnectAttempt = 0;
        update({
          connectionState: "auth_error",
          lastError: `Authentication failed (HTTP ${error.status}). Check your Momento widget token.`,
        });
        return;
      }
      update({
        lastError: error instanceof Error ? error.message : String(error),
      });
      scheduleReconnect(serverRetryHint);
    }
  }

  function handleVisibilityChange() {
    if (
      !active ||
      state.connectionState === "auth_error" ||
      state.connectionState === "disconnected"
    ) {
      return;
    }
    if (documentImpl?.visibilityState === "hidden") {
      clearTimers();
      abortStream();
      abortSnapshot();
      update({ connectionState: "paused" });
    } else if (currentToken()) {
      reconnectAttempt = 0;
      void openStream();
    } else if (authMode === "auto") {
      void startAutoConnect();
    }
  }

  function bindVisibility() {
    if (visibilityBound || !documentImpl?.addEventListener) return;
    documentImpl.addEventListener("visibilitychange", handleVisibilityChange);
    visibilityBound = true;
  }

  function unbindVisibility() {
    if (!visibilityBound || !documentImpl?.removeEventListener) return;
    documentImpl.removeEventListener("visibilitychange", handleVisibilityChange);
    visibilityBound = false;
  }

  async function startAutoConnect() {
    if (!active || authMode !== "auto") return;
    if (!state.baseUrl) {
      update({ baseUrl: DEFAULT_MOMENTO_BASE_URL });
    }
    update({ connectionState: "connecting", lastError: null });
    const ok = await refreshAutoToken();
    if (!ok || !active || authMode !== "auto") return;
    await fetchKnownProjects({ reconnectIfChanged: false });
    if (!active || authMode !== "auto" || !currentToken()) return;
    void openStream();
  }

  function acquireStream() {
    activeConsumers += 1;
    if (activeConsumers === 1 && !active) {
      start();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      activeConsumers = Math.max(0, activeConsumers - 1);
      if (activeConsumers === 0 && active) {
        stop();
      }
    };
  }

  function start() {
    active = true;
    bindVisibility();
    if (authMode === "manual") {
      if (!state.baseUrl || !manualToken) {
        update({ configured: false, connectionState: "unconfigured" });
        return;
      }
      void openStream();
      return;
    }
    if (autoToken) {
      scheduleTokenRefresh(autoTokenExpiresAt);
      if (!knownProjectsLoaded) {
        void fetchKnownProjects({ reconnectIfChanged: false }).then(() => {
          if (active && authMode === "auto" && currentToken()) {
            void openStream();
          }
        });
      } else {
        void openStream();
      }
      return;
    }
    void startAutoConnect();
  }

  function stop() {
    active = false;
    unbindVisibility();
    clearAllTimers();
    abortTokenFetch();
    abortProjectsFetch();
    abortStream();
    abortSnapshot();
    abortAllProjectSnapshots();
    resetProjectIcons();
    update({
      projectIcons: {},
      connectionState: state.configured ? "disconnected" : "unconfigured",
    });
  }

  function retry() {
    if (!active) {
      start();
      return;
    }
    clearTimers();
    abortStream();
    abortSnapshot();
    reconnectAttempt = 0;
    update({ lastError: null });
    if (authMode === "auto") {
      autoToken = "";
      autoTokenExpiresAt = null;
      void startAutoConnect();
    } else if (state.baseUrl && manualToken) {
      void openStream();
    }
  }

  function configure({ baseUrl, token: nextToken, project, projectMode: nextProjectMode } = {}) {
    const cleanUrl = normaliseBaseUrl(baseUrl ?? "") ?? DEFAULT_MOMENTO_BASE_URL;
    if (typeof nextToken === "string") {
      const trimmed = nextToken.trim();
      if (trimmed) {
        manualToken = trimmed;
        authMode = "manual";
        autoToken = "";
        autoTokenExpiresAt = null;
        clearTokenRefreshTimer();
      } else {
        manualToken = "";
        authMode = "auto";
      }
    }

    if (nextProjectMode === "auto") {
      projectMode = "auto";
      manualProject = null;
    } else if (nextProjectMode === "manual" || project !== undefined) {
      projectMode = "manual";
      manualProject = project ? parseProjectKey(project)?.key ?? null : null;
    }

    const detected = resolveActiveMomentoProject(activeContext, knownProjects, {
      knownProjectsLoaded,
    });
    const effectiveProject = projectMode === "manual" ? manualProject : detected;
    const configured = Boolean(cleanUrl && currentToken());

    writeMomentoConfig(
      {
        baseUrl: cleanUrl,
        project: projectMode === "manual" ? manualProject : null,
        projectMode,
        token: authMode === "manual" ? manualToken : "",
        expanded: state.expanded,
      },
      localStorageImpl,
      sessionStorageImpl,
    );

    clearAllTimers();
    abortTokenFetch();
    abortProjectsFetch();
    abortStream();
    abortSnapshot();
    resetAllProjectSnapshots();
    resetProjectIcons();
    reconnectAttempt = 0;
    knownProjectsLoaded = false;

    update({
      baseUrl: cleanUrl,
      project: effectiveProject,
      projectMode,
      detectedProject: detected,
      authMode,
      configured,
      lastEventId: null,
      lastError: null,
      snapshot: normaliseSnapshot(null, effectiveProject),
      projectIcons: {},
      connectionState: configured
        ? "disconnected"
        : authMode === "auto"
          ? "connecting"
          : "unconfigured",
    });

    if (active) {
      if (authMode === "auto") {
        autoToken = "";
        autoTokenExpiresAt = null;
        void startAutoConnect();
      } else if (configured) {
        void openStream();
      }
    }
  }

  function resetToAuto() {
    configure({
      baseUrl: DEFAULT_MOMENTO_BASE_URL,
      token: "",
      project: null,
      projectMode: "auto",
    });
  }

  function disconnect() {
    manualToken = "";
    autoToken = "";
    autoTokenExpiresAt = null;
    authMode = "auto";
    projectMode = "auto";
    manualProject = null;
    knownProjects = [];
    knownProjectsLoaded = false;
    clearMomentoConfig(localStorageImpl, sessionStorageImpl);
    clearAllTimers();
    abortTokenFetch();
    abortProjectsFetch();
    abortStream();
    abortSnapshot();
    resetAllProjectSnapshots();
    resetProjectIcons();
    reconnectAttempt = 0;
    update({
      baseUrl: DEFAULT_MOMENTO_BASE_URL,
      project: null,
      projectMode: "auto",
      detectedProject: null,
      knownProjects: [],
      authMode: "auto",
      configured: false,
      lastEventId: null,
      lastEvent: null,
      lastError: null,
      lastActionMessage: null,
      snapshot: normaliseSnapshot(null, null),
      projectIcons: {},
      connectionState: "disconnected",
    });
  }

  function setProject(project, { mode = "manual" } = {}) {
    if (mode === "auto" || project === "auto") {
      projectMode = "auto";
      manualProject = null;
      writeMomentoConfig(
        { baseUrl: state.baseUrl, project: null, projectMode: "auto", expanded: state.expanded },
        localStorageImpl,
        sessionStorageImpl,
      );
      applyEffectiveProject();
      return;
    }
    const cleanProject = project ? parseProjectKey(project)?.key ?? null : null;
    const modeChanged = projectMode !== "manual";
    const projectChanged = cleanProject !== state.project;
    projectMode = "manual";
    manualProject = cleanProject;
    if (!modeChanged && !projectChanged) return;
    writeMomentoConfig(
      { baseUrl: state.baseUrl, project: cleanProject, projectMode: "manual", expanded: state.expanded },
      localStorageImpl,
      sessionStorageImpl,
    );
    if (projectChanged) {
      clearTimers();
      abortStream();
      abortSnapshot();
      reconnectAttempt = 0;
      update({
        project: cleanProject,
        projectMode: "manual",
        lastEventId: null,
        lastError: null,
        snapshot: normaliseSnapshot(null, cleanProject),
      });
      if (active && currentToken()) {
        void openStream();
      }
    } else {
      update({ projectMode: "manual" });
    }
  }

  function setProjectAuto() {
    setProject(null, { mode: "auto" });
  }

  function setActiveContext(context) {
    activeContext = context && typeof context === "object" ? { ...context } : null;
    applyEffectiveProject();
  }

  function setExpanded(expanded) {
    const next = Boolean(expanded);
    if (next === state.expanded) return;
    writeMomentoConfig(
      {
        baseUrl: state.baseUrl,
        project: projectMode === "manual" ? manualProject : null,
        projectMode,
        expanded: next,
      },
      localStorageImpl,
      sessionStorageImpl,
    );
    update({ expanded: next });
  }

  async function mutate(action, payload) {
    update({ pendingAction: action, lastError: null, lastActionMessage: null });
    try {
      const result = await withAutoAuthRetry((tok) =>
        executeMomentoMutation({
          baseUrl: state.baseUrl,
          token: tok,
          action,
          payload,
          fetchImpl,
        }),
      );
      update({
        pendingAction: null,
        lastActionMessage: `${action} completed`,
      });
      // Refresh snapshot immediately so local UI updates even before the SSE echo arrives.
      void refreshSnapshot();
      refreshAllSubscribedProjects();
      return { ok: true, result };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      update({
        pendingAction: null,
        lastError: message,
      });
      return { ok: false, error: message };
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeEvents(listener) {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    start,
    stop,
    acquireStream,
    retry,
    configure,
    resetToAuto,
    disconnect,
    setProject,
    setProjectAuto,
    setActiveContext,
    setExpanded,
    refreshSnapshot,
    refreshProjectSnapshot,
    acquireProject,
    subscribeProject,
    getProjectSnapshot,
    resolveProjectForContext,
    isKnownProjectsLoaded: () => knownProjectsLoaded,
    refreshProjectIcons,
    fetchKnownProjects,
    mutate,
    getWidgetState: ({ threadId, frameId }) =>
      withAutoAuthRetry((tok) =>
        getWidgetState({
          baseUrl: state.baseUrl,
          token: tok,
          threadId,
          frameId,
          fetchImpl,
        }),
      ),
    listWidgetStates: ({ threadId }) =>
      withAutoAuthRetry((tok) =>
        listWidgetStates({
          baseUrl: state.baseUrl,
          token: tok,
          threadId,
          fetchImpl,
        }),
      ),
    setWidgetState: ({ threadId, frameId, project, state: widgetState, expectedRevision, keepalive }) =>
      withAutoAuthRetry((tok) =>
        setWidgetState({
          baseUrl: state.baseUrl,
          token: tok,
          threadId,
          frameId,
          project: project !== undefined ? project : state.project,
          state: widgetState,
          expectedRevision,
          keepalive,
          fetchImpl,
        }),
      ),
    deleteWidgetState: ({ threadId, frameId }) =>
      withAutoAuthRetry((tok) =>
        deleteWidgetState({
          baseUrl: state.baseUrl,
          token: tok,
          threadId,
          frameId,
          fetchImpl,
        }),
      ),
  };
}

let sharedStore = null;
export function getMomentoStore() {
  if (!sharedStore) sharedStore = createMomentoStore();
  return sharedStore;
}
