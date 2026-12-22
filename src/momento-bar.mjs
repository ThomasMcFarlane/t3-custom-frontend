import {
  DEFAULT_MOMENTO_BASE_URL,
  getMomentoStore,
  normaliseSnapshot,
  resolveActiveMomentoProject,
} from "./momento-live.mjs";

export const STICKY_WIDGET_REGISTER_EVENT = "t3-sticky-widget-register";
export const STICKY_WIDGET_UNREGISTER_EVENT = "t3-sticky-widget-unregister";
export const RESERVED_STICKY_WIDGET_IDS = Object.freeze(["momento"]);

/**
 * Create a reactive registry for sticky bottom OpenUI widgets.
 * Supports built-in widgets (Momento) and future OpenUI widgets (such as gh-watcher PR status).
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

export function buildMomentoStripModel(state) {
  const summary = state?.snapshot?.summary ?? {};
  const scopeLabel = state?.project ? state.project : "Inbox";
  const badges = [
    {
      id: "workers",
      label: "Workers",
      count: Number(summary.activeWorkers ?? 0),
      tone: Number(summary.activeWorkers ?? 0) > 0 ? "active" : "neutral",
    },
    {
      id: "stale",
      label: "Stale",
      count: Number(summary.stale ?? 0),
      tone: Number(summary.stale ?? 0) > 0 ? "warn" : "neutral",
    },
    {
      id: "blocked",
      label: "Blocked",
      count: Number(summary.blockedOnOwner ?? 0),
      tone: Number(summary.blockedOnOwner ?? 0) > 0 ? "alert" : "neutral",
    },
    {
      id: "ready",
      label: "Ready",
      count: Number(summary.readyTodo ?? 0),
      tone: "neutral",
    },
  ];
  return {
    status: state?.connectionState ?? "connecting",
    project: state?.project ?? null,
    projectMode: state?.projectMode ?? "auto",
    authMode: state?.authMode ?? "auto",
    projectIconSrc: resolveProjectIconSrc(state?.project, state?.projectIcons),
    scopeLabel,
    badges,
  };
}

/**
 * Render declarative OpenUI badges for the collapsed sticky strip.
 */
function renderOpenUiBadges(jsx, badges) {
  if (!Array.isArray(badges) || badges.length === 0) return null;
  return jsx("div", {
    className: "t3-sticky-badges",
    children: badges.map((badge) =>
      jsx("span", {
        className: "t3-sticky-badge",
        "data-tone": badge.tone ?? "neutral",
        title: `${badge.label}: ${badge.count}`,
        children: [
          jsx("span", { className: "t3-sticky-badge-label", children: badge.label }, "l"),
          jsx("span", { className: "t3-sticky-badge-count", children: String(badge.count ?? 0) }, "c"),
        ],
      }, badge.id ?? badge.label)),
  }, "badges");
}

/**
 * Render a declarative OpenUI widget drawer (used by generic OpenUI widgets such as gh-watcher).
 */
