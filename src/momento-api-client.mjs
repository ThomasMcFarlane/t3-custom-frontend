/**
 * Direct Momento REST & Fetch-SSE API client for the native T3 bottom pill.
 *
 * Security & auth invariants:
 * - Reuses `fetchTailscaleWidgetToken` from `./momento-bridge.mjs`.
 * - Holds the bearer token strictly in memory (NEVER writes to sessionStorage or localStorage).
 * - Validates Momento origin strictly (https:, or http: only on loopback / private LAN / .local / .ts.net).
 * - Enforces fail-closed scoping for `inbox`, `project`, and `thread` views.
 * - Never sends duplicate user chat messages when answering a question (Momento's bridge delivers it).
 */

import {
  DEFAULT_AUTO_TOKEN_TTL_SECONDS,
  TOKEN_REFRESH_LEAD_MS,
  fetchTailscaleWidgetToken,
} from "./momento-bridge.mjs";

export const DEFAULT_POLL_INTERVAL_MS = 15_000;
export const DEFAULT_SSE_DEBOUNCE_MS = 250;
export const RETRY_BASE_MS = 2_000;
export const RETRY_MAX_MS = 60_000;
export const MIN_TOKEN_REFRESH_MS = 15_000;
export const DEFAULT_TOKEN_REFRESH_MS = 20 * 60_000;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const APPROVAL_HOST_CONTEXT_KINDS = new Set([
  "approval",
  "permission",
  "permission_request",
  "secret_request",
  "access",
  "access_request",
  "access_grant",
  "command_approval",
  "mcp_approval",
  "mcp_permission",
  "resource",
  "ssh_lease",
]);

const APPROVAL_SOURCES = new Set([
  "cloudwarden",
  "keywarden",
  "agent-resource",
  "agent_resource",
  "agent-ssh",
  "agent-access",
]);

const APPROVE_LABEL_RE = /^\s*(?:always\s+)?(?:approve|allow|grant|permit|accept|yes)\b/i;
const DENY_LABEL_RE = /^\s*(?:deny|refuse|decline|reject|block|cancel|no)\b/i;

const ACTIVE_ISSUE_STATUSES = new Set([
  "in_progress",
  "in-progress",
  "in_review",
  "in-review",
  "active",
  "working",
]);

const WAITING_ISSUE_STATUSES = new Set([
  "blocked",
  "waiting",
  "blocked_on_owner",
  "on_hold",
  "on-hold",
  "pending",
]);

/**
 * Bounded exponential backoff delay in ms for consecutive failure count `failures` (0-indexed).
 */
export function retryDelayMs(failures) {
  const safeFailures = Math.max(0, Math.min(Number.isFinite(failures) ? Math.floor(failures) : 0, 16));
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * (2 ** safeFailures));
}

function isPrivateLanIpv4(hostname) {
  const match = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const octets = match.slice(1).map((part) => Number(part));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = octets;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // Tailscale CGNAT 100.64.0.0/10
  return false;
}

/**
 * Validate a Momento origin URL.
 * Allows `https:` for any valid host, and `http:` strictly for localhost / loopback / private LAN / `.local` / `.ts.net`.
 * Rejects unsafe schemes, credentials in URL, and non-local plaintext HTTP.
 */
export function validateMomentoOrigin(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (parsed.protocol === "https:") {
    return parsed.origin;
  }
  if (parsed.protocol === "http:") {
    const host = parsed.hostname.toLowerCase();
    if (
      LOOPBACK_HOSTS.has(host)
      || host.endsWith(".local")
      || host.endsWith(".ts.net")
      || isPrivateLanIpv4(host)
    ) {
      return parsed.origin;
    }
    return null;
  }
  return null;
}

/**
 * Returns true when a configured default widget represents Momento's bottom pill
 * (`momento-dock` or a URL whose pathname contains `/embed/pinned-feed`).
 * Non-Momento pinned/default widgets return false and continue using EmbedWidgetFrame untouched.
 */
