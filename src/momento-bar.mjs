import {
  DEFAULT_MOMENTO_BASE_URL,
  getMomentoStore,
  normaliseSnapshot,
  resolveActiveMomentoProject,
} from "./momento-live.mjs";

export const STICKY_WIDGET_REGISTER_EVENT = "t3-sticky-widget-register";
export const STICKY_WIDGET_UNREGISTER_EVENT = "t3-sticky-widget-unregister";
export const RESERVED_STICKY_WIDGET_IDS = Object.freeze(["momento"]);

const EXPANDED_STORAGE_PREFIX = "t3code:momento-bar:expanded:";
const TERMINAL_STATUSES = new Set(["done", "dropped", "superseded", "closed", "cancelled"]);
const STATUS_SORT_ORDER = {
  blocked_on_owner: 0,
  blocked: 1,
  in_progress: 2,
  in_review: 3,
  todo: 4,
  parked: 5,
  deferred: 6,
  done: 7,
  dropped: 8,
  superseded: 9,
};

/**
 * Create a reactive registry for sticky OpenUI widgets.
 * Supports built-in widgets (Momento) and future OpenUI widgets.
 */
export function createStickyWidgetRegistry({ reservedIds = RESERVED_STICKY_WIDGET_IDS } = {}) {
  const widgets = new Map();
  const listeners = new Set();
  const reserved = new Set(reservedIds);
  let cachedList = [];

  function rebuild() {
    cachedList = [...widgets.values()].sort((a, b) => {
      const orderDiff = (a.order ?? 100) - (b.order ?? 100);
      return orderDiff !== 0 ? orderDiff : a.id.localeCompare(b.id);
    });
    for (const listener of listeners) listener();
  }

  function register(descriptor, { allowReserved = false } = {}) {
    if (!descriptor || typeof descriptor !== "object") {
      throw new Error("Sticky widget descriptor must be an object");
    }
    const id = typeof descriptor.id === "string" ? descriptor.id.trim() : "";
    if (!id) throw new Error("Sticky widget descriptor requires a non-empty id");
    if (reserved.has(id) && widgets.has(id) && !allowReserved) {
      throw new Error(`Cannot overwrite reserved sticky widget id: ${id}`);
    }
    const title = typeof descriptor.title === "string" && descriptor.title.trim()
      ? descriptor.title.trim()
      : id;
    const entry = {
      id,
      title,
      order: typeof descriptor.order === "number" ? descriptor.order : 100,
      kind: descriptor.kind ?? (descriptor.html ? "openui-frame" : descriptor.openUi ? "openui" : "custom"),
      html: typeof descriptor.html === "string" ? descriptor.html : null,
      openUi: descriptor.openUi ?? null,
      onAction: typeof descriptor.onAction === "function" ? descriptor.onAction : null,
      renderStrip: typeof descriptor.renderStrip === "function" ? descriptor.renderStrip : null,
      renderDrawer: typeof descriptor.renderDrawer === "function" ? descriptor.renderDrawer : null,
    };
    widgets.set(id, entry);
    rebuild();
    return () => unregister(id, { allowReserved });
  }

  function unregister(id, { allowReserved = false } = {}) {
    if (reserved.has(id) && !allowReserved) return false;
    if (!widgets.delete(id)) return false;
    rebuild();
    return true;
  }

  return {
    register,
    unregister,
    get: (id) => widgets.get(id) ?? null,
    list: () => cachedList,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const defaultStickyWidgetRegistry = createStickyWidgetRegistry();

export function formatStaleDuration(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  return `${(seconds / 3600).toFixed(1)}h`;
}

export function formatStaleLabel(staleness) {
  if (!staleness?.isStale) return null;
  const reasonMap = {
    lease_expired: "Lease expired",
    lease_expiring: "Lease expiring",
    unleased_in_progress: "Unleased",
    no_activity: "No activity",
  };
  const label = reasonMap[staleness.reason] ?? staleness.reason ?? "Stale";
  const age = formatStaleDuration(staleness.seconds);
  return age ? `${label} (${age})` : label;
}

/**
 * Format a relative ETA duration matching momento-openui (e.g. `in 14m`, `in 1h 20m`, `overdue 3m`).
 */
export function formatRelativeEta(etaIso, nowMs = Date.now()) {
  if (typeof etaIso !== "string" || !etaIso.trim()) return null;
  const targetMs = Date.parse(etaIso);
  if (!Number.isFinite(targetMs)) return null;
  const diffMs = targetMs - nowMs;
  const overdue = diffMs < 0;
  const totalMin = Math.floor(Math.abs(diffMs) / 60000);
  let text;
  if (totalMin < 1) {
    text = "<1m";
  } else if (totalMin < 60) {
    text = `${totalMin}m`;
  } else if (totalMin < 1440) {
    const hours = Math.floor(totalMin / 60);
    const mins = totalMin % 60;
    text = mins ? `${hours}h ${mins}m` : `${hours}h`;
  } else {
    text = `${Math.floor(totalMin / 1440)}d`;
  }
  return `${overdue ? "overdue " : "in "}${text}`;
}

/**
 * Format an exact hover tooltip in Bangkok (ICT, UTC+07:00) first, with UK (GMT/BST) alongside.
 * Includes dates when the timestamp crosses midnight relative to `nowMs` in either zone.
 */
export function formatEtaTooltip(etaIso, nowMs = Date.now()) {
  if (typeof etaIso !== "string" || !etaIso.trim()) return null;
  const targetMs = Date.parse(etaIso);
  if (!Number.isFinite(targetMs)) return null;
  const targetDate = new Date(targetMs);
  const nowDate = new Date(nowMs);

  const dateKey = (date, timeZone) => {
    try {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(date);
    } catch {
      return date.toISOString().slice(0, 10);
    }
  };

  const crossMidnight =
    dateKey(targetDate, "Asia/Bangkok") !== dateKey(nowDate, "Asia/Bangkok") ||
    dateKey(targetDate, "Europe/London") !== dateKey(nowDate, "Europe/London");

  const formatZone = (timeZone, labelOverride = null) => {
    try {
      const timeOpts = {
        timeZone,
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      };
      const time = new Intl.DateTimeFormat("en-GB", timeOpts).format(targetDate);
      const zoneName = labelOverride ?? (
        new Intl.DateTimeFormat("en-GB", { timeZone, timeZoneName: "short" })
          .formatToParts(targetDate)
          .find((part) => part.type === "timeZoneName")?.value ?? "UK"
      );
      if (crossMidnight) {
        const day = new Intl.DateTimeFormat("en-GB", {
          timeZone,
          day: "2-digit",
          month: "short",
        }).format(targetDate);
        return `${day} ${time} ${zoneName}`;
      }
      return `${time} ${zoneName}`;
    } catch {
      return targetDate.toISOString().slice(0, 16).replace("T", " ") + " UTC";
    }
  };

  return `${formatZone("Asia/Bangkok", "ICT")} / ${formatZone("Europe/London")}`;
}

export function projectMonogram(projectKey) {
  if (typeof projectKey !== "string") return "?";
  const trimmed = projectKey.trim();
  if (!trimmed) return "?";
  const slash = trimmed.lastIndexOf("/");
  const name = (slash >= 0 ? trimmed.slice(slash + 1) : trimmed) || trimmed;
  const parts = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  const single = parts[0] ?? name.replace(/[^A-Za-z0-9]/g, "");
  if (!single) return "?";
  return single.slice(0, 2).toUpperCase();
}

export function projectMonogramTone(projectKey) {
  const text = typeof projectKey === "string" ? projectKey.trim() : "";
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return String((hash >>> 0) % 8);
}

export function resolveProjectIconSrc(projectKey, projectIcons) {
  if (typeof projectKey !== "string" || !projectKey || !projectIcons || typeof projectIcons !== "object") {
    return null;
  }
  const entry = projectIcons[projectKey];
  if (!entry || typeof entry !== "object") return null;
  if (typeof entry.objectUrl === "string" && entry.objectUrl) return entry.objectUrl;
  if (typeof entry.dataUrl === "string" && entry.dataUrl) return entry.dataUrl;
  if (typeof entry.iconDataUrl === "string" && entry.iconDataUrl) return entry.iconDataUrl;
  return null;
}

export function buildMomentoBoardUrl(baseUrl, projectKey) {
  if (!projectKey) return null;
  const origin = (typeof baseUrl === "string" && baseUrl.trim() ? baseUrl.trim() : DEFAULT_MOMENTO_BASE_URL)
    .replace(/\/+$/, "");
  return `${origin}/p/${encodeURIComponent(projectKey)}/board`;
}

export function buildMomentoIssueUrl(baseUrl, projectKey, issueRef) {
  if (!projectKey || !issueRef) return null;
  const origin = (typeof baseUrl === "string" && baseUrl.trim() ? baseUrl.trim() : DEFAULT_MOMENTO_BASE_URL)
    .replace(/\/+$/, "");
  return `${origin}/p/${encodeURIComponent(projectKey)}/issues/${encodeURIComponent(issueRef)}`;
}

export function normaliseStatusClass(status) {
  const clean = typeof status === "string" ? status.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_") : "";
  return clean ? `status-${clean}` : "status-todo";
}

export function selectActiveTasks(snapshot) {
  const issues = Array.isArray(snapshot?.issues) ? snapshot.issues : [];
  return [...issues].sort((a, b) => {
    const rankA = STATUS_SORT_ORDER[a.status] ?? 50;
    const rankB = STATUS_SORT_ORDER[b.status] ?? 50;
    if (rankA !== rankB) return rankA - rankB;
    return String(a.ref ?? a.issueId ?? "").localeCompare(String(b.ref ?? b.issueId ?? ""));
  });
}

export function countActiveTasks(issues) {
  if (!Array.isArray(issues)) return 0;
  return issues.filter((issue) => !TERMINAL_STATUSES.has(String(issue?.status ?? "").toLowerCase())).length;
}

export function buildMomentoStripModel(state) {
  const issues = selectActiveTasks(state?.snapshot);
  const activeTaskCount = countActiveTasks(issues);
  const scopeLabel = state?.project ? state.project : "";
  return {
    status: state?.connectionState ?? "connecting",
    project: state?.project ?? null,
    projectIconSrc: resolveProjectIconSrc(state?.project, state?.projectIcons),
    scopeLabel,
    activeTaskCount,
    totalTaskCount: issues.length,
    boardUrl: buildMomentoBoardUrl(state?.baseUrl, state?.project),
  };
}

function readPersistedExpanded(projectKey) {
  if (!projectKey) return false;
  try {
    return globalThis.sessionStorage?.getItem?.(`${EXPANDED_STORAGE_PREFIX}${projectKey}`) === "1";
  } catch {
    return false;
  }
}

function writePersistedExpanded(projectKey, expanded) {
  if (!projectKey) return;
  try {
    globalThis.sessionStorage?.setItem?.(`${EXPANDED_STORAGE_PREFIX}${projectKey}`, expanded ? "1" : "0");
  } catch {
    // Ignore storage restrictions.
  }
}

/**
 * Resolve the effective Momento project for a specific chat context.
 * Returns `null` when the chat has no matching Momento project (so the bar stays hidden).
 */
export function resolveChatMomentoProject(chatContext, store, state) {
  if (!chatContext || typeof chatContext !== "object") return null;
  if (typeof store?.resolveProjectForContext === "function") {
    return store.resolveProjectForContext(chatContext);
  }
  const knownProjects = Array.isArray(state?.knownProjects) ? state.knownProjects : [];
  const knownProjectsLoaded = typeof store?.isKnownProjectsLoaded === "function"
    ? store.isKnownProjectsLoaded()
    : knownProjects.length > 0;
  return resolveActiveMomentoProject(chatContext, knownProjects, { knownProjectsLoaded });
}

/**
 * Create the per-chat Momento task-feed bar mounted directly above each chat's composer.
 * Zero configuration UI: connects silently via Tailscale widget token and renders `null`
 * for chats with no matching Momento project or when connection fails.
 */
export function createMomentoBar({
  React,
  jsx,
  store = getMomentoStore(),
  registry = defaultStickyWidgetRegistry,
}) {
  const { useEffect, useState, useSyncExternalStore } = React;

  if (!registry.get("momento")) {
    registry.register(
      { id: "momento", title: "Momento", order: 10, kind: "custom" },
      { allowReserved: true },
    );
  }

  const noopSubscribe = () => () => {};

  function ProjectIcon({ project, projectIcons }) {
    const [failedSrc, setFailedSrc] = useState(null);
    const src = resolveProjectIconSrc(project, projectIcons);
    const showImg = Boolean(src) && failedSrc !== src;

    if (showImg) {
      return jsx("img", {
        className: "mo-icon-img",
        src,
        alt: "",
        width: 20,
        height: 20,
        decoding: "async",
        onError: () => setFailedSrc(src),
      });
    }
    return jsx("span", {
      className: "mo-icon-fallback",
      "data-tone": projectMonogramTone(project),
      "aria-hidden": "true",
      children: projectMonogram(project),
    });
  }

  function TaskRow({ issue, project, baseUrl, nowMs, busy, store: activeStore }) {
    const [open, setOpen] = useState(false);
    const [answer, setAnswer] = useState("");
    const issueUrl = issue.url || buildMomentoIssueUrl(baseUrl, project, issue.ref);
    const relativeEta = formatRelativeEta(issue.etaAt, nowMs);
    const exactEta = formatEtaTooltip(issue.etaAt, nowMs);
    const staleLabel = formatStaleLabel(issue.staleness);
    const statusClass = normaliseStatusClass(issue.status);
    const isBlockedOnOwner = issue.status === "blocked_on_owner";
    const canUnpark = issue.status === "parked" || issue.status === "deferred" || issue.status === "blocked";

    function handleAnswerSubmit(event) {
      event.preventDefault();
      const decision = answer.trim();
      if (!decision || !activeStore?.mutate) return;
      void activeStore
        .mutate("answer", {
          issueId: issue.issueId,
          expectedRevision: issue.revision ?? undefined,
          decision,
        })
        .then((res) => {
          if (res?.ok) setAnswer("");
        });
    }

    const detailRows = [];
    if (issue.description) {
      detailRows.push(
        jsx("div", {
          className: "mo-kv",
          children: [
            jsx("span", { className: "mo-k", children: "Summary:" }, "k"),
            jsx("span", { className: "mo-v", children: issue.description }, "v"),
          ],
        }, "desc"),
      );
    }
    if (issue.notes) {
      detailRows.push(
        jsx("div", {
          className: "mo-kv",
          children: [
            jsx("span", { className: "mo-k", children: "Notes:" }, "k"),
            jsx("span", { className: "mo-v", children: issue.notes }, "v"),
          ],
        }, "notes"),
      );
    }
    if (typeof issue.progress === "number") {
      detailRows.push(
        jsx("div", {
          className: "mo-kv",
          children: [
            jsx("span", { className: "mo-k", children: "Progress:" }, "k"),
            jsx("span", { className: "mo-v", children: `${Math.round(issue.progress)}%` }, "v"),
          ],
        }, "progress"),
      );
    }
    if (issue.assignee || issue.owner) {
      detailRows.push(
        jsx("div", {
          className: "mo-kv",
          children: [
            jsx("span", { className: "mo-k", children: "Owner:" }, "k"),
            jsx("span", { className: "mo-v", children: issue.assignee ?? issue.owner }, "v"),
          ],
        }, "owner"),
      );
    }
    if (issue.prUrl) {
      detailRows.push(
        jsx("div", {
          className: "mo-kv",
          children: [
            jsx("span", { className: "mo-k", children: "PR:" }, "k"),
            jsx("span", {
              className: "mo-v",
              children: jsx("a", {
                href: issue.prUrl,
                target: "_blank",
                rel: "noopener noreferrer",
                children: issue.prUrl,
              }),
            }, "v"),
          ],
        }, "pr"),
      );
    }
    if (issue.lease?.t3ThreadLink) {
      detailRows.push(
        jsx("div", {
          className: "mo-kv",
          children: [
            jsx("span", { className: "mo-k", children: "Thread:" }, "k"),
            jsx("span", {
              className: "mo-v",
              children: jsx("a", {
                href: issue.lease.t3ThreadLink,
                target: "_blank",
                rel: "noopener noreferrer",
                children: issue.lease.t3ThreadLink,
              }),
            }, "v"),
          ],
        }, "thread"),
      );
    }
    if (staleLabel) {
      detailRows.push(
        jsx("div", {
          className: "mo-kv",
          children: [
            jsx("span", { className: "mo-k", children: "Status:" }, "k"),
            jsx("span", { className: "mo-v", children: staleLabel }, "v"),
          ],
        }, "stale"),
      );
    }
    if (issueUrl) {
      detailRows.push(
        jsx("div", {
          className: "mo-kv",
          children: [
            jsx("span", { className: "mo-k", children: "Issue:" }, "k"),
            jsx("span", {
              className: "mo-v",
              children: jsx("a", {
                href: issueUrl,
                target: "_blank",
                rel: "noopener noreferrer",
                children: issue.ref,
              }),
            }, "v"),
          ],
        }, "link"),
      );
    }

    return jsx("div", {
      className: "mo-task",
      "data-open": open || undefined,
      children: [
        jsx("div", {
          className: "mo-task-summary",
          role: "button",
          tabIndex: 0,
          "aria-expanded": open,
          onClick: () => setOpen((prev) => !prev),
          onKeyDown: (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              setOpen((prev) => !prev);
            }
          },
          children: [
            jsx("span", { className: "mo-chevron", "aria-hidden": "true" }, "chev"),
            issueUrl
              ? jsx("a", {
                  className: "mo-id",
                  href: issueUrl,
                  target: "_blank",
                  rel: "noopener noreferrer",
                  onClick: (event) => event.stopPropagation(),
                  children: issue.ref,
                }, "id")
              : jsx("span", { className: "mo-id", children: issue.ref }, "id"),
            jsx("span", {
              className: "mo-task-label",
              title: issue.title,
              children: issue.title,
            }, "title"),
            jsx("span", {
              className: "mo-meta",
              children: [
                relativeEta && jsx("span", {
                  className: "mo-eta",
                  "data-eta": issue.etaAt,
                  title: exactEta ?? undefined,
                  children: relativeEta,
                }, "eta"),
                jsx("span", {
                  className: `mo-chip ${statusClass}`,
                  children: [
                    jsx("span", { className: "mo-dot", "aria-hidden": "true" }, "dot"),
                    issue.status || "todo",
                  ],
                }, "status"),
              ],
            }, "meta"),
          ],
        }, "summary"),
        open && jsx("div", {
          className: "mo-detail",
          children: [
            ...detailRows,
            isBlockedOnOwner && activeStore?.mutate && jsx("form", {
              className: "mo-inline-form",
              onSubmit: handleAnswerSubmit,
              children: [
                jsx("input", {
                  type: "text",
                  className: "mo-input",
                  placeholder: "Reply with decision...",
                  "aria-label": `Answer for ${issue.ref}`,
                  value: answer,
                  onChange: (event) => setAnswer(event.target.value),
                }, "input"),
                jsx("button", {
                  type: "submit",
                  className: "mo-action-btn",
                  disabled: busy || !answer.trim(),
                  children: "Answer",
                }, "submit"),
              ],
            }, "answer-form"),
            canUnpark && activeStore?.mutate && jsx("div", {
              className: "mo-detail-actions",
              children: jsx("button", {
                type: "button",
                className: "mo-action-btn",
                disabled: busy,
                onClick: () =>
                  void activeStore.mutate("unpark", {
                    issueId: issue.issueId,
                    expectedRevision: issue.revision ?? undefined,
                  }),
                children: "Unpark",
              }, "unpark"),
            }, "actions"),
          ],
        }, "detail"),
      ],
    });
  }

  return function MomentoTaskFeedBar({ chatContext = null, chatKey = null } = {}) {
    const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
    const [nowMs, setNowMs] = useState(() => Date.now());

    // Acquire the shared Momento store stream (ref-counted across split panes).
    useEffect(() => {
      if (typeof store.acquireStream === "function") {
        return store.acquireStream();
      }
      store.start();
      return () => store.stop();
    }, []);

    // Resolve this chat's Momento project from its thread/project metadata.
    const isScopedChat = Boolean(chatContext && typeof chatContext === "object");
    const scopedProject = isScopedChat
      ? resolveChatMomentoProject(chatContext, store, state)
      : state.project ?? null;

    const [expanded, setExpanded] = useState(() => readPersistedExpanded(scopedProject));

    useEffect(() => {
      setExpanded(readPersistedExpanded(scopedProject));
    }, [scopedProject]);

    // Subscribe to this pane's project snapshot independently so split panes showing
    // different projects display their own live task feed without clobbering each other.
    useEffect(() => {
      if (!isScopedChat || !scopedProject || typeof store.acquireProject !== "function") {
        return undefined;
      }
      return store.acquireProject(scopedProject);
    }, [isScopedChat, scopedProject]);

    // Refresh relative ETAs every 30s using a chained setTimeout (no interval polling).
    useEffect(() => {
      if (!expanded || !scopedProject) return undefined;
      let timerId = null;
      let cancelled = false;
      const tick = () => {
        if (cancelled) return;
        setNowMs(Date.now());
        timerId = globalThis.setTimeout?.(tick, 30_000) ?? null;
      };
      timerId = globalThis.setTimeout?.(tick, 30_000) ?? null;
      return () => {
        cancelled = true;
        if (timerId !== null) globalThis.clearTimeout?.(timerId);
      };
    }, [expanded, scopedProject]);

    const subscribeScoped = isScopedChat && scopedProject && typeof store.subscribeProject === "function"
      ? (listener) => store.subscribeProject(scopedProject, listener)
      : noopSubscribe;
    const getScopedSnapshot = () => {
      if (!isScopedChat || !scopedProject || typeof store.getProjectSnapshot !== "function") {
        return null;
      }
      return store.getProjectSnapshot(scopedProject);
    };
    const projectSub = useSyncExternalStore(subscribeScoped, getScopedSnapshot, getScopedSnapshot);

    // Hide the bar completely when this chat has no Momento project or cannot connect.
    if (!scopedProject) return null;
    if (
      state.connectionState === "auth_error" ||
      state.connectionState === "unconfigured" ||
      state.connectionState === "disconnected"
    ) {
      return null;
    }

    const effectiveState = isScopedChat
      ? {
          ...state,
          project: scopedProject,
          detectedProject: scopedProject,
          snapshot: projectSub?.snapshot ?? normaliseSnapshot(null, scopedProject),
          lastError: projectSub?.lastError ?? state.lastError,
        }
      : state;

    const model = buildMomentoStripModel(effectiveState);
    const tasks = selectActiveTasks(effectiveState.snapshot);
    const busy = Boolean(effectiveState.pendingAction);
    const countLabel = model.activeTaskCount === 1
      ? "1 active"
      : `${model.activeTaskCount} active`;

    const handleToggle = () => {
      const next = !expanded;
      setExpanded(next);
      writePersistedExpanded(scopedProject, next);
    };

    return jsx("aside", {
      className: isScopedChat ? "t3-momento-bar t3-momento-bar--chat" : "t3-momento-bar",
      "aria-label": `${scopedProject} Momento tasks`,
      "data-momento-expanded": expanded || undefined,
      "data-momento-project": scopedProject,
      "data-momento-chat-key": chatKey ?? undefined,
      children: [
        jsx("div", {
          className: "mo-project-header",
          role: "button",
          tabIndex: 0,
          "aria-expanded": expanded,
          onClick: handleToggle,
          onKeyDown: (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              handleToggle();
            }
          },
          children: [
            jsx("span", {
              className: "mo-chevron",
              "data-open": expanded || undefined,
              "aria-hidden": "true",
            }, "chev"),
            jsx(ProjectIcon, {
              project: scopedProject,
              projectIcons: effectiveState.projectIcons,
            }, "icon"),
            jsx("span", {
              className: "mo-project-title",
              children: [
                jsx("span", {
                  className: "mo-project-name",
                  title: scopedProject,
                  children: scopedProject,
                }, "name"),
                model.boardUrl && jsx("a", {
                  className: "mo-board-link",
                  href: model.boardUrl,
                  target: "_blank",
                  rel: "noopener noreferrer",
                  onClick: (event) => event.stopPropagation(),
                  children: "Board",
                }, "board"),
              ],
            }, "title"),
            jsx("span", {
              className: "mo-count",
              children: countLabel,
            }, "count"),
          ],
        }, "header"),
        expanded && jsx("div", {
          className: "mo-tasks",
          role: "region",
          "aria-label": `${scopedProject} task feed`,
          children: tasks.length === 0
            ? jsx("div", {
                className: "mo-empty",
                children: "No tasks in this project.",
              }, "empty")
            : tasks.map((issue) =>
                jsx(
                  TaskRow,
                  {
                    issue,
                    project: scopedProject,
                    baseUrl: effectiveState.baseUrl,
                    nowMs,
                    busy,
                    store,
                  },
                  issue.issueId || issue.ref,
                )),
        }, "tasks"),
      ],
    });
  };
}
