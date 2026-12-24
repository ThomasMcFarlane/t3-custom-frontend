export const WIDGET_PROTOCOL = "t3.widget.v1";

export const ALLOWED_APPROVAL_DECISIONS = Object.freeze([
  "accept",
  "acceptForSession",
  "acceptAlways",
  "decline",
  "cancel",
]);

const ALLOWED_DECISION_SET = new Set(ALLOWED_APPROVAL_DECISIONS);

const APPROVAL_KIND_LABELS = Object.freeze({
  command: "Command approval",
  "file-change": "File change approval",
  "file-read": "File read approval",
  permission: "App permission approval",
  "mcp-elicitation": "App access approval",
});

// Keywords that identify a native AskUserQuestion / pendingUserInput prompt as
// an access, secret, resource, or permission approval (Keywarden SSH approvals,
// agent-resource raise prompts, Cloudwarden secret_request, MCP allow-access).
const APPROVAL_PROMPT_TITLE_RE =
  /\b(keywarden|cloudwarden|agent-resource|ssh approval|command approval|host approval|allow access|secret[_\s-]?request|raise\s+(?:limit|quota|memory|ram|cpu|disk)|permission\s+(?:request|prompt|approval))\b/i;

const APPROVAL_OPTION_POSITIVE_RE =
  /^\s*(?:always\s+)?(?:approve|allow|grant|permit|accept|yes)\b/i;
const APPROVAL_OPTION_NEGATIVE_RE =
  /^\s*(?:refuse|deny|decline|reject|block|cancel|no)\b/i;
const APPROVAL_OPTION_SESSION_RE =
  /\b(always|for\s+this\s+session|for\s+session|remember|persist)\b/i;

// Concise two-option fallback when a prompt omits tool names (e.g. "Allow 16G" / "Deny",
// "Allow access" / "Deny", "Approve" / "Refuse"), excluding broad policy/design questions
// such as "Allow all" / "Deny all" or 3-option design approvals.
const CONCISE_APPROVE_OPTION_RE =
  /^\s*(?:allow|approve|grant|permit)(?:\s+(?:access|once|this|request|command|\d+(?:\.\d+)?\s*(?:[kmgt]i?b?|[kmgt]|%|mb|gb|tb|mib|gib|tib)?))?\s*$/i;
const CONCISE_DENY_OPTION_RE =
  /^\s*(?:deny|refuse|decline|reject)(?:\s+(?:access|this|request|command))?\s*$/i;

const GENERIC_QUESTION_HEADER_RE = /^question\s+\d+$/i;

function mapApprovalOptionDecisions(rawOptions) {
  if (!Array.isArray(rawOptions) || rawOptions.length < 2 || rawOptions.length > 4) {
    return null;
  }
  const usedDecisions = new Set();
  const mapped = [];
  for (const opt of rawOptions) {
    if (!opt || typeof opt !== "object") return null;
    // Preserve native drawer when any option carries a preview (command/diff/snippet).
    if (cleanString(opt.preview) !== null) return null;
    const label = cleanString(opt.label) ?? cleanString(opt.value);
    const rawValue = typeof opt.value === "string" && opt.value.length > 0
      ? opt.value
      : (typeof opt.label === "string" && opt.label.length > 0 ? opt.label : label);
    if (!label || !rawValue) return null;

    let decision = null;
    if (APPROVAL_OPTION_NEGATIVE_RE.test(label)) {
      if (!usedDecisions.has("decline")) {
        decision = "decline";
      } else if (!usedDecisions.has("cancel")) {
        decision = "cancel";
      }
    } else if (APPROVAL_OPTION_POSITIVE_RE.test(label)) {
      if (APPROVAL_OPTION_SESSION_RE.test(label)) {
        if (/\balways\b/i.test(label) && !usedDecisions.has("acceptAlways")) {
          decision = "acceptAlways";
        } else if (!usedDecisions.has("acceptForSession")) {
          decision = "acceptForSession";
        } else if (!usedDecisions.has("acceptAlways")) {
          decision = "acceptAlways";
        }
      } else if (!usedDecisions.has("accept")) {
        decision = "accept";
      } else if (!usedDecisions.has("acceptForSession")) {
        decision = "acceptForSession";
      } else if (!usedDecisions.has("acceptAlways")) {
        decision = "acceptAlways";
      }
    }
    if (!decision || usedDecisions.has(decision)) return null;
    usedDecisions.add(decision);
    const desc = cleanString(opt.description);
    mapped.push({
      decision,
      label,
      rawValue,
      description: desc && desc !== label ? desc : null,
    });
  }
  return mapped.length === rawOptions.length ? mapped : null;
}

