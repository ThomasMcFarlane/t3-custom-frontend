/**
 * Left sidebar search overhaul (mo-vjkx3m):
 * - Filters the existing left sidebar in place, preserving groups/sections
 *   (including threads inside currently collapsed/minimised sections).
 * - Default search view shows ONLY top-level active threads (hiding settled,
 *   archived, and subthread/nested-child matches).
 * - Matching top-level threads and sections remain expandable as normal.
 * - Provides a clear toggle to reveal settled, subthread, and archived matches
 *   in separate collapsible sections.
 * - Drives keyboard navigation (ArrowUp/ArrowDown/Enter) strictly from the
 *   currently visible search rows in their displayed order.
 */

function defaultIsOrchestrator(thread) {
  if (!thread || typeof thread !== "object") return false;
  const title = typeof thread.title === "string" ? thread.title.trim() : "";
  return /\borchestrator\b/i.test(title);
}

function defaultIsFork(thread) {
  const lineage = thread?.lineage ?? thread?.source?.lineage;
  return lineage?.relationshipToParent === "fork" || lineage?.kind === "fork";
}

function defaultIsSubagent(thread) {
  const id = typeof thread?.id === "string"
    ? thread.id
    : typeof thread?.source?.id === "string"
      ? thread.source.id
      : "";
  if (id.startsWith("thread:delegated-task:")) return true;
  const lineage = thread?.lineage ?? thread?.source?.lineage;
  if (lineage?.relationshipToParent === "subagent") return true;
  if (lineage?.kind === "subagent" || lineage?.kind === "delegate" || lineage?.kind === "delegate_task") {
    return true;
  }
  if (thread?.isSubagent === true || thread?.source?.isSubagent === true) return true;
  return false;
}

function hasDelegatedFromParent(thread) {
  const delegatedFrom = thread?.delegatedFrom ?? thread?.source?.delegatedFrom;
  if (typeof delegatedFrom === "string" && delegatedFrom.trim()) return true;
  if (delegatedFrom && typeof delegatedFrom === "object") {
    return Boolean(delegatedFrom.threadId || delegatedFrom.parentThreadId || delegatedFrom.id);
  }
  return false;
}

/**
 * Collect every thread key nested as a child (recursively) inside
 * `orchestratorGroupsByKey` produced by `partitionSidebarThreads`.
 */
export function collectNestedChildKeys(orchestratorGroupsByKey) {
  const keys = new Set();
  if (!orchestratorGroupsByKey || typeof orchestratorGroupsByKey.values !== "function") {
    return keys;
  }
  const visit = (nodes) => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      if (typeof node.key === "string" && node.key) keys.add(node.key);
      if (Array.isArray(node.children) && node.children.length > 0) {
        visit(node.children);
      }
    }
  };
  for (const group of orchestratorGroupsByKey.values()) {
    if (group && Array.isArray(group.children)) {
      visit(group.children);
    }
  }
  return keys;
}

/**
 * Determine whether a thread should be classified as a subthread/child rather
 * than a top-level search match. Mirrors sidebar-sections.js rules:
 * - Orchestrators and forks are ALWAYS top-level rows, even when delegated or
 *   carrying `lineage.parentThreadId`.
 * - Threads nested inside an orchestrator/parent group (`nestedChildKeys`) are
 *   always classified as subthreads so they never vanish when their parent does
 *   not match the query.
 * - Subagent threads (`thread:delegated-task:`, `isSubagent`, subagent lineage)
 *   and non-fork child threads (`parentThreadId` / `delegatedFrom`) are
 *   subthreads.
 */
export function isSearchSubthread(
  thread,
  keyOrOptions = null,
  maybeOptions = null,
) {
  if (!thread || typeof thread !== "object") return false;
  let key = "";
  let opts = {};
  if (typeof keyOrOptions === "string") {
    key = keyOrOptions;
    opts = maybeOptions && typeof maybeOptions === "object" ? maybeOptions : {};
  } else if (keyOrOptions instanceof Set) {
    opts = { nestedChildKeys: keyOrOptions };
  } else if (keyOrOptions && typeof keyOrOptions === "object") {
    opts = keyOrOptions;
  }

  const isOrchestrator = typeof opts.isOrchestrator === "function" ? opts.isOrchestrator : defaultIsOrchestrator;
  const isFork = typeof opts.isFork === "function" ? opts.isFork : defaultIsFork;
  const isSubagent = typeof opts.isSubagent === "function" ? opts.isSubagent : defaultIsSubagent;
  const nestedChildKeys = opts.nestedChildKeys instanceof Set ? opts.nestedChildKeys : null;

  if (isOrchestrator(thread)) return false;
  if (isFork(thread)) return false;
  if (nestedChildKeys && key && nestedChildKeys.has(key)) return true;
  if (isSubagent(thread)) return true;
  if (thread.lineage?.parentThreadId || thread.source?.lineage?.parentThreadId) return true;
  if (hasDelegatedFromParent(thread)) return true;
  return false;
}

