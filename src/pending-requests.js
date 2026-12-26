import {
  getWidgetAttentionStore,
  setHostThreadIdResolver,
} from "./widget-attention.mjs";
import {
  extractProjectionApprovals,
  getHostApprovalsStore,
  serialiseApprovalUserInput,
  serialiseHostApproval,
} from "./host-approvals.mjs";

const labels = {
  approval: "Approval",
  question: "Question",
  secret_request: "Secret request",
  link_request: "Link request",
  feedback_request: "Feedback request",
  handoff_request: "Move request",
  widget_attention: "Needs input",
};

const internalKinds = new Set(["auth_refresh", "dynamic_tool_call"]);
const activeRunStatuses = new Set(["preparing", "starting", "running", "waiting"]);
const listeners = new Set();
const empty = Object.freeze([]);
let selectedRequest = null;
let latestRequests = empty;

const millis = date => date?.epochMilliseconds ?? Date.parse(date);
const keyFor = ({ environmentId, threadId }) => `${environmentId}:${threadId}`;
const sortRequests = (a, b) => b.createdAt - a.createdAt || a.key.localeCompare(b.key);

const GENERIC_SLUGS = new Set([
  "main",
  "master",
  "dev",
  "develop",
  "development",
  "staging",
  "prod",
  "production",
  "release",
  "head",
  "test",
  "tests",
  "tmp",
  "temp",
  "default",
  "src",
  "app",
  "web",
  "api",
  "docs",
  "repo",
  "worktree",
]);
const T3_SHORT_SLUG_RE = /^t3-([0-9a-f]{8,64})$/i;
const MCP_LAUNCH_HEX_RE = /^mcp:launch:([0-9a-f]{8,})$/i;
const ORCHESTRATOR_TITLE_RE = /\bOrchestrator$/i;

function isShellSettled(thread) {
  return (thread?.settledOverride ?? thread?.source?.settledOverride) === "settled";
}

function isShellOrchestrator(thread) {
  return typeof thread?.title === "string" && ORCHESTRATOR_TITLE_RE.test(thread.title.trim());
}

function shellTimestamp(thread) {
  const ts = millis(
    thread?.updatedAt
    ?? thread?.source?.updatedAt
    ?? thread?.createdAt
    ?? thread?.source?.createdAt,
  );
  return Number.isFinite(ts) ? ts : 0;
}

function getShellDirectParentKeys(thread) {
  const keys = [];
  const seen = new Set();
  const add = (envId, threadId) => {
    if (typeof envId !== "string" || !envId.trim() || typeof threadId !== "string" || !threadId.trim()) return;
    const k = `${envId.trim()}:${threadId.trim()}`;
    if (!seen.has(k)) {
      seen.add(k);
      keys.push(k);
    }
  };
  const addDelegated = (delegated) => {
    if (!delegated) return;
    if (typeof delegated === "string") {
      const trimmed = delegated.trim();
      if (!trimmed) return;
      const isBarePrefixedThreadId = trimmed.startsWith("mcp:") || trimmed.startsWith("thread:");
      if (isBarePrefixedThreadId) {
        add(thread?.environmentId, trimmed);
        if (!seen.has(trimmed)) {
          seen.add(trimmed);
          keys.push(trimmed);
        }
      } else if (trimmed.includes(":")) {
        if (!seen.has(trimmed)) {
          seen.add(trimmed);
          keys.push(trimmed);
        }
      } else {
        add(thread?.environmentId, trimmed);
        if (!seen.has(trimmed)) {
          seen.add(trimmed);
          keys.push(trimmed);
        }
      }
      return;
    }
    if (typeof delegated === "object") {
      const parentEnv = delegated.environmentId ?? delegated.parentEnvironmentId ?? thread?.environmentId;
      const parentId = delegated.threadId ?? delegated.parentThreadId ?? delegated.id;
      add(parentEnv, parentId);
    }
  };
  const delegatedCandidates = [
    thread?.delegatedFrom,
    thread?.source?.delegatedFrom,
    thread?.metadata?.delegatedFrom,
    thread?.source?.metadata?.delegatedFrom,
    thread?.lineage?.delegatedFrom,
    thread?.source?.lineage?.delegatedFrom,
  ];
  let delegatedEnvFallback = null;
  for (const candidate of delegatedCandidates) {
    if (candidate && typeof candidate === "object" && !delegatedEnvFallback) {
      delegatedEnvFallback = candidate.environmentId ?? candidate.parentEnvironmentId ?? null;
    }
    addDelegated(candidate);
  }
  const lineageCandidates = [
    thread?.lineage,
    thread?.source?.lineage,
    thread?.metadata?.lineage,
    thread?.source?.metadata?.lineage,
  ];
  for (const lineage of lineageCandidates) {
    if (lineage && typeof lineage === "object" && lineage.parentThreadId) {
      add(
        lineage.parentEnvironmentId ?? delegatedEnvFallback ?? thread?.environmentId,
        lineage.parentThreadId,
      );
    }
  }
  return keys;
}

