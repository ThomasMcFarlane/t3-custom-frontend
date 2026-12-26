// Layer 3: Thin T3 adapter mounting the Ergon v6 left scroll-rail inside ReadOnlyThreadTimeline.
// Connects LegendList virtualization, Momento-agnostic marker attribution (postMessage ->
// htmlRender metadata -> thread-link/repo-slug inference -> widget-attention sync),
// and T3 project favicon resolution.

import {
  DEFAULT_JUMP_OFFSET,
  MIN_RAIL_PANE_WIDTH,
  buildRailModel,
  compactText,
  computeViewportBand,
  createMarkerCache,
  isSafeIconUrl,
  normaliseTimelineMarker,
  resolveSeenTransitions,
} from "./transcript-rail-core.mjs";
import { createTranscriptRailView } from "./transcript-rail-view.mjs";
import { subscribeTimelineMarkerEvents } from "./t3-composer-bridge.mjs";
import { getWidgetAttentionStore } from "./widget-attention.mjs";

const THREAD_LINK_GLOBAL_RE = /t3-thread:\/\/v2\/([^/\s)\]]+)\/([^/\s)\]#?]+)/g;
const AGENT_THREAD_SENDER_RE = /\[T3 Code:\s+the agent in T3 thread\s+"([^"]+)"/i;
const ORG_REPO_SLUG_RE = /\b([A-Za-z0-9_.-]{2,64}\/[A-Za-z0-9_.-]{2,100})\b/g;
const INBOX_TITLE_RE = /^inbox(?:\b|\s|$)/i;
const USER_MOVE_EVENTS = Object.freeze(["wheel", "touchmove", "pointerdown", "keydown"]);

let sharedMarkerCache = null;
export function getSharedMarkerCache() {
  if (!sharedMarkerCache) {
    sharedMarkerCache = createMarkerCache();
  }
  return sharedMarkerCache;
}

// Per-thread seen sourceId sets (in-memory for the session, matching Ergon v6 `tlSeen`).
const seenByThread = new Map();
function getSeenSet(threadKey) {
  const key = threadKey || "__default__";
  let set = seenByThread.get(key);
  if (!set) {
    set = new Set();
    seenByThread.set(key, set);
  }
  return set;
}

export function isInboxThreadShell(thread) {
  return typeof thread?.title === "string" && INBOX_TITLE_RE.test(thread.title.trim());
}

export function detectInboxThread(threadKey, threadShells) {
  if (typeof threadKey !== "string" || !threadKey.trim() || !Array.isArray(threadShells)) {
    return false;
  }
  const trimmedKey = threadKey.trim();
  for (const thread of threadShells) {
    if (!thread) continue;
    const id = thread.id ?? thread.threadId;
    if (!id) continue;
    const key = thread.environmentId ? `${thread.environmentId}:${id}` : String(id);
    if (key === trimmedKey || String(id) === trimmedKey) {
      return isInboxThreadShell(thread);
    }
  }
  return false;
}

function deriveRepoSlugFromWorkspace(workspaceRoot) {
  if (typeof workspaceRoot !== "string" || !workspaceRoot.trim()) return null;
  const normalised = workspaceRoot.trim().replace(/\\/g, "/").replace(/\/+$/, "");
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

export function faviconLookupKey(project) {
  if (!project || typeof project !== "object") return "";
  return `${project.environmentId ?? ""}\0${project.workspaceRoot ?? ""}\0${project.faviconPath ?? ""}`;
}

function repoSlugsForProject(project) {
  if (!project || typeof project !== "object") return [];
  const repo = project.repositoryIdentity;
  const identityOwnerName =
    typeof repo?.owner === "string" &&
    repo.owner.trim() &&
    typeof repo?.name === "string" &&
    repo.name.trim()
      ? `${repo.owner.trim()}/${repo.name.trim()}`
      : null;
  const topLevelOwnerName =
    typeof project.owner === "string" &&
    project.owner.trim() &&
    typeof project.name === "string" &&
    project.name.trim()
      ? `${project.owner.trim()}/${project.name.trim()}`
      : null;
  const raw = [
    repo?.nameWithOwner,
    identityOwnerName,
    repo?.slug,
    topLevelOwnerName,
    deriveRepoSlugFromWorkspace(project.workspaceRoot),
  ];
  const out = [];
  const seen = new Set();
  for (const candidate of raw) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(trimmed);
  }
  return out;
}

function isExplicitRepoSlug(value) {
  return typeof value === "string" && /^[^/\s]+(?:\/[^/\s]+)+$/.test(value.trim());
}

function projectKeyForProject(project) {
  if (!project || typeof project !== "object") return null;
  const slugs = repoSlugsForProject(project);
  if (slugs.length > 0) return slugs[0];
  if (typeof project.title === "string" && project.title.trim()) {
    return project.title.trim();
  }
  return project.id ?? null;
}

function appendToMultiMap(map, key, value) {
  if (!key) return;
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  if (!list.includes(value)) list.push(value);
}