export function isSearchArchivedThread(thread) {
  return Boolean(thread && thread.archivedAt != null);
}

export function isSearchSettledThread(thread, key, settledKeys = null) {
  if (!thread || typeof thread !== "object") return false;
  if (thread.settledOverride === "settled") return true;
  if (settledKeys && key && settledKeys.has(key)) return true;
  return false;
}

/**
 * Filter the sidebar's loaded thread list (`$t`, which already applies
 * environment and hidden-tag filters) for search candidates:
 * - Honours active project scope (`scopedProjectKeys`, i.e. upstream `En`).
 * - Excludes side chats, workflow steps, and departed handoffs.
 * - Preserves delegated orchestrators, subagents, forks, settled, and archived
 *   threads so `classifySidebarSearchMatches` can partition them cleanly.
 */
export function filterSearchCandidatePool(threads, { scopedProjectKeys = null } = {}) {
  if (!Array.isArray(threads)) return [];
  const hasProjectScope = scopedProjectKeys != null && typeof scopedProjectKeys.has === "function";
  const out = [];
  for (const thread of threads) {
    if (!thread || typeof thread !== "object") continue;
    if (hasProjectScope && !scopedProjectKeys.has(`${thread.environmentId}:${thread.projectId}`)) {
      continue;
    }
    const lineage = thread.lineage ?? thread.source?.lineage;
    if (lineage?.sideChat === true) continue;
    if (
      lineage?.workflowStep === true ||
      lineage?.kind === "workflow" ||
      lineage?.kind === "workflow_step" ||
      lineage?.relationshipToParent === "workflow"
    ) {
      continue;
    }
    const handoff = thread.handoff ?? thread.source?.handoff;
    if (handoff?.state === "departed") continue;
    out.push(thread);
  }
  return out;
}