function renderDeclarativeOpenUiDrawer({ jsx, widget }) {
  const spec = typeof widget.openUi === "function" ? widget.openUi() : widget.openUi;
  if (!spec || typeof spec !== "object") {
    return jsx("div", { className: "t3-sticky-empty", children: "No widget data available." });
  }
  const sections = Array.isArray(spec.sections) ? spec.sections : [];
  if (sections.length === 0) {
    return jsx("div", {
      className: "t3-sticky-empty",
      children: spec.emptyText ?? "No active items.",
    });
  }
  return jsx("div", {
    className: "t3-sticky-sections",
    children: sections.map((section, sectionIndex) =>
      jsx("section", {
        className: "t3-sticky-section",
        children: [
          section.title && jsx("h3", { className: "t3-sticky-section-title", children: section.title }, "h"),
          jsx("div", {
            className: "t3-sticky-list",
            children: (Array.isArray(section.items) ? section.items : []).map((item, itemIndex) =>
              jsx("div", {
                className: "t3-sticky-row",
                children: [
                  jsx("div", {
                    className: "t3-sticky-row-main",
                    children: [
                      item.ref && jsx("span", { className: "t3-sticky-ref", children: item.ref }, "ref"),
                      jsx("span", { className: "t3-sticky-row-title", children: item.title ?? "" }, "title"),
                      item.badge && jsx("span", {
                        className: "t3-sticky-pill",
                        "data-tone": item.badgeTone ?? "neutral",
                        children: item.badge,
                      }, "badge"),
                    ],
                  }, "main"),
                  Array.isArray(item.actions) && item.actions.length > 0 && jsx("div", {
                    className: "t3-sticky-row-actions",
                    children: item.actions.map((act) =>
                      jsx("button", {
                        type: "button",
                        className: "t3-sticky-btn",
                        "data-variant": act.variant ?? "secondary",
                        onClick: () => widget.onAction?.(act.action, act.payload ?? {}),
                        children: act.label,
                      }, act.id ?? act.label)),
                  }, "actions"),
                ],
              }, item.id ?? `${sectionIndex}-${itemIndex}`)),
          }, "list"),
        ],
      }, section.id ?? String(sectionIndex))),
  });
}