export function isMomentoBottomPillWidget(widget) {
  if (!widget || typeof widget !== "object") return false;
  if (!widget.isDefault || widget.kind !== "url") return false;
  const id = typeof widget.widgetId === "string"
    ? widget.widgetId.trim()
    : (typeof widget.id === "string" ? widget.id.trim() : "");
  if (id === "momento-dock") {
    return validateMomentoOrigin(widget.url ?? widget.origin ?? "") !== null;
  }
  const rawUrl = typeof widget.url === "string" ? widget.url.trim() : "";
  if (!rawUrl) return false;
  if (validateMomentoOrigin(rawUrl) === null) return false;
  try {
    const parsed = new URL(rawUrl);
    return /(?:^|\/)embed\/(?:[^/]+\/)?pinned-feed(?:\/|$)/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

/**
 * Derive a validated Momento origin from a default widget descriptor.
 */
export function extractMomentoOriginFromWidget(widget) {
  if (!widget || typeof widget !== "object") return null;
  return validateMomentoOrigin(widget.url ?? widget.origin ?? "");
}

function isTruthyFlagOrPayload(value) {
  return value === true
    || (typeof value === "object" && value !== null && !Array.isArray(value))
    || (typeof value === "string" && value.trim() !== "" && value.trim().toLowerCase() !== "false");
}

/**
 * Whether a Momento question is an approval/permission/access request
 * (matches Momento's `web/src/lib/approvalCard.ts` `isApprovalQuestion`).
 */
export function isApprovalQuestion(question) {
  if (!question || typeof question !== "object") return false;
  if (question.approval != null) return true;
  const ctx = question.host_context;
  if (!ctx || typeof ctx !== "object" || Array.isArray(ctx)) return false;
  if (ctx.approval === true || ctx.permission === true) return true;
  const kind = typeof ctx.kind === "string" ? ctx.kind.trim().toLowerCase() : "";
  const type = typeof ctx.type === "string" ? ctx.type.trim().toLowerCase() : "";
  if (APPROVAL_HOST_CONTEXT_KINDS.has(kind) || APPROVAL_HOST_CONTEXT_KINDS.has(type)) {
    return true;
  }
  const source = typeof ctx.source === "string" ? ctx.source.trim().toLowerCase() : "";
  const tool = typeof ctx.tool === "string" ? ctx.tool.trim().toLowerCase() : "";
  const provider = typeof ctx.provider === "string" ? ctx.provider.trim().toLowerCase() : "";
  if (
    APPROVAL_SOURCES.has(source)
    || APPROVAL_SOURCES.has(tool)
    || APPROVAL_SOURCES.has(provider)
    || source === "secret_request"
    || tool === "secret_request"
  ) {
    return true;
  }
  if (isTruthyFlagOrPayload(ctx.secret_request) || isTruthyFlagOrPayload(ctx.access_request)) {
    return true;
  }
  if (ctx.mcp_approval === true || ctx.mcp_permission === true) return true;
  return false;
}

/**
 * Extract a host chatKey (`envId:threadId` or `threadId`) from `question.host_context`.
 */
export function extractHostChatKey(question) {
  const ctx = question?.host_context;
  if (!ctx || typeof ctx !== "object" || Array.isArray(ctx)) return null;
  for (const key of ["chat_key", "chatKey", "thread_key", "threadKey"]) {
    const val = ctx[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  const envId = typeof ctx.environment_id === "string"
    ? ctx.environment_id.trim()
    : (typeof ctx.environmentId === "string" ? ctx.environmentId.trim() : "");
  const threadId = typeof ctx.thread_id === "string"
    ? ctx.thread_id.trim()
    : (typeof ctx.threadId === "string" ? ctx.threadId.trim() : "");
  if (envId && threadId) return `${envId}:${threadId}`;
  if (threadId) return threadId;
  return null;
}

/**
 * Extract a thread identifier from a `thread_link` (`t3-thread://v2/...` or `https://.../{env}/{tid}`).
 */
export function extractThreadIdFromLink(threadLink) {
  if (typeof threadLink !== "string") return null;
  const trimmed = threadLink.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const segments = parsed.pathname.split("/").filter(Boolean).map((s) => decodeURIComponent(s));
    if (parsed.protocol === "t3-thread:") {
      // t3-thread://v2/{envId}/{threadId} or t3-thread://v2/{threadId}
      const parts = [parsed.hostname, ...segments].filter(Boolean);
      const startIdx = parts[0] === "v2" ? 1 : 0;
      const rest = parts.slice(startIdx);
      if (rest.length >= 2) return `${rest[0]}:${rest[1]}`;
      if (rest.length === 1) return rest[0];
    }
    if (segments.length > 0) {
      return segments[segments.length - 1];
    }
  } catch {
    // Fallback for bare strings
  }
  return null;
}

/**
 * Collect all canonical thread identifiers for the active thread context so
 * `env:tid` and bare `tid` match cleanly.
 */
export function collectThreadIdentifiers({ threadId = null, chatKey = null, environmentId = null } = {}) {
  const ids = new Set();
  const add = (val) => {
    if (typeof val !== "string") return;
    const trimmed = val.trim();
    if (trimmed) ids.add(trimmed);
  };
  const cleanThread = typeof threadId === "string" ? threadId.trim() : "";
  const cleanChat = typeof chatKey === "string" ? chatKey.trim() : "";
  const cleanEnv = typeof environmentId === "string" ? environmentId.trim() : "";

  add(cleanThread);
  add(cleanChat);
  if (cleanEnv && cleanThread) {
    add(`${cleanEnv}:${cleanThread}`);
  }
  if (cleanChat) {
    const colonIdx = cleanChat.indexOf(":");
    if (colonIdx > 0 && colonIdx < cleanChat.length - 1) {
      const bare = cleanChat.slice(colonIdx + 1).trim();
      add(bare);
    }
  }
  return ids;
}

/**
 * Fail-closed question scoping matching Momento's `filterQuestionsByScope`.
 * - `inbox` / `all`: returns all questions.
 * - `project`: requires non-empty `projectKey`; returns `[]` if unresolved; strictly matches `q.project`.
 *   (`project: null` Inbox questions NEVER leak into a project scope.)
 * - `thread`: requires non-empty thread identifier; returns `[]` if unresolved; strictly matches thread identifiers.
 */
export function filterQuestionsByScope(questions, {
  scope = "thread",
  projectKey = null,
  threadId = null,
  chatKey = null,
  environmentId = null,
  subtaskThreadKeys = [],
  issueIds = undefined,
} = {}) {
  if (!Array.isArray(questions) || questions.length === 0) return [];
  const normScope = typeof scope === "string" ? scope.trim().toLowerCase() : "thread";
  if (normScope === "inbox" || normScope === "all") {
    return [...questions];
  }
  if (normScope === "project") {
    const targetProject = typeof projectKey === "string" ? projectKey.trim().toLowerCase() : "";
    if (!targetProject) return [];
    return questions.filter((q) => {
      const qProj = typeof q?.project === "string" ? q.project.trim().toLowerCase() : "";
      return Boolean(qProj) && qProj === targetProject;
    });
  }
  // Thread scope (fail closed)
  const directThreads = collectThreadIdentifiers({ threadId, chatKey, environmentId });
  const descendantThreads = new Set();
  if (Array.isArray(subtaskThreadKeys)) {
    for (const sub of subtaskThreadKeys) {
      if (typeof sub === "string" && sub.trim() && !directThreads.has(sub.trim())) {
        descendantThreads.add(sub.trim());
      }
    }
  }
  const allowedIssues = new Set();
  if (Array.isArray(issueIds)) {
    for (const id of issueIds) {
      if (typeof id === "string" && id.trim()) allowedIssues.add(id.trim());
    }
  }
  if (directThreads.size === 0 && descendantThreads.size === 0 && allowedIssues.size === 0) {
    return [];
  }
  const hasIssueTreeConstraint = issueIds !== undefined;
  return questions.filter((q) => {
    if (!q || typeof q !== "object") return false;
    const qThreadKey = typeof q.thread_key === "string" ? q.thread_key.trim() : "";
    const hostChatKey = extractHostChatKey(q);
    const linkThreadId = extractThreadIdFromLink(q.thread_link);
    const candidates = [qThreadKey, hostChatKey, linkThreadId].filter(Boolean);
    for (const cand of candidates) {
      if (directThreads.has(cand)) return true;
      const idx = cand.indexOf(":");
      if (idx > 0 && idx < cand.length - 1 && directThreads.has(cand.slice(idx + 1))) {
        return true;
      }
    }
    const qIssueId = typeof q.issue_id === "string" ? q.issue_id.trim() : "";
    if (qIssueId && allowedIssues.has(qIssueId)) {
      return true;
    }
    if (!hasIssueTreeConstraint) {
      for (const cand of candidates) {
        if (descendantThreads.has(cand)) return true;
      }
    }
    return false;
  });
}

/**
 * Fail-closed issue scoping for Active (`own`) and Waiting (`waiting`) task tabs.
 */
export function filterIssuesByScope(issues, {
  scope = "thread",
  projectKey = null,
  threadId = null,
  chatKey = null,
  environmentId = null,
} = {}) {
  if (!Array.isArray(issues) || issues.length === 0) return [];
  const normScope = typeof scope === "string" ? scope.trim().toLowerCase() : "thread";
  if (normScope === "inbox" || normScope === "all") {
    return [...issues];
  }
  if (normScope === "project") {
    const targetProject = typeof projectKey === "string" ? projectKey.trim().toLowerCase() : "";
    if (!targetProject) return [];
    return issues.filter((issue) => {
      const rawProj = issue?.project_key ?? issue?.project ?? issue?.project_slug ?? "";
      const normProj = typeof rawProj === "string" ? rawProj.trim().toLowerCase() : "";
      return Boolean(normProj) && normProj === targetProject;
    });
  }
  // Thread scope (fail closed)
  const directThreads = collectThreadIdentifiers({ threadId, chatKey, environmentId });
  if (directThreads.size === 0) return [];
  return issues.filter((issue) => {
    if (!issue || typeof issue !== "object") return false;
    const candidates = [
      issue.thread_key,
      issue.thread_id,
      issue.t3_thread_id,
      issue.chat_key,
      issue.host_context?.chat_key,
      issue.host_context?.thread_key,
      issue.host_context?.thread_id,
    ].filter((v) => typeof v === "string" && v.trim()).map((v) => v.trim());
    for (const cand of candidates) {
      if (directThreads.has(cand)) return true;
      const idx = cand.indexOf(":");
      if (idx > 0 && idx < cand.length - 1 && directThreads.has(cand.slice(idx + 1))) {
        return true;
      }
    }
    return false;
  });
}

/**
 * Partition issues into `{ active, waiting }` buckets.
 */
export function partitionScopedIssues(issues) {
  const active = [];
  const waiting = [];
  if (!Array.isArray(issues)) return { active, waiting };
  for (const issue of issues) {
    if (!issue || typeof issue !== "object") continue;
    const status = typeof issue.status === "string" ? issue.status.trim().toLowerCase() : "";
    if (ACTIVE_ISSUE_STATUSES.has(status)) {
      active.push(issue);
    } else if (WAITING_ISSUE_STATUSES.has(status)) {
      waiting.push(issue);
    }
  }
  return { active, waiting };
}

/**
 * Build structured `{ answers }` payload for `POST /api/v1/questions/{id}/answer`
 * matching Momento's `buildStructuredAnswers`.
 */
export function buildStructuredAnswers(question, drafts = {}) {
  const answers = {};
  const prompts = Array.isArray(question?.prompts) ? question.prompts : [];
  for (const prompt of prompts) {
    if (!prompt || typeof prompt.id !== "string") continue;
    const draft = drafts[prompt.id] ?? { selectedOptionIds: [], freeText: "" };
    const selectedIds = Array.isArray(draft.selectedOptionIds)
      ? draft.selectedOptionIds.filter((id) => typeof id === "string" && id.trim())
      : [];
    const optionsById = new Map(
      (Array.isArray(prompt.options) ? prompt.options : []).map((opt) => [opt.id, opt.label]),
    );
    const entry = {
      selected_option_ids: [...selectedIds],
      selected_labels: selectedIds.map((id) => optionsById.get(id) ?? id),
    };
    const allowFreeText = prompt.allow_free_text !== false;
    const trimmedText = allowFreeText && typeof draft.freeText === "string" ? draft.freeText.trim() : "";
    if (trimmedText) {
      entry.free_text = trimmedText;
    }
    answers[prompt.id] = entry;
  }
  return answers;
}

/**
 * Validate that every prompt in a question has at least one option selected or non-empty free text.
 */
export function validateQuestionDrafts(question, drafts = {}) {
  const prompts = Array.isArray(question?.prompts) ? question.prompts : [];
  if (prompts.length === 0) {
    return { valid: false, error: "Question has no prompts to answer." };
  }
  for (const prompt of prompts) {
    const draft = drafts[prompt.id];
    const hasSelection = Array.isArray(draft?.selectedOptionIds) && draft.selectedOptionIds.length > 0;
    const allowFreeText = prompt.allow_free_text !== false;
    const hasFreeText = allowFreeText && typeof draft?.freeText === "string" && draft.freeText.trim().length > 0;
    if (!hasSelection && !hasFreeText) {
      return {
        valid: false,
        error: "Select an option or enter a reply for each prompt before submitting.",
      };
    }
  }
  return { valid: true };
}

/**
 * Build the `POST /api/v1/questions/{id}/answer` body for a Momento approval question.
 * Supports both structured `question.approval` requests and host-marked option-based approval questions.
 */
export function buildApprovalAnswerBody(question, { decision = "approved", reason = "" } = {}) {
  const normDecision = decision === "approved" || decision === "accept" ? "approved" : "declined";
  const trimmedReason = typeof reason === "string" ? reason.trim() : "";

  if (question?.approval != null) {
    const granted = {};
    if (normDecision === "approved" && Array.isArray(question.approval.controls)) {
      for (const control of question.approval.controls) {
        if (control?.type === "duration_select" && typeof control.requested_secs === "number") {
          granted.duration_seconds = control.requested_secs;
        } else if (control?.type === "memory_slider" && typeof control.requested_bytes === "number") {
          granted.memory_bytes = control.requested_bytes;
        } else if (control?.type === "cpu_slider" && typeof control.requested_milli === "number") {
          granted.cpu_millis = control.requested_milli;
        }
      }
    }
    const decisionPayload = {
      decision: normDecision,
      granted,
      ...(trimmedReason ? { reason: trimmedReason } : {}),
    };
    return {
      decision: decisionPayload,
      answer_source: null,
    };
  }

  // Option-based host-marked approval question
  const prompts = Array.isArray(question?.prompts) ? question.prompts : [];
  const drafts = {};
  for (const prompt of prompts) {
    const options = Array.isArray(prompt?.options) ? prompt.options : [];
    const matched = options.find((opt) => {
      const label = typeof opt?.label === "string" ? opt.label : "";
      return normDecision === "approved" ? APPROVE_LABEL_RE.test(label) : DENY_LABEL_RE.test(label);
    });
    drafts[prompt.id] = {
      selectedOptionIds: matched ? [matched.id] : [],
      freeText: trimmedReason || (!matched ? (normDecision === "approved" ? "Approved" : "Denied") : ""),
    };
  }
  return {
    answers: buildStructuredAnswers(question, drafts),
    answer_source: null,
  };
}

function isRefusalStatus(status) {
  return status === 401 || status === 403 || status === 404;
}

function computeExpiryMs(expiresAt, ttlSeconds, nowMs) {
  if (typeof expiresAt === "string") {
    const parsed = Date.parse(expiresAt);
    if (!Number.isNaN(parsed)) return parsed;
  }
  const ttl = typeof ttlSeconds === "number" && Number.isFinite(ttlSeconds) && ttlSeconds > 0
    ? ttlSeconds
    : DEFAULT_AUTO_TOKEN_TTL_SECONDS;
  return nowMs + Math.floor(ttl * 1000);
}

/**
 * Parse SSE text chunks into JSON events.
 */
export function parseSseChunk(chunk, state, onEvent) {
  state.buffer += chunk;
  const lines = state.buffer.split(/\r?\n/);
  state.buffer = lines.pop() ?? "";
  for (const line of lines) {
    if (line === "") {
      if (state.dataLines.length > 0) {
        const rawData = state.dataLines.join("\n").trim();
        state.dataLines = [];
        if (state.frameId !== null) {
          state.lastEventId = state.frameId;
          state.frameId = null;
        }
        if (rawData) {
          try {
            const parsed = JSON.parse(rawData);
            onEvent?.(parsed, state.lastEventId);
          } catch {
            // Ignore non-JSON keepalive or malformed event payloads.
          }
        }
      } else {
        state.frameId = null;
      }
      continue;
    }
    if (line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "id") {
      state.frameId = value || null;
    } else if (field === "data") {
      state.dataLines.push(value);
    }
  }
}

/**
 * Create a self-contained Momento data client.
 * Token is kept strictly in memory via `fetchTailscaleWidgetToken` from `momento-bridge.mjs`.
 */
export function createMomentoApiClient({
  origin,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  tokenExchangeImpl = fetchTailscaleWidgetToken,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  sseDebounceMs = DEFAULT_SSE_DEBOUNCE_MS,
} = {}) {
  const validOrigin = validateMomentoOrigin(origin);
  if (!validOrigin) {
    throw new Error(`Invalid or unsafe Momento origin: ${String(origin)}`);
  }

  let cachedToken = null;
  let expiresAtMs = 0;
  let inFlightTokenPromise = null;
  let authRefused = false;
  let consecutiveTokenFailures = 0;
  let nextTokenRetryAtMs = 0;

  function invalidateToken(expectedToken) {
    if (expectedToken === undefined || cachedToken === expectedToken) {
      cachedToken = null;
      expiresAtMs = 0;
    }
  }

  function hasFreshToken() {
    if (!cachedToken) return false;
    const remaining = expiresAtMs - now();
    const lead = Math.min(TOKEN_REFRESH_LEAD_MS, Math.max(MIN_TOKEN_REFRESH_MS, Math.floor(DEFAULT_TOKEN_REFRESH_MS * 0.2)));
    return remaining > lead;
  }

  async function ensureToken({ forceRefresh = false, signal } = {}) {
    if (authRefused) {
      const err = new Error("Momento widget authentication was refused.");
      err.code = "auth_refused";
      err.status = 403;
      throw err;
    }
    if (!forceRefresh && hasFreshToken()) {
      return cachedToken;
    }
    const currentNow = now();
    if (!forceRefresh && nextTokenRetryAtMs > currentNow) {
      const err = new Error("Momento authentication temporarily unavailable (backing off).");
      err.code = "auth_backoff";
      err.retryAfterMs = nextTokenRetryAtMs - currentNow;
      throw err;
    }
    if (inFlightTokenPromise) {
      return inFlightTokenPromise;
    }
    inFlightTokenPromise = (async () => {
      try {
        const result = await tokenExchangeImpl({
          baseUrl: validOrigin,
          fetchImpl,
          signal,
        });
        const token = typeof result?.token === "string" ? result.token.trim() : "";
        if (!token) {
          throw new Error("Widget token exchange returned an empty token.");
        }
        cachedToken = token;
        expiresAtMs = computeExpiryMs(result.expiresAt ?? result.expires_at ?? null, result.ttl_seconds ?? null, now());
        consecutiveTokenFailures = 0;
        nextTokenRetryAtMs = 0;
        return token;
      } catch (err) {
        if (err && typeof err.status === "number" && isRefusalStatus(err.status)) {
          authRefused = true;
          invalidateToken();
        } else {
          const delay = retryDelayMs(consecutiveTokenFailures);
          consecutiveTokenFailures += 1;
          nextTokenRetryAtMs = now() + delay;
        }
        throw err;
      } finally {
        inFlightTokenPromise = null;
      }
    })();
    return inFlightTokenPromise;
  }

  async function authedFetch(path, { method = "GET", body, signal, accept = "application/json", extraHeaders = {} } = {}) {
    if (typeof fetchImpl !== "function") {
      throw new Error("Fetch API is unavailable.");
    }
    const execute = async (token) => {
      const headers = {
        Accept: accept,
        Authorization: `Bearer ${token}`,
        "X-Momento-Client": "t3-infinity-pill",
        ...extraHeaders,
      };
      const init = {
        method,
        mode: "cors",
        credentials: "omit",
        cache: "no-store",
        headers,
        signal,
      };
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(body);
      }
      return fetchImpl(`${validOrigin}${path}`, init);
    };

    let token = await ensureToken({ signal });
    let response = await execute(token);
    if (response.status === 401) {
      invalidateToken(token);
      token = await ensureToken({ forceRefresh: true, signal });
      response = await execute(token);
    }
    return response;
  }

  async function authedJson(path, options = {}) {
    const response = await authedFetch(path, options);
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
      throw err;
    }
    return parsed ?? {};
  }

  async function listQuestions({ status = "open", project = null, threadKey = null, limit = 100 } = {}, signal) {
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (typeof project === "string" && project.trim()) params.set("project", project.trim());
    if (typeof threadKey === "string" && threadKey.trim()) params.set("thread_key", threadKey.trim());
    if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) params.set("limit", String(Math.floor(limit)));
    const qs = params.toString();
    const data = await authedJson(`/api/v1/questions${qs ? `?${qs}` : ""}`, { method: "GET", signal });
    return Array.isArray(data?.items) ? data.items : (Array.isArray(data) ? data : []);
  }

  async function answerQuestion(id, body, signal) {
    if (typeof id !== "string" || !id.trim()) {
      throw new Error("Question ID is required.");
    }
    return authedJson(`/api/v1/questions/${encodeURIComponent(id.trim())}/answer`, {
      method: "POST",
      body,
      signal,
    });
  }

  async function dismissQuestion(id, signal) {
    if (typeof id !== "string" || !id.trim()) {
      throw new Error("Question ID is required.");
    }
    return authedJson(`/api/v1/questions/${encodeURIComponent(id.trim())}/dismiss`, {
      method: "POST",
      signal,
    });
  }

  async function listIssues({ status = null, project = null, limit = 100 } = {}, signal) {
    const params = new URLSearchParams();
    if (typeof status === "string" && status.trim()) params.set("status", status.trim());
    if (typeof project === "string" && project.trim()) params.set("project", project.trim());
    if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) params.set("limit", String(Math.floor(limit)));
    const qs = params.toString();
    const data = await authedJson(`/api/v1/issues${qs ? `?${qs}` : ""}`, { method: "GET", signal });
    return Array.isArray(data?.items) ? data.items : (Array.isArray(data) ? data : []);
  }

  async function listProjects(signal) {
    const data = await authedJson("/api/v1/projects", { method: "GET", signal });
    return Array.isArray(data?.items) ? data.items : (Array.isArray(data) ? data : []);
  }

  function startLiveUpdates({ onRefresh, onError, intervalMs = pollIntervalMs } = {}) {
    let stopped = false;
    let sseAbort = null;
    let sseFailures = 0;
    let reconnectTimer = null;
    let debounceTimer = null;
    let pollTimer = null;
    let lastEventId = null;

    const triggerDebouncedRefresh = () => {
      if (stopped || typeof onRefresh !== "function") return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (!stopped) onRefresh();
      }, sseDebounceMs);
      debounceTimer?.unref?.();
    };

    const connectSse = async () => {
      if (stopped || authRefused) return;
      sseAbort = new AbortController();
      try {
        const response = await authedFetch("/api/v1/events/stream", {
          method: "GET",
          accept: "text/event-stream",
          signal: sseAbort.signal,
          extraHeaders: lastEventId ? { "Last-Event-ID": lastEventId } : {},
        });
        if (!response.ok) {
          throw new Error(`SSE HTTP ${response.status}`);
        }
        sseFailures = 0;
        const sseState = { buffer: "", frameId: null, dataLines: [], lastEventId };
        const handleEvent = (_evt, id) => {
          if (id) lastEventId = id;
          triggerDebouncedRefresh();
        };
        if (response.body && typeof response.body.getReader === "function") {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          while (!stopped) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) {
              parseSseChunk(decoder.decode(value, { stream: true }), sseState, handleEvent);
            }
          }
        } else if (typeof response.text === "function") {
          const text = await response.text();
          parseSseChunk(text, sseState, handleEvent);
        }
      } catch (err) {
        if (stopped || sseAbort?.signal?.aborted) return;
        onError?.(err);
      }
      if (!stopped && !authRefused) {
        const delay = retryDelayMs(sseFailures);
        sseFailures += 1;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          void connectSse();
        }, delay);
        reconnectTimer?.unref?.();
      }
    };

    void connectSse();
    if (typeof intervalMs === "number" && Number.isFinite(intervalMs) && intervalMs > 0) {
      pollTimer = setInterval(() => {
        if (!stopped && !authRefused) {
          onRefresh?.();
        }
      }, intervalMs);
      pollTimer?.unref?.();
    }

    return () => {
      stopped = true;
      if (sseAbort) {
        try {
          sseAbort.abort();
        } catch {
          // Ignore abort errors.
        }
      }
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (debounceTimer) clearTimeout(debounceTimer);
      if (pollTimer) clearInterval(pollTimer);
    };
  }

  return {
    origin: validOrigin,
    ensureToken,
    invalidateToken,
    getAuthState: () => ({
      hasToken: Boolean(cachedToken),
      refused: authRefused,
      expiresAtMs,
      consecutiveFailures: consecutiveTokenFailures,
    }),
    listQuestions,
    answerQuestion,
    dismissQuestion,
    listIssues,
    listProjects,
    startLiveUpdates,
  };
}