function tokenizeQuery(query) {
  if (typeof query !== "string") return [];
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function matchesQueryLocally(thread, tokens, { getProjectTitle = null, getEnvironmentLabel = null } = {}) {
  if (!thread || tokens.length === 0) return false;
  const parts = [];
  if (typeof thread.title === "string") parts.push(thread.title);
  const projectTitle = typeof getProjectTitle === "function" ? getProjectTitle(thread) : null;
  if (typeof projectTitle === "string" && projectTitle) parts.push(projectTitle);
  const envLabel = typeof getEnvironmentLabel === "function" ? getEnvironmentLabel(thread) : null;
  if (typeof envLabel === "string" && envLabel) parts.push(envLabel);
  if (typeof thread.branch === "string" && thread.branch) parts.push(thread.branch);
  const haystack = parts.join(" ").toLowerCase();
  if (!haystack) return false;
  return tokens.every((tok) => haystack.includes(tok));
}

function defaultThreadKey(thread) {
  if (!thread) return "";
  return `${thread.environmentId ?? ""}:${thread.id ?? ""}`;
}

/**
 * Partition all search matches into:
 * - activeTopLevel / activeTopLevelKeys: non-archived, non-settled, top-level active matches
 * - settled: non-archived settled thread matches
 * - subthreads: non-archived, non-settled subthread or nested-child matches
 * - archived: archived thread matches
 *
 * Uses `allThreads` (upstream's filtered searchableThreads `Zr`) as the primary
 * candidate pool so active project/environment/tag filters are respected, and
 * optionally merges `archivedThreads` (archived threads passing the same scope).
 */
export function classifySidebarSearchMatches({
  query = "",
  matchedThreads = [],
  allThreads = [],
  archivedThreads = [],
  settledKeys = null,
  contentMatchKeys = null,
  nestedChildKeys = null,
  isOrchestrator = null,
  isFork = null,
  isSubagent = null,
  getKey = defaultThreadKey,
  getContentKey = null,
  getProjectTitle = null,
  getEnvironmentLabel = null,
} = {}) {
  const tokens = tokenizeQuery(query);
  const activeTopLevel = [];
  const activeTopLevelKeys = new Set();
  const settled = [];
  const subthreads = [];
  const archived = [];

  if (tokens.length === 0) {
    return {
      activeTopLevel,
      activeTopLevelKeys,
      settled,
      subthreads,
      archived,
      extraCount: 0,
      totalCount: 0,
    };
  }

  const seen = new Set();
  const orderedCandidates = [];

  const pushCandidate = (thread) => {
    if (!thread || typeof thread !== "object") return;
    const key = getKey(thread);
    if (!key || seen.has(key)) return;
    seen.add(key);
    orderedCandidates.push({ thread, key });
  };

  if (Array.isArray(matchedThreads)) {
    for (const thread of matchedThreads) {
      pushCandidate(thread);
    }
  }

  const scanPool = (pool) => {
    if (!Array.isArray(pool)) return;
    for (const thread of pool) {
      if (!thread || typeof thread !== "object") continue;
      const key = getKey(thread);
      if (!key || seen.has(key)) continue;
      const contentKey = typeof getContentKey === "function" ? getContentKey(thread) : key;
      const isContentMatch = Boolean(contentMatchKeys && contentKey && contentMatchKeys.has(contentKey));
      if (isContentMatch || matchesQueryLocally(thread, tokens, { getProjectTitle, getEnvironmentLabel })) {
        seen.add(key);
        orderedCandidates.push({ thread, key });
      }
    }
  };

  scanPool(allThreads);
  scanPool(archivedThreads);

  const subthreadOpts = {
    isOrchestrator,
    isFork,
    isSubagent,
    nestedChildKeys,
  };

  for (const { thread, key } of orderedCandidates) {
    if (isSearchArchivedThread(thread)) {
      archived.push({ thread, key });
    } else if (isSearchSettledThread(thread, key, settledKeys)) {
      settled.push({ thread, key });
    } else if (isSearchSubthread(thread, key, subthreadOpts)) {
      subthreads.push({ thread, key });
    } else {
      activeTopLevel.push({ thread, key });
      activeTopLevelKeys.add(key);
    }
  }

  const extraCount = settled.length + subthreads.length + archived.length;
  return {
    activeTopLevel,
    activeTopLevelKeys,
    settled,
    subthreads,
    archived,
    extraCount,
    totalCount: activeTopLevel.length + extraCount,
  };
}

/**
 * Build the exact ordered list of currently visible search rows for keyboard
 * navigation (ArrowUp / ArrowDown / Enter) and `aria-activedescendant`.
 */
export function buildVisibleSearchNavThreads({
  sectionOrder = [],
  inboxThread = null,
  inboxKey = null,
  sectionThreadsById = new Map(),
  fallbackActiveThreads = [],
  showExtra = false,
  settled = [],
  subthreads = [],
  archived = [],
  isSectionExpanded = () => true,
  getKey = defaultThreadKey,
} = {}) {
  const threads = [];
  const keyToIndex = new Map();
  const push = (thread, key) => {
    if (!thread) return;
    const k = key || getKey(thread);
    if (!k || keyToIndex.has(k)) return;
    keyToIndex.set(k, threads.length);
    threads.push(thread);
  };

  if (inboxThread && inboxKey) {
    push(inboxThread, inboxKey);
  }

  const visitedSections = new Set();
  for (const secId of sectionOrder) {
    visitedSections.add(secId);
    if (!isSectionExpanded(secId)) continue;
    const list = sectionThreadsById.get(secId);
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && item.thread) push(item.thread, item.key);
      else if (item) push(item, getKey(item));
    }
  }
  for (const [secId, list] of sectionThreadsById.entries()) {
    if (visitedSections.has(secId) || !isSectionExpanded(secId)) continue;
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && item.thread) push(item.thread, item.key);
      else if (item) push(item, getKey(item));
    }
  }

  for (const item of fallbackActiveThreads) {
    if (item && item.thread) push(item.thread, item.key);
    else if (item) push(item, getKey(item));
  }

  if (showExtra) {
    const extraGroups = [
      { id: "search-settled", items: settled },
      { id: "search-subthreads", items: subthreads },
      { id: "search-archived", items: archived },
    ];
    for (const grp of extraGroups) {
      if (!isSectionExpanded(grp.id)) continue;
      for (const item of grp.items) {
        if (item && item.thread) push(item.thread, item.key);
      }
    }
  }

  return { threads, keyToIndex };
}

/**
 * Build human-readable toggle label and optional breakdown for the extra
 * search matches button (settled / subthreads / archived).
 */