function createMomentoWidget({ React, jsx, store }) {
  const { useState } = React;

  function ProjectIcon({ project, projectIcons, size = 18 }) {
    const [failedSrc, setFailedSrc] = useState(null);
    const src = resolveProjectIconSrc(project, projectIcons);
    const showImg = Boolean(src) && failedSrc !== src;
    const sizeToken = size <= 16 ? "sm" : "md";

    return jsx("span", {
      className: "t3-project-icon",
      "data-size": sizeToken,
      "data-tone": showImg ? undefined : projectMonogramTone(project),
      "data-has-image": showImg || undefined,
      title: project || undefined,
      "aria-hidden": "true",
      children: showImg
        ? jsx("img", {
            className: "t3-project-icon-img",
            src,
            alt: "",
            width: size,
            height: size,
            decoding: "async",
            onError: () => setFailedSrc(src),
          })
        : jsx("span", {
            className: "t3-project-icon-monogram",
            children: projectMonogram(project),
          }),
    });
  }

  function MomentoStrip({ state }) {
    const model = buildMomentoStripModel(state);
    const hasAuthFailure = model.status === "auth_error";
    return jsx("div", {
      className: "t3-sticky-strip-content",
      children: [
        jsx("span", {
          className: "t3-sticky-dot",
          "data-state": model.status,
          title: `Momento stream: ${model.status}`,
          "aria-label": `Momento connection ${model.status}`,
        }, "dot"),
        model.project && jsx(ProjectIcon, {
          project: model.project,
          projectIcons: state?.projectIcons,
          size: 16,
        }, "project-icon"),
        jsx("span", {
          className: "t3-sticky-scope",
          title: model.scopeLabel,
          children: model.scopeLabel,
        }, "scope"),
        hasAuthFailure
          ? jsx("div", {
              className: "t3-sticky-strip-alert",
              children: [
                jsx("span", {
                  className: "t3-sticky-strip-error",
                  title: state?.lastError ?? "Auto-connect failed",
                  children: "Connection failed",
                }, "msg"),
                jsx("button", {
                  type: "button",
                  className: "t3-sticky-btn",
                  "data-variant": "primary",
                  onClick: (event) => {
                    event.stopPropagation();
                    store.retry?.();
                  },
                  children: "Retry",
                }, "retry"),
              ],
            }, "alert")
          : renderOpenUiBadges(jsx, model.badges),
      ],
    });
  }

  function MomentoDrawer({ state }) {
    const [showSettings, setShowSettings] = useState(false);
    const [baseUrlInput, setBaseUrlInput] = useState(state.baseUrl ?? DEFAULT_MOMENTO_BASE_URL);
    const [projectInput, setProjectInput] = useState(state.projectMode === "manual" ? (state.project ?? "") : "");
    const [tokenInput, setTokenInput] = useState("");
    const [answers, setAnswers] = useState({});
    const [activeTab, setActiveTab] = useState("workers");

    const busy = Boolean(state.pendingAction);
    const isManualProject = state.projectMode === "manual";
    const snapshot = state.snapshot;
    const workers = snapshot?.workers ?? [];
    const blockedIssues = snapshot?.blockedIssues ?? [];
    const issues = snapshot?.issues ?? [];
    const projects = snapshot?.projects ?? [];
    const projectIcons = state.projectIcons ?? {};

    function handleToggleSettings() {
      const nextOpen = !showSettings;
      if (nextOpen) {
        setBaseUrlInput(state.baseUrl ?? DEFAULT_MOMENTO_BASE_URL);
        setProjectInput(state.projectMode === "manual" ? (state.project ?? "") : "");
      }
      setShowSettings(nextOpen);
    }

    function handleSaveConfig(event) {
      event.preventDefault();
      const trimmedProject = projectInput.trim();
      const trimmedToken = tokenInput.trim();
      store.configure({
        baseUrl: baseUrlInput.trim() || DEFAULT_MOMENTO_BASE_URL,
        project: trimmedProject || null,
        projectMode: trimmedProject ? "manual" : "auto",
        token: trimmedToken ? trimmedToken : undefined,
      });
      setTokenInput("");
      setShowSettings(false);
    }

    function handleResetToAuto() {
      store.resetToAuto?.();
      setBaseUrlInput(DEFAULT_MOMENTO_BASE_URL);
      setProjectInput("");
      setTokenInput("");
      setShowSettings(false);
    }

    function handleAnswerSubmit(event, issue) {
      event.preventDefault();
      const decision = (answers[issue.issueId] ?? "").trim();
      if (!decision) return;
      void store.mutate("answer", {
        issueId: issue.issueId,
        expectedRevision: issue.revision ?? undefined,
        decision,
      }).then((res) => {
        if (res?.ok) {
          setAnswers((prev) => ({ ...prev, [issue.issueId]: "" }));
        }
      });
    }

    const tabs = [
      { id: "workers", label: `Workers (${workers.length})` },
      { id: "blocked", label: `Blocked (${blockedIssues.length})` },
      { id: "issues", label: `Issues (${issues.length})` },
      ...(projects.length > 0 ? [{ id: "projects", label: `Projects (${projects.length})` }] : []),
    ];
    const effectiveTab = activeTab === "projects" && projects.length === 0 ? "workers" : activeTab;

    return jsx("div", {
      className: "t3-momento-drawer-body",
      children: [
        jsx("div", {
          className: "t3-sticky-toolbar",
          children: [
            jsx("div", {
              className: "t3-sticky-tabs",
              role: "tablist",
              "aria-label": "Momento views",
              children: tabs.map((tab) =>
                jsx("button", {
                  type: "button",
                  role: "tab",
                  "aria-selected": !showSettings && effectiveTab === tab.id,
                  className: "t3-sticky-tab",
                  "data-active": (!showSettings && effectiveTab === tab.id) || undefined,
                  onClick: () => {
                    setShowSettings(false);
                    setActiveTab(tab.id);
                  },
                  children: tab.label,
                }, tab.id)),
            }, "tabs"),
            jsx("div", {
              className: "t3-sticky-toolbar-actions",
              children: [
                isManualProject && jsx("button", {
                  type: "button",
                  className: "t3-sticky-btn",
                  "data-variant": "primary",
                  onClick: () => store.setProjectAuto?.(),
                  title: "Return to automatic active project detection",
                  children: "Auto",
                }, "auto"),
                state.project && jsx("button", {
                  type: "button",
                  className: "t3-sticky-btn",
                  onClick: () => store.setProject(null),
                  children: "Inbox",
                }, "inbox"),
                jsx("button", {
                  type: "button",
                  className: "t3-sticky-btn",
                  "data-active": showSettings || undefined,
                  onClick: handleToggleSettings,
                  children: showSettings ? "Close" : "Advanced",
                }, "config"),
              ],
            }, "toolbar-actions"),
          ],
        }, "toolbar"),

        state.lastError && jsx("div", {
          className: "t3-sticky-banner t3-sticky-banner-row",
          "data-tone": "error",
          role: "alert",
          children: [
            jsx("span", { className: "t3-sticky-banner-text", children: state.lastError }, "text"),
            jsx("div", {
              className: "t3-sticky-banner-actions",
              children: [
                jsx("button", {
                  type: "button",
                  className: "t3-sticky-btn",
                  "data-variant": "primary",
                  onClick: () => store.retry?.(),
                  children: "Retry",
                }, "retry"),
                !showSettings && jsx("button", {
                  type: "button",
                  className: "t3-sticky-btn",
                  onClick: handleToggleSettings,
                  children: "Advanced",
                }, "advanced"),
              ],
            }, "actions"),
          ],
        }, "error"),

        !state.lastError && state.lastActionMessage && jsx("div", {
          className: "t3-sticky-banner",
          "data-tone": "ok",
          role: "status",
          children: state.lastActionMessage,
        }, "status"),

        showSettings && jsx("form", {
          className: "t3-sticky-settings",
          onSubmit: handleSaveConfig,
          children: [
            jsx("div", {
              className: "t3-sticky-settings-note",
              children: state.authMode === "auto"
                ? "Auto-connect is active via Tailscale. Use the fields below only for manual overrides."
                : "Manual override is active. Reset to Auto to resume zero-touch Tailscale auth.",
            }, "note"),
            jsx("label", {
              className: "t3-sticky-field",
              children: [
                jsx("span", { className: "t3-sticky-field-label", children: "Momento URL (optional override)" }, "l"),
                jsx("input", {
                  type: "url",
                  className: "t3-sticky-input",
                  placeholder: DEFAULT_MOMENTO_BASE_URL,
                  value: baseUrlInput,
                  onChange: (event) => setBaseUrlInput(event.target.value),
                }, "i"),
              ],
            }, "url"),
            jsx("label", {
              className: "t3-sticky-field",
              children: [
                jsx("span", { className: "t3-sticky-field-label", children: "Project override (leave blank for Auto)" }, "l"),
                jsx("input", {
                  type: "text",
                  className: "t3-sticky-input",
                  placeholder: state.detectedProject ? `Auto (${state.detectedProject})` : "Auto (active thread or Inbox)",
                  value: projectInput,
                  onChange: (event) => setProjectInput(event.target.value),
                }, "i"),
              ],
            }, "project"),
            jsx("label", {
              className: "t3-sticky-field",
              children: [
                jsx("span", { className: "t3-sticky-field-label", children: "Manual widget token (optional, session only)" }, "l"),
                jsx("input", {
                  type: "password",
                  className: "t3-sticky-input",
                  autoComplete: "off",
                  placeholder: state.authMode === "manual"
                    ? "Leave blank to keep manual token"
                    : "Leave blank for automatic Tailscale auth",
                  value: tokenInput,
                  onChange: (event) => setTokenInput(event.target.value),
                }, "i"),
              ],
            }, "token"),
            jsx("div", {
              className: "t3-sticky-settings-actions",
              children: [
                jsx("button", {
                  type: "submit",
                  className: "t3-sticky-btn",
                  "data-variant": "primary",
                  children: "Save override",
                }, "save"),
                jsx("button", {
                  type: "button",
                  className: "t3-sticky-btn",
                  onClick: handleResetToAuto,
                  children: "Reset to Auto",
                }, "reset"),
                state.configured && jsx("button", {
                  type: "button",
                  className: "t3-sticky-btn",
                  "data-variant": "danger",
                  onClick: () => {
                    store.disconnect();
                    setTokenInput("");
                  },
                  children: "Disconnect",
                }, "disconnect"),
              ],
            }, "actions"),
          ],
        }, "settings"),

        !showSettings && effectiveTab === "workers" && jsx("div", {
          className: "t3-sticky-list",
          children: workers.length === 0
            ? jsx("div", { className: "t3-sticky-empty", children: "No active workers." })
            : workers.map((worker, index) => {
                const staleLabel = formatStaleLabel(worker.staleness);
                const workerName = worker.runtimeLabel || worker.model || worker.principal || "worker";
                return jsx("div", {
                  className: "t3-sticky-row",
                  children: [
                    jsx("div", {
                      className: "t3-sticky-row-main",
                      children: [
                        jsx("span", { className: "t3-sticky-ref", children: workerName }, "name"),
                        worker.issueRef && jsx("span", { className: "t3-sticky-pill", children: worker.issueRef }, "ref"),
                        worker.issueTitle && jsx("span", {
                          className: "t3-sticky-row-title",
                          title: worker.issueTitle,
                          children: worker.issueTitle,
                        }, "title"),
                        staleLabel && jsx("span", {
                          className: "t3-sticky-pill",
                          "data-tone": "warn",
                          children: staleLabel,
                        }, "stale"),
                      ],
                    }, "main"),
                    jsx("div", {
                      className: "t3-sticky-row-actions",
                      children: [
                        worker.issueId && jsx("button", {
                          type: "button",
                          className: "t3-sticky-btn",
                          disabled: busy,
                          onClick: () => void store.mutate("nudge", { issueId: worker.issueId }),
                          children: "Nudge",
                        }, "nudge"),
                        worker.leaseId && jsx("button", {
                          type: "button",
                          className: "t3-sticky-btn",
                          "data-variant": "danger",
                          disabled: busy,
                          onClick: () => void store.mutate("release", {
                            leaseId: worker.leaseId,
                            fence: worker.leaseFence ?? undefined,
                            issueId: worker.issueId ?? undefined,
                          }),
                          children: "Release",
                        }, "release"),
                      ],
                    }, "actions"),
                  ],
                }, worker.agentSessionId ?? `${worker.principal}-${index}`);
              }),
        }, "workers-list"),

        !showSettings && effectiveTab === "blocked" && jsx("div", {
          className: "t3-sticky-list",
          children: blockedIssues.length === 0
            ? jsx("div", { className: "t3-sticky-empty", children: "No items blocked on owner." })
            : blockedIssues.map((issue) =>
                jsx("form", {
                  className: "t3-sticky-row t3-sticky-row-stack",
                  onSubmit: (event) => handleAnswerSubmit(event, issue),
                  children: [
                    jsx("div", {
                      className: "t3-sticky-row-main",
                      children: [
                        issue.project && jsx(ProjectIcon, {
                          project: issue.project,
                          projectIcons,
                          size: 16,
                        }, "project-icon"),
                        jsx("span", { className: "t3-sticky-ref", children: issue.ref }, "ref"),
                        jsx("span", {
                          className: "t3-sticky-row-title",
                          title: issue.title,
                          children: issue.title,
                        }, "title"),
                      ],
                    }, "main"),
                    jsx("div", {
                      className: "t3-sticky-inline-form",
                      children: [
                        jsx("input", {
                          type: "text",
                          className: "t3-sticky-input",
                          placeholder: "Type decision or answer...",
                          "aria-label": `Answer for ${issue.ref}`,
                          value: answers[issue.issueId] ?? "",
                          onChange: (event) =>
                            setAnswers((prev) => ({ ...prev, [issue.issueId]: event.target.value })),
                        }, "input"),
                        jsx("button", {
                          type: "submit",
                          className: "t3-sticky-btn",
                          "data-variant": "primary",
                          disabled: busy || !(answers[issue.issueId] ?? "").trim(),
                          children: "Answer",
                        }, "submit"),
                      ],
                    }, "form"),
                  ],
                }, issue.issueId)),
        }, "blocked-list"),

        !showSettings && effectiveTab === "issues" && jsx("div", {
          className: "t3-sticky-list",
          children: issues.length === 0
            ? jsx("div", { className: "t3-sticky-empty", children: "No active issues in current scope." })
            : issues.map((issue) => {
                const staleLabel = formatStaleLabel(issue.staleness);
                const canUnpark = issue.status === "parked" || issue.status === "deferred" || issue.status === "blocked";
                return jsx("div", {
                  className: "t3-sticky-row",
                  children: [
                    jsx("div", {
                      className: "t3-sticky-row-main",
                      children: [
                        issue.project && jsx(ProjectIcon, {
                          project: issue.project,
                          projectIcons,
                          size: 16,
                        }, "project-icon"),
                        jsx("span", { className: "t3-sticky-ref", children: issue.ref }, "ref"),
                        jsx("span", {
                          className: "t3-sticky-row-title",
                          title: issue.title,
                          children: issue.title,
                        }, "title"),
                        jsx("span", {
                          className: "t3-sticky-pill",
                          children: issue.status.replaceAll("_", " "),
                        }, "status"),
                        staleLabel && jsx("span", {
                          className: "t3-sticky-pill",
                          "data-tone": "warn",
                          children: staleLabel,
                        }, "stale"),
                      ],
                    }, "main"),
                    jsx("div", {
                      className: "t3-sticky-row-actions",
                      children: [
                        canUnpark && jsx("button", {
                          type: "button",
                          className: "t3-sticky-btn",
                          disabled: busy,
                          onClick: () => void store.mutate("unpark", {
                            issueId: issue.issueId,
                            expectedRevision: issue.revision ?? undefined,
                          }),
                          children: "Unpark",
                        }, "unpark"),
                        !issue.lease && jsx("button", {
                          type: "button",
                          className: "t3-sticky-btn",
                          disabled: busy,
                          onClick: () => void store.mutate("claim", {
                            issueId: issue.issueId,
                            expectedRevision: issue.revision ?? undefined,
                          }),
                          children: "Claim",
                        }, "claim"),
                        issue.status !== "todo" && jsx("button", {
                          type: "button",
                          className: "t3-sticky-btn",
                          disabled: busy,
                          onClick: () => void store.mutate("transition", {
                            issueId: issue.issueId,
                            expectedRevision: issue.revision ?? undefined,
                            to: "todo",
                          }),
                          children: "To Do",
                        }, "todo"),
                      ],
                    }, "actions"),
                  ],
                }, issue.issueId);
              }),
        }, "issues-list"),

        !showSettings && effectiveTab === "projects" && jsx("div", {
          className: "t3-sticky-list",
          children: projects.length === 0
            ? jsx("div", { className: "t3-sticky-empty", children: "No projects available." })
            : projects.map((entry) =>
                jsx("div", {
                  className: "t3-sticky-row",
                  children: [
                    jsx("div", {
                      className: "t3-sticky-row-main",
                      children: [
                        jsx(ProjectIcon, {
                          project: entry.key,
                          projectIcons,
                          size: 18,
                        }, "project-icon"),
                        jsx("span", {
                          className: "t3-sticky-row-title",
                          title: entry.key,
                          children: entry.key,
                        }, "title"),
                        typeof entry.percent === "number" && jsx("span", {
                          className: "t3-sticky-pill",
                          children: `${Math.round(entry.percent)}%`,
                        }, "percent"),
                      ],
                    }, "main"),
                    jsx("div", {
                      className: "t3-sticky-row-actions",
                      children: [
                        jsx("button", {
                          type: "button",
                          className: "t3-sticky-btn",
                          onClick: () => {
                            setActiveTab("workers");
                            store.setProject(entry.key);
                          },
                          children: "Focus",
                        }, "focus"),
                      ],
                    }, "actions"),
                  ],
                }, entry.key)),
        }, "projects-list"),
      ],
    });
  }

  return {
    id: "momento",
    title: "Momento",
    order: 10,
    kind: "custom",
    renderStrip: ({ state }) => jsx(MomentoStrip, { state }),
    renderDrawer: ({ state }) => jsx(MomentoDrawer, { state }),
  };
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
 * Create the per-chat OpenUI-driven sticky dock mounted right above each chat's composer.
 * Hosts Momento Live contextually for the chat's resolved project, and renders nothing (`null`)
 * for chats without a Momento project (e.g. projectless / Inbox / untracked repos).
 */
export function createMomentoBar({
  React,
  jsx,
  store = getMomentoStore(),
  registry = defaultStickyWidgetRegistry,
}) {
  const { useEffect, useState, useSyncExternalStore } = React;
  const momentoWidget = createMomentoWidget({ React, jsx, store });
  if (!registry.get("momento")) {
    registry.register(momentoWidget, { allowReserved: true });
  }

  const noopSubscribe = () => () => {};

  return function StickyOpenUiDock({ chatContext = null, chatKey = null } = {}) {
    const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
    const widgets = useSyncExternalStore(registry.subscribe, registry.list, registry.list);
    const [activeWidgetId, setActiveWidgetId] = useState("momento");
    const [localExpanded, setLocalExpanded] = useState(false);

    // Acquire the shared Momento store stream (ref-counted across split panes).
    useEffect(() => {
      if (typeof store.acquireStream === "function") {
        return store.acquireStream();
      }
      store.start();
      return () => store.stop();
    }, []);

    // Resolve this specific chat's Momento project from its thread/project metadata.
    // In per-chat mode (`chatContext` provided), chats with no matching Momento project
    // render nothing (`null`) so non-Momento / Inbox chats remain uncluttered.
    const isScopedChat = Boolean(chatContext && typeof chatContext === "object");
    const scopedProject = isScopedChat
      ? resolveChatMomentoProject(chatContext, store, state)
      : state.project ?? null;

    // Subscribe to this pane's project snapshot independently so split panes showing
    // different projects display their own live status without clobbering each other.
    useEffect(() => {
      if (!isScopedChat || !scopedProject || typeof store.acquireProject !== "function") {
        return undefined;
      }
      return store.acquireProject(scopedProject);
    }, [isScopedChat, scopedProject]);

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

    // Expose runtime registration hook for future OpenUI widgets (such as gh-watcher).
    useEffect(() => {
      globalThis.__t3StickyWidgets = registry;
      const onRegister = (event) => {
        if (event?.detail && typeof event.detail === "object") {
          const id = typeof event.detail.id === "string" ? event.detail.id.trim() : "";
          if (RESERVED_STICKY_WIDGET_IDS.includes(id)) return;
          try {
            registry.register(event.detail);
          } catch {
            // Ignore malformed external widget descriptors.
          }
        }
      };
      const onUnregister = (event) => {
        const id = typeof event?.detail === "string" ? event.detail : event?.detail?.id;
        if (id && !RESERVED_STICKY_WIDGET_IDS.includes(String(id).trim())) {
          registry.unregister(id);
        }
      };
      globalThis.window?.addEventListener?.(STICKY_WIDGET_REGISTER_EVENT, onRegister);
      globalThis.window?.addEventListener?.(STICKY_WIDGET_UNREGISTER_EVENT, onUnregister);
      return () => {
        globalThis.window?.removeEventListener?.(STICKY_WIDGET_REGISTER_EVENT, onRegister);
        globalThis.window?.removeEventListener?.(STICKY_WIDGET_UNREGISTER_EVENT, onUnregister);
      };
    }, []);

    // Per-chat contextual visibility: hide the Momento bar completely when this chat
    // has no resolved Momento project (and no external non-Momento widget is registered).
    const externalWidgets = widgets.filter((w) => w.id !== "momento");
    if (isScopedChat && !scopedProject && externalWidgets.length === 0) {
      return null;
    }

    const availableWidgets = isScopedChat && !scopedProject ? externalWidgets : widgets;
    const activeWidget = availableWidgets.find((w) => w.id === activeWidgetId) ?? availableWidgets[0] ?? null;
    if (!activeWidget) return null;

    const effectiveState = isScopedChat && scopedProject
      ? {
          ...state,
          project: scopedProject,
          detectedProject: scopedProject,
          snapshot: projectSub?.snapshot ?? normaliseSnapshot(null, scopedProject),
          lastError: projectSub?.lastError ?? state.lastError,
        }
      : state;

    const expanded = isScopedChat ? localExpanded : Boolean(state.expanded);
    const toggleExpanded = isScopedChat
      ? () => setLocalExpanded((prev) => !prev)
      : () => store.setExpanded(!expanded);

    function renderStripContent(widget) {
      if (widget.renderStrip) return widget.renderStrip({ state: effectiveState, expanded, onToggle: toggleExpanded });
      const spec = typeof widget.openUi === "function" ? widget.openUi() : widget.openUi;
      return jsx("div", {
        className: "t3-sticky-strip-content",
        children: [
          spec?.status && jsx("span", {
            className: "t3-sticky-dot",
            "data-state": spec.status,
          }, "dot"),
          jsx("span", { className: "t3-sticky-scope", children: spec?.label ?? widget.title }, "scope"),
          renderOpenUiBadges(jsx, spec?.badges),
        ],
      });
    }

    function renderDrawerContent(widget) {
      if (widget.renderDrawer) return widget.renderDrawer({ state: effectiveState });
      if (widget.kind === "openui-frame" && widget.html) {
        return jsx("iframe", {
          className: "t3-sticky-openui-frame",
          title: widget.title,
          sandbox: "allow-scripts",
          referrerPolicy: "no-referrer",
          "data-t3-openui-frame": "true",
          srcDoc: widget.html,
        });
      }
      return renderDeclarativeOpenUiDrawer({ jsx, widget });
    }

    return jsx("aside", {
      className: isScopedChat ? "t3-momento-bar t3-momento-bar--chat" : "t3-momento-bar",
      "aria-label": "Live status dock",
      "data-momento-expanded": expanded || undefined,
      "data-momento-project": scopedProject ?? undefined,
      "data-momento-chat-key": chatKey ?? undefined,
      "data-active-widget": activeWidget.id,
      children: [
        expanded && jsx("div", {
          className: "t3-sticky-drawer",
          role: "region",
          "aria-label": `${activeWidget.title} live drawer`,
          children: renderDrawerContent(activeWidget),
        }, "drawer"),
        jsx("div", {
          className: "t3-sticky-strip",
          children: [
            availableWidgets.length > 1 && jsx("div", {
              className: "t3-sticky-widget-switcher",
              role: "tablist",
              "aria-label": "Sticky widgets",
              children: availableWidgets.map((widget) =>
                jsx("button", {
                  type: "button",
                  role: "tab",
                  "aria-selected": widget.id === activeWidget.id,
                  className: "t3-sticky-widget-pill",
                  "data-active": widget.id === activeWidget.id || undefined,
                  onClick: () => setActiveWidgetId(widget.id),
                  children: widget.title,
                }, widget.id)),
            }, "switcher"),
            jsx("div", {
              className: "t3-sticky-strip-main",
              children: renderStripContent(activeWidget),
            }, "strip-main"),
            jsx("button", {
              type: "button",
              className: "t3-sticky-toggle",
              "aria-expanded": expanded,
              "aria-label": expanded ? `Collapse ${activeWidget.title} drawer` : `Expand ${activeWidget.title} drawer`,
              onClick: toggleExpanded,
              children: expanded ? "Hide" : "Live",
            }, "toggle"),
          ],
        }, "strip"),
      ],
    });
  };
}