export function buildProjectLookup(projects) {
  const byId = new Map();
  const byKeyLower = new Map();
  const byTitleLower = new Map();
  const byRepoLower = new Map();
  const byKeyAll = new Map();
  const byTitleAll = new Map();
  const byRepoAll = new Map();

  for (const project of Array.isArray(projects) ? projects : []) {
    if (!project || typeof project !== "object") continue;
    if (project.id) byId.set(String(project.id), project);
    const key = projectKeyForProject(project);
    if (key) {
      const lower = key.toLowerCase();
      if (!byKeyLower.has(lower)) byKeyLower.set(lower, project);
      appendToMultiMap(byKeyAll, lower, project);
    }
    if (typeof project.title === "string" && project.title.trim()) {
      const lower = project.title.trim().toLowerCase();
      if (!byTitleLower.has(lower)) byTitleLower.set(lower, project);
      appendToMultiMap(byTitleAll, lower, project);
    }
    for (const repoCandidate of repoSlugsForProject(project)) {
      const lower = repoCandidate.toLowerCase();
      if (!byRepoLower.has(lower)) byRepoLower.set(lower, project);
      appendToMultiMap(byRepoAll, lower, project);
    }
  }

  function findAll({ projectId = null, projectKey = null, sourceId = null, label = null } = {}) {
    const collect = (items) => {
      const out = [];
      const seen = new Set();
      for (const proj of items) {
        if (proj && !seen.has(proj)) {
          seen.add(proj);
          out.push(proj);
        }
      }
      return out;
    };

    const candidates = [projectKey, sourceId, label]
      .filter((c) => typeof c === "string" && c.trim())
      .map((c) => c.trim().toLowerCase());

    // Return matches from the strongest tier only so two projects sharing a
    // title (e.g. OrgA/website vs OrgB/website) never steal each other's logos.
    if (projectId && byId.has(String(projectId))) {
      const direct = byId.get(String(projectId));
      const directSlugs = repoSlugsForProject(direct).map((s) => s.toLowerCase());
      const sameRepo = directSlugs.flatMap((slug) => byRepoAll.get(slug) ?? []);
      return collect([direct, ...sameRepo]);
    }

    const repoMatches = collect(candidates.flatMap((lower) => byRepoAll.get(lower) ?? []));
    if (repoMatches.length > 0) return repoMatches;

    // Never fall back to key/title matching when the caller specified an
    // explicit owner/name slug that matched no registered repository.
    if (isExplicitRepoSlug(projectKey) || isExplicitRepoSlug(sourceId)) {
      return [];
    }

    const keyMatches = collect(candidates.flatMap((lower) => byKeyAll.get(lower) ?? []));
    if (keyMatches.length > 0) return keyMatches;

    return collect(candidates.flatMap((lower) => byTitleAll.get(lower) ?? []));
  }

  return {
    byId,
    byKeyLower,
    byTitleLower,
    byRepoLower,
    findAll,
    find(query = {}) {
      return findAll(query)[0] ?? null;
    },
  };
}

export function buildThreadLookup(threadShells) {
  const byKey = new Map();
  const byId = new Map();
  for (const thread of Array.isArray(threadShells) ? threadShells : []) {
    if (!thread) continue;
    const id = thread.id ?? thread.threadId;
    if (!id) continue;
    if (thread.environmentId) {
      byKey.set(`${thread.environmentId}:${id}`, thread);
    }
    byId.set(String(id), thread);
  }
  return { byKey, byId };
}

function extractRowText(row) {
  if (!row || typeof row !== "object") return "";
  if (row.kind === "message") {
    const msg = row.message;
    if (!msg) return "";
    if (typeof msg.text === "string" && msg.text.trim()) return msg.text;
    if (typeof msg.content === "string" && msg.content.trim()) return msg.content;
    if (Array.isArray(msg.parts)) {
      const texts = msg.parts
        .map((p) => (typeof p === "string" ? p : typeof p?.text === "string" ? p.text : ""))
        .filter(Boolean);
      if (texts.length > 0) return texts.join(" ");
    }
    return "";
  }
  if (row.kind === "sent-message") {
    return typeof row.text === "string" ? row.text : "";
  }
  if (row.kind === "proposed-plan") {
    return typeof row.proposedPlan?.title === "string"
      ? row.proposedPlan.title
      : typeof row.proposedPlan?.markdown === "string"
        ? row.proposedPlan.markdown
        : "";
  }
  if (row.kind === "html-render") {
    return typeof row.htmlRender?.title === "string" ? row.htmlRender.title : "";
  }
  return "";
}

function formatRowTimestamp(createdAt) {
  if (!createdAt) return "";
  const date = typeof createdAt === "number" ? new Date(createdAt) : new Date(String(createdAt));
  if (Number.isNaN(date.getTime())) return "";
  try {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  } catch {
    return "";
  }
}

/**
 * Resolve a project icon URL from T3's favicon cache, project metadata, or validated iconUrl.
 */