function addProjectTokensFromString(raw, out, { stripOrchestrator = false } = {}) {
  if (typeof raw !== "string") return;
  let cleaned = raw.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!cleaned) return;
  if (stripOrchestrator && ORCHESTRATOR_TITLE_RE.test(cleaned)) {
    cleaned = cleaned.replace(/\s*\bOrchestrator$/i, "").trim();
  }
  if (!cleaned) return;
  const withoutGit = cleaned.replace(/\.git$/i, "");
  const lower = withoutGit.toLowerCase();

  // Extract <org>/<repo> and <repo> from standard worktree or mirror paths.
  const wtMarker = "/.worktrees/";
  const wtIdx = withoutGit.indexOf(wtMarker);
  if (wtIdx >= 0) {
    const rest = withoutGit.slice(wtIdx + wtMarker.length).split("/").filter(Boolean);
    if (rest.length >= 3 && rest[0] !== ".base" && rest[1] !== ".base") {
      const org = rest[0].toLowerCase();
      const repo = rest[2].toLowerCase();
      out.add(`${org}/${repo}`);
      if (!GENERIC_SLUGS.has(repo)) out.add(repo);
    }
  }
  const repoMarker = "/repositories/";
  const repoIdx = withoutGit.indexOf(repoMarker);
  if (repoIdx >= 0) {
    const rest = withoutGit.slice(repoIdx + repoMarker.length).split("/").filter(Boolean);
    if (rest.length >= 2 && !rest[0].startsWith(".")) {
      const org = rest[0].toLowerCase();
      const repo = rest[1].toLowerCase();
      out.add(`${org}/${repo}`);
      if (!GENERIC_SLUGS.has(repo)) out.add(repo);
    }
  }

  // Handle "org/repo" slugs directly, or path basenames.
  if (!withoutGit.includes("/")) {
    if (!GENERIC_SLUGS.has(lower)) out.add(lower);
  } else if (!withoutGit.startsWith("/") && withoutGit.split("/").filter(Boolean).length === 2) {
    const [org, repo] = withoutGit.split("/").filter(Boolean).map(s => s.toLowerCase());
    out.add(`${org}/${repo}`);
    if (!GENERIC_SLUGS.has(repo)) out.add(repo);
  } else {
    const segs = withoutGit.split("/").filter(Boolean);
    const tail = segs[segs.length - 1]?.toLowerCase();
    if (tail && !GENERIC_SLUGS.has(tail)) out.add(tail);
  }
}

function buildProjectMap(rawProjects) {
  const byId = new Map();
  if (!rawProjects) return byId;
  const register = (project, fallbackId = null) => {
    if (!project || typeof project !== "object") return;
    const id = project.id ?? project.projectId ?? fallbackId;
    const envId = project.environmentId ?? null;
    if (envId !== null && envId !== undefined && String(envId) && id !== null && id !== undefined && String(id)) {
      byId.set(`${String(envId)}:${String(id)}`, project);
    }
    if (id !== null && id !== undefined && String(id)) {
      if (!byId.has(String(id))) byId.set(String(id), project);
    }
  };
  if (Array.isArray(rawProjects)) {
    for (const p of rawProjects) register(p);
  } else if (rawProjects instanceof Map) {
    for (const [k, p] of rawProjects.entries()) register(p, k);
  } else if (typeof rawProjects === "object") {
    for (const [k, p] of Object.entries(rawProjects)) register(p, k);
  }
  return byId;
}

function collectShellProjectTokens(thread, projectById, meta) {
  const tokens = new Set();
  const envId = thread?.environmentId != null && thread.environmentId !== "" ? String(thread.environmentId) : null;
  const pid = thread?.projectId ?? thread?.source?.projectId ?? null;
  const project = pid !== null && pid !== undefined
    ? (envId ? projectById.get(`${envId}:${pid}`) : null) ?? projectById.get(String(pid))
    : null;
  if (project) {
    addProjectTokensFromString(project.slug, tokens);
    addProjectTokensFromString(project.repo, tokens);
    addProjectTokensFromString(project.name, tokens);
    addProjectTokensFromString(project.title, tokens);
    addProjectTokensFromString(project.workspaceRoot, tokens);
    addProjectTokensFromString(project.cwd, tokens);
    addProjectTokensFromString(project.path, tokens);
  }
  addProjectTokensFromString(meta?.repo, tokens);
  addProjectTokensFromString(meta?.projectName, tokens);
  addProjectTokensFromString(meta?.workspaceRoot, tokens);
  addProjectTokensFromString(meta?.worktreePath, tokens);
  addProjectTokensFromString(meta?.cwd, tokens);
  addProjectTokensFromString(thread?.repo ?? thread?.source?.repo, tokens);
  addProjectTokensFromString(thread?.projectName ?? thread?.source?.projectName, tokens);
  addProjectTokensFromString(thread?.workspaceRoot ?? thread?.source?.workspaceRoot, tokens);
  addProjectTokensFromString(thread?.worktreePath ?? thread?.source?.worktreePath, tokens);
  addProjectTokensFromString(thread?.cwd ?? thread?.source?.cwd, tokens);
  if (isShellOrchestrator(thread)) {
    addProjectTokensFromString(thread.title, tokens, { stripOrchestrator: true });
  }
  return tokens;
}

function extractWorktreeTaskSlugs(thread, meta) {
  const slugs = new Set();
  const paths = [
    meta?.worktreePath,
    meta?.cwd,
    meta?.workspaceRoot,
    thread?.worktreePath,
    thread?.cwd,
    thread?.source?.worktreePath,
    thread?.source?.cwd,
  ];
  for (const rawPath of paths) {
    if (typeof rawPath !== "string" || !rawPath.trim()) continue;
    const normalized = rawPath.replace(/\\/g, "/");
    const marker = "/.worktrees/";
    const idx = normalized.indexOf(marker);
    if (idx < 0) continue;
    const rest = normalized.slice(idx + marker.length).split("/").filter(Boolean);
    // Strict standard layout only: /.worktrees/<org>/<task>/<repo> (exactly 3 segments).
    // Rejects 2-segment org-only paths and arbitrary nested subdir paths.
    if (rest.length === 3 && rest[0] !== ".base" && rest[1] !== ".base") {
      const candidate = rest[1].toLowerCase();
      if (!GENERIC_SLUGS.has(candidate)) {
        slugs.add(candidate);
      }
    }
  }
  const branches = [
    thread?.branch,
    thread?.gitBranch,
    thread?.source?.branch,
    thread?.source?.gitBranch,
  ];
  for (const rawBranch of branches) {
    if (typeof rawBranch !== "string" || !rawBranch.trim()) continue;
    const trimmed = rawBranch.trim();
    const lowerFull = trimmed.toLowerCase();
    if (!GENERIC_SLUGS.has(lowerFull)) {
      slugs.add(lowerFull);
    }
    const lastSlash = trimmed.lastIndexOf("/");
    if (lastSlash >= 0 && lastSlash < trimmed.length - 1) {
      const tail = trimmed.slice(lastSlash + 1).trim().toLowerCase();
      if (tail && !GENERIC_SLUGS.has(tail)) {
        slugs.add(tail);
      }
    }
  }
  return slugs;
}

