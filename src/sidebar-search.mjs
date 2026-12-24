/**
 * Left sidebar search overhaul (mo-vjkx3m):
 * - Filters the existing left sidebar in place, preserving groups/sections
 *   (including threads inside currently collapsed/minimised sections).
 * - Default search view shows ONLY top-level active threads (hiding settled,
 *   archived, and subthread matches).
 * - Matching top-level threads and sections remain expandable as normal.
 * - Provides a clear toggle to reveal settled, subthread, and archived matches
 *   in separate collapsible sections.
 */

export function isSearchSubthread(thread, parentKeys = null) {
  if (!thread || typeof thread !== "object") return false;
  if (thread.lineage?.parentThreadId) return true;
  const lineageKind = thread.lineage?.kind;
  if (
    thread.lineage?.relationshipToParent === "subagent" ||
    lineageKind === "subagent" ||
    lineageKind === "delegate" ||
    lineageKind === "delegate_task"
  ) {
    return true;
  }
  const delegatedFrom = thread.delegatedFrom ?? thread.source?.delegatedFrom;
  if (typeof delegatedFrom === "string" && delegatedFrom.trim()) return true;
  if (delegatedFrom && typeof delegatedFrom === "object") {
    if (delegatedFrom.threadId || delegatedFrom.parentThreadId || delegatedFrom.id) {
      return true;
    }
  }
  if (parentKeys && typeof thread.id === "string" && parentKeys.has(thread.id)) return true;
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
 * - activeTopLevel / activeTopLevelKeys: non-archived, non-settled, non-subthread matches
 * - settled: non-archived settled thread matches
 * - subthreads: non-archived, non-settled subthread matches
 * - archived: archived thread matches
 *
 * Combines upstream `matchedThreads` (title + full-text message content matches)
 * with local matching over `allThreads` so subthreads, archived threads, and
 * threads inside collapsed sections are never missed.
 */
export function classifySidebarSearchMatches({
  query = "",
  matchedThreads = [],
  allThreads = [],
  settledKeys = null,
  contentMatchKeys = null,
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

  if (Array.isArray(allThreads)) {
    for (const thread of allThreads) {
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
  }

  for (const { thread, key } of orderedCandidates) {
    if (isSearchArchivedThread(thread)) {
      archived.push({ thread, key });
    } else if (isSearchSettledThread(thread, key, settledKeys)) {
      settled.push({ thread, key });
    } else if (isSearchSubthread(thread)) {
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