export function resolveProjectIconUrl({
  source,
  projectLookup,
  faviconCache = null,
  resolvedFavicons = null,
}) {
  const query = {
    projectId: source?.projectId ?? null,
    projectKey: source?.projectKey ?? null,
    sourceId: source?.sourceId ?? null,
    label: source?.label ?? null,
  };
  const candidates =
    typeof projectLookup?.findAll === "function"
      ? projectLookup.findAll(query)
      : [projectLookup?.find?.(query)].filter(Boolean);

  for (const project of candidates) {
    if (!project) continue;
    if (resolvedFavicons && typeof resolvedFavicons.get === "function") {
      const resolved = resolvedFavicons.get(faviconLookupKey(project));
      if (typeof resolved === "string" && isSafeIconUrl(resolved)) {
        return resolved;
      }
    }
    if (faviconCache && typeof faviconCache.peek === "function") {
      try {
        const cached = faviconCache.peek({
          environmentId: project.environmentId,
          cwd: project.workspaceRoot,
          faviconPath: project.faviconPath,
        });
        if (typeof cached === "string" && isSafeIconUrl(cached)) {
          return cached;
        }
      } catch {
        // Ignore favicon cache errors.
      }
    }
    if (typeof project.iconUrl === "string" && isSafeIconUrl(project.iconUrl)) {
      return project.iconUrl;
    }
  }

  if (typeof source?.iconUrl === "string" && isSafeIconUrl(source.iconUrl)) {
    return source.iconUrl;
  }

  return null;
}

/**
 * Collect the set of project/source identifiers currently requiring owner attention
 * from the widget-attention store.
 */
export function collectNeedsAttentionIds(attentionEntries, threadLookup, projectLookup) {
  const needsIds = new Set();
  for (const entry of Array.isArray(attentionEntries) ? attentionEntries : []) {
    if (!entry || entry.state !== "needs_input") continue;
    if (entry.sourceId) needsIds.add(String(entry.sourceId).toLowerCase());
    if (entry.chatKey) needsIds.add(String(entry.chatKey).toLowerCase());
    if (entry.threadId) needsIds.add(String(entry.threadId).toLowerCase());

    const thread =
      (entry.chatKey ? threadLookup?.byKey?.get(entry.chatKey) : null) ??
      (entry.threadId ? threadLookup?.byId?.get(entry.threadId) : null);
    if (thread?.projectId) {
      const project = projectLookup?.byId?.get(String(thread.projectId));
      if (project) {
        const pKey = projectKeyForProject(project);
        if (pKey) needsIds.add(pKey.toLowerCase());
        if (project.id) needsIds.add(String(project.id).toLowerCase());
        if (project.title) needsIds.add(project.title.trim().toLowerCase());
      }
    }
  }
  return needsIds;
}

function parseEnvFromThreadKey(threadKey) {
  if (typeof threadKey !== "string") return null;
  const idx = threadKey.indexOf(":");
  if (idx <= 0 || idx >= threadKey.length - 1) return null;
  return threadKey.slice(0, idx);
}

function inferMarkerFromLinkedSender(row, activeThreadEnvironmentId, threadKey, threadLookup, projectLookup) {
  if (!row || row.kind !== "message" || !row.message || typeof row.message !== "object") {
    return null;
  }
  const msg = row.message;
  const linked = msg.linkedSender && typeof msg.linkedSender === "object" ? msg.linkedSender : null;
  const rawSenderThreadId =
    typeof linked?.threadId === "string" && linked.threadId.trim()
      ? linked.threadId.trim()
      : typeof msg.senderThreadId === "string" && msg.senderThreadId.trim()
        ? msg.senderThreadId.trim()
        : null;
  if (!rawSenderThreadId) return null;

  const senderEnvId =
    (typeof linked?.environmentId === "string" && linked.environmentId.trim()
      ? linked.environmentId.trim()
      : null) ??
    (typeof activeThreadEnvironmentId === "string" && activeThreadEnvironmentId.trim()
      ? activeThreadEnvironmentId.trim()
      : null) ??
    parseEnvFromThreadKey(threadKey);

  const senderThread =
    (senderEnvId ? threadLookup?.byKey?.get(`${senderEnvId}:${rawSenderThreadId}`) : null) ??
    threadLookup?.byKey?.get(rawSenderThreadId) ??
    threadLookup?.byId?.get(rawSenderThreadId) ??
    null;

  const projectId =
    senderThread?.projectId ??
    (typeof linked?.projectId === "string" && linked.projectId.trim() ? linked.projectId.trim() : null);
  const senderProject = projectId ? projectLookup?.byId?.get(String(projectId)) ?? null : null;

  const rawText = extractRowText(row);
  const bodyText = rawText.replace(/^\[T3 Code:[^\]]*\]\s*/i, "").trim() || rawText;

  if (senderProject) {
    const pKey = projectKeyForProject(senderProject);
    return normaliseTimelineMarker({
      sourceId: pKey || senderProject.id || rawSenderThreadId,
      label: senderProject.title || pKey || senderThread?.title || rawSenderThreadId,
      state: "seen",
      summary: compactText(bodyText, 240),
      timestamp: formatRowTimestamp(row.createdAt),
      projectId: senderProject.id ? String(senderProject.id) : null,
      projectKey: pKey,
    });
  }
  if (senderThread) {
    const resolvedId = senderThread.id ?? senderThread.threadId ?? rawSenderThreadId;
    return normaliseTimelineMarker({
      sourceId: senderThread.environmentId
        ? `${senderThread.environmentId}:${resolvedId}`
        : rawSenderThreadId,
      label: senderThread.title || rawSenderThreadId,
      state: "seen",
      summary: compactText(bodyText, 240),
      timestamp: formatRowTimestamp(row.createdAt),
    });
  }
  return null;
}