/**
 * Returns true when a native T3 `pendingUserInput` prompt is a single-question
 * binary/choice permission or approval prompt (such as Keywarden SSH approval,
 * agent-resource limit raise, Cloudwarden secret_request, or MCP allow-access)
 * that must be bridged into the custom bottom pill's yellow-shield Approvals
 * bucket rather than rendered in the native composer prompt drawer.
 */
export function isApprovalUserInput(userInput) {
  if (!userInput || typeof userInput !== "object") return false;
  if (!cleanString(userInput.requestId)) return false;
  // Message-mode prompts are dismissible natively and have no pill dismiss action.
  if (cleanString(userInput.responseCapability) === "message") return false;
  const questions = Array.isArray(userInput.questions) ? userInput.questions : null;
  if (!questions || questions.length !== 1) return false;
  const q = questions[0];
  if (!q || typeof q !== "object") return false;
  if (q.multiSelect) return false;
  const options = Array.isArray(q.options) ? q.options : null;
  if (!options || options.length < 2 || options.length > 4) return false;

  const mapped = mapApprovalOptionDecisions(options);
  if (!mapped) return false;

  const hasPositive = mapped.some(
    (entry) => entry.decision === "accept" || entry.decision === "acceptForSession" || entry.decision === "acceptAlways",
  );
  const hasNegative = mapped.some(
    (entry) => entry.decision === "decline" || entry.decision === "cancel",
  );
  if (!hasPositive || !hasNegative) return false;

  const headerText = cleanString(q.header) ?? "";
  const questionText = cleanString(q.question) ?? "";
  if (APPROVAL_PROMPT_TITLE_RE.test(headerText) || APPROVAL_PROMPT_TITLE_RE.test(questionText)) {
    return true;
  }

  // Concise two-option fallback for toolless resource/access prompts (e.g. "Allow 16G" / "Deny").
  if (mapped.length === 2) {
    const concisePos = mapped.some((entry) => CONCISE_APPROVE_OPTION_RE.test(entry.label));
    const conciseNeg = mapped.some((entry) => CONCISE_DENY_OPTION_RE.test(entry.label));
    return concisePos && conciseNeg;
  }
  return false;
}

/**
 * Maps a bridged approval `pendingUserInput` into a standard `t3:host_approvals`
 * item (`requestKind: "permission"`) plus an internal decision -> `{ [questionId]: value }`
 * answer map for `onRespondToUserInput`.
 */
export function serialiseApprovalUserInput(
  userInput,
  {
    chatKey,
    environmentId = null,
    threadId = null,
    threadTitle = null,
    projectKey = null,
    projectName = null,
    projectIconUrl = null,
    source = "thread",
    canOperate = true,
    isResponding = false,
  } = {},
) {
  if (!isApprovalUserInput(userInput)) return null;
  const requestId = cleanString(userInput.requestId);
  const resolvedChatKey = cleanString(chatKey);
  if (!requestId || !resolvedChatKey) return null;

  const q = userInput.questions[0];
  const mapped = mapApprovalOptionDecisions(q.options);
  if (!mapped || mapped.length === 0) return null;

  const questionId = cleanString(q.id) ?? "question";
  const rawHeader = cleanString(q.header);
  const header = rawHeader && !GENERIC_QUESTION_HEADER_RE.test(rawHeader) ? rawHeader : null;
  const questionText = cleanString(q.question) ?? "";
  const title = header || "Permission approval";
  const responseCapability = cleanString(userInput.responseCapability) ?? "live";
  const canRespond = responseCapability !== "not_resumable" && Boolean(canOperate);

  const options = [];
  const decisionToAnswerValue = Object.create(null);
  const descriptions = [];

  for (const entry of mapped) {
    if (entry.description) descriptions.push(`${entry.label}: ${entry.description}`);
    decisionToAnswerValue[entry.decision] = entry.rawValue;
    options.push(Object.freeze({ decision: entry.decision, label: entry.label }));
  }

  const detail = questionText || descriptions.join("\n");
  const reason = questionText && descriptions.length > 0 ? descriptions.join(" · ") : null;
  const resolvedProjectKey = cleanString(projectKey);
  const resolvedProjectName = cleanString(projectName);
  const resolvedProjectIconUrl = cleanString(projectIconUrl);
  const allowSession = options.some(
    (opt) => opt.decision === "acceptForSession" || opt.decision === "acceptAlways",
  );

  const item = Object.freeze({
    requestId,
    chatKey: resolvedChatKey,
    environmentId: cleanString(environmentId),
    threadId: cleanString(threadId),
    threadTitle: cleanString(threadTitle),
    ...(resolvedProjectKey ? { projectKey: resolvedProjectKey } : {}),
    ...(resolvedProjectName ? { projectName: resolvedProjectName } : {}),
    ...(resolvedProjectIconUrl ? { projectIconUrl: resolvedProjectIconUrl } : {}),
    source: source === "child" ? "child" : "thread",
    requestKind: "permission",
    title,
    detail,
    command: null,
    allowSession,
    reason,
    appName: header,
    responseCapability,
    canRespond,
    isResponding: Boolean(isResponding),
    fullAccessOverride: false,
    supportsFeedback: false,
    options: Object.freeze(options),
  });

  return {
    item,
    questionId,
    decisionToAnswerValue: Object.freeze(decisionToAnswerValue),
  };
}

