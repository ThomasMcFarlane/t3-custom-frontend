export const CONFIG_STORAGE_KEY = "t3code:momento-live:config:v1";
export const TOKEN_STORAGE_KEY = "t3code:momento-live:token:v1";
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

export function readMomentoConfig(
  localStore = safeStorage("localStorage"),
  sessionStore = safeStorage("sessionStorage"),
) {
  const hostDefaults = globalThis.__t3MomentoConfig ?? null;
  let baseUrl = normaliseBaseUrl(hostDefaults?.baseUrl ?? "");
  let project = parseProjectKey(hostDefaults?.project ?? "")?.key ?? null;
  let expanded = false;
  let token = typeof hostDefaults?.token === "string" ? hostDefaults.token.trim() : "";

  try {
    const raw = localStore?.getItem(CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        const savedUrl = normaliseBaseUrl(parsed.baseUrl ?? "");
        if (savedUrl) baseUrl = savedUrl;
        if (parsed.project === null) {
          project = null;
        } else {
          const savedProject = parseProjectKey(parsed.project ?? "");
          if (savedProject) project = savedProject.key;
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

  return { baseUrl, project, token, expanded };
}

export function writeMomentoConfig(
  { baseUrl, project, token, expanded },
  localStore = safeStorage("localStorage"),
  sessionStore = safeStorage("sessionStorage"),
) {
  const cleanUrl = normaliseBaseUrl(baseUrl ?? "");
  const cleanProject = project ? parseProjectKey(project)?.key ?? null : null;
  try {
    localStore?.setItem(
      CONFIG_STORAGE_KEY,
      JSON.stringify({
        baseUrl: cleanUrl,
        project: cleanProject,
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
  createObjectUrl = typeof globalThis.URL?.createObjectURL === "function"
    ? (blob) => globalThis.URL.createObjectURL(blob)
    : null,
  revokeObjectUrl = typeof globalThis.URL?.revokeObjectURL === "function"
    ? (url) => globalThis.URL.revokeObjectURL(url)
    : null,
  backoffBaseMs = DEFAULT_BACKOFF_BASE_MS,
  backoffMaxMs = DEFAULT_BACKOFF_MAX_MS,
  refreshDebounceMs = DEFAULT_REFRESH_DEBOUNCE_MS,
} = {}) {
  const initial = readMomentoConfig(localStorageImpl, sessionStorageImpl);
  let token = initial.token;
  const iconCache = createProjectIconCache({
    fetchImpl,
    createObjectUrl,
    revokeObjectUrl,
  });
  let state = {
    baseUrl: initial.baseUrl,
    project: initial.project,
    configured: Boolean(initial.baseUrl && token),
    expanded: initial.expanded,
    connectionState: initial.baseUrl && token ? "disconnected" : "unconfigured",
    lastEventId: null,
    lastEvent: null,
    lastError: null,
    snapshot: normaliseSnapshot(null, initial.project),
    projectIcons: {},
    pendingAction: null,
    lastActionMessage: null,
  };

  const listeners = new Set();
  const eventListeners = new Set();
  let streamAbort = null;
  let snapshotAbort = null;
  let iconAbort = null;
  let snapshotSeq = 0;
  let reconnectTimer = null;
  let refreshTimer = null;
  let reconnectAttempt = 0;
  let active = false;
  let visibilityBound = false;

  function emit() {
    for (const listener of listeners) listener();
  }

  function update(patch) {
    state = { ...state, ...patch };
    emit();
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
  }

  function abortStream() {
    if (streamAbort) {
      streamAbort.abort();
      streamAbort = null;
    }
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

  function resetProjectIcons() {
    abortIcons();
    iconCache.clear();
  }

  async function syncProjectIcons(items, { prune = false, controller: externalController = null } = {}) {
    if (!state.baseUrl || !token || typeof fetchImpl !== "function") return state.projectIcons;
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
    const currentToken = token;
    try {
      const results = relevant.length > 0
        ? await Promise.all(
            relevant.map((item) =>
              iconCache.ensure({
                baseUrl: currentBase,
                token: currentToken,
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

  async function refreshProjectIcons() {
    if (!state.baseUrl || !token || typeof fetchImpl !== "function") return state.projectIcons;
    abortIcons();
    const controller = new AbortController();
    iconAbort = controller;
    try {
      const response = await fetchImpl(`${state.baseUrl}/api/v1/projects`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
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
      return await syncProjectIcons(items, { prune: true, controller });
    } catch {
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
    const parsed = parseProjectKey(state.project);
    const params = new URLSearchParams();
    if (parsed) params.set("project", parsed.key);
    const query = params.toString();
    return `${state.baseUrl}/api/v1/events/stream${query ? `?${query}` : ""}`;
  }

  async function refreshSnapshot() {
    if (!state.baseUrl || !token || typeof fetchImpl !== "function") return null;
    abortSnapshot();
    const seq = snapshotSeq;
    const targetProject = state.project;
    const controller = new AbortController();
    snapshotAbort = controller;
    try {
      const response = await fetchImpl(buildSnapshotUrl(), {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "Momento-Schema-Version": "3",
        },
        signal: controller.signal,
      });
      const data = await readJsonResponse(response);
      if (seq !== snapshotSeq || controller.signal.aborted) return null;
      const snapshot = normaliseSnapshot(data, targetProject);
      update({ snapshot, lastError: null });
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
      if (error?.status === 401 || error?.status === 403) {
        clearTimers();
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
    if (!active || !state.baseUrl || !token) return;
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

  async function openStream() {
    if (!active || !state.baseUrl || !token || typeof fetchImpl !== "function") return;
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
        Authorization: `Bearer ${token}`,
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
        if (response.status === 401 || response.status === 403) {
          clearTimers();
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
      if (error?.status === 401 || error?.status === 403) {
        clearTimers();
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
    if (!active || !state.configured || state.connectionState === "auth_error") return;
    if (documentImpl?.visibilityState === "hidden") {
      clearTimers();
      abortStream();
      abortSnapshot();
      update({ connectionState: "paused" });
    } else {
      reconnectAttempt = 0;
      void openStream();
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

  function start() {
    active = true;
    bindVisibility();
    if (!state.baseUrl || !token) {
      update({ configured: false, connectionState: "unconfigured" });
      return;
    }
    void openStream();
  }

  function stop() {
    active = false;
    unbindVisibility();
    clearTimers();
    abortStream();
    abortSnapshot();
    resetProjectIcons();
    update({
      projectIcons: {},
      connectionState: state.configured ? "disconnected" : "unconfigured",
    });
  }

  function configure({ baseUrl, token: nextToken, project }) {
    const cleanUrl = normaliseBaseUrl(baseUrl ?? "");
    const cleanProject = project ? parseProjectKey(project)?.key ?? null : null;
    if (typeof nextToken === "string") token = nextToken.trim();
    const configured = Boolean(cleanUrl && token);

    writeMomentoConfig(
      { baseUrl: cleanUrl, project: cleanProject, token, expanded: state.expanded },
      localStorageImpl,
      sessionStorageImpl,
    );

    clearTimers();
    abortStream();
    abortSnapshot();
    resetProjectIcons();
    reconnectAttempt = 0;

    update({
      baseUrl: cleanUrl,
      project: cleanProject,
      configured,
      lastEventId: null,
      lastError: null,
      snapshot: normaliseSnapshot(null, cleanProject),
      projectIcons: {},
      connectionState: configured ? "disconnected" : "unconfigured",
    });

    if (active && configured) {
      void openStream();
    }
  }

  function disconnect() {
    token = "";
    clearMomentoConfig(localStorageImpl, sessionStorageImpl);
    clearTimers();
    abortStream();
    abortSnapshot();
    resetProjectIcons();
    reconnectAttempt = 0;
    update({
      baseUrl: null,
      project: null,
      configured: false,
      lastEventId: null,
      lastEvent: null,
      lastError: null,
      lastActionMessage: null,
      snapshot: normaliseSnapshot(null, null),
      projectIcons: {},
      connectionState: "unconfigured",
    });
  }

  function setProject(project) {
    const cleanProject = project ? parseProjectKey(project)?.key ?? null : null;
    if (cleanProject === state.project) return;
    writeMomentoConfig(
      { baseUrl: state.baseUrl, project: cleanProject, expanded: state.expanded },
      localStorageImpl,
      sessionStorageImpl,
    );
    clearTimers();
    abortStream();
    abortSnapshot();
    reconnectAttempt = 0;
    update({
      project: cleanProject,
      lastEventId: null,
      lastError: null,
      snapshot: normaliseSnapshot(null, cleanProject),
    });
    if (active && state.configured) {
      void openStream();
    }
  }

  function setExpanded(expanded) {
    const next = Boolean(expanded);
    if (next === state.expanded) return;
    writeMomentoConfig(
      { baseUrl: state.baseUrl, project: state.project, expanded: next },
      localStorageImpl,
      sessionStorageImpl,
    );
    update({ expanded: next });
  }

  async function mutate(action, payload) {
    update({ pendingAction: action, lastError: null, lastActionMessage: null });
    try {
      const result = await executeMomentoMutation({
        baseUrl: state.baseUrl,
        token,
        action,
        payload,
        fetchImpl,
      });
      update({
        pendingAction: null,
        lastActionMessage: `${action} completed`,
      });
      // Refresh snapshot immediately so local UI updates even before the SSE echo arrives.
      void refreshSnapshot();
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
    configure,
    disconnect,
    setProject,
    setExpanded,
    refreshSnapshot,
    refreshProjectIcons,
    mutate,
    getWidgetState: ({ threadId, frameId }) =>
      getWidgetState({
        baseUrl: state.baseUrl,
        token,
        threadId,
        frameId,
        fetchImpl,
      }),
    listWidgetStates: ({ threadId }) =>
      listWidgetStates({
        baseUrl: state.baseUrl,
        token,
        threadId,
        fetchImpl,
      }),
    setWidgetState: ({ threadId, frameId, project, state: widgetState, expectedRevision, keepalive }) =>
      setWidgetState({
        baseUrl: state.baseUrl,
        token,
        threadId,
        frameId,
        project: project !== undefined ? project : state.project,
        state: widgetState,
        expectedRevision,
        keepalive,
        fetchImpl,
      }),
    deleteWidgetState: ({ threadId, frameId }) =>
      deleteWidgetState({
        baseUrl: state.baseUrl,
        token,
        threadId,
        frameId,
        fetchImpl,
      }),
  };
}

let sharedStore = null;
export function getMomentoStore() {
  if (!sharedStore) sharedStore = createMomentoStore();
  return sharedStore;
}