function inferMarkerFromText(text, row, threadLookup, projectLookup) {
  if (!text) return null;

  // 3a: Cross-thread T3 agent delivery header:
  // `[T3 Code: the agent in T3 thread "<threadId>" sent this message, not the user.]`
  const senderMatch = AGENT_THREAD_SENDER_RE.exec(text);
  if (senderMatch) {
    const senderThreadId = senderMatch[1].trim();
    const senderThread =
      threadLookup?.byKey?.get(senderThreadId) ??
      threadLookup?.byId?.get(senderThreadId) ??
      null;
    const senderProject = senderThread?.projectId
      ? projectLookup?.byId?.get(String(senderThread.projectId)) ?? null
      : null;
    const bodyText = text.replace(/^\[T3 Code:[^\]]*\]\s*/i, "").trim() || text;
    if (senderProject) {
      const pKey = projectKeyForProject(senderProject);
      return normaliseTimelineMarker({
        sourceId: pKey || senderProject.id || senderThreadId,
        label: senderProject.title || pKey || senderThread?.title || senderThreadId,
        state: "seen",
        summary: compactText(bodyText, 240),
        timestamp: formatRowTimestamp(row.createdAt),
        projectId: senderProject.id ? String(senderProject.id) : null,
        projectKey: pKey,
      });
    }
    if (senderThread) {
      const resolvedId = senderThread.id ?? senderThread.threadId ?? senderThreadId;
      return normaliseTimelineMarker({
        sourceId: senderThread.environmentId
          ? `${senderThread.environmentId}:${resolvedId}`
          : senderThreadId,
        label: senderThread.title || senderThreadId,
        state: "seen",
        summary: compactText(bodyText, 240),
        timestamp: formatRowTimestamp(row.createdAt),
      });
    }
  }

  // 3b: t3-thread://v2/<env>/<threadId> links matched against threadShellsAtom + projectsAtom.
  THREAD_LINK_GLOBAL_RE.lastIndex = 0;
  let match;
  while ((match = THREAD_LINK_GLOBAL_RE.exec(text)) !== null) {
    let envId;
    let threadId;
    try {
      envId = decodeURIComponent(match[1]);
      threadId = decodeURIComponent(match[2].replace(/[.,;:!?'"`>]+$/, ""));
    } catch {
      continue;
    }
    const thread =
      threadLookup?.byKey?.get(`${envId}:${threadId}`) ??
      threadLookup?.byId?.get(threadId) ??
      null;
    const project = thread?.projectId
      ? projectLookup?.byId?.get(String(thread.projectId)) ?? null
      : null;
    if (project) {
      const pKey = projectKeyForProject(project);
      return normaliseTimelineMarker({
        sourceId: pKey || project.id || threadId,
        label: project.title || pKey || thread?.title || threadId,
        state: "seen",
        summary: compactText(text, 240),
        timestamp: formatRowTimestamp(row.createdAt),
        projectId: project.id ? String(project.id) : null,
        projectKey: pKey,
      });
    }
    if (thread) {
      return normaliseTimelineMarker({
        sourceId: `${envId}:${threadId}`,
        label: thread.title || threadId,
        state: "seen",
        summary: compactText(text, 240),
        timestamp: formatRowTimestamp(row.createdAt),
      });
    }
  }

  // 3b: org/repo slug matched against projectsAtom.
  ORG_REPO_SLUG_RE.lastIndex = 0;
  while ((match = ORG_REPO_SLUG_RE.exec(text)) !== null) {
    const slug = match[1];
    const project = projectLookup?.byRepoLower?.get(slug.toLowerCase()) ?? null;
    if (project) {
      const pKey = projectKeyForProject(project) || slug;
      return normaliseTimelineMarker({
        sourceId: pKey,
        label: project.title || pKey,
        state: "seen",
        summary: compactText(text, 240),
        timestamp: formatRowTimestamp(row.createdAt),
        projectId: project.id ? String(project.id) : null,
        projectKey: pKey,
      });
    }
  }

  return null;
}

function inferMarkerFromHtmlRenderMetadata(row, projectLookup) {
  const hr = row?.htmlRender;
  if (!hr || typeof hr !== "object") return null;
  const title = compactText(hr.title ?? "", 120);
  if (!title) return null;

  // Match explicit project title or org/repo slug in generic htmlRender.title.
  const matchedProject = projectLookup?.find({ label: title, projectKey: title }) ?? null;
  if (matchedProject) {
    const pKey = projectKeyForProject(matchedProject);
    return normaliseTimelineMarker({
      sourceId: pKey || matchedProject.id,
      label: matchedProject.title || pKey,
      state: "seen",
      summary: title,
      timestamp: formatRowTimestamp(row.createdAt),
      projectId: matchedProject.id ? String(matchedProject.id) : null,
      projectKey: pKey,
    });
  }

  // Fallback to org/repo slug inside the title if present.
  ORG_REPO_SLUG_RE.lastIndex = 0;
  const slugMatch = ORG_REPO_SLUG_RE.exec(title);
  if (slugMatch) {
    const slug = slugMatch[1];
    const bySlug = projectLookup?.byRepoLower?.get(slug.toLowerCase()) ?? null;
    const pKey = bySlug ? projectKeyForProject(bySlug) : slug;
    return normaliseTimelineMarker({
      sourceId: pKey || slug,
      label: bySlug?.title || slug,
      state: "seen",
      summary: title,
      timestamp: formatRowTimestamp(row.createdAt),
      projectId: bySlug?.id ? String(bySlug.id) : null,
      projectKey: pKey || slug,
    });
  }

  return null;
}

function applyNeedsAttentionOverride(marker, needsIds) {
  if (!marker || !needsIds || needsIds.size === 0) return marker;
  const candidates = [marker.sourceId, marker.projectKey, marker.label]
    .filter((v) => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim().toLowerCase());
  for (const key of candidates) {
    if (needsIds.has(key)) {
      return { ...marker, state: "needs" };
    }
  }
  return marker;
}

/**
 * Convert T3 timeline rows into Layer 1 rail entries.
 * Only attaches project source markers when `includeIcons` is true (Inbox threads).
 */
export function mapT3RowsToRailEntries({
  rows,
  threadKey,
  activeThreadEnvironmentId = null,
  includeIcons = false,
  markerCache = null,
  projects = [],
  threadShells = [],
  attentionEntries = [],
  faviconCache = null,
  resolvedFavicons = null,
}) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const projectLookup = includeIcons ? buildProjectLookup(projects) : null;
  const threadLookup = includeIcons ? buildThreadLookup(threadShells) : null;
  const needsIds = includeIcons
    ? collectNeedsAttentionIds(attentionEntries, threadLookup, projectLookup)
    : null;

  const entries = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex];
    if (!row || typeof row !== "object") continue;

    if (includeIcons) {
      let marker = null;

      // Priority 1: Explicit t3.widget.v1 timeline_marker cached by threadKey:rowId or threadKey:attachmentId.
      if (markerCache) {
        if (row.id) {
          marker = markerCache.get(`${threadKey}:${row.id}`);
        }
        if (!marker && row.kind === "html-render" && row.htmlRender?.attachmentId) {
          marker = markerCache.get(`${threadKey}:att:${row.htmlRender.attachmentId}`);
        }
      }

      // Priority 2: Generic htmlRender.title / metadata fallback.
      if (!marker && row.kind === "html-render") {
        marker = inferMarkerFromHtmlRenderMetadata(row, projectLookup);
      }

      // Priority 2.5: Live T3 cross-thread sender metadata (`linkedSender` / `senderThreadId`).
      // In live ReadOnlyThreadTimeline, cross-thread agent deliveries store sender identity
      // on `row.message.linkedSender` and/or `row.message.senderThreadId` rather than in text.
      if (!marker && row.kind === "message") {
        marker = inferMarkerFromLinkedSender(
          row,
          activeThreadEnvironmentId,
          threadKey,
          threadLookup,
          projectLookup,
        );
      }

      // Priority 3: Cross-thread agent headers, thread-links, and org/repo slug inference.
      // Cross-thread messages sent by project orchestrators arrive as role="user" with
      // `[T3 Code: the agent in T3 thread "<id>" sent this message, not the user.]`.
      if (!marker) {
        const isAssistantOrSent =
          row.kind === "sent-message" ||
          (row.kind === "message" && row.message?.role === "assistant");
        const isUser = row.kind === "message" && row.message?.role === "user";
        if (isAssistantOrSent) {
          marker = inferMarkerFromText(extractRowText(row), row, threadLookup, projectLookup);
        } else if (isUser) {
          const userText = extractRowText(row);
          if (
            AGENT_THREAD_SENDER_RE.test(userText) ||
            Boolean(row.message?.linkedSender || row.message?.senderThreadId)
          ) {
            marker = inferMarkerFromText(userText, row, threadLookup, projectLookup);
          }
        }
      }

      if (marker) {
        const resolvedIconUrl = resolveProjectIconUrl({
          source: marker,
          projectLookup,
          faviconCache,
          resolvedFavicons,
        });
        entries.push({
          id: row.id || `row-${rowIndex}`,
          rowIndex,
          role: "anchor",
          text: marker.summary || marker.label,
          source: {
            ...marker,
            iconUrl: resolvedIconUrl,
          },
        });
        continue;
      }
    }

    if (row.kind === "message") {
      const role = row.message?.role;
      if (role === "user" || role === "assistant") {
        entries.push({
          id: row.id || `row-${rowIndex}`,
          rowIndex,
          role,
          text: extractRowText(row),
          source: null,
        });
      }
    } else if (row.kind === "sent-message") {
      entries.push({
        id: row.id || `row-${rowIndex}`,
        rowIndex,
        role: "assistant",
        text: extractRowText(row),
        source: null,
      });
    } else if (row.kind === "html-render" && !includeIcons) {
      const title = extractRowText(row);
      if (title) {
        entries.push({
          id: row.id || `row-${rowIndex}`,
          rowIndex,
          role: "assistant",
          text: title,
          source: null,
        });
      }
    }
  }

  // Priority 4: Widget-attention sync upgrades only the latest matching entry per
  // sourceId to `needs`, and only when that sourceId has no explicit `needs` turn.
  // Explicit per-item `needs` markers from Priority 1 are always preserved verbatim.
  if (includeIcons && needsIds && needsIds.size > 0) {
    const sourcesWithExplicitNeeds = new Set();
    const latestEntryBySource = new Map();
    for (let i = 0; i < entries.length; i++) {
      const src = entries[i].source;
      if (!src?.sourceId) continue;
      if (src.state === "needs") {
        sourcesWithExplicitNeeds.add(src.sourceId);
      }
      latestEntryBySource.set(src.sourceId, i);
    }
    for (const [sourceId, entryIndex] of latestEntryBySource.entries()) {
      if (sourcesWithExplicitNeeds.has(sourceId)) continue;
      const entry = entries[entryIndex];
      if (!entry.source || entry.source.state === "needs") continue;
      entry.source = applyNeedsAttentionOverride(entry.source, needsIds);
    }
  }

  return entries;
}