/**
 * Filters bridged approval prompts out of a thread's `pendingUserInputs` list
 * only when the custom bottom pill is actively ready to render them.
 */
export function filterVisibleUserInputs(userInputs, pillHandlesApprovals) {
  if (!Array.isArray(userInputs) || userInputs.length === 0) return userInputs;
  if (!pillHandlesApprovals) return userInputs;
  let removedAny = false;
  const kept = [];
  for (const item of userInputs) {
    if (isApprovalUserInput(item)) {
      removedAny = true;
    } else {
      kept.push(item);
    }
  }
  return removedAny ? (kept.length === 0 ? EMPTY_APPROVALS : kept) : userInputs;
}

const EMPTY_APPROVALS = Object.freeze([]);
const DEFAULT_GLOBAL_KEY = "__t3HostApprovalsStore";

function cleanString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function normaliseOptions(options) {
  if (!Array.isArray(options) || options.length === 0) return null;
  const result = [];
  for (const opt of options) {
    if (!opt || typeof opt !== "object") continue;
    const decision = cleanString(opt.decision);
    if (!decision) continue;
    const label = cleanString(opt.label) ?? decision;
    const entry = { decision, label };
    const scope = cleanString(opt.scope);
    if (scope) entry.scope = scope;
    const warning = cleanString(opt.warning);
    if (warning) entry.warning = warning;
    result.push(Object.freeze(entry));
  }
  return result.length > 0 ? Object.freeze(result) : null;
}

export function serialiseHostApproval(
  approval,
  {
    chatKey,
    environmentId = null,
    threadId = null,
    threadTitle = null,
    projectKey = null,
    projectName = null,
    projectIconUrl = null,
    source = "thread",
    canOperate = true,
    isResponding = false,
  } = {},
) {
  if (!approval || typeof approval !== "object") return null;
  const requestId = cleanString(approval.requestId);
  const resolvedChatKey = cleanString(chatKey);
  if (!requestId || !resolvedChatKey) return null;

  const requestKind = cleanString(approval.requestKind) ?? "command";
  const title = approval.pushHooks
    ? "Push hooks approval"
    : (APPROVAL_KIND_LABELS[requestKind] ?? "Approval required");
  const detail = typeof approval.detail === "string" ? approval.detail : "";
  const reason = cleanString(approval.reason);
  const appName = cleanString(approval.appName);
  const responseCapability = cleanString(approval.responseCapability) ?? "live";
  const canRespond = responseCapability === "live" && Boolean(canOperate);
  const options = normaliseOptions(approval.options);
  const command = cleanString(approval.command) ?? (requestKind === "command" && detail ? detail : null);
  const allowSession = Boolean(
    options ? options.some((opt) => opt.decision === "acceptForSession") : true,
  );
  const resolvedProjectKey = cleanString(projectKey);
  const resolvedProjectName = cleanString(projectName);
  const resolvedProjectIconUrl = cleanString(projectIconUrl);

  return Object.freeze({
    requestId,
    chatKey: resolvedChatKey,
    environmentId: cleanString(environmentId),
    threadId: cleanString(threadId),
    threadTitle: cleanString(threadTitle),
    ...(resolvedProjectKey ? { projectKey: resolvedProjectKey } : {}),
    ...(resolvedProjectName ? { projectName: resolvedProjectName } : {}),
    ...(resolvedProjectIconUrl ? { projectIconUrl: resolvedProjectIconUrl } : {}),
    source: source === "child" ? "child" : "thread",
    requestKind,
    title,
    detail,
    command,
    allowSession,
    reason,
    appName,
    responseCapability,
    canRespond,
    isResponding: Boolean(isResponding),
    fullAccessOverride: Boolean(approval.fullAccessOverride),
    supportsFeedback: Boolean(approval.supportsFeedback),
    ...(options ? { options } : {}),
  });
}