function extractLaunchHex(threadId) {
  if (typeof threadId !== "string") return null;
  const match = MCP_LAUNCH_HEX_RE.exec(threadId.trim());
  return match ? match[1].toLowerCase() : null;
}

function extractThreadMetadata(thread, projection = null) {
  const src = thread?.source ?? null;
  const projThread = projection?.thread ?? null;
  const proj = thread?.project ?? src?.project ?? projection?.project ?? projThread?.project ?? null;
  const pickString = (...values) => {
    for (const value of values) {
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return null;
  };
  return {
    title: pickString(projThread?.title, thread?.title),
    projectId: pickString(projThread?.projectId, thread?.projectId, src?.projectId, proj?.id),
    workspaceRoot: pickString(
      projThread?.workspaceRoot,
      proj?.workspaceRoot,
      thread?.workspaceRoot,
      src?.workspaceRoot,
      projection?.workspaceRoot,
    ),
    worktreePath: pickString(
      projThread?.worktreePath,
      thread?.worktreePath,
      src?.worktreePath,
      projection?.worktreePath,
    ),
    cwd: pickString(projThread?.cwd, thread?.cwd, src?.cwd, projection?.cwd),
    repo: pickString(projThread?.repo, proj?.repo, thread?.repo, src?.repo),
    projectName: pickString(projThread?.projectName, proj?.name, thread?.projectName, src?.projectName),
  };
}

function getThreadMetadataMap() {
  if (!(globalThis.__t3ThreadMetadata instanceof Map)) {
    globalThis.__t3ThreadMetadata = new Map();
  }
  return globalThis.__t3ThreadMetadata;
}

function publishThreadMetadata(key, next) {
  if (!key || !next) return false;
  const store = getThreadMetadataMap();
  const prev = store.get(key) ?? null;
  const merged = {
    title: next.title ?? prev?.title ?? null,
    projectId: next.projectId ?? prev?.projectId ?? null,
    workspaceRoot: next.workspaceRoot ?? prev?.workspaceRoot ?? null,
    worktreePath: next.worktreePath ?? prev?.worktreePath ?? null,
    cwd: next.cwd ?? prev?.cwd ?? null,
    repo: next.repo ?? prev?.repo ?? null,
    projectName: next.projectName ?? prev?.projectName ?? null,
  };
  if (
    prev &&
    prev.title === merged.title &&
    prev.projectId === merged.projectId &&
    prev.workspaceRoot === merged.workspaceRoot &&
    prev.worktreePath === merged.worktreePath &&
    prev.cwd === merged.cwd &&
    prev.repo === merged.repo &&
    prev.projectName === merged.projectName
  ) {
    return false;
  }
  store.set(key, merged);
  return true;
}

let threadMetadataEventScheduled = false;

function scheduleMicrotask(fn) {
  if (typeof globalThis.queueMicrotask === "function") {
    globalThis.queueMicrotask(fn);
  } else {
    Promise.resolve().then(fn);
  }
}

function notifyThreadMetadataChanged() {
  if (threadMetadataEventScheduled) return;
  threadMetadataEventScheduled = true;
  scheduleMicrotask(() => {
    threadMetadataEventScheduled = false;
    if (typeof globalThis.window?.dispatchEvent === "function" && typeof Event === "function") {
      globalThis.window.dispatchEvent(new Event("t3-thread-metadata"));
    }
  });
}

function runtimeKind(summary) {
  if (internalKinds.has(summary.kind)) return null;
  if (summary.userOnly) return "input";
  return summary.kind === "user_input" ? "question" : "approval";
}

function optionalCardKind(item) {
  if (item.type === "handoff_request" && item.handoffStatus === "pending") return item.type;
  if (item.type === "feedback_request" && item.feedbackStatus === "pending") return item.type;
  return null;
}

function waitingCardKind(item, liveRunIds, lastUserAction) {
  const optionalKind = optionalCardKind(item);
  if (optionalKind) return optionalKind;
  if (item.status !== "waiting" || item.nodeId == null) return null;
  if (item.type === "secret_request" && liveRunIds.has(item.runId)) return item.type;
  if (item.type === "link_request" && lastUserAction <= millis(item.startedAt ?? item.updatedAt)) {
    return item.type;
  }
  return null;
}

function readThreadRequests(thread, projection) {
  const sources = new Map();
  const add = (id, kind, createdAt) => {
    if (kind) sources.set(id, { id, kind, createdAt: millis(createdAt) || 0 });
  };
  if (!projection) {
    // Keep the shell's leading request visible while the detail subscription starts.
    const summary = thread.source?.pendingRuntimeRequest;
    if (summary) add(summary.id, runtimeKind(summary), summary.createdAt);
    return sources;
  }
  for (const request of projection.runtimeRequests) {
    if (request.status === "pending") add(request.id, runtimeKind(request), request.createdAt);
  }
  const lastUserMessage = projection.messages.reduce((latest, message) =>
    message.role === "user" && message.createdBy === "user" && message.scheduledTaskId === undefined
      ? Math.max(latest, millis(message.updatedAt)) : latest, -Infinity);
  const lastCompletedRun = projection.runs.reduce((latest, run) =>
    run.status === "completed" ? Math.max(latest, millis(run.requestedAt)) : latest, -Infinity);
  const liveRunIds = new Set(projection.runs.filter(run => activeRunStatuses.has(run.status)).map(run => run.id));
  for (const item of projection.turnItems) {
    // Forks can show inherited cards. The owning thread holds the response action.
    if (item.threadId !== thread.id) continue;
    add(item.id, waitingCardKind(item, liveRunIds, Math.max(lastUserMessage, lastCompletedRun)),
      item.startedAt ?? item.updatedAt);
  }
  return sources;
}

function scopedRequest(request, ref, title) {
  return {
    ...request, ref, title, threadKey: keyFor(ref),
    key: JSON.stringify([ref.environmentId, ref.threadId, request.id]),
  };
}

// The unfiltered shell feed includes children and hidden projects.
// Only shells with a request or threads with a known outstanding request need detail streams.
let publishOpenCards = () => {};
const activeAttentionUnsubscribes = new WeakMap();

export function createTrialPendingAtom(
  makeAtom,
  registry,
  shellsAtom,
  connectedIdsAtom,
  detailAtom,
  knownIdsAtom,
  attentionStore = getWidgetAttentionStore(),
  projectsAtom = null,
  hostApprovalsStore = getHostApprovalsStore(),
) {
  const openCards = new Map();
  const openCardsAtom = makeAtom(empty);
  const widgetAttentionAtom = makeAtom(attentionStore?.getSnapshot?.() ?? empty);
  let unsubscribeAttention = null;
  const dispose = () => {
    if (!unsubscribeAttention) return;
    const unsub = unsubscribeAttention;
    unsubscribeAttention = null;
    if (attentionStore && activeAttentionUnsubscribes.get(attentionStore) === dispose) {
      activeAttentionUnsubscribes.delete(attentionStore);
    }
    unsub();
  };
  if (attentionStore && typeof attentionStore.subscribe === "function") {
    activeAttentionUnsubscribes.get(attentionStore)?.();
    unsubscribeAttention = attentionStore.subscribe(() => {
      registry.set(widgetAttentionAtom, attentionStore.getSnapshot());
    });
    activeAttentionUnsubscribes.set(attentionStore, dispose);
  }
  const latestShellKeys = new Set();
  const latestShellKeyByThreadId = new Map();
  let nonArchivedLaunchShells = [];
  const worktreeSlugMatches = new Map();

  const resolveShellKey = (threadId, { allowWorktreeSlugs = false } = {}) => {
    if (typeof threadId !== "string" || !threadId.trim()) return null;
    const trimmed = threadId.trim();
    if (latestShellKeys.has(trimmed)) return trimmed;
    const direct = latestShellKeyByThreadId.get(trimmed);
    if (direct) return direct;
    if (trimmed.includes("%")) {
      try {
        const decoded = decodeURIComponent(trimmed);
        if (decoded !== trimmed) {
          const decodedHit = latestShellKeyByThreadId.get(decoded);
          if (decodedHit) return decodedHit;
        }
      } catch {
        // Ignore malformed percent-encoding.
      }
    }
    const shortMatch = T3_SHORT_SLUG_RE.exec(trimmed);
    if (shortMatch) {
      const prefix = shortMatch[1].toLowerCase();
      let matchedKey = null;
      let matchCount = 0;
      for (const candidate of nonArchivedLaunchShells) {
        if (candidate.hex.startsWith(prefix)) {
          matchedKey = candidate.key;
          matchCount += 1;
          if (matchCount > 1) break;
        }
      }
      if (matchCount === 1 && matchedKey) return matchedKey;
    }
    if (allowWorktreeSlugs) {
      const slugKeys = worktreeSlugMatches.get(trimmed.toLowerCase());
      if (slugKeys && slugKeys.size === 1) {
        return slugKeys.values().next().value;
      }
    }
    return null;
  };

  // Host resolver (used by composer send/draft and open_thread) only accepts exact,
  // percent-decoded, and unique t3-<hex> IDs—never guessed worktree/branch slugs.
  setHostThreadIdResolver((threadId) => resolveShellKey(threadId, { allowWorktreeSlugs: false }));
  publishOpenCards = (token, cards) => {
    if (cards) openCards.set(token, cards);
    else openCards.delete(token);
    registry.set(openCardsAtom, [...openCards.values()].flat());
  };
  let pendingGlobalApprovals = null;
  let globalApprovalsScheduled = false;
  const scheduleGlobalApprovalsPublish = (entries) => {
    if (!hostApprovalsStore || typeof hostApprovalsStore.publishGlobalApprovals !== "function") return;
    pendingGlobalApprovals = entries;
    if (globalApprovalsScheduled) return;
    globalApprovalsScheduled = true;
    scheduleMicrotask(() => {
      globalApprovalsScheduled = false;
      const latest = pendingGlobalApprovals;
      pendingGlobalApprovals = null;
      if (latest !== null) {
        hostApprovalsStore.publishGlobalApprovals(latest);
      }
    });
  };
  let previous = [];
  const pendingAtom = makeAtom(get => {
    const connected = new Set(get(connectedIdsAtom));
    const known = new Set(get(knownIdsAtom));
    const visibleCards = get(openCardsAtom).filter(card => connected.has(card.ref.environmentId));
    const attentionEntries = get(widgetAttentionAtom) ?? empty;
    const requests = new Map();
    const watched = new Map();
    for (const request of previous) {
      if (request.kind === "widget_attention") continue;
      const { ref, title, threadKey } = request;
      // A reconnecting environment keeps its last known requests until its data returns.
      if (!connected.has(ref.environmentId)) {
        if (known.has(ref.environmentId)) requests.set(request.key, request);
      } else watched.set(threadKey, { ref, title, id: ref.threadId });
    }
    for (const { ref, title, threadKey } of visibleCards) {
      watched.set(threadKey, { ref, title, id: ref.threadId });
    }
    // Archived threads stay out of Pending: T3 cannot open them until they are unarchived.
    const archived = new Set();
    const shellByKey = new Map();
    latestShellKeys.clear();
    latestShellKeyByThreadId.clear();
    nonArchivedLaunchShells = [];
    worktreeSlugMatches.clear();
    let metadataChanged = false;
    for (const thread of get(shellsAtom)) {
      const ref = { environmentId: thread.environmentId, threadId: thread.id };
      const key = keyFor(ref);
      const isArchivedShell = (thread.source?.archivedAt ?? null) !== null;
      shellByKey.set(key, thread);
      latestShellKeys.add(key);
      if (thread.id && !latestShellKeyByThreadId.has(thread.id)) {
        latestShellKeyByThreadId.set(thread.id, key);
      }
      const meta = extractThreadMetadata(thread);
      if (publishThreadMetadata(key, meta)) {
        metadataChanged = true;
      }
      if (!isArchivedShell) {
        const launchHex = extractLaunchHex(thread.id);
        if (launchHex) {
          nonArchivedLaunchShells.push({ hex: launchHex, key });
        }
        for (const slug of extractWorktreeTaskSlugs(thread, meta)) {
          let set = worktreeSlugMatches.get(slug);
          if (!set) {
            set = new Set();
            worktreeSlugMatches.set(slug, set);
          }
          set.add(key);
        }
      }
      if (!connected.has(thread.environmentId)) continue;
      if (isArchivedShell) {
        archived.add(key);
        continue;
      }
      if (
        thread.source?.pendingRuntimeRequest
        || thread.hasPendingApprovals
        || thread.hasPendingUserInput
        || watched.has(key)
      ) {
        watched.set(key, {
          ref,
          id: thread.id,
          title: thread.title,
          source: thread.source,
          settledOverride: thread.settledOverride,
          hasPendingApprovals: Boolean(thread.hasPendingApprovals),
          hasPendingUserInput: Boolean(thread.hasPendingUserInput),
        });
      }
    }
    if (metadataChanged) notifyThreadMetadataChanged();
    for (const key of archived) watched.delete(key);
    const cardsByThread = Map.groupBy(visibleCards, card => card.threadKey);
    const previousByThread = Map.groupBy(
      previous.filter((request) => (
        request.kind !== "widget_attention"
        && !request.synthetic
        && !String(request.id ?? "").startsWith("shell-pending:")
      )),
      request => request.threadKey,
    );
    const globalApprovalEntries = [];
    for (const [key, thread] of watched) {
      const projection = get(detailAtom(thread.ref))?.projection;
      const threadReqs = readThreadRequests(thread, projection);
      if (!projection) {
        for (const card of cardsByThread.get(key) ?? empty) requests.set(card.key, card);
        // The thread data restarts after a reconnect. Keep the last known real requests
        // while the thread still exists, until its data returns (never restore synthetic flags).
        if (thread.source) {
          for (const request of previousByThread.get(key) ?? empty) requests.set(request.key, request);
        }
        // If an unsettled shell advertises pending approval/input flags before its projection loads
        // and no real request is present, synthesize a transient entry rebuilt purely from live flags.
        // Skip internal runtime requests (e.g. auth_refresh, dynamic_tool_call) that are not user approvals.
        const runtimeKind = thread.source?.pendingRuntimeRequest?.kind ?? null;
        const isInternalRuntimeRequest = Boolean(runtimeKind && runtimeKind !== "approval" && runtimeKind !== "question");
        const hasSyntheticApproval = Boolean(thread.hasPendingApprovals && !isInternalRuntimeRequest);
        const hasFlagPending = Boolean(hasSyntheticApproval || thread.hasPendingUserInput);
        if (
          hasFlagPending
          && !isShellSettled(thread)
          && threadReqs.size === 0
          && !(previousByThread.get(key)?.length)
          && !(cardsByThread.get(key)?.length)
        ) {
          const fallbackKind = hasSyntheticApproval ? "approval" : "question";
          const fallbackTs = shellTimestamp(thread) || 0;
          const synthetic = {
            ...scopedRequest(
              { id: `shell-pending:${fallbackKind}`, kind: fallbackKind, createdAt: fallbackTs },
              thread.ref,
              thread.title ?? thread.id,
            ),
            synthetic: true,
          };
          requests.set(synthetic.key, synthetic);
        }
      } else {
        const extracted = extractProjectionApprovals(projection);
        const threadTitle = projection?.thread?.title ?? thread.title ?? null;
        const baseMeta = {
          chatKey: key,
          environmentId: thread.ref.environmentId,
          threadId: thread.ref.threadId,
          threadTitle,
          source: "global",
          canOperate: true,
          isResponding: false,
        };
        for (const approval of extracted.approvals) {
          const item = serialiseHostApproval(approval, baseMeta);
          if (item) globalApprovalEntries.push({ item, bridged: null });
        }
        for (const userInput of extracted.userInputs) {
          const bridged = serialiseApprovalUserInput(userInput, baseMeta);
          if (bridged) globalApprovalEntries.push({ item: bridged.item, bridged });
        }
      }
      for (const request of threadReqs.values()) {
        const scoped = scopedRequest(request, thread.ref, thread.title);
        requests.set(scoped.key, scoped);
      }
    }
    scheduleGlobalApprovalsPublish(globalApprovalEntries);
    const metadataMap = getThreadMetadataMap();
    const projectById = buildProjectMap(projectsAtom ? get(projectsAtom) : null);
    const liveOrchestratorsByProjectId = new Map();
    const liveOrchestratorsByOrgRepo = new Map();
    const liveOrchestratorsByBareNoOrg = new Map();
    const liveShellsNewestFirst = [];
    for (const [k, shell] of shellByKey.entries()) {
      const isArchived = archived.has(k) || (shell.source?.archivedAt ?? null) !== null;
      const envKnownOrConnected = known.has(shell.environmentId) || connected.has(shell.environmentId);
      if (isArchived || !envKnownOrConnected || isShellSettled(shell)) continue;
      liveShellsNewestFirst.push({ key: k, shell, ts: shellTimestamp(shell) });
    }
    liveShellsNewestFirst.sort((a, b) => b.ts - a.ts || a.key.localeCompare(b.key));
    for (const { key: k, shell } of liveShellsNewestFirst) {
      if (!isShellOrchestrator(shell)) continue;
      const pid = shell?.projectId ?? shell?.source?.projectId ?? null;
      const pidStr = pid !== null && pid !== undefined && String(pid) ? String(pid) : null;
      const proj = pidStr
        ? ((shell?.environmentId ? projectById.get(`${shell.environmentId}:${pidStr}`) : null)
          ?? projectById.get(pidStr)
          ?? null)
        : null;
      if (proj?.isScratch === true) continue;
      const tokens = collectShellProjectTokens(shell, projectById, metadataMap.get(k));
      const orgRepoTokens = [];
      const bareTokens = [];
      for (const token of tokens) {
        if (token.includes("/")) orgRepoTokens.push(token);
        else bareTokens.push(token);
      }
      if (pidStr && !liveOrchestratorsByProjectId.has(pidStr)) {
        liveOrchestratorsByProjectId.set(pidStr, shell);
      }
      for (const token of orgRepoTokens) {
        if (!liveOrchestratorsByOrgRepo.has(token)) liveOrchestratorsByOrgRepo.set(token, shell);
      }
      // Only register bare repo names for orchestrators that have no org/repo identity so
      // an OrgB/repo question can never match an OrgA/repo orchestrator.
      if (orgRepoTokens.length === 0) {
        for (const token of bareTokens) {
          if (!liveOrchestratorsByBareNoOrg.has(token)) liveOrchestratorsByBareNoOrg.set(token, shell);
        }
      }
    }

    const findLiveLineageAncestor = (startShell) => {
      let cursor = startShell;
      const visited = new Set([keyFor({ environmentId: startShell.environmentId, threadId: startShell.id })]);
      for (let depth = 0; depth < 8 && cursor; depth++) {
        const parentKeys = getShellDirectParentKeys(cursor);
        let nextParent = null;
        for (const pk of parentKeys) {
          if (visited.has(pk)) continue;
          const found = shellByKey.get(pk);
          if (!found) continue;
          visited.add(pk);
          nextParent = found;
          break;
        }
        if (!nextParent) break;
        const pk = keyFor({ environmentId: nextParent.environmentId, threadId: nextParent.id });
        const isParentArchived = archived.has(pk) || (nextParent.source?.archivedAt ?? null) !== null;
        const parentEnvKnownOrConnected = known.has(nextParent.environmentId) || connected.has(nextParent.environmentId);
        if (!isParentArchived && parentEnvKnownOrConnected && !isShellSettled(nextParent)) {
          return nextParent;
        }
        cursor = nextParent;
      }
      return null;
    };

    const findLiveProjectTarget = (projectString, fallbackProjectId = null, extraTokens = null) => {
      if (fallbackProjectId !== null && fallbackProjectId !== undefined && String(fallbackProjectId)) {
        const pidStr = String(fallbackProjectId);
        const byPidOrch = liveOrchestratorsByProjectId.get(pidStr);
        if (byPidOrch) return byPidOrch;
      }
      const queryTokens = new Set();
      if (typeof projectString === "string" && projectString.trim()) {
        addProjectTokensFromString(projectString, queryTokens);
      }
      if (extraTokens) {
        for (const t of extraTokens) queryTokens.add(t);
      }
      if (queryTokens.size > 0) {
        const queryOrgRepos = [];
        const queryBare = [];
        for (const token of queryTokens) {
          if (token.includes("/")) queryOrgRepos.push(token);
          else queryBare.push(token);
        }
        // If either side has an org/repo identity, require org/repo to match.
        // Fall back to bare repo name only when neither side has an organisation.
        if (queryOrgRepos.length > 0) {
          for (const token of queryOrgRepos) {
            const orch = liveOrchestratorsByOrgRepo.get(token);
            if (orch) return orch;
          }
          return null;
        }
        for (const token of queryBare) {
          const orch = liveOrchestratorsByBareNoOrg.get(token);
          if (orch) return orch;
        }
      }
      return null;
    };

    for (const entry of attentionEntries) {
      if (!entry || entry.state !== "needs_input") continue;
      let ref = null;
      if (entry.environmentId && entry.threadId) {
        const candidateRef = { environmentId: entry.environmentId, threadId: entry.threadId };
        if (shellByKey.has(keyFor(candidateRef))) {
          ref = candidateRef;
        } else if (entry.threadId.includes("%")) {
          try {
            const decoded = decodeURIComponent(entry.threadId);
            if (decoded !== entry.threadId && shellByKey.has(keyFor({ environmentId: entry.environmentId, threadId: decoded }))) {
              ref = { environmentId: entry.environmentId, threadId: decoded };
            }
          } catch {
            // Ignore malformed percent-encoding.
          }
        }
        if (!ref) {
          const fallbackKey = resolveShellKey(entry.threadId, { allowWorktreeSlugs: false });
          if (fallbackKey) {
            const sep = fallbackKey.indexOf(":");
            if (sep > 0 && sep < fallbackKey.length - 1) {
              ref = {
                environmentId: fallbackKey.slice(0, sep),
                threadId: fallbackKey.slice(sep + 1),
              };
            }
          }
        }
        if (!ref) {
          ref = candidateRef;
        }
      } else if (entry.threadId) {
        const resolvedKey = resolveShellKey(entry.threadId, { allowWorktreeSlugs: true });
        if (resolvedKey) {
          const sep = resolvedKey.indexOf(":");
          if (sep > 0 && sep < resolvedKey.length - 1) {
            ref = {
              environmentId: resolvedKey.slice(0, sep),
              threadId: resolvedKey.slice(sep + 1),
            };
          }
        }
      }

      let targetShell = null;
      let targetRef = null;
      if (ref) {
        const directKey = keyFor(ref);
        const directShell = shellByKey.get(directKey) ?? null;
        if (directShell) {
          const isDirectArchived = archived.has(directKey)
            || (directShell.source?.archivedAt ?? directShell.archivedAt ?? null) !== null;
          const isDirectSettled = isShellSettled(directShell);
          const isDirectKnown = known.has(directShell.environmentId)
            || connected.has(directShell.environmentId);
          if (!isDirectArchived && !isDirectSettled && isDirectKnown) {
            targetShell = directShell;
            targetRef = { environmentId: directShell.environmentId, threadId: directShell.id };
          } else {
            // Originating child thread was settled, cancelled, archived, or from an unknown
            // environment: roll up to its live parent/orchestrator, then project orchestrator,
            // else keep non-archived settled thread visible in Pending while its environment is known.
            const directTokens = collectShellProjectTokens(directShell, projectById, metadataMap.get(directKey));
            const rolledUp = findLiveLineageAncestor(directShell)
              ?? findLiveProjectTarget(entry.project, directShell.projectId ?? directShell.source?.projectId, directTokens);
            if (rolledUp) {
              targetShell = rolledUp;
              targetRef = { environmentId: rolledUp.environmentId, threadId: rolledUp.id };
            } else if (!isDirectArchived && isDirectKnown) {
              targetShell = directShell;
              targetRef = { environmentId: directShell.environmentId, threadId: directShell.id };
            }
          }
        }
      }

      if (!targetShell && entry.project) {
        const projectTarget = findLiveProjectTarget(entry.project, null);
        if (projectTarget) {
          targetShell = projectTarget;
          targetRef = { environmentId: projectTarget.environmentId, threadId: projectTarget.id };
        }
      }

      if (!targetShell || !targetRef) continue;
      const targetKey = keyFor(targetRef);
      if (
        archived.has(targetKey)
        || (targetShell.source?.archivedAt ?? targetShell.archivedAt ?? null) !== null
      ) continue;
      const title = targetShell.title ?? metadataMap.get(targetKey)?.title ?? targetRef.threadId;
      const scoped = scopedRequest({
        id: `widget-attention:${entry.sourceId}`,
        kind: "widget_attention",
        label: entry.label ?? null,
        count: entry.count ?? 1,
        createdAt: entry.updatedAt || 0,
      }, targetRef, title);
      const existing = requests.get(scoped.key);
      if (existing && existing.kind === "widget_attention") {
        requests.set(scoped.key, {
          ...existing,
          count: (existing.count ?? 1) + (scoped.count ?? 1),
          createdAt: Math.max(existing.createdAt || 0, scoped.createdAt || 0),
          label: existing.label ?? scoped.label,
        });
      } else {
        requests.set(scoped.key, scoped);
      }
    }
    const next = [...requests.values()].sort(sortRequests);
    if (next.length === previous.length && next.every((request, index) => {
      const old = previous[index];
      return old.key === request.key
        && old.title === request.title
        && old.kind === request.kind
        && old.label === request.label
        && old.count === request.count;
    })) return previous;
    previous = next;
    latestRequests = next;
    return next;
  });
  if (
    pendingAtom
    && (typeof pendingAtom === "object" || typeof pendingAtom === "function")
    && Object.isExtensible(pendingAtom)
    && !("dispose" in pendingAtom)
  ) {
    pendingAtom.dispose = dispose;
  }
  return pendingAtom;
}

// Opening a chat discovers cards absent from the shell. Keep watching while they are pending.
export function watchTrialOpenCards(React, environmentId, threadId, projection) {
  const metadata = JSON.stringify((projection?.turnItems ?? []).flatMap(item => {
    const kind = item.threadId === threadId ? optionalCardKind(item) : null;
    return kind ? [{ kind, id: item.id, createdAt: millis(item.startedAt ?? item.updatedAt) || 0 }] : [];
  }));
  const title = projection?.thread?.title;
  const threadMeta = extractThreadMetadata(projection?.thread, projection);
  const threadMetaKey = JSON.stringify(threadMeta);
  React.useEffect(() => {
    if (environmentId == null || threadId == null) return;
    if (publishThreadMetadata(keyFor({ environmentId, threadId }), threadMeta)) {
      notifyThreadMetadataChanged();
    }
  }, [environmentId, threadId, threadMetaKey]);
  React.useEffect(() => {
    if (metadata === "[]" || environmentId == null || threadId == null) return;
    const token = {};
    const ref = { environmentId, threadId };
    publishOpenCards(token, JSON.parse(metadata).map(request => scopedRequest(request, ref, title)));
    return () => publishOpenCards(token, null);
  }, [environmentId, threadId, metadata, title]);
}

function subscribeRequest(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTrialPendingTarget(React, threadKey) {
  return React.useSyncExternalStore(subscribeRequest, () =>
    selectedRequest?.threadKey === threadKey ? selectedRequest : null, () => null);
}

export function prioritizeTrialQuestion(questions, request) {
  if (request?.kind !== "question") return questions;
  const index = questions.findIndex(question => question.requestId === request.id);
  if (index <= 0) return questions;
  return [questions[index], ...questions.slice(0, index), ...questions.slice(index + 1)];
}

export function trialQuestionKey(ref, id) {
  return ref ? JSON.stringify([ref.environmentId, ref.threadId, id]) : undefined;
}

export function focusTrialQuestion(React, request, questionId) {
  React.useEffect(() => {
    if (request?.kind !== "question" || request.id !== questionId) return;
    const frame = requestAnimationFrame(() => {
      const toggle = document.querySelector(
        `[data-trial-question="${CSS.escape(request.key)}"] [data-pending-user-input-toggle]`);
      if (toggle?.dataset.pendingUserInputToggle === "collapsed") toggle.click();
      toggle?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [request, questionId]);
}

function entryMatches(entry, request) {
  const item = entry.projectedItem?.item;
  return item?.id === request.id || item?.requestId === request.id;
}

export function revealTrialTimelineRequest(React, request, threadKey, rows, hasFallback, listRef, viewportRef, toggleGroup) {
  const revealed = React.useRef(null);
  const index = request && request.kind !== "question" && request.kind !== "widget_attention" ? rows.findIndex(row =>
    row.projectedItem?.item.id === request.id ||
    (row.kind === "work" && row.groupedEntries.some(entry => entryMatches(entry, request))) ||
    (row.kind === "work-live" && entryMatches(row.entry, request))) : -1;
  const rowId = rows[index]?.id;
  const group = request?.kind === "approval" && index < 0 && !hasFallback
    ? rows.find(row => row.kind === "work-live" && !row.expanded &&
        row.groupedEntries.some(entry => entryMatches(entry, request)))
    : undefined;
  React.useEffect(() => {
    if (!request || request.kind === "widget_attention" || revealed.current === request || (index < 0 && !hasFallback && !group)) return;
    if (group) {
      if (typeof toggleGroup === "function") toggleGroup(group.groupId, group.id);
      return;
    }
    const frame = requestAnimationFrame(async () => {
      const list = listRef.current;
      if (!list) return;
      const root = list.getScrollableNode();
      viewportRef?.current?.navigate?.({ releasesFollow: true });
      if (index >= 0) {
        try {
          await list.scrollToIndex({ index, animated: false, viewPosition: 0.3 });
        } catch {
          return;
        }
      }
      if (selectedRequest !== request || !root?.isConnected) return;
      const card = request.kind === "approval"
        ? root.querySelector(`[data-trial-approval="${CSS.escape(request.id)}"]`)
        : root.querySelector(`[data-timeline-row-id="${CSS.escape(rowId)}"]`);
      if (!card) return;
      if (index < 0) card.scrollIntoView({ block: "nearest" });
      card.querySelector("button, input, select, textarea, a[href]")?.focus({ preventScroll: true });
      revealed.current = request;
    });
    return () => cancelAnimationFrame(frame);
  }, [request, threadKey, index, rowId, group, hasFallback, listRef, viewportRef, toggleGroup]);
}

function selectRequest(request) {
  selectedRequest = { ...request };
  for (const listener of listeners) listener();
}

// Requests come newest first. Group them by thread and keep that order.
export function pendingThreadGroups(requests) {
  const groups = new Map();
  for (const request of requests) {
    const group = groups.get(request.threadKey);
    if (group) group.requests.push(request);
    else groups.set(request.threadKey, { ref: request.ref, title: request.title, requests: [request] });
  }
  return [...groups.values()];
}

// Opening a thread from Pending focuses its newest request.
export function selectPendingThread(thread) {
  const request = latestRequests.find((item) =>
    item.ref.environmentId === thread.environmentId && item.ref.threadId === thread.id);
  if (request) selectRequest(request);
}

// Guard against settling a thread that still has an open Momento question or pending user question.
export function hasOpenPendingQuestion(refOrKey) {
  if (!refOrKey) return false;
  const isRealQuestion = (item) => (
    !item?.synthetic
    && !String(item?.id ?? "").startsWith("shell-pending:")
    && (item.kind === "widget_attention" || item.kind === "question")
  );
  if (typeof refOrKey === "object") {
    const envId = refOrKey.environmentId;
    const threadId = refOrKey.threadId ?? refOrKey.id;
    if (typeof envId !== "string" || !envId || typeof threadId !== "string" || !threadId) return false;
    return latestRequests.some((item) =>
      item.ref?.environmentId === envId
      && item.ref?.threadId === threadId
      && isRealQuestion(item));
  }
  if (typeof refOrKey !== "string") return false;
  return latestRequests.some((item) =>
    item.threadKey === refOrKey && isRealQuestion(item));
}

function requestSummary(requests) {
  if (requests.length === 1 && requests[0].kind === "widget_attention") {
    const req = requests[0];
    if (req.label) return req.label;
    return req.count > 1 ? `${labels.widget_attention} (${req.count})` : labels.widget_attention;
  }
  const kinds = [...new Set(requests.map((request) =>
    (request.kind === "widget_attention" && request.label)
      ? request.label
      : (labels[request.kind] ?? "Input request")))];
  return requests.length > 1 ? `${requests.length} requests` : kinds[0];
}

// A pending thread outside the sidebar list (for example in another project).
export function pendingFallbackRow({ jsx, group, labelsById, navigate, current }) {
  const environment = labelsById.get(group.ref.environmentId) ?? group.ref.environmentId;
  return jsx.jsx("li", {
    "data-thread-selection-safe": true,
    className: "mx-0.5 list-none",
    children: jsx.jsxs("button", {
      type: "button",
      "data-sidebar-row": "pending:" + group.requests[0].threadKey,
      "data-sidebar-parent": "shelf:pending",
      "aria-current": current || undefined,
      className: "flex w-full min-w-0 flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left "
        + "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 "
        + (current ? "bg-sidebar-row-active text-sidebar-foreground"
          : "text-sidebar-foreground hover:bg-sidebar-row-hover"),
      onClick: () => {
        selectRequest(group.requests[0]);
        void navigate(group.ref);
      },
      children: [
        jsx.jsx("span", { className: "w-full truncate text-sm", children: group.title }),
        jsx.jsx("span", {
          className: "w-full truncate text-xs text-sidebar-muted-foreground",
          children: `${requestSummary(group.requests)} · ${environment}`,
        }),
      ],
    }),
  }, "pending:" + group.requests[0].threadKey);
}