function computeVisibleRangeFromLegendList(listRef, rowCount) {
  const list = listRef?.current;
  const state = list?.getState?.();
  const scrollNode = list?.getScrollableNode?.() ?? null;
  if (!state || !scrollNode || rowCount <= 0) return null;

  const viewportTop = scrollNode.getBoundingClientRect?.().top ?? 0;
  const viewportHeight = scrollNode.clientHeight || scrollNode.getBoundingClientRect?.().height || 0;
  if (viewportHeight <= 0) return null;
  const viewportBottom = viewportTop + viewportHeight;

  const startBuf = Math.max(0, Number(state.startBuffered ?? 0));
  const endBuf = Math.min(rowCount - 1, Number(state.endBuffered ?? rowCount - 1));

  let firstRow = -1;
  let endRow = -1;
  let firstCurrentRow = -1;
  const rowTops = new Map();

  for (let i = startBuf; i <= endBuf; i++) {
    const el = state.elementAtIndex?.(i);
    if (!el || typeof el.getBoundingClientRect !== "function") continue;
    const rect = el.getBoundingClientRect();
    rowTops.set(i, rect.top);
    if (firstRow === -1 && rect.bottom > viewportTop) {
      firstRow = i;
    }
    if (firstCurrentRow === -1 && rect.bottom > viewportTop + DEFAULT_JUMP_OFFSET + 1) {
      firstCurrentRow = i;
    }
    if (rect.top < viewportBottom) {
      endRow = i + 1;
    }
  }

  if (firstRow === -1) {
    // Fallback to LegendList virtual scroll positions when DOM elements are unmeasured.
    const scrollTop = scrollNode.scrollTop ?? state.scroll ?? 0;
    let first = 0;
    let last = rowCount;
    for (let i = 0; i < rowCount; i++) {
      const pos = state.positionAtIndex?.(i);
      const size = state.sizeAtIndex?.(i) ?? 90;
      if (pos == null) continue;
      if (pos + size > scrollTop) {
        first = i;
        break;
      }
    }
    for (let i = first; i < rowCount; i++) {
      const pos = state.positionAtIndex?.(i);
      if (pos != null && pos >= scrollTop + viewportHeight) {
        last = i;
        break;
      }
    }
    firstRow = first;
    endRow = Math.max(first + 1, last);
    firstCurrentRow = first;
  }

  return {
    firstRow,
    endRow: Math.max(firstRow, endRow),
    firstCurrentRow: firstCurrentRow === -1 ? firstRow : firstCurrentRow,
    viewportTop,
    viewportBottom,
    rowTops,
  };
}