export function buildHostApprovalsMessage({ chatKey = null, approvals = EMPTY_APPROVALS } = {}) {
  return {
    protocol: WIDGET_PROTOCOL,
    type: "t3:host_approvals",
    chatKey: cleanString(chatKey),
    approvals: Array.isArray(approvals) ? approvals : [],
  };
}

export function buildApprovalResultMessage({ requestId = null, ok = false, error = null } = {}) {
  const payload = {
    protocol: WIDGET_PROTOCOL,
    type: "t3:approval_result",
    requestId: cleanString(requestId),
    ok: Boolean(ok),
  };
  if (!payload.ok && typeof error === "string" && error.trim()) {
    payload.error = error.trim();
  }
  return payload;
}

export function isHostApprovalsReadyMessage(data) {
  if (!data || typeof data !== "object") return false;
  if (data.protocol !== WIDGET_PROTOCOL || data.type !== "t3:widget_ready") return false;
  return Boolean(data.capabilities?.hostApprovals === true || data.supportsHostApprovals === true);
}

function isAllowedDecisionForApproval(approval, decision) {
  if (Array.isArray(approval?.options) && approval.options.length > 0) {
    return approval.options.some((opt) => opt && opt.decision === decision);
  }
  return ALLOWED_DECISION_SET.has(decision);
}

function extractMessageFromValue(value) {
  if (!value) return null;
  if (value instanceof Error && value.message) return value.message;
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "object") {
    if (typeof value.message === "string" && value.message.trim()) return value.message.trim();
    const nested = value.error ?? value.defect ?? null;
    if (nested) return extractMessageFromValue(nested);
  }
  return null;
}

function extractRpcError(result) {
  if (!result || typeof result !== "object") return null;
  if (result.ok === true) return null;
  if (typeof result.error === "string" && result.error.trim()) return result.error.trim();
  if (result._tag === "Failure") {
    const cause = result.cause;
    if (cause && typeof cause === "object") {
      const direct = extractMessageFromValue(cause.error ?? cause.defect ?? null);
      if (direct) return direct;
      if (Array.isArray(cause.reasons)) {
        for (const reason of cause.reasons) {
          const msg = extractMessageFromValue(reason);
          if (msg) return msg;
        }
      }
    }
    return "Failed to submit approval decision.";
  }
  return null;
}