export function formatSearchExtraToggleLabel({
  expanded = false,
  settledCount = 0,
  subthreadCount = 0,
  archivedCount = 0,
} = {}) {
  const total = settledCount + subthreadCount + archivedCount;
  if (total <= 0) {
    return { label: "", breakdown: "" };
  }
  const parts = [];
  if (settledCount > 0) parts.push(`${settledCount} settled`);
  if (subthreadCount > 0) parts.push(`${subthreadCount} ${subthreadCount === 1 ? "subthread" : "subthreads"}`);
  if (archivedCount > 0) parts.push(`${archivedCount} archived`);
  const breakdown = parts.join(" · ");

  if (expanded) {
    return {
      label: "Show active threads only",
      breakdown,
    };
  }

  if (settledCount === total) {
    return {
      label: `View settled threads (${total})`,
      breakdown: "",
    };
  }
  if (subthreadCount === total) {
    return {
      label: `View subthreads (${total})`,
      breakdown: "",
    };
  }
  if (archivedCount === total) {
    return {
      label: `View archived threads (${total})`,
      breakdown: "",
    };
  }
  return {
    label: `View all threads (${total})`,
    breakdown,
  };
}

/**
 * Render the search footer block:
 * - Empty state when no active matches exist
 * - Toggle button when settled/subthread/archived matches exist
 * - Separate collapsible sections for Settled, Subthreads, and Archived when expanded
 */
export function renderSidebarSearchFooter(
  jsx,
  jsxs,
  {
    activeCount = 0,
    settled = [],
    subthreads = [],
    archived = [],
    showExtra = false,
    onToggleShowExtra = null,
    isPending = false,
    failed = false,
    isSectionExpanded = () => true,
    onToggleSection = null,
    renderHeader = null,
    renderSettledRow = null,
    renderSubthreadRow = null,
    renderArchivedRow = null,
  } = {},
) {
  const renderMulti = jsxs ?? jsx;
  const extraCount = settled.length + subthreads.length + archived.length;
  const nodes = [];

  if (activeCount === 0 && extraCount === 0) {
    const emptyText = isPending
      ? "Searching thread messages…"
      : failed
        ? "Couldn't search thread messages"
        : "No threads found";
    nodes.push(
      jsx(
        "li",
        {
          role: "status",
          className: "list-none px-2 py-6 text-center text-xs text-sidebar-muted-foreground",
          "data-t3-search-footer": "true",
          "data-t3-search-empty": "true",
          children: emptyText,
        },
        "t3-search-empty",
      ),
    );
    return nodes;
  }

  if (activeCount === 0 && extraCount > 0 && !showExtra) {
    nodes.push(
      jsx(
        "li",
        {
          role: "status",
          className: "list-none px-2 pt-4 pb-1 text-center text-xs text-sidebar-muted-foreground",
          "data-t3-search-footer": "true",
          "data-t3-search-no-active": "true",
          children: isPending ? "Searching active threads…" : "No active top-level threads match",
        },
        "t3-search-no-active",
      ),
    );
  }

  if (extraCount > 0) {
    const { label, breakdown } = formatSearchExtraToggleLabel({
      expanded: showExtra,
      settledCount: settled.length,
      subthreadCount: subthreads.length,
      archivedCount: archived.length,
    });
    nodes.push(
      jsx(
        "li",
        {
          className: "list-none t3-search-extra-toggle-row",
          "data-t3-search-footer": "true",
          "data-t3-search-extra-toggle-row": "true",
          children: renderMulti("button", {
            type: "button",
            className: "t3-search-extra-toggle-btn",
            "data-t3-search-extra-toggle": "true",
            "aria-expanded": showExtra,
            onClick: () => onToggleShowExtra?.(),
            children: [
              jsx("span", { className: "t3-search-extra-toggle-label", children: label }, "label"),
              breakdown
                ? jsx("span", { className: "t3-search-extra-toggle-meta", children: breakdown }, "breakdown")
                : null,
            ],
          }),
        },
        "t3-search-extra-toggle",
      ),
    );
  }

  if (showExtra && extraCount > 0) {
    const categories = [
      { id: "search-settled", label: "Settled", items: settled, renderRow: renderSettledRow },
      { id: "search-subthreads", label: "Subthreads", items: subthreads, renderRow: renderSubthreadRow },
      { id: "search-archived", label: "Archived", items: archived, renderRow: renderArchivedRow },
    ];
    for (const cat of categories) {
      if (cat.items.length === 0 || typeof cat.renderRow !== "function") continue;
      const expanded = isSectionExpanded(cat.id);
      if (typeof renderHeader === "function") {
        nodes.push(
          renderHeader(
            cat.id,
            `t3-${cat.id}-header`,
            cat.label,
            cat.items.length,
            expanded,
            () => onToggleSection?.(cat.id),
          ),
        );
      }
      if (expanded) {
        for (const item of cat.items) {
          const row = cat.renderRow(item.thread, item.key);
          if (row) nodes.push(row);
        }
      }
    }
  }

  return nodes;
}