/**
 * React component mounted inside ReadOnlyThreadTimeline replacing upstream minimap `c1`.
 */
export function T3TranscriptRail({
  React,
  jsx,
  railRef = null,
  containerRef = null,
  listRef = null,
  rows = [],
  threadKey = "",
  activeThreadEnvironmentId = null,
  projectsAtom = null,
  threadShellsAtom = null,
  useAtomValue = null,
  faviconCache = null,
  faviconAtomFamily = null,
  atomRegistry = null,
  onBeforeJump = null,
  onWheel = null,
  markerCache = getSharedMarkerCache(),
  attentionStore = getWidgetAttentionStore(),
}) {
  const {
    useCallback,
    useEffect,
    useImperativeHandle,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
  } = React;

  const projects = typeof useAtomValue === "function" && projectsAtom ? useAtomValue(projectsAtom) : [];
  const threadShells =
    typeof useAtomValue === "function" && threadShellsAtom ? useAtomValue(threadShellsAtom) : [];

  const subscribeAttention = useCallback(
    (listener) => attentionStore?.subscribe?.(listener) ?? (() => {}),
    [attentionStore],
  );
  const getAttentionSnapshot = useCallback(
    () => attentionStore?.getSnapshot?.() ?? [],
    [attentionStore],
  );
  const attentionEntries = useSyncExternalStore(
    subscribeAttention,
    getAttentionSnapshot,
    getAttentionSnapshot,
  );

  const [markerRevision, setMarkerRevision] = useState(0);
  const [faviconRevision, setFaviconRevision] = useState(0);
  const resolvedFaviconsRef = useRef(new Map());
  const hostRef = useRef(null);
  const viewRef = useRef(null);
  const userMovedRef = useRef(false);
  const modelRef = useRef({ turns: [], intervals: 0, srcTurns: [], naturalHeight: 0 });
  const activeIndexRef = useRef(-1);
  const rafRef = useRef(0);
  const onBeforeJumpRef = useRef(onBeforeJump);
  const onWheelRef = useRef(onWheel);
  onBeforeJumpRef.current = onBeforeJump;
  onWheelRef.current = onWheel;

  const isInbox = useMemo(
    () => detectInboxThread(threadKey, threadShells),
    [threadKey, threadShells],
  );

  // Subscribe to generic t3.widget.v1 timeline_marker postMessage events.
  useEffect(() => {
    return subscribeTimelineMarkerEvents(({ marker, attachmentId, rowId, threadKey: eventThreadKey }) => {
      if (eventThreadKey && threadKey && eventThreadKey !== threadKey) return;
      const targetKey = eventThreadKey || threadKey;
      if (!targetKey || !marker) return;
      let changed = false;
      if (rowId && markerCache.set(`${targetKey}:${rowId}`, marker)) {
        changed = true;
      }
      if (attachmentId && markerCache.set(`${targetKey}:att:${attachmentId}`, marker)) {
        changed = true;
      }
      if (changed) {
        setMarkerRevision((n) => n + 1);
      }
    });
  }, [threadKey, markerCache]);

  // Hydrate IndexedDB-backed favicon cache on mount so cached project logos resolve immediately.
  useEffect(() => {
    if (!isInbox || !faviconCache || typeof faviconCache.hydrate !== "function") return;
    let cancelled = false;
    Promise.resolve(faviconCache.hydrate())
      .then(() => {
        if (!cancelled) setFaviconRevision((n) => n + 1);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isInbox, faviconCache]);

  const model = useMemo(() => {
    const entries = mapT3RowsToRailEntries({
      rows,
      threadKey,
      activeThreadEnvironmentId,
      includeIcons: isInbox,
      markerCache,
      projects,
      threadShells,
      attentionEntries,
      faviconCache,
      resolvedFavicons: resolvedFaviconsRef.current,
    });
    return buildRailModel(entries, getSeenSet(threadKey));
  }, [
    rows,
    threadKey,
    activeThreadEnvironmentId,
    isInbox,
    markerCache,
    projects,
    threadShells,
    attentionEntries,
    faviconCache,
    markerRevision,
    faviconRevision,
  ]);

  // Subscribe to upstream project-favicon atoms ($8n) for every project shown on the rail
  // so project logos load asynchronously even if the sidebar row has not been scrolled into view.
  const faviconTargets = useMemo(() => {
    if (!isInbox || !model.srcTurns.length || !Array.isArray(projects) || projects.length === 0) {
      return [];
    }
    const lookup = buildProjectLookup(projects);
    const byKey = new Map();
    for (const turn of model.srcTurns) {
      const src = turn.source;
      if (!src) continue;
      for (const proj of lookup.findAll({
        projectId: src.projectId ?? null,
        projectKey: src.projectKey ?? null,
        sourceId: src.sourceId ?? null,
        label: src.label ?? null,
      })) {
        if (!proj?.environmentId || !proj?.workspaceRoot) continue;
        const key = faviconLookupKey(proj);
        if (!byKey.has(key)) byKey.set(key, proj);
      }
    }
    return [...byKey.values()];
  }, [isInbox, model.srcTurns, projects]);

  const faviconTargetsSignature = useMemo(
    () => faviconTargets.map(faviconLookupKey).join("\n"),
    [faviconTargets],
  );

  useEffect(() => {
    if (
      !isInbox ||
      !faviconTargets.length ||
      typeof faviconAtomFamily !== "function" ||
      !atomRegistry ||
      typeof atomRegistry.subscribe !== "function"
    ) {
      return;
    }
    let cancelled = false;
    const unsubs = [];

    const recordUrl = (key, rawValue) => {
      if (cancelled) return;
      const rawUrl =
        typeof rawValue === "string"
          ? rawValue
          : typeof rawValue?.dataUrl === "string"
            ? rawValue.dataUrl
            : null;
      const nextUrl = typeof rawUrl === "string" && isSafeIconUrl(rawUrl) ? rawUrl.trim() : null;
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
      const key = faviconLookupKey(proj);
      try {
        const atom = faviconAtomFamily({
          environmentId: proj.environmentId,
          cwd: proj.workspaceRoot,
          faviconPath: proj.faviconPath ?? null,
        });
        const unsub = atomRegistry.subscribe(
          atom,
          (value) => recordUrl(key, value),
          { immediate: true },
        );
        if (typeof unsub === "function") unsubs.push(unsub);
      } catch {
        // Ignore individual atom subscription errors.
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
  }, [isInbox, faviconTargetsSignature, faviconAtomFamily, atomRegistry]);

  modelRef.current = model;

  const jumpToTurn = useCallback(
    (turnIndex, turn) => {
      const target = turn ?? modelRef.current.turns[turnIndex];
      if (!target) return;
      userMovedRef.current = true;
      onBeforeJumpRef.current?.();
      const list = listRef?.current;
      if (!list || typeof list.scrollToIndex !== "function") return;
      const scrollParams = {
        index: target.rowIndex,
        animated: false,
        viewPosition: 0,
        viewOffset: DEFAULT_JUMP_OFFSET,
      };
      Promise.resolve(list.scrollToIndex(scrollParams)).finally(() => {
        if (typeof globalThis.requestAnimationFrame === "function") {
          globalThis.requestAnimationFrame(() => {
            const state = listRef?.current?.getState?.();
            const el = state?.elementAtIndex?.(target.rowIndex);
            const scrollNode = listRef?.current?.getScrollableNode?.();
            if (el && scrollNode) {
              const delta =
                el.getBoundingClientRect().top -
                scrollNode.getBoundingClientRect().top -
                DEFAULT_JUMP_OFFSET;
              if (Math.abs(delta) > 4) {
                listRef?.current?.scrollToIndex?.(scrollParams);
              }
            }
          });
        }
      });
    },
    [listRef],
  );
  const jumpToTurnRef = useRef(jumpToTurn);
  jumpToTurnRef.current = jumpToTurn;

  // Preserve upstream ReadOnlyThreadTimeline imperative handle API (turnNavigationRef / Fi).
  useImperativeHandle(
    railRef,
    () => ({
      setCurrentIndex(index) {
        if (typeof index === "number") {
          activeIndexRef.current = index;
        }
      },
      setAtEnd() {},
      step(direction) {
        const turns = modelRef.current.turns;
        if (!turns || turns.length === 0) return false;
        const current = activeIndexRef.current >= 0 ? activeIndexRef.current : turns.length - 1;
        const next = direction === "previous" ? current - 1 : current + 1;
        if (next < 0 || next >= turns.length) return false;
        jumpToTurn(next, turns[next]);
        return true;
      },
    }),
    [jumpToTurn],
  );

  // Mount Layer 2 DOM view once into host container.
  useEffect(() => {
    const targetContainer = containerRef?.current ?? hostRef.current?.parentElement ?? null;
    if (!targetContainer) return;

    const view = createTranscriptRailView({
      container: targetContainer,
      minPaneWidth: MIN_RAIL_PANE_WIDTH,
      onJump: (index, turn) => jumpToTurnRef.current(index, turn),
      onWheel: (event) => {
        if (typeof onWheelRef.current === "function") {
          onWheelRef.current(event);
          return;
        }
        const scrollNode = listRef?.current?.getScrollableNode?.();
        if (!scrollNode) return;
        const scale =
          event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scrollNode.clientHeight : 1;
        scrollNode.scrollBy({ top: event.deltaY * scale, behavior: "instant" });
      },
      onUserMove: () => {
        userMovedRef.current = true;
      },
    });
    viewRef.current = view;
    view.setModel(modelRef.current);

    return () => {
      if (rafRef.current) {
        globalThis.cancelAnimationFrame?.(rafRef.current);
        rafRef.current = 0;
      }
      view.destroy();
      viewRef.current = null;
    };
  }, [containerRef, listRef]);

  // Reset userMoved when switching threads.
  useEffect(() => {
    userMovedRef.current = false;
  }, [threadKey]);

  // Update Layer 2 model when rows, markers, or attention state change.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.setModel(model);
  }, [model]);

  // Attach scroll and user-initiated movement listeners to LegendList's scroll container.
  useEffect(() => {
    let attachedNode = null;
    let attachRaf = 0;

    const markUserMoved = () => {
      userMovedRef.current = true;
    };

    const syncViewport = () => {
      rafRef.current = 0;
      const view = viewRef.current;
      const currentModel = modelRef.current;
      if (!view || currentModel.turns.length < 2) return;

      const range = computeVisibleRangeFromLegendList(listRef, rows.length);
      if (!range) return;

      const band = computeViewportBand(range, currentModel.turns);
      activeIndexRef.current = band.activeIndex;
      view.updateBand(band);

      if (currentModel.srcTurns.length > 0) {
        const newlySeen = resolveSeenTransitions(
          range,
          currentModel.srcTurns,
          userMovedRef.current,
        );
        if (newlySeen.length > 0) {
          const seenSet = getSeenSet(threadKey);
          for (const sourceId of newlySeen) {
            seenSet.add(sourceId);
            view.updateSourceState(sourceId, "seen", { fromState: "new" });
          }
        }
      }
    };

    const scheduleSync = () => {
      if (rafRef.current) return;
      if (typeof globalThis.requestAnimationFrame === "function") {
        rafRef.current = globalThis.requestAnimationFrame(syncViewport);
      } else {
        syncViewport();
      }
    };

    const attach = () => {
      attachRaf = 0;
      const scrollNode = listRef?.current?.getScrollableNode?.() ?? null;
      if (!scrollNode) return false;
      attachedNode = scrollNode;
      for (const evt of USER_MOVE_EVENTS) {
        scrollNode.addEventListener(evt, markUserMoved, { passive: true });
      }
      scrollNode.addEventListener("scroll", scheduleSync, { passive: true });
      scheduleSync();
      return true;
    };

    if (!attach() && typeof globalThis.requestAnimationFrame === "function") {
      attachRaf = globalThis.requestAnimationFrame(() => {
        attach();
      });
    }

    return () => {
      if (attachRaf) {
        globalThis.cancelAnimationFrame?.(attachRaf);
        attachRaf = 0;
      }
      if (attachedNode) {
        for (const evt of USER_MOVE_EVENTS) {
          attachedNode.removeEventListener(evt, markUserMoved);
        }
        attachedNode.removeEventListener("scroll", scheduleSync);
      }
      if (rafRef.current) {
        globalThis.cancelAnimationFrame?.(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [listRef, rows.length, threadKey, model]);

  return jsx("span", {
    ref: hostRef,
    "data-t3-transcript-rail-anchor": "true",
    style: { display: "none" },
  });
}
