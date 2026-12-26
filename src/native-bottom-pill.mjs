/**
 * Native T3 Bottom Pill UI (replaces Momento `/embed/pinned-feed` iframe).
 *
 * - Talks directly to Momento's REST & Fetch-SSE API via `createMomentoApiClient`.
 * - Renders collapsed floating pill bar and expanded popover for Questions, Approvals
 *   (unified T3 host approvals + Momento approval questions), Active tasks, and Waiting tasks.
 * - Embeds T3's compact native voice dock inline directly right of the yellow Approvals
 *   button and left of the collapse/expand chevron in BOTH collapsed and expanded states.
 * - Never double-submits questions and never sends duplicate user chat messages into the thread.
 */

import {
  DEFAULT_DURATION_STOPS_SECS,
  buildApprovalAnswerBody,
  buildStructuredAnswers,
  createMomentoApiClient,
  extractHostChatKey,
  filterIssuesByScope,
  filterQuestionsByScope,
  isApprovalQuestion,
  partitionScopedIssues,
  resolveApprovalOptions,
  resolveDurationControlSpec,
  validateQuestionDrafts,
} from "./momento-api-client.mjs";
import {
  executeOpenThreadRequest,
  getHostOpenThreadHandler,
} from "./t3-composer-bridge.mjs";
import {
  getHostApprovalsStore,
} from "./host-approvals.mjs";

export { DEFAULT_DURATION_STOPS_SECS, resolveDurationControlSpec };

const EMPTY_LIST = Object.freeze([]);
const MAX_SETTLED_QUESTION_IDS = 200;
const SETTLED_QUESTION_TTL_MS = 60_000;

export const PILL_TABS = Object.freeze(["own", "waiting", "input", "approval"]);

function formatDurationSecs(secs) {
  if (typeof secs !== "number" || !Number.isFinite(secs) || secs <= 0) return null;
  if (secs % 86400 === 0) return `${secs / 86400}d`;
  if (secs % 3600 === 0) return `${secs / 3600}h`;
  if (secs % 60 === 0) return `${secs / 60}m`;
  return `${secs}s`;
}

export function formatDurationLabel(secs) {
  if (typeof secs !== "number" || !Number.isFinite(secs) || secs <= 0) return "";
  const rounded = Math.round(secs);
  if (!Number.isSafeInteger(rounded) || rounded <= 0) return "";
  if (rounded < 60) return `${rounded} sec`;
  if (rounded < 3600) {
    const m = Math.floor(rounded / 60);
    const s = rounded % 60;
    return s === 0 ? `${m} min` : `${m}m ${s}s`;
  }
  if (rounded === 86400) return "24 hr";
  if (rounded < 86400) {
    if (rounded % 3600 === 0) return `${rounded / 3600} hr`;
    if (rounded % 1800 === 0) return `${rounded / 3600} hr`;
    const h = Math.floor(rounded / 3600);
    const rem = rounded % 3600;
    const m = Math.floor(rem / 60);
    const s = rem % 60;
    if (s === 0) return m > 0 ? `${h}h ${m}m` : `${h} hr`;
    return m > 0 ? `${h}h ${m}m ${s}s` : `${h}h ${s}s`;
  }
  if (rounded % 86400 === 0) return `${rounded / 86400}d`;
  if (rounded % 3600 === 0) return `${rounded / 3600} hr`;
  const d = Math.floor(rounded / 86400);
  const remAfterDay = rounded % 86400;
  const h = Math.floor(remAfterDay / 3600);
  const remAfterHour = remAfterDay % 3600;
  const m = Math.floor(remAfterHour / 60);
  const s = remAfterHour % 60;
  const parts = [`${d}d`];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  if (s > 0) parts.push(`${s}s`);
  return parts.join(" ");
}

export function formatDurationInput(secs) {
  if (typeof secs !== "number" || !Number.isFinite(secs) || secs <= 0) return "";
  const rounded = Math.round(secs);
  if (rounded > 86400 && rounded % 86400 === 0) return `${rounded / 86400}d`;
  if (rounded === 86400) return "24h";
  if (rounded >= 3600 && rounded % 3600 === 0) return `${rounded / 3600}h`;
  if (rounded >= 60 && rounded % 60 === 0) return `${rounded / 60}m`;
  return `${rounded}s`;
}

function durationUnitMultiplier(unitRaw) {
  if (unitRaw === "s" || unitRaw.startsWith("sec")) return 1;
  if (unitRaw === "m" || unitRaw.startsWith("min")) return 60;
  if (unitRaw === "h" || unitRaw.startsWith("hr") || unitRaw.startsWith("hour")) return 3600;
  if (unitRaw === "d" || unitRaw.startsWith("day")) return 86400;
  return 60;
}

const DURATION_BARE_NUM_RE = /^(\d+(?:\.\d+)?)$/;
const DURATION_COMPOUND_RE = /^(?:\d+(?:\.\d+)?\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)\s*)+$/i;
const DURATION_TOKEN_RE = /(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)/gi;

export function parseCustomDurationInput(raw, {
  minSecs = 60,
  maxSecs = null,
  allowCustom = true,
  allowedSecs = null,
} = {}) {
  const str = typeof raw === "string" ? raw.trim() : (typeof raw === "number" && Number.isFinite(raw) ? String(raw) : "");
  if (!str) {
    return { ok: false, error: "Enter a duration (e.g. 30, 90m, 2h, 1d)." };
  }

  let totalRawSecs = 0;
  const bareMatch = str.match(DURATION_BARE_NUM_RE);
  if (bareMatch) {
    const value = Number.parseFloat(bareMatch[1]);
    if (value === 0) {
      return { ok: false, error: "Duration must be greater than 0." };
    }
    if (!Number.isFinite(value)) {
      return { ok: false, error: "Duration is out of range." };
    }
    totalRawSecs = value * 60;
  } else if (DURATION_COMPOUND_RE.test(str)) {
    let sawToken = false;
    let sawPositive = false;
    DURATION_TOKEN_RE.lastIndex = 0;
    let token;
    while ((token = DURATION_TOKEN_RE.exec(str)) !== null) {
      sawToken = true;
      const value = Number.parseFloat(token[1]);
      if (!Number.isFinite(value)) {
        return { ok: false, error: "Duration is out of range." };
      }
      if (value < 0) {
        return { ok: false, error: "Duration must be greater than 0." };
      }
      if (value > 0) sawPositive = true;
      const multiplier = durationUnitMultiplier(token[2].toLowerCase());
      totalRawSecs += value * multiplier;
      if (!Number.isFinite(totalRawSecs)) {
        return { ok: false, error: "Duration is out of range." };
      }
    }
    if (!sawToken) {
      return { ok: false, error: "Invalid duration. Use e.g. 45, 90m, 2h 30m, or 1d." };
    }
    if (!sawPositive) {
      return { ok: false, error: "Duration must be greater than 0." };
    }
  } else {
    return { ok: false, error: "Invalid duration. Use e.g. 45, 90m, 2h 30m, or 1d." };
  }

  if (!Number.isFinite(totalRawSecs)) {
    return { ok: false, error: "Duration is out of range." };
  }
  const secs = Math.round(totalRawSecs);
  if (!Number.isSafeInteger(secs)) {
    return { ok: false, error: "Duration is out of range." };
  }
  if (secs <= 0) {
    return { ok: false, error: "Duration must be greater than 0." };
  }
  if (typeof minSecs === "number" && Number.isFinite(minSecs) && minSecs > 0 && secs < minSecs) {
    return { ok: false, error: `Minimum duration is ${formatDurationLabel(minSecs)}.` };
  }
  if (typeof maxSecs === "number" && Number.isFinite(maxSecs) && maxSecs > 0 && secs > maxSecs) {
    return { ok: false, error: `Maximum duration is ${formatDurationLabel(maxSecs)}.` };
  }
  if (allowCustom === false && Array.isArray(allowedSecs) && allowedSecs.length > 0 && !allowedSecs.includes(secs)) {
    return { ok: false, error: "Select one of the allowed duration options." };
  }
  return { ok: true, secs };
}

export function validateDurationValue(secs, spec) {
  if (!spec) return null;
  if (typeof secs !== "number" || !Number.isFinite(secs) || !Number.isSafeInteger(secs) || secs <= 0) {
    return "Duration must be a positive whole number of seconds.";
  }
  if (typeof spec.minSecs === "number" && Number.isFinite(spec.minSecs) && spec.minSecs > 0 && secs < spec.minSecs) {
    return `Minimum duration is ${formatDurationLabel(spec.minSecs)}.`;
  }
  if (typeof spec.maxSecs === "number" && Number.isFinite(spec.maxSecs) && spec.maxSecs > 0 && secs > spec.maxSecs) {
    return `Maximum duration is ${formatDurationLabel(spec.maxSecs)}.`;
  }
  if (!spec.allowCustom && Array.isArray(spec.stops) && spec.stops.length > 0 && !spec.stops.includes(secs)) {
    return "Select one of the allowed duration options.";
  }
  return null;
}