export function createHostApprovalsStore() {
  const frames = new Map();
  const readinessListeners = new Set();
  const approvalListeners = new Set();
  const readyChatKeys = new Set();

  // Map<chatKey, Map<ownerToken, { approvals, signature, respond }>>
  const threadSources = new Map();
  // Map<parentChatKey, Map<ownerToken, { approvals, signature, respond }>>
  const childSources = new Map();
  // Cached merged frozen arrays per chatKey for referential stability in useSyncExternalStore.
  const mergedCache = new Map();
  // Guard against duplicate concurrent submissions for the same requestId.
  const inFlightRequests = new Set();

  const getActiveOwnerEntry = (sourceMap, chatKey) => {
    const owners = sourceMap.get(chatKey);
    if (!owners || owners.size === 0) return null;
    let latest = null;
    for (const entry of owners.values()) {
      latest = entry;
    }
    return latest;
  };

  const notifyReadiness = () => {
    for (const listener of [...readinessListeners]) {
      try {
        listener();
      } catch {
        // Ignore subscriber errors.
      }
    }
  };

  const notifyApprovals = () => {
    for (const listener of [...approvalListeners]) {
      try {
        listener();
      } catch {
        // Ignore subscriber errors.
      }
    }
  };

  const recomputeReadyChatKeys = () => {
    const nextReady = new Set();
    for (const frame of frames.values()) {
      if (frame.ready && frame.active && frame.chatKey) {
        nextReady.add(frame.chatKey);
      }
    }
    let changed = nextReady.size !== readyChatKeys.size;
    if (!changed) {
      for (const key of nextReady) {
        if (!readyChatKeys.has(key)) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;
    readyChatKeys.clear();
    for (const key of nextReady) readyChatKeys.add(key);
    notifyReadiness();
  };

  const recomputeMerged = (chatKey) => {
    const threadEntry = getActiveOwnerEntry(threadSources, chatKey);
    const childEntry = getActiveOwnerEntry(childSources, chatKey);
    const threadList = threadEntry?.approvals ?? EMPTY_APPROVALS;
    const childList = childEntry?.approvals ?? EMPTY_APPROVALS;
    if (threadList.length === 0 && childList.length === 0) {
      mergedCache.delete(chatKey);
      return;
    }
    const seen = new Set();
    const merged = [];
    for (const item of threadList) {
      if (seen.has(item.requestId)) continue;
      seen.add(item.requestId);
      merged.push(item);
    }
    for (const item of childList) {
      if (seen.has(item.requestId)) continue;
      seen.add(item.requestId);
      merged.push(item);
    }
    mergedCache.set(chatKey, Object.freeze(merged));
  };

  const setFrameStatus = (frameId, { chatKey = null, ready = false, active = true } = {}) => {
    if (!frameId) return;
    const key = cleanString(chatKey);
    frames.set(frameId, {
      chatKey: key,
      ready: Boolean(ready),
      active: Boolean(active),
    });
    recomputeReadyChatKeys();
  };

  const removeFrame = (frameId) => {
    if (!frameId || !frames.has(frameId)) return;
    frames.delete(frameId);
    recomputeReadyChatKeys();
  };

  const isHostApprovalsReady = (chatKey) => {
    const key = cleanString(chatKey);
    return Boolean(key && readyChatKeys.has(key));
  };

  const DEFAULT_OWNER_TOKEN = Symbol("default-owner");

  const publishSource = (sourceMap, chatKey, approvals, respond, ownerToken) => {
    const key = cleanString(chatKey);
    if (!key) return;
    const token = ownerToken ?? DEFAULT_OWNER_TOKEN;
    const list = Array.isArray(approvals) ? approvals.filter(Boolean) : [];
    const signature = JSON.stringify(list);
    let owners = sourceMap.get(key);
    const prevActive = getActiveOwnerEntry(sourceMap, key);
    if (list.length === 0) {
      if (!owners || !owners.has(token)) return;
      owners.delete(token);
      if (owners.size === 0) sourceMap.delete(key);
      const nextActive = getActiveOwnerEntry(sourceMap, key);
      if ((prevActive?.signature ?? "[]") !== (nextActive?.signature ?? "[]")) {
        recomputeMerged(key);
        notifyApprovals();
      }
      return;
    }
    if (!owners) {
      owners = new Map();
      sourceMap.set(key, owners);
    }
    // Re-insert so the most recently updated owner is last in iteration order.
    owners.delete(token);
    owners.set(token, {
      approvals: Object.freeze(list),
      signature,
      respond: typeof respond === "function" ? respond : null,
    });
    if ((prevActive?.signature ?? "[]") !== signature) {
      recomputeMerged(key);
      notifyApprovals();
    }
  };

  const clearSource = (sourceMap, chatKey, ownerToken) => {
    const key = cleanString(chatKey);
    if (!key) return;
    const owners = sourceMap.get(key);
    if (!owners) return;
    const token = ownerToken ?? DEFAULT_OWNER_TOKEN;
    if (!owners.has(token)) return;
    const prevActive = getActiveOwnerEntry(sourceMap, key);
    owners.delete(token);
    if (owners.size === 0) sourceMap.delete(key);
    const nextActive = getActiveOwnerEntry(sourceMap, key);
    if ((prevActive?.signature ?? "[]") !== (nextActive?.signature ?? "[]")) {
      recomputeMerged(key);
      notifyApprovals();
    }
  };

  const publishThreadApprovals = (chatKey, approvals, respond, ownerToken = null) => {
    publishSource(threadSources, chatKey, approvals, respond, ownerToken);
  };

  const clearThreadApprovals = (chatKey, ownerToken = null) => {
    clearSource(threadSources, chatKey, ownerToken);
  };

  const publishChildApprovals = (parentChatKey, approvals, respond, ownerToken = null) => {
    publishSource(childSources, parentChatKey, approvals, respond, ownerToken);
  };

  const clearChildApprovals = (parentChatKey, ownerToken = null) => {
    clearSource(childSources, parentChatKey, ownerToken);
  };

  const getApprovalsForChat = (chatKey) => {
    const key = cleanString(chatKey);
    if (!key) return EMPTY_APPROVALS;
    return mergedCache.get(key) ?? EMPTY_APPROVALS;
  };

  const submitApprovalDecision = async ({
    owningChatKey = null,
    targetChatKey = null,
    requestId = null,
    decision = null,
    feedback = undefined,
  } = {}) => {
    const ownerKey = cleanString(owningChatKey);
    const hasExplicitTarget = targetChatKey !== null && targetChatKey !== undefined;
    const targetKey = cleanString(targetChatKey);
    const reqId = cleanString(requestId);
    const dec = cleanString(decision);

    if (!reqId) {
      return buildApprovalResultMessage({ requestId: null, ok: false, error: "Missing requestId." });
    }
    if (!dec) {
      return buildApprovalResultMessage({ requestId: reqId, ok: false, error: "Missing approval decision." });
    }
    if (!ownerKey) {
      return buildApprovalResultMessage({ requestId: reqId, ok: false, error: "No active thread context." });
    }
    if (hasExplicitTarget && !targetKey) {
      return buildApprovalResultMessage({ requestId: reqId, ok: false, error: "Invalid approval target chatKey." });
    }
    if (feedback !== undefined && feedback !== null && typeof feedback !== "string") {
      return buildApprovalResultMessage({ requestId: reqId, ok: false, error: "Invalid approval feedback." });
    }
    const normalisedFeedback = typeof feedback === "string" ? feedback : undefined;

    // Only allow resolving approvals that belong to owningChatKey's active thread
    // or owningChatKey's child approval tray (strict multi-pane isolation).
    let matchedApproval = null;
    let matchedRespond = null;

    const threadEntry = getActiveOwnerEntry(threadSources, ownerKey);
    if (threadEntry) {
      const candidate = threadEntry.approvals.find((a) => a.requestId === reqId) ?? null;
      if (candidate) {
        if (targetKey && targetKey !== ownerKey && targetKey !== candidate.chatKey) {
          return buildApprovalResultMessage({
            requestId: reqId,
            ok: false,
            error: "Approval target thread mismatch.",
          });
        }
        matchedApproval = candidate;
        matchedRespond = threadEntry.respond;
      }
    }

    if (!matchedApproval) {
      const childEntry = getActiveOwnerEntry(childSources, ownerKey);
      if (childEntry) {
        const candidate = childEntry.approvals.find((a) => a.requestId === reqId) ?? null;
        if (candidate) {
          if (targetKey && targetKey !== candidate.chatKey && targetKey !== ownerKey) {
            return buildApprovalResultMessage({
              requestId: reqId,
              ok: false,
              error: "Approval target thread mismatch.",
            });
          }
          matchedApproval = candidate;
          matchedRespond = childEntry.respond;
        }
      }
    }

    if (!matchedApproval) {
      return buildApprovalResultMessage({
        requestId: reqId,
        ok: false,
        error: "Approval request is no longer pending.",
      });
    }

    if (!isAllowedDecisionForApproval(matchedApproval, dec)) {
      return buildApprovalResultMessage({
        requestId: reqId,
        ok: false,
        error: `Unsupported approval decision: ${dec}`,
      });
    }

    if (!matchedApproval.canRespond) {
      return buildApprovalResultMessage({
        requestId: reqId,
        ok: false,
        error: matchedApproval.responseCapability !== "live"
          ? "Provider process is gone. Interrupt or restart the run to respond."
          : "Cannot respond to this approval in the current thread.",
      });
    }

    if (matchedApproval.isResponding || inFlightRequests.has(reqId)) {
      return buildApprovalResultMessage({
        requestId: reqId,
        ok: false,
        error: "Approval decision is already being submitted.",
      });
    }

    if (typeof matchedRespond !== "function") {
      return buildApprovalResultMessage({
        requestId: reqId,
        ok: false,
        error: "Approval responder is unavailable.",
      });
    }

    inFlightRequests.add(reqId);
    try {
      const result = await matchedRespond(reqId, dec, normalisedFeedback, matchedApproval);
      const err = extractRpcError(result);
      if (err) {
        return buildApprovalResultMessage({ requestId: reqId, ok: false, error: err });
      }
      if (result === undefined) {
        return buildApprovalResultMessage({
          requestId: reqId,
          ok: false,
          error: "Approval decision could not be submitted.",
        });
      }
      return buildApprovalResultMessage({ requestId: reqId, ok: true });
    } catch (err) {
      return buildApprovalResultMessage({
        requestId: reqId,
        ok: false,
        error: err instanceof Error && err.message ? err.message : "Failed to submit approval decision.",
      });
    } finally {
      inFlightRequests.delete(reqId);
    }
  };

  return {
    setFrameStatus,
    removeFrame,
    isHostApprovalsReady,
    publishThreadApprovals,
    clearThreadApprovals,
    publishChildApprovals,
    clearChildApprovals,
    getApprovalsForChat,
    submitApprovalDecision,
    subscribeReadiness(listener) {
      if (typeof listener !== "function") return () => {};
      readinessListeners.add(listener);
      return () => readinessListeners.delete(listener);
    },
    subscribeApprovals(listener) {
      if (typeof listener !== "function") return () => {};
      approvalListeners.add(listener);
      return () => approvalListeners.delete(listener);
    },
  };
}

export function getHostApprovalsStore() {
  if (!globalThis[DEFAULT_GLOBAL_KEY]) {
    globalThis[DEFAULT_GLOBAL_KEY] = createHostApprovalsStore();
  }
  return globalThis[DEFAULT_GLOBAL_KEY];
}

export function useHostApprovalsReady(React, chatKey, store = getHostApprovalsStore()) {
  const { useCallback, useSyncExternalStore } = React;
  const subscribe = useCallback(
    (listener) => store.subscribeReadiness(listener),
    [store],
  );
  const getSnapshot = useCallback(
    () => store.isHostApprovalsReady(chatKey),
    [store, chatKey],
  );
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

export function usePublishThreadApprovals(
  React,
  {
    chatKey = null,
    environmentId = null,
    threadId = null,
    threadTitle = null,
    projectKey = null,
    projectName = null,
    projectIconUrl = null,
    approvals = EMPTY_APPROVALS,
    respondingRequestIds = EMPTY_APPROVALS,
    userInputs = EMPTY_APPROVALS,
    userInputRespondingRequestIds = EMPTY_APPROVALS,
    canOperate = true,
    onRespond = null,
    onRespondUserInput = null,
    store = getHostApprovalsStore(),
  } = {},
) {
  const { useEffect, useRef } = React;
  const ownerTokenRef = useRef(null);
  if (!ownerTokenRef.current) ownerTokenRef.current = Symbol("thread-approvals");
  const respondRef = useRef(onRespond);
  respondRef.current = onRespond;
  const respondUserInputRef = useRef(onRespondUserInput);
  respondUserInputRef.current = onRespondUserInput;

  const respondingSet = new Set(Array.isArray(respondingRequestIds) ? respondingRequestIds : []);
  const userInputRespondingSet = new Set(
    Array.isArray(userInputRespondingRequestIds) ? userInputRespondingRequestIds : [],
  );
  const serialised = [];
  const seenRequestIds = new Set();
  const bridgedUserInputByRequestId = new Map();
  if (chatKey && Array.isArray(approvals)) {
    for (const approval of approvals) {
      const item = serialiseHostApproval(approval, {
        chatKey,
        environmentId,
        threadId,
        threadTitle,
        projectKey,
        projectName,
        projectIconUrl,
        source: "thread",
        canOperate,
        isResponding: respondingSet.has(approval?.requestId),
      });
      if (item && !seenRequestIds.has(item.requestId)) {
        seenRequestIds.add(item.requestId);
        serialised.push(item);
      }
    }
  }
  if (chatKey && Array.isArray(userInputs)) {
    for (const userInput of userInputs) {
      const bridged = serialiseApprovalUserInput(userInput, {
        chatKey,
        environmentId,
        threadId,
        threadTitle,
        projectKey,
        projectName,
        projectIconUrl,
        source: "thread",
        canOperate,
        isResponding: userInputRespondingSet.has(userInput?.requestId),
      });
      if (bridged && !seenRequestIds.has(bridged.item.requestId)) {
        seenRequestIds.add(bridged.item.requestId);
        serialised.push(bridged.item);
        bridgedUserInputByRequestId.set(bridged.item.requestId, bridged);
      }
    }
  }
  const bridgedMapRef = useRef(bridgedUserInputByRequestId);
  bridgedMapRef.current = bridgedUserInputByRequestId;
  const signature = JSON.stringify(serialised);

  useEffect(() => {
    if (!chatKey) return;
    store.publishThreadApprovals(
      chatKey,
      serialised,
      (requestId, decision, feedback) => {
        const bridged = bridgedMapRef.current.get(requestId);
        if (bridged) {
          const answerValue = bridged.decisionToAnswerValue[decision];
          if (!answerValue) {
            return { ok: false, error: `Unsupported approval decision: ${decision}` };
          }
          const respondFn = respondUserInputRef.current;
          if (typeof respondFn !== "function") {
            return { ok: false, error: "User input responder is unavailable." };
          }
          return respondFn(requestId, { [bridged.questionId]: answerValue });
        }
        return respondRef.current?.(requestId, decision, feedback);
      },
      ownerTokenRef.current,
    );
  }, [store, chatKey, signature]);

  useEffect(() => {
    const token = ownerTokenRef.current;
    if (!chatKey) return undefined;
    return () => {
      store.clearThreadApprovals(chatKey, token);
    };
  }, [store, chatKey]);
}

export function usePublishChildApprovals(
  React,
  {
    parentChatKey = null,
    entries = EMPTY_APPROVALS,
    canOperateEnv = null,
    respondRpc = null,
    store = getHostApprovalsStore(),
  } = {},
) {
  const { useEffect, useRef, useState } = React;
  const ownerTokenRef = useRef(null);
  if (!ownerTokenRef.current) ownerTokenRef.current = Symbol("child-approvals");
  const respondRpcRef = useRef(respondRpc);
  respondRpcRef.current = respondRpc;
  const canOperateRef = useRef(canOperateEnv);
  canOperateRef.current = canOperateEnv;
  const [respondingIds, setRespondingIds] = useState(() => []);

  const respondingSet = new Set(respondingIds);
  const entryByRequestId = new Map();
  const serialised = [];
  if (parentChatKey && Array.isArray(entries)) {
    for (const entry of entries) {
      const approval = entry?.approval;
      const thread = entry?.thread;
      if (!approval || !thread?.environmentId || !thread?.threadId) continue;
      const childChatKey = `${thread.environmentId}:${thread.threadId}`;
      const canOp = typeof canOperateRef.current === "function"
        ? Boolean(canOperateRef.current(thread.environmentId))
        : true;
      const item = serialiseHostApproval(approval, {
        chatKey: childChatKey,
        environmentId: thread.environmentId,
        threadId: thread.threadId,
        threadTitle: entry.title ?? null,
        source: "child",
        canOperate: canOp,
        isResponding: respondingSet.has(approval.requestId),
      });
      if (item) {
        serialised.push(item);
        entryByRequestId.set(item.requestId, entry);
      }
    }
  }
  const entryMapRef = useRef(entryByRequestId);
  entryMapRef.current = entryByRequestId;
  const signature = JSON.stringify(serialised);

  useEffect(() => {
    if (!parentChatKey) return;
    store.publishChildApprovals(
      parentChatKey,
      serialised,
      async (requestId, decision, feedback) => {
        const entry = entryMapRef.current.get(requestId);
        if (!entry || !entry.thread) {
          return { ok: false, error: "Child approval request is no longer pending." };
        }
        const canOp = typeof canOperateRef.current === "function"
          ? Boolean(canOperateRef.current(entry.thread.environmentId))
          : true;
        if (!canOp) {
          return { ok: false, error: "Cannot respond to this child thread approval." };
        }
        const rpc = respondRpcRef.current;
        if (typeof rpc !== "function") {
          return { ok: false, error: "Approval RPC is unavailable." };
        }
        setRespondingIds((prev) => (prev.includes(requestId) ? prev : [...prev, requestId]));
        try {
          return await rpc({
            environmentId: entry.thread.environmentId,
            input: {
              threadId: entry.thread.threadId,
              requestId,
              decision,
              ...(feedback === undefined ? {} : { feedback }),
            },
          });
        } finally {
          setRespondingIds((prev) => prev.filter((id) => id !== requestId));
        }
      },
      ownerTokenRef.current,
    );
  }, [store, parentChatKey, signature]);

  useEffect(() => {
    const token = ownerTokenRef.current;
    if (!parentChatKey) return undefined;
    return () => {
      store.clearChildApprovals(parentChatKey, token);
    };
  }, [store, parentChatKey]);
}

function ChildEnvPermissionWatcher({ React, envId, useCanOperate, onPermissionChange }) {
  const { useEffect } = React;
  const allowed = Boolean(typeof useCanOperate === "function" ? useCanOperate(envId) : true);
  useEffect(() => {
    onPermissionChange(envId, allowed);
  }, [envId, allowed, onPermissionChange]);
  return null;
}

export function TrialChildApprovalsBridge({
  React,
  jsx,
  parentChatKey = null,
  entries = EMPTY_APPROVALS,
  useCanOperate = null,
  fallbackCanOperateEnv = null,
  respondRpc = null,
  store = getHostApprovalsStore(),
}) {
  const { useCallback, useState } = React;
  const [envPermissions, setEnvPermissions] = useState(() => ({}));
  const handlePermissionChange = useCallback((envId, allowed) => {
    setEnvPermissions((prev) => (prev[envId] === allowed ? prev : { ...prev, [envId]: allowed }));
  }, []);

  const uniqueEnvIds = [];
  const seenEnvs = new Set();
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      const envId = cleanString(entry?.thread?.environmentId);
      if (!envId || seenEnvs.has(envId)) continue;
      seenEnvs.add(envId);
      uniqueEnvIds.push(envId);
    }
  }

  usePublishChildApprovals(React, {
    parentChatKey,
    entries,
    canOperateEnv: (envId) => {
      if (Object.prototype.hasOwnProperty.call(envPermissions, envId)) {
        return Boolean(envPermissions[envId]);
      }
      return typeof fallbackCanOperateEnv === "function" ? Boolean(fallbackCanOperateEnv(envId)) : true;
    },
    respondRpc,
    store,
  });

  if (typeof jsx !== "function" || uniqueEnvIds.length === 0) return null;
  return uniqueEnvIds.map((envId) => jsx(ChildEnvPermissionWatcher, {
    React,
    envId,
    useCanOperate,
    onPermissionChange: handlePermissionChange,
  }, envId));
}