export function nearestStopIndex(stops, secs) {
  if (!Array.isArray(stops) || stops.length === 0) return 0;
  let bestIdx = 0;
  let bestDiff = Math.abs(stops[0] - secs);
  for (let i = 1; i < stops.length; i += 1) {
    const diff = Math.abs(stops[i] - secs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function getDurationControl(approval) {
  if (!approval || !Array.isArray(approval.controls)) return null;
  for (const control of approval.controls) {
    if (control?.type === "duration_select") return control;
  }
  return null;
}

function formatBytes(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return null;
  const gib = 1024 ** 3;
  const mib = 1024 ** 2;
  if (bytes >= gib) return `${(bytes / gib).toFixed(bytes % gib === 0 ? 0 : 1)} GiB`;
  if (bytes >= mib) return `${(bytes / mib).toFixed(bytes % mib === 0 ? 0 : 1)} MiB`;
  return `${bytes} B`;
}

function formatApprovalFieldValue(val) {
  if (val == null) return null;
  if (typeof val === "string") {
    const trimmed = val.trim();
    return trimmed || null;
  }
  if (typeof val === "number" || typeof val === "boolean") {
    return String(val);
  }
  if (Array.isArray(val)) {
    const parts = val.map((item) => formatApprovalFieldValue(item)).filter(Boolean);
    return parts.length > 0 ? parts.join(", ") : null;
  }
  if (typeof val === "object") {
    const parts = [];
    for (const [k, v] of Object.entries(val)) {
      const formatted = formatApprovalFieldValue(v);
      if (formatted) parts.push(`${k}: ${formatted}`);
    }
    return parts.length > 0 ? parts.join(" · ") : null;
  }
  return null;
}

function extractApprovalDetails(approval) {
  if (!approval || typeof approval !== "object") return EMPTY_LIST;
  const rows = [];
  const pushRow = (label, value) => {
    const formatted = formatApprovalFieldValue(value);
    if (formatted) rows.push({ label, value: formatted });
  };

  pushRow("Action", approval.action);
  pushRow("Target", approval.target);
  const nodeVal = approval.node ?? approval.subject?.node ?? approval.subject?.host ?? null;
  pushRow("Node", nodeVal);
  if (approval.subject && typeof approval.subject === "object") {
    const restSubject = {};
    for (const [k, v] of Object.entries(approval.subject)) {
      if ((k === "node" || k === "host") && v === nodeVal) continue;
      restSubject[k] = v;
    }
    pushRow("Subject", restSubject);
  } else if (typeof approval.subject === "string") {
    pushRow("Subject", approval.subject);
  }
  pushRow("Scope", approval.grant_scope ?? approval.scope);

  let durationShown = false;
  if (approval.duration != null) {
    pushRow("Duration", typeof approval.duration === "number" ? formatDurationSecs(approval.duration) : approval.duration);
    durationShown = true;
  } else if (typeof approval.duration_secs === "number") {
    pushRow("Duration", formatDurationSecs(approval.duration_secs));
    durationShown = true;
  } else if (typeof approval.duration_seconds === "number") {
    pushRow("Duration", formatDurationSecs(approval.duration_seconds));
    durationShown = true;
  }

  if (Array.isArray(approval.controls)) {
    for (const control of approval.controls) {
      if (control?.type === "duration_select" && typeof control.requested_secs === "number" && !durationShown) {
        pushRow("Duration", formatDurationSecs(control.requested_secs));
        durationShown = true;
      } else if (control?.type === "memory_slider" && typeof control.requested_bytes === "number") {
        pushRow("Memory", formatBytes(control.requested_bytes));
      } else if (control?.type === "cpu_slider" && typeof control.requested_milli === "number") {
        pushRow("CPU", `${control.requested_milli}m`);
      }
    }
  }

  pushRow("Expires", approval.expires_at ?? approval.expiry);
  pushRow("Reason", approval.reason);
  return rows;
}

function extractHostApprovalDetails(approval) {
  if (!approval || typeof approval !== "object") return EMPTY_LIST;
  const rows = [];
  const pushRow = (label, value, mono = false) => {
    const formatted = formatApprovalFieldValue(value);
    if (formatted) rows.push({ label, value: formatted, ...(mono ? { mono: true } : {}) });
  };

  pushRow("Command", approval.command, true);
  if (approval.appName && approval.appName !== approval.title) {
    pushRow("App", approval.appName);
  }
  if (approval.fullAccessOverride) {
    pushRow("Access", "Full-access override");
  }
  pushRow("Reason", approval.reason);
  return rows;
}

const DEFAULT_HOST_DECISION_META = Object.freeze({
  accept: { label: "Approve", variant: "primary", order: 0 },
  acceptForSession: { label: "This session", variant: "secondary", order: 1 },
  acceptAlways: { label: "Always", variant: "secondary", order: 2 },
  decline: { label: "Deny", variant: "danger", order: 3 },
  cancel: { label: "Cancel", variant: "danger", order: 4 },
});

function resolveHostApprovalActions(item) {
  const fromOptions = Array.isArray(item?.options) && item.options.length > 0
    ? item.options
      .filter((opt) => opt && typeof opt.decision === "string" && opt.decision.trim())
      .map((opt) => {
        const decision = opt.decision.trim();
        const meta = DEFAULT_HOST_DECISION_META[decision] ?? { label: decision, variant: "secondary", order: 9 };
        const label = typeof opt.label === "string" && opt.label.trim() ? opt.label.trim() : meta.label;
        const scope = typeof opt.scope === "string" && opt.scope.trim() ? opt.scope.trim() : null;
        const warning = typeof opt.warning === "string" && opt.warning.trim() ? opt.warning.trim() : null;
        return { decision, label, variant: meta.variant, order: meta.order, scope, warning };
      })
    : [];

  if (fromOptions.length > 0) {
    return fromOptions.sort((a, b) => a.order - b.order);
  }

  const rawDecisions = Array.isArray(item?.decisions) && item.decisions.length > 0
    ? item.decisions
    : ["accept", ...(item?.allowSession ? ["acceptForSession"] : []), "decline"];

  const seen = new Set();
  const resolved = [];
  for (const raw of rawDecisions) {
    if (typeof raw !== "string") continue;
    const decision = raw.trim();
    if (!decision || seen.has(decision)) continue;
    seen.add(decision);
    const meta = DEFAULT_HOST_DECISION_META[decision] ?? { label: decision, variant: "secondary", order: 9 };
    resolved.push({ decision, label: meta.label, variant: meta.variant, order: meta.order, scope: null, warning: null });
  }
  return resolved.sort((a, b) => a.order - b.order);
}

function formatHostApprovalKindBadge(requestKind) {
  const labels = {
    command: "Command Approval",
    "file-change": "File Approval",
    "file-read": "Read Approval",
    permission: "Permission Approval",
    "mcp-elicitation": "App Approval",
  };
  return labels[requestKind] ?? "Approval";
}

function shallowEqualArray(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const clientCache = new Map();

export function getSharedMomentoApiClient(origin, options = {}) {
  const key = String(origin ?? "").trim();
  if (!key) return null;
  if (!clientCache.has(key)) {
    clientCache.set(key, createMomentoApiClient({ origin: key, ...options }));
  }
  return clientCache.get(key);
}

export function clearSharedMomentoApiClients() {
  clientCache.clear();
}

function createInitialDrafts(question) {
  const drafts = {};
  const prompts = Array.isArray(question?.prompts) ? question.prompts : [];
  for (const prompt of prompts) {
    if (prompt && typeof prompt.id === "string") {
      drafts[prompt.id] = { selectedOptionIds: [], freeText: "" };
    }
  }
  return drafts;
}

function formatShortProject(projectKey) {
  if (typeof projectKey !== "string" || !projectKey.trim()) return null;
  const trimmed = projectKey.trim();
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 && slash < trimmed.length - 1 ? trimmed.slice(slash + 1) : trimmed;
}

function resolveQuestionThreadTarget(question) {
  if (!question || typeof question !== "object") return null;
  const hostChatKey = extractHostChatKey(question);
  const threadKey = typeof question.thread_key === "string" && question.thread_key.trim()
    ? question.thread_key.trim()
    : null;
  const href = typeof question.thread_link === "string" && question.thread_link.trim()
    ? question.thread_link.trim()
    : null;
  if (!hostChatKey && !threadKey && !href) return null;
  return {
    ...(hostChatKey ? { chatKey: hostChatKey } : {}),
    ...(threadKey ? { threadKey } : {}),
    ...(href ? { href } : {}),
  };
}

function resolveQuestionThreadLabel(question, threadTitles = {}) {
  const hostChatKey = extractHostChatKey(question);
  const threadKey = typeof question?.thread_key === "string" ? question.thread_key.trim() : "";
  if (hostChatKey && threadTitles?.[hostChatKey]) return threadTitles[hostChatKey];
  if (threadKey && threadTitles?.[threadKey]) return threadTitles[threadKey];
  if (typeof question?.thread_title === "string" && question.thread_title.trim()) {
    return question.thread_title.trim();
  }
  return null;
}

function stopEvent(event) {
  event?.preventDefault?.();
  event?.stopPropagation?.();
}

/**
 * Pure helper to compute the next default tab when expanding or when counts change.
 */
export function selectDefaultPillTab({
  currentTab = null,
  approvalCount = 0,
  questionCount = 0,
  activeCount = 0,
  waitingCount = 0,
} = {}) {
  const counts = {
    approval: approvalCount,
    input: questionCount,
    own: activeCount,
    waiting: waitingCount,
  };
  if (currentTab && counts[currentTab] > 0) return currentTab;
  if (approvalCount > 0) return "approval";
  if (questionCount > 0) return "input";
  if (activeCount > 0) return "own";
  if (waitingCount > 0) return "waiting";
  return currentTab ?? "input";
}

/**
 * NativeBottomPill React component (hook-compatible with T3's React + jsx runtime).
 */
export function NativeBottomPill({
  React,
  jsx,
  widgetId = "momento-dock",
  momentoOrigin,
  context = {},
  apiClient: explicitClient = null,
  hostApprovalsStore = getHostApprovalsStore(),
  onApprovalDecision = null,
  openThread = undefined,
  voiceDockActive = false,
  voiceDockRef = null,
  transcriptOpen = false,
  onVoiceDockKeyDown = null,
  onVisibilityChange = null,
  initialExpanded = false,
  initialTab = null,
  initialQuestions = null,
  initialIssues = null,
  disableLiveUpdates = false,
}) {
  const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React;
  const useMemoHook = typeof React.useMemo === "function" ? React.useMemo : (factory) => factory();

  const chatKey = context.chatKey ?? null;
  const scope = context.scope ?? "thread";
  const projectKey = context.projectKey ?? null;
  const threadId = context.threadId ?? null;
  const environmentId = context.environmentId ?? null;
  const threadTitles = context.threadTitles ?? {};

  const client = useMemoHook(() => {
    if (explicitClient) return explicitClient;
    if (!momentoOrigin) return null;
    try {
      return getSharedMomentoApiClient(momentoOrigin);
    } catch {
      return null;
    }
  }, [explicitClient, momentoOrigin]);

  const [expanded, setExpanded] = useState(Boolean(initialExpanded));
  const [activeTab, setActiveTab] = useState(initialTab);
  const [rawQuestions, setRawQuestions] = useState(() => (Array.isArray(initialQuestions) ? initialQuestions : EMPTY_LIST));
  const [rawIssues, setRawIssues] = useState(() => (Array.isArray(initialIssues) ? initialIssues : EMPTY_LIST));
  const [selectedQuestionId, setSelectedQuestionId] = useState(null);
  const [promptIndex, setPromptIndex] = useState(0);
  const [draftsByQuestionId, setDraftsByQuestionId] = useState(() => ({}));
  const [approvalReasonsById, setApprovalReasonsById] = useState(() => ({}));
  const [durationSecsById, setDurationSecsById] = useState(() => ({}));
  const [durationInputById, setDurationInputById] = useState(() => ({}));
  const [durationErrorById, setDurationErrorById] = useState(() => ({}));
  const [submittingById, setSubmittingById] = useState(() => ({}));
  const [errorMessage, setErrorMessage] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [retrying, setRetrying] = useState(false);

  // Synchronous in-flight submission guard so rapid double-clicks or Enter+click
  // can NEVER fire duplicate POST /api/v1/questions/{id}/answer requests.
  const inFlightSubmitIdsRef = useRef(new Set());
  // Monotonic refresh sequence + applied/settled watermarks so out-of-order and
  // pre-settle responses are discarded without starving updates under steady events.
  const refreshSeqRef = useRef(0);
  const lastAppliedSeqRef = useRef(0);
  const lastSettledSeqRef = useRef(0);
  // Bounded map of recently settled question IDs -> timestamp to prevent resurrection.
  const settledQuestionIdsRef = useRef(new Map());
  // Stable snapshot cache for useSyncExternalStore when hostApprovalsStore is custom/mocked.
  const approvalsSnapshotRef = useRef(EMPTY_LIST);
  const activeChatKeyRef = useRef(chatKey);
  activeChatKeyRef.current = chatKey;
  const approvalFrameIdRef = useRef(`native-bottom-pill:${widgetId}:${chatKey ?? "global"}`);
  const prevChatKeyRef = useRef(chatKey);
  const retryGenRef = useRef(0);

  const recordSettledQuestion = useCallback((questionId) => {
    if (!questionId) return;
    const nowMs = Date.now();
    const map = settledQuestionIdsRef.current;
    map.delete(questionId);
    map.set(questionId, nowMs);
    while (map.size > MAX_SETTLED_QUESTION_IDS) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
    // Bump settled sequence watermark so any in-flight refresh started before this settle is ignored.
    lastSettledSeqRef.current = ++refreshSeqRef.current;
  }, []);

  const filterOutSettledQuestions = useCallback((questions) => {
    const map = settledQuestionIdsRef.current;
    if (map.size === 0) return questions;
    const nowMs = Date.now();
    for (const [id, settledAt] of map.entries()) {
      if (nowMs - settledAt > SETTLED_QUESTION_TTL_MS) {
        map.delete(id);
      }
    }
    if (map.size === 0) return questions;
    return questions.filter((q) => !q?.id || !map.has(q.id));
  }, []);

  // Reset popover expansion, navigation indices, and error banner on thread switch.
  useEffect(() => {
    if (prevChatKeyRef.current !== chatKey) {
      prevChatKeyRef.current = chatKey;
      lastSettledSeqRef.current = ++refreshSeqRef.current;
      retryGenRef.current += 1;
      setExpanded(false);
      setSelectedQuestionId(null);
      setPromptIndex(0);
      setErrorMessage(null);
      setLoadError(null);
      setRetrying(false);
    }
  }, [chatKey]);

  // Register with hostApprovalsStore so T3's native approval drawer knows this
  // native pill handles host approvals for the current chatKey.
  useEffect(() => {
    const frameId = approvalFrameIdRef.current;
    if (!hostApprovalsStore?.setFrameStatus || !chatKey) return undefined;
    hostApprovalsStore.setFrameStatus(frameId, {
      chatKey,
      ready: true,
      active: true,
    });
    return () => {
      hostApprovalsStore?.removeFrame?.(frameId);
    };
  }, [hostApprovalsStore, chatKey]);

  const subscribeApprovals = useCallback(
    (listener) => (hostApprovalsStore?.subscribeApprovals ? hostApprovalsStore.subscribeApprovals(listener) : () => {}),
    [hostApprovalsStore],
  );
  const getApprovalsSnapshot = useCallback(() => {
    if (!hostApprovalsStore || !chatKey) return EMPTY_LIST;
    const raw = typeof hostApprovalsStore.getApprovalsForScope === "function"
      ? (hostApprovalsStore.getApprovalsForScope(chatKey, scope) ?? EMPTY_LIST)
      : (hostApprovalsStore.getApprovalsForChat?.(chatKey) ?? EMPTY_LIST);
    const next = Array.isArray(raw) ? raw : EMPTY_LIST;
    if (shallowEqualArray(approvalsSnapshotRef.current, next)) {
      return approvalsSnapshotRef.current;
    }
    approvalsSnapshotRef.current = next;
    return next;
  }, [hostApprovalsStore, chatKey, scope]);
  const hostApprovals = useSyncExternalStore(subscribeApprovals, getApprovalsSnapshot, getApprovalsSnapshot);

  // Fetch questions and issues from Momento API.
  const refreshData = useCallback(async (signal) => {
    if (!client) return;
    const seq = ++refreshSeqRef.current;
    const opChatKey = chatKey;
    const queryProject = scope === "project" && projectKey ? projectKey : null;
    const issueProject = (scope === "project" || scope === "thread") && projectKey ? projectKey : null;
    const queryThreadKey = scope === "thread"
      ? (chatKey || (environmentId && threadId ? `${environmentId}:${threadId}` : threadId) || null)
      : null;

    const issuesPromise = typeof client.listActiveAndWaitingIssues === "function"
      ? client.listActiveAndWaitingIssues({ project: issueProject }, signal)
      : (typeof client.listIssues === "function"
        ? client.listIssues({ project: issueProject }, signal)
        : Promise.resolve(EMPTY_LIST));

    const questionsPromise = scope === "thread" && typeof client.listQuestionsForThread === "function"
      ? client.listQuestionsForThread({ status: "open", project: null, chatKey, threadId, environmentId }, signal)
      : (typeof client.listQuestions === "function"
        ? client.listQuestions({ status: "open", project: queryProject, threadKey: queryThreadKey }, signal)
        : Promise.resolve(EMPTY_LIST));

    const [qResult, iResult] = await Promise.allSettled([questionsPromise, issuesPromise]);
    if (
      signal?.aborted
      || activeChatKeyRef.current !== opChatKey
      || seq <= lastSettledSeqRef.current
      || seq <= lastAppliedSeqRef.current
    ) {
      return;
    }
    lastAppliedSeqRef.current = seq;

    const qOk = qResult.status === "fulfilled" && Array.isArray(qResult.value);
    const iOk = iResult.status === "fulfilled" && Array.isArray(iResult.value);
    let firstErr = null;
    if (qOk) {
      setRawQuestions(filterOutSettledQuestions(qResult.value));
    } else if (qResult.status === "rejected") {
      firstErr = qResult.reason;
    }
    if (iOk) {
      setRawIssues(iResult.value);
    } else if (iResult.status === "rejected" && !firstErr) {
      firstErr = iResult.reason;
    }

    if (qOk) {
      setLoadError(null);
    } else if (firstErr) {
      const msg = firstErr instanceof Error && firstErr.message
        ? firstErr.message
        : "Unable to load Momento updates.";
      setLoadError(msg);
    }
  }, [client, scope, projectKey, chatKey, threadId, environmentId, filterOutSettledQuestions]);

  useEffect(() => {
    if (!client || disableLiveUpdates) return undefined;
    const ac = new AbortController();
    void refreshData(ac.signal);
    const stopLive = client.startLiveUpdates({
      onRefresh: () => {
        void refreshData(ac.signal);
      },
    });
    return () => {
      ac.abort();
      stopLive?.();
    };
  }, [client, refreshData, disableLiveUpdates]);

  // Apply fail-closed scoping to questions and issues.
  const scopedQuestionsAll = useMemoHook(
    () => filterQuestionsByScope(rawQuestions, { scope, projectKey, threadId, chatKey, environmentId })
      .filter((q) => !q?.status || q.status === "open"),
    [rawQuestions, scope, projectKey, threadId, chatKey, environmentId],
  );

  const regularQuestions = useMemoHook(
    () => scopedQuestionsAll.filter((q) => !isApprovalQuestion(q)),
    [scopedQuestionsAll],
  );

  const momentoApprovals = useMemoHook(
    () => scopedQuestionsAll.filter((q) => isApprovalQuestion(q)),
    [scopedQuestionsAll],
  );

  const scopedIssues = useMemoHook(
    () => filterIssuesByScope(rawIssues, { scope, projectKey, threadId, chatKey, environmentId }),
    [rawIssues, scope, projectKey, threadId, chatKey, environmentId],
  );

  const { active: activeTasks, waiting: waitingTasks } = useMemoHook(
    () => partitionScopedIssues(scopedIssues),
    [scopedIssues],
  );

  const hostApprovalCount = Array.isArray(hostApprovals) ? hostApprovals.length : 0;
  const questionCount = regularQuestions.length;
  const approvalCount = hostApprovalCount + momentoApprovals.length;
  const activeCount = activeTasks.length;
  const waitingCount = waitingTasks.length;
  const totalCount = questionCount + approvalCount + activeCount + waitingCount;
  const hasMomentoItems = questionCount > 0 || momentoApprovals.length > 0 || activeCount > 0 || waitingCount > 0;
  const isMomentoUnavailable = Boolean(loadError) && !hasMomentoItems;
  const isDegradedOnly = isMomentoUnavailable && hostApprovalCount === 0;
  const isVisible = totalCount > 0 || Boolean(voiceDockActive) || Boolean(loadError);
  const effectiveExpanded = isDegradedOnly ? false : expanded;

  useEffect(() => {
    if (isDegradedOnly && expanded) {
      setExpanded(false);
    }
  }, [isDegradedOnly, expanded]);

  useEffect(() => {
    onVisibilityChange?.(widgetId, isVisible, chatKey);
  }, [onVisibilityChange, widgetId, isVisible, chatKey]);

  // Track selected question by question.id instead of array index so prepended
  // questions never jump the user away or unmount their textarea mid-typing.
  const resolvedQuestionIndex = selectedQuestionId
    ? regularQuestions.findIndex((q) => q?.id === selectedQuestionId)
    : -1;
  const safeQuestionIndex = regularQuestions.length > 0
    ? (resolvedQuestionIndex >= 0 ? resolvedQuestionIndex : 0)
    : 0;
  const currentQuestion = regularQuestions[safeQuestionIndex] ?? null;

  useEffect(() => {
    const activeId = currentQuestion?.id ?? null;
    if (activeId && selectedQuestionId !== activeId) {
      setSelectedQuestionId(activeId);
    }
  }, [currentQuestion?.id, selectedQuestionId]);

  const currentPrompts = Array.isArray(currentQuestion?.prompts) ? currentQuestion.prompts : EMPTY_LIST;
  const safePromptIndex = currentPrompts.length > 0
    ? Math.max(0, Math.min(promptIndex, currentPrompts.length - 1))
    : 0;
  const currentPrompt = currentPrompts[safePromptIndex] ?? null;

  const effectiveTab = selectDefaultPillTab({
    currentTab: activeTab,
    approvalCount,
    questionCount,
    activeCount,
    waitingCount,
  });

  const handleOpenThread = useCallback((target, event) => {
    stopEvent(event);
    if (!target) return;
    const handler = typeof openThread === "function" ? openThread : getHostOpenThreadHandler();
    if (typeof handler === "function") {
      void executeOpenThreadRequest(target, { openThread: handler });
    }
  }, [openThread]);

  const handleSelectTab = useCallback((tab, event) => {
    stopEvent(event);
    setErrorMessage(null);
    if (effectiveExpanded && effectiveTab === tab) {
      setExpanded(false);
    } else {
      setActiveTab(tab);
      setExpanded(true);
    }
  }, [effectiveExpanded, effectiveTab]);

  const handleToggleExpanded = useCallback((event) => {
    stopEvent(event);
    setErrorMessage(null);
    setExpanded((prev) => !prev);
  }, []);

  const getDraftForQuestion = (question) => {
    if (!question?.id) return {};
    return draftsByQuestionId[question.id] ?? createInitialDrafts(question);
  };

  const handleOptionToggle = useCallback((question, prompt, optionId, event) => {
    stopEvent(event);
    if (!question?.id || !prompt?.id || inFlightSubmitIdsRef.current.has(question.id)) return;
    setSelectedQuestionId(question.id);
    setErrorMessage(null);
    setDraftsByQuestionId((prev) => {
      const existing = prev[question.id] ?? createInitialDrafts(question);
      const prevPromptDraft = existing[prompt.id] ?? { selectedOptionIds: [], freeText: "" };
      let nextSelected;
      if (prompt.multi_select) {
        nextSelected = prevPromptDraft.selectedOptionIds.includes(optionId)
          ? prevPromptDraft.selectedOptionIds.filter((id) => id !== optionId)
          : [...prevPromptDraft.selectedOptionIds, optionId];
      } else {
        nextSelected = prevPromptDraft.selectedOptionIds.includes(optionId) ? [] : [optionId];
      }
      return {
        ...prev,
        [question.id]: {
          ...existing,
          [prompt.id]: {
            ...prevPromptDraft,
            selectedOptionIds: nextSelected,
          },
        },
      };
    });
  }, []);

  const handleFreeTextChange = useCallback((question, prompt, nextValue) => {
    if (!question?.id || !prompt?.id || inFlightSubmitIdsRef.current.has(question.id)) return;
    setSelectedQuestionId(question.id);
    setErrorMessage(null);
    setDraftsByQuestionId((prev) => {
      const existing = prev[question.id] ?? createInitialDrafts(question);
      const prevPromptDraft = existing[prompt.id] ?? { selectedOptionIds: [], freeText: "" };
      return {
        ...prev,
        [question.id]: {
          ...existing,
          [prompt.id]: {
            ...prevPromptDraft,
            freeText: typeof nextValue === "string" ? nextValue : "",
          },
        },
      };
    });
  }, []);

  const handleBack = useCallback((event) => {
    stopEvent(event);
    setErrorMessage(null);
    if (safePromptIndex > 0) {
      setPromptIndex(safePromptIndex - 1);
    } else if (safeQuestionIndex > 0) {
      const prevQ = regularQuestions[safeQuestionIndex - 1];
      const prevPromptsLen = Array.isArray(prevQ?.prompts) ? prevQ.prompts.length : 1;
      setSelectedQuestionId(prevQ?.id ?? null);
      setPromptIndex(Math.max(0, prevPromptsLen - 1));
    }
  }, [safePromptIndex, safeQuestionIndex, regularQuestions]);

  const handleNext = useCallback((event) => {
    stopEvent(event);
    setErrorMessage(null);
    if (safePromptIndex < currentPrompts.length - 1) {
      setPromptIndex(safePromptIndex + 1);
    } else if (safeQuestionIndex < regularQuestions.length - 1) {
      const nextQ = regularQuestions[safeQuestionIndex + 1];
      setSelectedQuestionId(nextQ?.id ?? null);
      setPromptIndex(0);
    }
  }, [safePromptIndex, currentPrompts.length, safeQuestionIndex, regularQuestions]);

  const handleSubmitQuestion = useCallback(async (question, event) => {
    stopEvent(event);
    if (!question?.id || !client) return;
    // Double-submit guard (synchronous ref check before any await).
    if (inFlightSubmitIdsRef.current.has(question.id)) return;

    const drafts = getDraftForQuestion(question);
    const validation = validateQuestionDrafts(question, drafts);
    if (!validation.valid) {
      setErrorMessage(validation.error);
      return;
    }

    const opChatKey = chatKey;
    inFlightSubmitIdsRef.current.add(question.id);
    setSubmittingById((prev) => ({ ...prev, [question.id]: true }));
    setErrorMessage(null);
    try {
      const answers = buildStructuredAnswers(question, drafts);
      // ONLY call Momento's answer endpoint; NEVER send a duplicate user chat message.
      await client.answerQuestion(question.id, { answers, answer_source: null });
      recordSettledQuestion(question.id);
      setRawQuestions((prev) => prev.filter((item) => item?.id !== question.id));
      setDraftsByQuestionId((prev) => {
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      if (activeChatKeyRef.current === opChatKey) {
        setSelectedQuestionId((prev) => (prev === question.id ? null : prev));
        setPromptIndex(0);
      }
    } catch (err) {
      if (activeChatKeyRef.current === opChatKey) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to submit answer.");
      }
    } finally {
      inFlightSubmitIdsRef.current.delete(question.id);
      setSubmittingById((prev) => {
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
    }
  }, [client, chatKey, draftsByQuestionId, recordSettledQuestion]);

  const handleDismissQuestion = useCallback(async (question, event) => {
    stopEvent(event);
    if (!question?.id || !client) return;
    if (inFlightSubmitIdsRef.current.has(question.id)) return;
    const opChatKey = chatKey;
    inFlightSubmitIdsRef.current.add(question.id);
    setSubmittingById((prev) => ({ ...prev, [question.id]: true }));
    setErrorMessage(null);
    try {
      await client.dismissQuestion(question.id);
      recordSettledQuestion(question.id);
      setRawQuestions((prev) => prev.filter((item) => item?.id !== question.id));
      if (activeChatKeyRef.current === opChatKey) {
        setSelectedQuestionId((prev) => (prev === question.id ? null : prev));
        setPromptIndex(0);
      }
    } catch (err) {
      if (activeChatKeyRef.current === opChatKey) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to dismiss question.");
      }
    } finally {
      inFlightSubmitIdsRef.current.delete(question.id);
      setSubmittingById((prev) => {
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
    }
  }, [client, chatKey, recordSettledQuestion]);

  const handleHostApprovalClick = useCallback(async (approval, decision, event) => {
    stopEvent(event);
    if (!approval?.requestId) return;
    const key = `host:${approval.requestId}`;
    if (inFlightSubmitIdsRef.current.has(key)) return;
    const opChatKey = chatKey;
    inFlightSubmitIdsRef.current.add(key);
    setSubmittingById((prev) => ({ ...prev, [key]: true }));
    setErrorMessage(null);
    try {
      const targetChatKey = approval.chatKey ?? chatKey;
      const rawFeedback = approvalReasonsById[key] ?? "";
      const trimmedFeedback = typeof rawFeedback === "string" ? rawFeedback.trim() : "";
      const feedbackToSend = decision === "decline" && trimmedFeedback ? trimmedFeedback : undefined;
      const payload = {
        owningChatKey: chatKey,
        owningScope: scope,
        targetChatKey,
        requestId: approval.requestId,
        decision,
        chatKey: targetChatKey,
        ...(feedbackToSend ? { feedback: feedbackToSend } : {}),
      };
      if (typeof onApprovalDecision === "function") {
        await onApprovalDecision(payload);
      } else if (typeof hostApprovalsStore?.submitApprovalDecision === "function") {
        const result = await hostApprovalsStore.submitApprovalDecision({
          owningChatKey: chatKey,
          owningScope: scope,
          targetChatKey,
          requestId: approval.requestId,
          decision,
          ...(feedbackToSend ? { feedback: feedbackToSend } : {}),
        });
        if (result && result.ok === false && result.error && activeChatKeyRef.current === opChatKey) {
          setErrorMessage(result.error);
        } else if (feedbackToSend) {
          setApprovalReasonsById((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
        }
      }
    } catch (err) {
      if (activeChatKeyRef.current === opChatKey) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to submit approval decision.");
      }
    } finally {
      inFlightSubmitIdsRef.current.delete(key);
      setSubmittingById((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }, [chatKey, scope, onApprovalDecision, hostApprovalsStore, approvalReasonsById]);

  const handleMomentoApprovalClick = useCallback(async (question, decision, event) => {
    stopEvent(event);
    if (!question?.id || !client) return;
    if (inFlightSubmitIdsRef.current.has(question.id)) return;
    const durationControl = getDurationControl(question.approval);
    const durationSpec = durationControl ? resolveDurationControlSpec(durationControl) : null;
    const selectedDurationSecs = durationSpec
      ? (durationSecsById[question.id] ?? durationSpec.requestedSecs)
      : null;
    const activeDurationError = durationSpec
      ? (question.id in durationErrorById
        ? durationErrorById[question.id]
        : validateDurationValue(selectedDurationSecs, durationSpec))
      : null;
    if (decision === "approved" && durationSpec && activeDurationError) {
      return;
    }
    const opChatKey = chatKey;
    inFlightSubmitIdsRef.current.add(question.id);
    setSubmittingById((prev) => ({ ...prev, [question.id]: true }));
    setErrorMessage(null);
    try {
      const reason = approvalReasonsById[question.id] ?? "";
      const body = buildApprovalAnswerBody(question, {
        decision,
        reason,
        ...(decision === "approved" && selectedDurationSecs != null
          ? { grantedOverrides: { duration_seconds: selectedDurationSecs } }
          : {}),
      });
      await client.answerQuestion(question.id, body);
      recordSettledQuestion(question.id);
      setRawQuestions((prev) => prev.filter((item) => item?.id !== question.id));
      setApprovalReasonsById((prev) => {
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setDurationSecsById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setDurationInputById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setDurationErrorById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
    } catch (err) {
      if (activeChatKeyRef.current === opChatKey) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to submit approval.");
      }
    } finally {
      inFlightSubmitIdsRef.current.delete(question.id);
      setSubmittingById((prev) => {
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
    }
  }, [client, chatKey, approvalReasonsById, durationSecsById, durationErrorById, recordSettledQuestion]);

  const handleRetryLoad = useCallback(async (event) => {
    stopEvent(event);
    if (retrying || !client) return;
    const gen = ++retryGenRef.current;
    setRetrying(true);
    client.resetAuthBackoff?.();
    try {
      await refreshData();
    } finally {
      if (retryGenRef.current === gen) {
        setRetrying(false);
      }
    }
  }, [retrying, client, refreshData]);

  const handleContainerKeyDown = useCallback((event) => {
    // Stop keyboard events inside the pill from bubbling to the T3 composer underneath.
    event?.stopPropagation?.();
    if (event?.key === "Escape" && effectiveExpanded) {
      event?.preventDefault?.();
      setExpanded(false);
    }
  }, [effectiveExpanded]);

  const handleContainerStopPropagation = useCallback((event) => {
    event?.stopPropagation?.();
  }, []);

  if (!isVisible) {
    return null;
  }

  const showCrossThreadBadges = scope === "inbox" || scope === "project";

  // --- Render Popover Content ---
  let popoverBody = null;
  if (effectiveExpanded) {
    if (effectiveTab === "input") {
      if (!currentQuestion) {
        popoverBody = jsx("div", {
          className: "t3-np-empty",
          children: "No open questions in this scope.",
        }, "q-empty");
      } else {
        const qDrafts = getDraftForQuestion(currentQuestion);
        const promptDraft = currentPrompt ? (qDrafts[currentPrompt.id] ?? { selectedOptionIds: [], freeText: "" }) : { selectedOptionIds: [], freeText: "" };
        const isSubmitting = Boolean(submittingById[currentQuestion.id]);
        const canGoBack = safePromptIndex > 0 || safeQuestionIndex > 0;
        const canGoNext = safePromptIndex < currentPrompts.length - 1 || safeQuestionIndex < regularQuestions.length - 1;
        const threadTarget = resolveQuestionThreadTarget(currentQuestion);
        const threadLabel = resolveQuestionThreadLabel(currentQuestion, threadTitles);
        const projLabel = formatShortProject(currentQuestion.project);
        const options = Array.isArray(currentPrompt?.options) ? currentPrompt.options : EMPTY_LIST;
        const allowFreeText = currentPrompt ? currentPrompt.allow_free_text !== false : true;
        const validation = validateQuestionDrafts(currentQuestion, qDrafts);

        popoverBody = jsx("form", {
          className: "t3-np-question-view",
          "data-t3-pill-question-id": currentQuestion.id,
          onSubmit: (event) => void handleSubmitQuestion(currentQuestion, event),
          children: [
            jsx("div", {
              className: "t3-np-q-header",
              children: [
                jsx("div", {
                  className: "t3-np-q-badges",
                  children: [
                    ...(showCrossThreadBadges && projLabel
                      ? [jsx("span", { className: "t3-np-badge t3-np-badge-project", children: projLabel }, "proj-badge")]
                      : []),
                    ...(showCrossThreadBadges && threadLabel
                      ? [jsx("span", { className: "t3-np-badge t3-np-badge-thread", children: threadLabel }, "thread-badge")]
                      : []),
                    ...(showCrossThreadBadges && threadTarget
                      ? [jsx("button", {
                        type: "button",
                        className: "t3-np-link-btn",
                        "data-t3-pill-open-thread": "true",
                        onClick: (event) => handleOpenThread(threadTarget, event),
                        children: "Open thread",
                      }, "open-thread")]
                      : []),
                  ],
                }, "q-badges"),
                jsx("span", {
                  className: "t3-np-q-counter",
                  "data-t3-pill-question-counter": "true",
                  children: `${safeQuestionIndex + 1} / ${regularQuestions.length}`,
                }, "q-counter"),
              ],
            }, "q-header"),
            jsx("div", {
              className: "t3-np-q-title",
              children: currentQuestion.title || "Question",
            }, "q-title"),
            ...(currentQuestion.context
              ? [jsx("div", {
                className: "t3-np-q-context",
                children: String(currentQuestion.context),
              }, "q-context")]
              : []),
            ...(currentPrompt
              ? [
                jsx("div", {
                  className: "t3-np-prompt-block",
                  "data-t3-pill-prompt-id": currentPrompt.id,
                  children: [
                    ...(currentPrompts.length > 1
                      ? [jsx("div", {
                        className: "t3-np-prompt-progress",
                        "data-t3-pill-prompt-progress": "true",
                        children: `Prompt ${safePromptIndex + 1} of ${currentPrompts.length}`,
                      }, "prompt-progress")]
                      : []),
                    jsx("div", {
                      className: "t3-np-prompt-text",
                      children: currentPrompt.prompt || "",
                    }, "prompt-text"),
                    ...(options.length > 0
                      ? [jsx("div", {
                        className: "t3-np-options",
                        role: currentPrompt.multi_select ? "group" : "radiogroup",
                        children: options.map((opt) => {
                          const selected = promptDraft.selectedOptionIds.includes(opt.id);
                          return jsx("button", {
                            type: "button",
                            className: `t3-np-option${selected ? " is-selected" : ""}`,
                            "data-t3-pill-option-id": opt.id,
                            "aria-pressed": selected ? "true" : "false",
                            disabled: isSubmitting,
                            onClick: (event) => handleOptionToggle(currentQuestion, currentPrompt, opt.id, event),
                            children: [
                              jsx("span", { className: "t3-np-option-label", children: opt.label }, "lbl"),
                              ...(opt.description
                                ? [jsx("span", { className: "t3-np-option-desc", children: opt.description }, "desc")]
                                : []),
                            ],
                          }, opt.id);
                        }),
                      }, "prompt-options")]
                      : []),
                    ...(allowFreeText
                      ? [jsx("textarea", {
                        className: "t3-np-textarea",
                        "data-t3-pill-free-text": "true",
                        rows: 2,
                        disabled: isSubmitting,
                        placeholder: options.length > 0 ? "Other… (Cmd/Ctrl+Enter to submit)" : "Type your reply… (Cmd/Ctrl+Enter to submit)",
                        value: promptDraft.freeText,
                        onChange: (event) => handleFreeTextChange(currentQuestion, currentPrompt, event?.target?.value ?? ""),
                        onKeyDown: (event) => {
                          event?.stopPropagation?.();
                          if (event?.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                            void handleSubmitQuestion(currentQuestion, event);
                          }
                        },
                      }, "prompt-textarea")]
                      : []),
                  ],
                }, "prompt-block"),
              ]
              : []),
            ...(errorMessage
              ? [jsx("div", { className: "t3-np-error", role: "alert", children: errorMessage }, "q-err")]
              : []),
            jsx("div", {
              className: "t3-np-q-footer",
              children: [
                jsx("div", {
                  className: "t3-np-q-footer-left",
                  children: [
                    jsx("button", {
                      type: "button",
                      className: "t3-np-btn t3-np-btn-ghost",
                      "data-t3-pill-action": "back",
                      disabled: !canGoBack || isSubmitting,
                      onClick: handleBack,
                      children: "Back",
                    }, "btn-back"),
                    jsx("button", {
                      type: "button",
                      className: "t3-np-btn t3-np-btn-ghost",
                      "data-t3-pill-action": "next",
                      disabled: !canGoNext || isSubmitting,
                      onClick: handleNext,
                      children: "Next",
                    }, "btn-next"),
                  ],
                }, "q-footer-left"),
                jsx("div", {
                  className: "t3-np-q-footer-right",
                  children: [
                    jsx("button", {
                      type: "button",
                      className: "t3-np-btn t3-np-btn-ghost",
                      "data-t3-pill-action": "dismiss",
                      disabled: isSubmitting,
                      onClick: (event) => void handleDismissQuestion(currentQuestion, event),
                      children: "Dismiss",
                    }, "btn-dismiss"),
                    jsx("button", {
                      type: "submit",
                      className: "t3-np-btn t3-np-btn-primary",
                      "data-t3-pill-action": "submit",
                      disabled: isSubmitting || !validation.valid,
                      children: isSubmitting ? "Submitting…" : "Submit",
                    }, "btn-submit"),
                  ],
                }, "q-footer-right"),
              ],
            }, "q-footer"),
          ],
        }, `q-form-${currentQuestion.id}`);
      }
    } else if (effectiveTab === "approval") {
      const hostItems = Array.isArray(hostApprovals) ? hostApprovals : EMPTY_LIST;
      if (hostItems.length === 0 && momentoApprovals.length === 0) {
        popoverBody = jsx("div", {
          className: "t3-np-empty",
          children: "No pending approvals in this scope.",
        }, "a-empty");
      } else {
        popoverBody = jsx("div", {
          className: "t3-np-list",
          "data-t3-pill-approvals-list": "true",
          children: [
            ...(errorMessage
              ? [jsx("div", { className: "t3-np-error", role: "alert", children: errorMessage }, "a-err")]
              : []),
            ...hostItems.map((item) => {
              const hostKey = `host:${item.requestId}`;
              const busy = Boolean(item.isResponding || submittingById[hostKey]);
              const actions = resolveHostApprovalActions(item);
              const detailRows = extractHostApprovalDetails(item);
              const kindBadge = formatHostApprovalKindBadge(item.requestKind);
              const rawTitle = typeof item.title === "string" ? item.title.trim() : "";
              const titleDuplicatesBadge = Boolean(rawTitle && rawTitle.toLowerCase() === kindBadge.toLowerCase());
              const cardTitle = titleDuplicatesBadge
                ? (typeof item.appName === "string" && item.appName.trim() ? item.appName.trim() : "")
                : (rawTitle || "Approval required");
              const rawDetail = typeof item.detail === "string" ? item.detail.trim() : "";
              const rawCommand = typeof item.command === "string" ? item.command.trim() : "";
              const summaryText = rawDetail && rawDetail !== rawCommand ? rawDetail : "";
              const optionWarnings = actions
                .filter((action) => action.warning)
                .map((action) => ({
                  decision: action.decision,
                  label: action.label,
                  warning: action.warning,
                }));
              const feedbackVal = approvalReasonsById[hostKey] ?? "";
              const projLabel = formatShortProject(item.projectKey ?? item.projectName);
              const threadLabel = item.threadTitle ?? (item.chatKey ? threadTitles?.[item.chatKey] : null);
              return jsx("div", {
                className: "t3-np-card t3-np-approval-card",
                "data-t3-host-approval-id": item.requestId,
                children: [
                  jsx("div", {
                    className: "t3-np-card-meta",
                    children: [
                      jsx("span", {
                        className: "t3-np-badge t3-np-badge-approval",
                        children: kindBadge,
                      }, "kind"),
                      ...(showCrossThreadBadges && projLabel
                        ? [jsx("span", { className: "t3-np-badge t3-np-badge-project", children: projLabel }, "proj")]
                        : []),
                      ...(showCrossThreadBadges && threadLabel
                        ? [jsx("span", { className: "t3-np-badge t3-np-badge-thread", children: threadLabel }, "thr")]
                        : []),
                      ...(showCrossThreadBadges && item.chatKey
                        ? [jsx("button", {
                          type: "button",
                          className: "t3-np-link-btn",
                          "data-t3-pill-open-thread": "true",
                          onClick: (event) => handleOpenThread({ chatKey: item.chatKey }, event),
                          children: "Open thread",
                        }, "open")]
                        : []),
                    ],
                  }, "meta"),
                  ...(cardTitle
                    ? [jsx("div", { className: "t3-np-card-title", children: cardTitle }, "title")]
                    : []),
                  ...(summaryText
                    ? [jsx("div", { className: "t3-np-card-detail", children: summaryText }, "detail")]
                    : []),
                  ...(detailRows.length > 0
                    ? [jsx("dl", {
                      className: "t3-np-approval-details",
                      "data-t3-approval-details": "true",
                      children: detailRows.map((row) => jsx("div", {
                        className: "t3-np-approval-detail-row",
                        children: [
                          jsx("dt", { className: "t3-np-approval-detail-label", children: row.label }, "dt"),
                          jsx("dd", {
                            className: `t3-np-approval-detail-value${row.mono ? " is-mono" : ""}`,
                            children: row.value,
                          }, "dd"),
                        ],
                      }, row.label)),
                    }, "approval-details")]
                    : []),
                  ...(item.supportsFeedback
                    ? [jsx("input", {
                      type: "text",
                      className: "t3-np-reason-input",
                      "data-t3-approval-reason": item.requestId,
                      disabled: busy || item.canRespond === false,
                      placeholder: "Reason if you deny...",
                      value: feedbackVal,
                      onChange: (event) => {
                        const val = event?.target?.value ?? "";
                        setApprovalReasonsById((prev) => ({ ...prev, [hostKey]: val }));
                      },
                      onKeyDown: (event) => {
                        event?.stopPropagation?.();
                      },
                    }, "feedback")]
                    : []),
                  jsx("div", {
                    className: "t3-np-approval-actions",
                    children: actions.map((action) => {
                      const titleParts = [];
                      if (action.scope) titleParts.push(`Scope: ${action.scope}`);
                      if (action.warning) titleParts.push(action.warning);
                      const tooltip = titleParts.length > 0 ? titleParts.join(" — ") : undefined;
                      return jsx("button", {
                        type: "button",
                        className: `t3-np-btn t3-np-btn-${action.variant}`,
                        "data-t3-approval-decision": action.decision,
                        "data-t3-approval-scope": action.scope ?? undefined,
                        title: tooltip,
                        disabled: busy || item.canRespond === false,
                        onClick: (event) => void handleHostApprovalClick(item, action.decision, event),
                        children: action.scope ? `${action.label} (${action.scope})` : action.label,
                      }, action.decision);
                    }),
                  }, "actions"),
                  ...(optionWarnings.length > 0
                    ? [jsx("div", {
                      className: "t3-np-approval-warnings",
                      "data-t3-approval-warnings": "true",
                      children: optionWarnings.map((entry) => jsx("div", {
                        className: "t3-np-approval-warning",
                        "data-t3-approval-warning-for": entry.decision,
                        children: `${entry.label}: ${entry.warning}`,
                      }, entry.decision)),
                    }, "warnings")]
                    : []),
                  ...(item.canRespond === false
                    ? [jsx("div", {
                      className: "t3-np-approval-notice",
                      "data-t3-approval-unavailable": "true",
                      children: "Provider process is gone. Interrupt or restart the run to respond.",
                    }, "unavailable")]
                    : []),
                ],
              }, hostKey);
            }),
            ...momentoApprovals.map((q) => {
              const busy = Boolean(submittingById[q.id]);
              const projLabel = formatShortProject(q.project);
              const threadLabel = resolveQuestionThreadLabel(q, threadTitles);
              const threadTarget = resolveQuestionThreadTarget(q);
              const reasonVal = approvalReasonsById[q.id] ?? "";
              const approvalDetails = extractApprovalDetails(q.approval);
              const durationControl = getDurationControl(q.approval);
              const durationSpec = durationControl ? resolveDurationControlSpec(durationControl) : null;
              const selectedDurationSecs = durationSpec
                ? (durationSecsById[q.id] ?? durationSpec.requestedSecs)
                : null;
              const durationInputVal = durationSpec
                ? (durationInputById[q.id] ?? formatDurationInput(selectedDurationSecs))
                : "";
              const durationError = durationSpec
                ? (q.id in durationErrorById
                  ? durationErrorById[q.id]
                  : validateDurationValue(selectedDurationSecs, durationSpec))
                : null;
              const sliderIndex = durationSpec ? nearestStopIndex(durationSpec.stops, selectedDurationSecs) : 0;
              const resolvedOpts = q.approval == null ? resolveApprovalOptions(q) : null;
              const approveLabel = resolvedOpts?.approveOption?.label || "Approve";
              const denyLabel = resolvedOpts?.denyOption?.label || "Deny";
              const approvalTitle = q.approval?.title || q.title || "Approval request";
              const rawPromptText = resolvedOpts && typeof q.prompts?.[0]?.prompt === "string"
                ? q.prompts[0].prompt.trim()
                : "";
              const approvalPromptText = rawPromptText && rawPromptText !== approvalTitle.trim()
                ? rawPromptText
                : "";
              const optionDescriptions = resolvedOpts && Array.isArray(q.prompts?.[0]?.options)
                ? q.prompts[0].options
                  .map((opt) => ({
                    id: opt?.id,
                    label: typeof opt?.label === "string" ? opt.label.trim() : "",
                    description: typeof opt?.description === "string" ? opt.description.trim() : "",
                  }))
                  .filter((opt) => opt.description.length > 0)
                : EMPTY_LIST;
              return jsx("div", {
                className: "t3-np-card t3-np-approval-card",
                "data-t3-momento-approval-id": q.id,
                children: [
                  jsx("div", {
                    className: "t3-np-card-meta",
                    children: [
                      jsx("span", { className: "t3-np-badge t3-np-badge-approval", children: "Momento Approval" }, "kind"),
                      ...(showCrossThreadBadges && projLabel
                        ? [jsx("span", { className: "t3-np-badge t3-np-badge-project", children: projLabel }, "proj")]
                        : []),
                      ...(showCrossThreadBadges && threadLabel
                        ? [jsx("span", { className: "t3-np-badge t3-np-badge-thread", children: threadLabel }, "thr")]
                        : []),
                      ...(showCrossThreadBadges && threadTarget
                        ? [jsx("button", {
                          type: "button",
                          className: "t3-np-link-btn",
                          "data-t3-pill-open-thread": "true",
                          onClick: (event) => handleOpenThread(threadTarget, event),
                          children: "Open thread",
                        }, "open")]
                        : []),
                    ],
                  }, "meta"),
                  jsx("div", { className: "t3-np-card-title", children: approvalTitle }, "title"),
                  ...(q.context || q.approval?.summary
                    ? [jsx("div", { className: "t3-np-card-detail", children: String(q.approval?.summary || q.context) }, "detail")]
                    : []),
                  ...(approvalPromptText
                    ? [jsx("div", {
                      className: "t3-np-card-detail",
                      "data-t3-approval-prompt": "true",
                      children: approvalPromptText,
                    }, "approval-prompt")]
                    : []),
                  ...(optionDescriptions.length > 0
                    ? [jsx("dl", {
                      className: "t3-np-approval-details",
                      "data-t3-approval-option-descriptions": "true",
                      children: optionDescriptions.map((opt, i) => jsx("div", {
                        className: "t3-np-approval-detail-row",
                        children: [
                          jsx("dt", { className: "t3-np-approval-detail-label", children: opt.label || "Option" }, "dt"),
                          jsx("dd", { className: "t3-np-approval-detail-value", children: opt.description }, "dd"),
                        ],
                      }, opt.id ?? `${opt.label}-${i}`)),
                    }, "approval-option-descriptions")]
                    : []),
                  ...(approvalDetails.length > 0
                    ? [jsx("dl", {
                      className: "t3-np-approval-details",
                      "data-t3-approval-details": "true",
                      children: approvalDetails.map((row) => jsx("div", {
                        className: "t3-np-approval-detail-row",
                        children: [
                          jsx("dt", { className: "t3-np-approval-detail-label", children: row.label }, "dt"),
                          jsx("dd", { className: "t3-np-approval-detail-value", children: row.value }, "dd"),
                        ],
                      }, row.label)),
                    }, "approval-details")]
                    : []),
                  ...(durationSpec
                    ? [jsx("div", {
                      className: "t3-np-duration-control",
                      "data-t3-duration-control": q.id,
                      onClick: handleContainerStopPropagation,
                      onPointerDown: handleContainerStopPropagation,
                      onMouseDown: handleContainerStopPropagation,
                      onKeyDown: handleContainerStopPropagation,
                      onKeyUp: handleContainerStopPropagation,
                      children: [
                        jsx("div", {
                          className: "t3-np-duration-header",
                          children: [
                            jsx("span", { className: "t3-np-duration-label", children: durationSpec.label }, "lbl"),
                            jsx("div", {
                              className: "t3-np-duration-readout",
                              children: [
                                jsx("span", {
                                  className: "t3-np-duration-badge",
                                  "data-t3-duration-badge": q.id,
                                  children: formatDurationLabel(selectedDurationSecs),
                                }, "badge"),
                                ...(durationSpec.allowCustom
                                  ? [jsx("input", {
                                    type: "text",
                                    inputMode: "text",
                                    className: `t3-np-duration-input${durationError ? " is-invalid" : ""}`,
                                    "data-t3-duration-input": q.id,
                                    "aria-label": "Custom duration (e.g. 45, 90m, 2h 30m, 1d)",
                                    "aria-invalid": durationError ? "true" : "false",
                                    disabled: busy,
                                    placeholder: "e.g. 90m",
                                    value: durationInputVal,
                                    onChange: (event) => {
                                      const raw = event?.target?.value ?? "";
                                      setDurationInputById((prev) => ({ ...prev, [q.id]: raw }));
                                      const parsed = parseCustomDurationInput(raw, {
                                        minSecs: durationSpec.minSecs,
                                        maxSecs: durationSpec.maxSecs,
                                        allowCustom: durationSpec.allowCustom,
                                        allowedSecs: durationSpec.stops,
                                      });
                                      if (parsed.ok) {
                                        setDurationSecsById((prev) => ({ ...prev, [q.id]: parsed.secs }));
                                        setDurationErrorById((prev) => ({ ...prev, [q.id]: null }));
                                      } else {
                                        setDurationErrorById((prev) => ({ ...prev, [q.id]: parsed.error }));
                                      }
                                    },
                                    onKeyDown: (event) => {
                                      event?.stopPropagation?.();
                                    },
                                  }, "custom-input")]
                                  : []),
                              ],
                            }, "readout"),
                          ],
                        }, "dur-header"),
                        jsx("input", {
                          type: "range",
                          className: "t3-np-duration-slider",
                          "data-t3-duration-slider": q.id,
                          "aria-label": "Duration slider",
                          "aria-valuetext": formatDurationLabel(selectedDurationSecs),
                          min: 0,
                          max: Math.max(0, durationSpec.stops.length - 1),
                          step: 1,
                          disabled: busy,
                          value: sliderIndex,
                          onChange: (event) => {
                            const rawIdx = Number.parseInt(String(event?.target?.value ?? ""), 10);
                            const clampedIdx = Number.isFinite(rawIdx)
                              ? Math.max(0, Math.min(durationSpec.stops.length - 1, rawIdx))
                              : 0;
                            const nextSecs = durationSpec.stops[clampedIdx];
                            if (typeof nextSecs === "number" && Number.isFinite(nextSecs)) {
                              setDurationSecsById((prev) => ({ ...prev, [q.id]: nextSecs }));
                              setDurationInputById((prev) => ({ ...prev, [q.id]: formatDurationInput(nextSecs) }));
                              setDurationErrorById((prev) => ({ ...prev, [q.id]: null }));
                            }
                          },
                          onKeyDown: (event) => {
                            event?.stopPropagation?.();
                          },
                        }, "dur-slider"),
                        jsx("div", {
                          className: "t3-np-duration-bounds",
                          children: [
                            jsx("span", { children: formatDurationLabel(durationSpec.sliderMinSecs) }, "min"),
                            jsx("span", {
                              className: "t3-np-duration-hint",
                              children: `Requested: ${formatDurationLabel(durationSpec.requestedSecs)}`,
                            }, "req"),
                            jsx("span", { children: formatDurationLabel(durationSpec.sliderMaxSecs) }, "max"),
                          ],
                        }, "dur-bounds"),
                        ...(durationError
                          ? [jsx("div", {
                            className: "t3-np-duration-error",
                            role: "alert",
                            "data-t3-duration-error": q.id,
                            children: durationError,
                          }, "dur-err")]
                          : []),
                      ],
                    }, "duration-control")]
                    : []),
                  jsx("input", {
                    type: "text",
                    className: "t3-np-reason-input",
                    "data-t3-approval-reason": q.id,
                    disabled: busy,
                    placeholder: "Optional reason…",
                    value: reasonVal,
                    onChange: (event) => {
                      const val = event?.target?.value ?? "";
                      setApprovalReasonsById((prev) => ({ ...prev, [q.id]: val }));
                    },
                    onKeyDown: (event) => {
                      event?.stopPropagation?.();
                    },
                  }, "reason"),
                  jsx("div", {
                    className: "t3-np-approval-actions",
                    children: [
                      jsx("button", {
                        type: "button",
                        className: "t3-np-btn t3-np-btn-primary",
                        "data-t3-momento-decision": "approved",
                        disabled: busy || Boolean(durationError),
                        onClick: (event) => void handleMomentoApprovalClick(q, "approved", event),
                        children: approveLabel,
                      }, "approve"),
                      jsx("button", {
                        type: "button",
                        className: "t3-np-btn t3-np-btn-danger",
                        "data-t3-momento-decision": "declined",
                        disabled: busy,
                        onClick: (event) => void handleMomentoApprovalClick(q, "declined", event),
                        children: denyLabel,
                      }, "deny"),
                    ],
                  }, "actions"),
                ],
              }, `momento:${q.id}`);
            }),
          ],
        }, "approvals-list");
      }
    } else {
      const tasks = effectiveTab === "waiting" ? waitingTasks : activeTasks;
      if (tasks.length === 0) {
        popoverBody = jsx("div", {
          className: "t3-np-empty",
          children: effectiveTab === "waiting" ? "No waiting tasks in this scope." : "No active tasks in this scope.",
        }, "t-empty");
      } else {
        popoverBody = jsx("div", {
          className: "t3-np-list",
          "data-t3-pill-tasks-list": effectiveTab,
          children: tasks.map((issue) => {
            const projLabel = formatShortProject(issue.project_key ?? issue.project);
            return jsx("div", {
              className: "t3-np-card t3-np-task-card",
              "data-t3-pill-issue-id": issue.id,
              children: [
                jsx("div", {
                  className: "t3-np-card-meta",
                  children: [
                    jsx("span", { className: "t3-np-task-id", children: issue.id }, "id"),
                    ...(issue.status
                      ? [jsx("span", { className: "t3-np-badge t3-np-badge-status", children: String(issue.status) }, "st")]
                      : []),
                    ...(showCrossThreadBadges && projLabel
                      ? [jsx("span", { className: "t3-np-badge t3-np-badge-project", children: projLabel }, "proj")]
                      : []),
                  ],
                }, "meta"),
                jsx("div", { className: "t3-np-card-title", children: issue.title || issue.id }, "title"),
              ],
            }, issue.id);
          }),
        }, `tasks-${effectiveTab}`);
      }
    }
  }

  // --- Render Pill Bar (identical layout in both collapsed and popped-out states) ---
  // Tab order: Active (`own`), Waiting (`waiting`), Questions (`input`), Approvals (`approval`, yellow),
  // followed immediately by the inline native voice dock (right of Approvals, left of chevron),
  // followed by the collapse/expand chevron.
  // In degraded-only mode (Momento down, no cached items, no host approvals), render a single
  // compact rounded pill bar with status dot, muted label, inline Retry, and inline voice dock.
  const voiceDockNode = jsx("div", {
    ref: voiceDockRef,
    className: "t3-composer-voice-dock t3-np-voice-dock",
    "data-t3-voice-dock-slot": chatKey ?? "",
    "data-t3-native-voice-dock": "true",
    "data-voice-dock-active": voiceDockActive ? "true" : "false",
    "data-transcript-open": voiceDockActive && transcriptOpen ? "true" : "false",
    tabIndex: voiceDockActive ? 0 : undefined,
    "aria-expanded": voiceDockActive ? transcriptOpen : undefined,
    "aria-label": voiceDockActive ? "Toggle live voice transcript" : undefined,
    title: voiceDockActive ? (transcriptOpen ? "Hide live transcript" : "Click to show live transcript") : undefined,
    onKeyDown: onVoiceDockKeyDown,
  }, "inline-voice-dock");

  const barChildren = isDegradedOnly
    ? [
      jsx("div", {
        className: "t3-np-degraded-status",
        role: "status",
        "data-t3-pill-load-error": "true",
        children: [
          jsx("span", { className: "t3-np-degraded-dot", "aria-hidden": "true" }, "dot"),
          jsx("span", { className: "t3-np-degraded-label", title: loadError, children: "Momento unavailable" }, "lbl"),
          jsx("button", {
            type: "button",
            className: "t3-np-link-btn t3-np-retry-btn t3-np-inline-retry",
            "data-t3-pill-retry": "true",
            disabled: retrying,
            onClick: handleRetryLoad,
            children: retrying ? "Retrying…" : "Retry",
          }, "retry"),
        ],
      }, "degraded-status"),
      voiceDockNode,
    ]
    : [
      jsx("div", {
        className: "t3-np-tabs",
        role: "tablist",
        children: [
          ...(!isMomentoUnavailable
            ? [
              jsx("button", {
                type: "button",
                role: "tab",
                className: `t3-np-chip${effectiveExpanded && effectiveTab === "own" ? " is-active" : ""}`,
                "data-t3-pill-tab": "own",
                "aria-selected": effectiveExpanded && effectiveTab === "own" ? "true" : "false",
                onClick: (event) => handleSelectTab("own", event),
                children: [
                  jsx("span", { className: "t3-np-chip-label", children: "Active" }, "lbl"),
                  jsx("span", { className: "t3-np-chip-count", children: String(activeCount) }, "cnt"),
                ],
              }, "tab-own"),
              jsx("button", {
                type: "button",
                role: "tab",
                className: `t3-np-chip${effectiveExpanded && effectiveTab === "waiting" ? " is-active" : ""}`,
                "data-t3-pill-tab": "waiting",
                "aria-selected": effectiveExpanded && effectiveTab === "waiting" ? "true" : "false",
                onClick: (event) => handleSelectTab("waiting", event),
                children: [
                  jsx("span", { className: "t3-np-chip-label", children: "Waiting" }, "lbl"),
                  jsx("span", { className: "t3-np-chip-count", children: String(waitingCount) }, "cnt"),
                ],
              }, "tab-waiting"),
              jsx("button", {
                type: "button",
                role: "tab",
                className: `t3-np-chip${questionCount > 0 ? " has-items" : ""}${effectiveExpanded && effectiveTab === "input" ? " is-active" : ""}`,
                "data-t3-pill-tab": "input",
                "aria-selected": effectiveExpanded && effectiveTab === "input" ? "true" : "false",
                onClick: (event) => handleSelectTab("input", event),
                children: [
                  jsx("span", { className: "t3-np-chip-label", children: "Questions" }, "lbl"),
                  jsx("span", { className: "t3-np-chip-count", children: String(questionCount) }, "cnt"),
                ],
              }, "tab-input"),
            ]
            : []),
          jsx("button", {
            type: "button",
            role: "tab",
            className: `t3-np-chip t3-np-chip-approval${approvalCount > 0 ? " is-amber" : ""}${effectiveExpanded && effectiveTab === "approval" ? " is-active" : ""}`,
            "data-t3-pill-tab": "approval",
            "data-t3-pill-approval-amber": approvalCount > 0 ? "true" : "false",
            "aria-selected": effectiveExpanded && effectiveTab === "approval" ? "true" : "false",
            onClick: (event) => handleSelectTab("approval", event),
            children: [
              jsx("span", { className: "t3-np-chip-label", children: "Approvals" }, "lbl"),
              jsx("span", { className: "t3-np-chip-count", children: String(approvalCount) }, "cnt"),
            ],
          }, "tab-approval"),
        ],
      }, "pill-tabs"),
      ...(isMomentoUnavailable
        ? [jsx("button", {
          type: "button",
          className: "t3-np-link-btn t3-np-retry-btn t3-np-inline-retry",
          "data-t3-pill-load-error": "true",
          "data-t3-pill-retry": "true",
          disabled: retrying,
          title: `Momento unavailable: ${loadError}`,
          onClick: handleRetryLoad,
          children: retrying ? "Retrying…" : "Retry Momento",
        }, "inline-retry-momento")]
        : []),
      // Inline compact native voice dock: ALWAYS directly right of the yellow Approvals button
      // and directly left of the collapse/expand chevron, in BOTH collapsed and expanded states.
      voiceDockNode,
      jsx("button", {
        type: "button",
        className: "t3-np-chevron",
        "data-t3-pill-toggle": "true",
        "aria-expanded": effectiveExpanded ? "true" : "false",
        "aria-label": effectiveExpanded ? "Collapse pill" : "Expand pill",
        title: effectiveExpanded ? "Collapse" : "Expand",
        onClick: handleToggleExpanded,
        children: effectiveExpanded ? "▾" : "▴",
      }, "pill-chevron"),
    ];

  return jsx("div", {
    className: `t3-native-bottom-pill${effectiveExpanded ? " is-expanded" : " is-collapsed"}`,
    "data-t3-native-bottom-pill": "true",
    "data-pill-kind": "native",
    "data-t3-pill-container": `native:${widgetId}`,
    "data-t3-pill-widget-id": widgetId,
    "data-t3-pill-scope": scope,
    "data-expanded": effectiveExpanded ? "true" : "false",
    "data-voice-dock-active": voiceDockActive ? "true" : "false",
    onClick: handleContainerStopPropagation,
    onKeyDown: handleContainerKeyDown,
    onKeyUp: handleContainerStopPropagation,
    children: [
      ...(loadError && hasMomentoItems
        ? [jsx("div", {
          className: "t3-np-load-error",
          role: "status",
          "data-t3-pill-load-error": "true",
          children: [
            jsx("span", { className: "t3-np-load-error-text", title: loadError, children: "Momento sync paused" }, "err-txt"),
            jsx("button", {
              type: "button",
              className: "t3-np-link-btn t3-np-retry-btn",
              "data-t3-pill-retry": "true",
              disabled: retrying,
              onClick: handleRetryLoad,
              children: retrying ? "Retrying…" : "Retry",
            }, "err-retry"),
          ],
        }, "pill-load-error")]
        : []),
      ...(effectiveExpanded
        ? [jsx("div", {
          className: "t3-np-popover",
          "data-t3-pill-popover": "true",
          "data-t3-pill-active-tab": effectiveTab,
          children: popoverBody,
        }, "pill-popover")]
        : []),
      jsx("div", {
        className: `t3-np-bar${isDegradedOnly ? " is-degraded" : ""}`,
        "data-t3-pill-bar": "true",
        "data-t3-pill-degraded": isDegradedOnly ? "true" : undefined,
        children: barChildren,
      }, "pill-bar"),
    ],
  });
}
