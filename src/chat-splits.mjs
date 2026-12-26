import { installMomentoBridge } from "./momento-bridge.mjs";
import { getSharedComposerBridge, installComposerBridge, setHostOpenThreadHandler } from "./t3-composer-bridge.mjs";
import {
  AttentionFeedHost,
  getAttentionFeedRegistry,
  getHostThreadIdResolver,
} from "./widget-attention.mjs";
import {
  WarmComposerEmbedLayer,
  getEmbedWidgetStateCache,
  getRuntimeConfigStore,
  getThemeStore,
  getWarmEmbedHostRegistry,
} from "./composer-widget-slot.mjs";

const storageKey = "t3code:hosted-chat-splits:v1";
const maxSavedTreeDepth = 256;
const maxPaneKeyLength = 1024;
const edges = ["left", "right", "top", "bottom"];
const full = { x: 0, y: 0, width: 100, height: 100 };

const threadKey = ({ environmentId, threadId }) => environmentId + ":" + threadId;
const draftKeyPrefix = "draft:";
const draftKey = (draftId) => draftKeyPrefix + draftId;

export function isDraftKey(key) {
  return typeof key === "string"
    && key.startsWith(draftKeyPrefix)
    && key.length > draftKeyPrefix.length
    && key.length <= maxPaneKeyLength;
}

export function parseDraftKey(key) {
  if (!isDraftKey(key)) return null;
  return { draftId: key.slice(draftKeyPrefix.length) };
}

export function parseThreadKey(key) {
  if (typeof key !== "string" || key.length > maxPaneKeyLength || isDraftKey(key)) return null;
  const separator = key.indexOf(":");
  if (separator <= 0 || separator === key.length - 1) return null;
  return { environmentId: key.slice(0, separator), threadId: key.slice(separator + 1) };
}

export function parsePaneKey(key) {
  const draft = parseDraftKey(key);
  if (draft) return { kind: "draft", draftId: draft.draftId };
  const threadRef = parseThreadKey(key);
  if (threadRef) return { kind: "server", threadRef };
  return null;
}

export function routeKeyForTarget(target) {
  if (target?.kind === "server" && target.threadRef?.environmentId && target.threadRef?.threadId) {
    const key = threadKey(target.threadRef);
    return parseThreadKey(key) ? key : null;
  }
  if (target?.kind === "draft" && typeof target.draftId === "string" && target.draftId) {
    const key = draftKey(target.draftId);
    return parseDraftKey(key) ? key : null;
  }
  return null;
}

const leaf = (key) => ({ tabs: [key], selected: key });
const isLeaf = (node) => "tabs" in node;
const clampRatio = (ratio) => Math.min(0.85, Math.max(0.15, ratio));

function findLeaf(node, key) {
  if (!node) return null;
  if (isLeaf(node)) return node.tabs.includes(key) ? node : null;
  return findLeaf(node.first, key) ?? findLeaf(node.second, key);
}

function firstLeaf(node) {
  return isLeaf(node) ? node : firstLeaf(node.first);
}

function chatKeys(node) {
  return isLeaf(node) ? [node.selected] : [...chatKeys(node.first), ...chatKeys(node.second)];
}

function chatCount(node) {
  return isLeaf(node) ? node.tabs.length : chatCount(node.first) + chatCount(node.second);
}

function updateLeaf(node, key, update) {
  if (!node) return null;
  if (isLeaf(node)) return node.tabs.includes(key) ? update(node) : node;
  const first = updateLeaf(node.first, key, update);
  const second = updateLeaf(node.second, key, update);
  if (!first || !second) return first ?? second;
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

export function removeChat(tree, key) {
  return updateLeaf(tree, key, (node) => {
    const index = node.tabs.indexOf(key);
    const tabs = node.tabs.filter((item) => item !== key);
    if (!tabs.length) return null;
    return {
      tabs,
      selected: node.selected === key ? tabs[Math.min(index, tabs.length - 1)] : node.selected,
    };
  });
}

export function selectChat(tree, key) {
  return updateLeaf(tree, key, (node) =>
    node.selected === key ? node : { ...node, selected: key },
  );
}

// Each pane shows one chat. A centre drop replaces the chat of the target pane.
export function placeChat(tree, source, target, zone) {
  const destination = findLeaf(tree, target);
  if (!destination || !parsePaneKey(source) || source === target) return tree;
  return updateLeaf(removeChat(tree, source), target, (node) => {
    if (!edges.includes(zone)) return leaf(source);
    const before = zone === "left" || zone === "top";
    return {
      axis: zone === "left" || zone === "right" ? "x" : "y",
      ratio: 0.5,
      first: before ? leaf(source) : node,
      second: before ? node : leaf(source),
    };
  });
}

function resizeSplit(tree, path, ratio) {
  if (isLeaf(tree)) return tree;
  if (!path.length) return { ...tree, ratio: clampRatio(ratio) };
  const [branch, ...rest] = path;
  return { ...tree, [branch]: resizeSplit(tree[branch], rest, ratio) };
}

function readLayout() {
  const keys = new Set();
  function sanitise(node, depth) {
    if (!node || depth >= maxSavedTreeDepth) throw new Error("Invalid split tree");
    if (Array.isArray(node.tabs)) {
      // Older layouts kept tabs. Keep only the chat that each pane showed.
      const key = node.selected;
      if (!node.tabs.includes(key)) throw new Error("Invalid tabs");
      if (!parseThreadKey(key) || keys.has(key)) {
        throw new Error("Invalid chat identity");
      }
      keys.add(key);
      return leaf(key);
    }
    if (!["x", "y"].includes(node.axis) || !Number.isFinite(node.ratio)) {
      throw new Error("Invalid divider");
    }
    return {
      axis: node.axis,
      ratio: clampRatio(node.ratio),
      first: sanitise(node.first, depth + 1),
      second: sanitise(node.second, depth + 1),
    };
  }
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved?.tree) {
      const tree = sanitise(saved.tree, 0);
      if (keys.has(saved.active)) {
        return {
          tree: selectChat(tree, saved.active),
          active: saved.active,
          maximised: saved.maximised === true,
        };
      }
    }
  } catch {
    // Invalid saved state and unavailable storage both start a fresh workspace.
  }
  return { tree: null, active: null, maximised: false };
}

function containsDraft(node) {
  if (!node) return false;
  if (isLeaf(node)) return isDraftKey(node.selected);
  return containsDraft(node.first) || containsDraft(node.second);
}

function stripDrafts(node) {
  if (!node) return null;
  if (isLeaf(node)) {
    return isDraftKey(node.selected) ? null : node;
  }
  const first = stripDrafts(node.first);
  const second = stripDrafts(node.second);
  if (!first || !second) return first ?? second;
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

export function sanitizeLayoutForStorage(layout) {
  const tree = stripDrafts(layout?.tree);
  if (!tree) return { tree: null, active: null, maximised: false };
  const active = findLeaf(tree, layout.active) ? layout.active : firstLeaf(tree).selected;
  return {
    tree: selectChat(tree, active),
    active,
    maximised: layout.maximised === true && chatCount(tree) > 1,
  };
}

function applyRoute(layout, routeKey) {
  const { tree, active } = layout;
  if (!tree || chatCount(tree) === 1 && routeKey !== active) {
    return { tree: leaf(routeKey), active: routeKey, maximised: false };
  }
  if (findLeaf(tree, routeKey)) return { ...layout, active: routeKey };
  // A route to a chat outside the workspace replaces the chat in the active pane.
  return { ...layout, tree: updateLeaf(tree, active, () => leaf(routeKey)), active: routeKey };
}

function measure(node, box, leaves, dividers, path = []) {
  if (isLeaf(node)) {
    leaves.push({ node, box, path, paneId: path.join(".") || "root" });
    return;
  }
  const { x, y, width, height } = box;
  const ratio = node.ratio;
  const horizontal = node.axis === "x";
  const first = horizontal ? { ...box, width: width * ratio } : { ...box, height: height * ratio };
  const second = horizontal
    ? { ...box, x: x + first.width, width: width - first.width }
    : { ...box, y: y + first.height, height: height - first.height };
  dividers.push(...dividerSegments(node, box, first, second, path));
  measure(node.first, first, leaves, dividers, [...path, "first"]);
  measure(node.second, second, leaves, dividers, [...path, "second"]);
}

const aligned = (node) => !isLeaf(node.first) && !isLeaf(node.second)
  && node.first.axis !== node.axis && node.second.axis !== node.axis
  && Math.abs(node.first.ratio - node.second.ratio) < 0.001;

// A divider whose two sides split at the same place is drawn as two segments.
// Each segment can move alone. With MOD, all segments on one line move together.
function dividerSegments(node, box, first, second, path) {
  const horizontal = node.axis === "x";
  const line = horizontal ? box.x + first.width : box.y + first.height;
  const base = { axis: node.axis, ratio: node.ratio, box, path, line };
  if (!aligned(node)) {
    return [{ ...base, id: path.join(".") || "root", part: null,
      span: horizontal ? [box.y, box.y + box.height] : [box.x, box.x + box.width] }];
  }
  const cross = node.first.ratio;
  return ["first", "second"].map((part) => {
    const segment = horizontal
      ? (part === "first" ? { ...box, height: box.height * cross } : { ...box, y: box.y + box.height * cross, height: box.height * (1 - cross) })
      : (part === "first" ? { ...box, width: box.width * cross } : { ...box, x: box.x + box.width * cross, width: box.width * (1 - cross) });
    return { ...base, id: (path.join(".") || "root") + ":" + part, part, segmentBox: segment,
      span: horizontal ? [segment.y, segment.y + segment.height] : [segment.x, segment.x + segment.width] };
  });
}

// Swap a grid of two splits so that one half of the divider can move alone:
// columns of rows become rows of columns, or the reverse.
export function transposeSplit(tree, path) {
  if (path.length) {
    const [branch, ...rest] = path;
    return { ...tree, [branch]: transposeSplit(tree[branch], rest) };
  }
  if (!aligned(tree)) return tree;
  const { first, second } = tree;
  return {
    axis: first.axis,
    ratio: first.ratio,
    first: { axis: tree.axis, ratio: tree.ratio, first: first.first, second: second.first },
    second: { axis: tree.axis, ratio: tree.ratio, first: first.second, second: second.second },
  };
}

// Segments on the same line that touch end to end, starting from one segment.
export function linkedSegments(segments, start) {
  const same = segments.filter((other) => other.axis === start.axis && Math.abs(other.line - start.line) < 0.05);
  const group = [start];
  let grown = true;
  while (grown) {
    grown = false;
    for (const other of same) {
      if (group.includes(other)) continue;
      if (group.some((member) => other.span[0] <= member.span[1] + 0.05 && member.span[0] <= other.span[1] + 0.05)) {
        group.push(other);
        grown = true;
      }
    }
  }
  return group;
}

export const isModKey = (event) => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "")
  ? event.metaKey : event.ctrlKey;

function position({ x, y, width, height }) {
  return { left: x + "%", top: y + "%", width: width + "%", height: height + "%" };
}

function dropZoneAt(bounds, clientX, clientY) {
  const x = (clientX - bounds.left) / bounds.width;
  const y = (clientY - bounds.top) / bounds.height;
  const distances = [x, 1 - x, y, 1 - y];
  const nearest = Math.min(...distances);
  return nearest < 0.25 ? edges[distances.indexOf(nearest)] : "centre";
}

function endDrag() {
  document.documentElement.removeAttribute("data-t3-split-dragging");
}

// The pane handle uses pointer events, not native drag and drop. A native drag
// cannot start from a button in every engine, and in Desktop a window drag region
// can take the press. The workspace receives "t3-split-pointer-drag" events.
function beginPointerDrag(start, key) {
  let moving = false;
  const emit = (phase, event) => window.dispatchEvent(new CustomEvent("t3-split-pointer-drag", {
    detail: { phase, key, x: event?.clientX, y: event?.clientY },
  }));
  const move = (event) => {
    if (!moving) {
      if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 4) return;
      moving = true;
      document.documentElement.setAttribute("data-t3-split-dragging", "");
    }
    event.preventDefault();
    emit("move", event);
  };
  const stop = (event, phase) => {
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", drop, true);
    window.removeEventListener("pointercancel", cancel, true);
    window.removeEventListener("keydown", escape, true);
    if (moving) emit(phase, event);
    endDrag();
  };
  const drop = (event) => stop(event, "drop");
  const cancel = () => stop(null, "cancel");
  const escape = (event) => {
    if (event.key === "Escape") cancel();
  };
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", drop, true);
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener("keydown", escape, true);
}

// The workspace publishes its pane count so each breadcrumb can show pane controls.
let paneState = { count: 0, maximised: false };
const paneListeners = new Set();
function publishPanes(next) {
  if (next.count === paneState.count && next.maximised === paneState.maximised) return;
  paneState = next;
  for (const listener of paneListeners) listener();
}
function subscribePanes(listener) {
  paneListeners.add(listener);
  return () => paneListeners.delete(listener);
}

// Ask the workspace to show a chat. An edge zone opens it in a new pane on that side.
export function openChatInPane(key, zone = "centre") {
  window.dispatchEvent(new CustomEvent("t3-split-add-chat", { detail: { key, zone } }));
}

function paneCommand(action, key) {
  window.dispatchEvent(new CustomEvent("t3-split-pane-command", { detail: { action, key } }));
}

function PaneControls({ React, jsx, chatKey }) {
  const panes = React.useSyncExternalStore(subscribePanes, () => paneState, () => paneState);
  const icon = (label, glyph, action) => jsx("button", {
    type: "button",
    className: "t3-split-breadcrumb-button",
    title: label,
    "aria-label": label,
    onClick: (event) => {
      event.stopPropagation();
      paneCommand(action, chatKey);
    },
    children: glyph,
  }, action);
  return [
    jsx("button", {
      type: "button",
      className: "t3-split-breadcrumb-button t3-split-breadcrumb-handle",
      title: "Drag to a pane edge to split, or to a pane centre to replace its chat",
      "aria-label": "Move chat pane",
      onPointerDown: (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        beginPointerDrag(event, chatKey);
      },
      children: "⠿",
    }, "handle"),
    panes.count > 1 && icon(
      panes.maximised ? "Restore chat panes" : "Maximise chat pane",
      panes.maximised ? "↙" : "□",
      "maximise",
    ),
    panes.count > 1 && icon("Close chat pane", "×", "close"),
  ];
}

function SplitBreadcrumbControls({ React, jsx, chatKey }) {
  const ctx = getSplitPaneContext(React);
  const splitCtx = typeof React?.useContext === "function" && ctx
    ? React.useContext(ctx)
    : null;
  const effectiveKey = isDraftKey(splitCtx?.key)
    ? splitCtx.key
    : (parsePaneKey(chatKey) ? chatKey : splitCtx?.key ?? null);
  if (!parsePaneKey(effectiveKey)) return null;
  return jsx("span", {
    className: "t3-split-breadcrumb-controls",
    "data-thread-selection-safe": true,
    children: jsx(PaneControls, { React, jsx, chatKey: effectiveKey }),
  }, "t3-split-controls");
}

// Prepend the pane controls to the thread breadcrumb row, left of the project icon.
export function splitBreadcrumb(React, jsx, element, chatKey) {
  if (!React.isValidElement(element)) return element;
  const children = React.Children.toArray(element.props.children);
  return React.cloneElement(element, undefined,
    jsx(SplitBreadcrumbControls, { React, jsx, chatKey }, "t3-split-controls-slot"),
    ...children);
}

let splitPaneContext = null;

export function getSplitPaneContext(React) {
  if (!splitPaneContext && typeof React?.createContext === "function") {
    splitPaneContext = React.createContext(null);
  }
  return splitPaneContext;
}

export function resolveSplitEventKey(embedded, splitPane, splitContext, fallbackKey) {
  if (embedded) return null;
  if (typeof splitPane === "string" && splitPane) return splitPane;
  if (typeof splitContext?.key === "string" && splitContext.key) return splitContext.key;
  return splitPane ? (fallbackKey ?? null) : null;
}

function CloseMissingDraftPane({ React, paneKey }) {
  const ctx = getSplitPaneContext(React);
  const splitCtx = typeof React?.useContext === "function" && ctx
    ? React.useContext(ctx)
    : null;
  const closePane = splitCtx?.closePane;
  React.useEffect(() => {
    if (typeof closePane === "function") {
      closePane(paneKey);
    } else {
      window.dispatchEvent(new CustomEvent("t3-split-pane-command", {
        detail: { action: "close", key: paneKey },
      }));
    }
  }, [paneKey, closePane]);
  return null;
}

export function handleSplitNavigate(React, jsx, navigateElement, paneKey, inactive) {
  if (inactive || !navigateElement) return null;
  if (navigateElement?.props?.to === "/") {
    if (paneKey && isDraftKey(paneKey)) {
      return jsx(CloseMissingDraftPane, { React, paneKey });
    }
    // Server panes never navigate the entire split workspace to "/".
    return null;
  }
  // Only allow an active promoted draft to navigate to its new server thread.
  if (paneKey && isDraftKey(paneKey)) {
    return navigateElement;
  }
  return null;
}

export function ownsSplitEvent(key, target) {
  const workspace = document.querySelector("[data-t3-split-active]");
  if (workspace?.dataset.t3SplitActive !== key) return false;
  const chat = target instanceof Element ? target.closest("[data-t3-split-chat]") : null;
  return chat === null || chat.dataset.t3SplitChat === key;
}

function findSplitPaneByKey(doc, chatKey) {
  if (!doc || typeof chatKey !== "string" || !chatKey) return null;
  const panes = doc.querySelectorAll?.("[data-t3-split-chat]");
  if (!panes) return null;
  for (const pane of panes) {
    const key = pane?.dataset?.t3SplitChat ?? pane?.getAttribute?.("data-t3-split-chat") ?? null;
    if (key === chatKey && pane.isConnected !== false) return pane;
  }
  return null;
}

export function findSplitChatKeyForElement(element) {
  if (!element || typeof element !== "object" || typeof element.closest !== "function") {
    return null;
  }
  if (element.isConnected === false) return null;
  const directPane = element.closest("[data-t3-split-chat]");
  const directKey = directPane?.dataset?.t3SplitChat
    ?? directPane?.getAttribute?.("data-t3-split-chat")
    ?? null;
  if (directKey && directPane.isConnected !== false) return directKey;
  const warmPane = element.closest("[data-t3-warm-embed-chat]");
  const warmKey = warmPane?.dataset?.t3WarmEmbedChat
    ?? warmPane?.getAttribute?.("data-t3-warm-embed-chat")
    ?? null;
  if (warmKey && warmPane.isConnected !== false) return warmKey;
  return null;
}

// Resolve the split pane that should receive programmatic focus. Never falls
// back to the first pane in DOM order when another split pane is active.
export function findSplitFocusPane(doc, preferred = null) {
  if (!doc || typeof doc.querySelector !== "function") return null;
  if (typeof preferred === "string" && preferred) {
    const byKey = findSplitPaneByKey(doc, preferred);
    if (byKey) return byKey;
  } else if (preferred && typeof preferred === "object") {
    const directPane = typeof preferred.closest === "function"
      ? preferred.closest("[data-t3-split-chat]")
      : null;
    if (directPane && directPane.isConnected !== false) return directPane;
    const warmPane = typeof preferred.closest === "function"
      ? preferred.closest("[data-t3-warm-embed-chat]")
      : null;
    const warmChatKey = warmPane?.dataset?.t3WarmEmbedChat
      ?? warmPane?.getAttribute?.("data-t3-warm-embed-chat")
      ?? null;
    if (warmChatKey) {
      const byWarmKey = findSplitPaneByKey(doc, warmChatKey);
      if (byWarmKey) return byWarmKey;
    }
  }
  const activePane = doc.querySelector("[data-t3-split-chat][data-split-active]");
  if (activePane && activePane.isConnected !== false) return activePane;
  const focusedChrome = doc.querySelector("[data-t3-split-pane][data-t3-split-focused]");
  const focusedKey = focusedChrome?.dataset?.t3SplitPane
    ?? focusedChrome?.getAttribute?.("data-t3-split-pane")
    ?? null;
  if (focusedKey) {
    const byFocused = findSplitPaneByKey(doc, focusedKey);
    if (byFocused) return byFocused;
  }
  const workspace = doc.querySelector("[data-t3-split-active]");
  const activeKey = workspace?.dataset?.t3SplitActive
    ?? workspace?.getAttribute?.("data-t3-split-active")
    ?? null;
  if (activeKey) {
    const byWorkspace = findSplitPaneByKey(doc, activeKey);
    if (byWorkspace) return byWorkspace;
  }
  return null;
}

export function isInSplitFocusScope(element, scopePane) {
  if (!scopePane) return true;
  const ownerPane = typeof element?.closest === "function"
    ? element.closest("[data-t3-split-chat]")
    : null;
  return ownerPane === null || ownerPane === scopePane;
}

export function findSplitScopedSelector(doc, selector, preferred = null) {
  if (!doc || typeof doc.querySelector !== "function" || !selector) return null;
  const scopePane = findSplitFocusPane(doc, preferred);
  if (scopePane && typeof scopePane.querySelector === "function") {
    const scoped = scopePane.querySelector(selector);
    if (scoped) return scoped;
  }
  return doc.querySelector(selector);
}

export function createSplitWorkspace({
  React,
  jsx,
  SidebarInset,
  ThreadRouteView,
  useNavigate,
  ComposerContext,
  warmEmbedRegistry = getWarmEmbedHostRegistry(),
  runtimeConfigStore = getRuntimeConfigStore(),
  themeStore = getThemeStore(),
  embedStateCache = getEmbedWidgetStateCache(),
  now = () => Date.now(),
  untaggedStateGraceMs,
}) {
  const { use, useEffect, useLayoutEffect, useRef, useState } = React;

  function Chat({ chatKey, active, hidden, modalOpen, box, onActivate, closePane }) {
    const sharedHandle = use(ComposerContext);
    const activeHandle = useRef(null);
    const [localHandle] = useState(() => {
      let current = null;
      return {
        get current() { return current; },
        set current(value) {
          current = value;
          if (activeHandle.current) activeHandle.current.current = value;
        },
      };
    });
    const [target] = useState(() => parsePaneKey(chatKey));
    useLayoutEffect(() => {
      if (!active || !sharedHandle) return;
      // The command palette follows the active pane. Each chat keeps its own ref.
      activeHandle.current = sharedHandle;
      sharedHandle.current = localHandle.current;
      return () => {
        activeHandle.current = null;
        sharedHandle.current = null;
      };
    }, [active, sharedHandle, localHandle]);
    if (!target) return null;
    const SplitPaneContext = getSplitPaneContext(React);
    const routeElement = jsx(ThreadRouteView, {
      target, background: modalOpen, split: { inactive: !active, hidden, key: chatKey },
    });
    const content = SplitPaneContext
      ? jsx(SplitPaneContext.Provider ?? SplitPaneContext, {
          value: { key: chatKey, inactive: !active, hidden, closePane },
          children: routeElement,
        })
      : routeElement;
    return jsx("section", {
      className: "t3-split-chat",
      "data-t3-split-chat": chatKey,
      "data-split-active": active || undefined,
      "data-split-hidden": hidden || undefined,
      inert: hidden || modalOpen,
      style: position(box),
      onPointerDownCapture: onActivate,
      onFocusCapture: onActivate,
      children: jsx(ComposerContext, {
        value: localHandle,
        children: content,
      }),
    });
  }

  function Divider({ segment, linked, onStart, onHover, onChange }) {
    const { axis, box, line, ratio } = segment;
    const area = segment.segmentBox ?? box;
    const horizontal = axis === "x";
    const style = horizontal
      ? { left: line + "%", top: area.y + "%", height: area.height + "%" }
      : { left: area.x + "%", top: line + "%", width: area.width + "%" };
    return jsx("div", {
      className: "t3-split-divider",
      role: "separator",
      tabIndex: 0,
      "aria-label": "Resize chat panes",
      "aria-orientation": horizontal ? "vertical" : "horizontal",
      "aria-valuemin": 15,
      "aria-valuemax": 85,
      "aria-valuenow": Math.round(ratio * 100),
      "data-t3-linked": linked || undefined,
      style,
      onPointerEnter: () => onHover(segment),
      onPointerLeave: () => onHover(null),
      onPointerDown: (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        onStart(event, segment);
      },
      onKeyDown: (event) => {
        const decrease = horizontal ? "ArrowLeft" : "ArrowUp";
        const increase = horizontal ? "ArrowRight" : "ArrowDown";
        if (event.key !== decrease && event.key !== increase) return;
        event.preventDefault();
        event.stopPropagation();
        onChange(ratio + (event.key === decrease ? -0.05 : 0.05));
      },
    });
  }

  return function SplitWorkspace({ target, modalOpen, fallback }) {
    const navigate = useNavigate();
    const routeKey = routeKeyForTarget(target);
    const invalidDraft = target?.kind === "draft" && !routeKey;
    const root = useRef(null);
    const [layout, setLayout] = useState(() => {
      const saved = readLayout();
      return routeKey ? applyRoute(saved, routeKey) : saved;
    });
    const [lastRoute, setLastRoute] = useState(routeKey);
    const [drop, setDrop] = useState(null);
    const [hovered, setHovered] = useState(null);
    const [modHeld, setModHeld] = useState(false);
    const [resizing, setResizing] = useState(null);
    useEffect(() => {
      const track = (event) => setModHeld(isModKey(event));
      const clear = () => setModHeld(false);
      window.addEventListener("keydown", track);
      window.addEventListener("keyup", track);
      window.addEventListener("blur", clear);
      return () => {
        window.removeEventListener("keydown", track);
        window.removeEventListener("keyup", track);
        window.removeEventListener("blur", clear);
      };
    }, []);

    // Without MOD only the grabbed segment moves. A segment of a full-length
    // divider first swaps the grid so that its half becomes its own split.
    // With MOD every divider on the same line moves. The drag runs on window
    // listeners, so it continues when the swap renders new divider elements.
    function startResize(event, grabbed, segments) {
      const whole = isModKey(event);
      const bounds = root.current.getBoundingClientRect();
      const horizontal = grabbed.axis === "x";
      let members;
      if (whole) {
        const seen = new Set();
        members = linkedSegments(segments, grabbed).filter((member) => {
          const key = member.path.join(".");
          return !seen.has(key) && seen.add(key);
        }).map((member) => ({ path: member.path, box: member.box }));
      } else if (grabbed.part) {
        setLayout((current) => ({ ...current, tree: transposeSplit(current.tree, grabbed.path) }));
        members = [{ path: [...grabbed.path, grabbed.part], box: grabbed.segmentBox }];
      } else {
        members = [{ path: grabbed.path, box: grabbed.box }];
      }
      const ids = new Set(whole ? linkedSegments(segments, grabbed).map((member) => member.id)
        : [grabbed.part ? [...grabbed.path, grabbed.part].join(".") : grabbed.id]);
      setResizing(ids);
      const move = (next) => {
        const at = horizontal
          ? (next.clientX - bounds.left) / bounds.width * 100
          : (next.clientY - bounds.top) / bounds.height * 100;
        setLayout((current) => {
          let tree = current.tree;
          for (const { path, box } of members) {
            const start = horizontal ? box.x : box.y;
            const length = horizontal ? box.width : box.height;
            tree = resizeSplit(tree, path, (at - start) / length);
          }
          return { ...current, tree };
        });
      };
      const stop = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", stop);
        window.removeEventListener("pointercancel", stop);
        setResizing(null);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", stop);
      window.addEventListener("pointercancel", stop);
    }
    if (routeKey !== lastRoute) {
      setLastRoute(routeKey);
      if (routeKey) setLayout((current) => applyRoute(current, routeKey));
    }

    function go(key, replace = false) {
      const draft = parseDraftKey(key);
      if (draft) {
        void navigate({ to: "/draft/$draftId", params: { draftId: draft.draftId }, replace });
        return;
      }
      const params = parseThreadKey(key);
      void navigate(params
        ? { to: "/$environmentId/$threadId", params, replace }
        : { to: "/", replace });
    }

    function activate(key) {
      if (layout.active === key || modalOpen) return;
      setLayout((current) => ({ ...current, active: key, tree: selectChat(current.tree, key) }));
      go(key, true);
    }

    function place(source, destination, zone) {
      const tree = placeChat(layout.tree, source, destination, zone);
      if (!findLeaf(tree, source)) return;
      setLayout({ ...layout, active: source, tree: selectChat(tree, source) });
      if (source !== layout.active) go(source, true);
    }

    function close(key) {
      const group = findLeaf(layout.tree, key);
      if (!group) return;
      const tree = removeChat(layout.tree, key);
      const sibling = group.tabs.find((tab) => tab !== key);
      const active = layout.active === key
        ? (sibling ?? (tree && firstLeaf(tree).selected))
        : layout.active;
      setLayout({ tree, active, maximised: layout.maximised && Boolean(tree) });
      if (active !== layout.active) go(active, true);
    }
    const closeRef = useRef(close);
    closeRef.current = close;
    const stableClosePaneRef = useRef(null);
    if (!stableClosePaneRef.current) {
      stableClosePaneRef.current = (key) => closeRef.current?.(key);
    }
    const closePane = stableClosePaneRef.current;

    useEffect(() => {
      if (invalidDraft) {
        void navigate({ to: "/", replace: true });
      }
    }, [invalidDraft, navigate]);

    useEffect(() => {
      try {
        // Keep the last saved server layout intact while any draft pane is open.
        if (containsDraft(layout.tree)) return;
        const persisted = sanitizeLayoutForStorage(layout);
        if (!persisted.tree && layout.tree) return;
        localStorage.setItem(storageKey, JSON.stringify(persisted));
      } catch {
        // A storage restriction affects persistence only.
      }
    }, [layout]);

    // Restore after a reload at the home route. Later navigation still shows Home.
    useEffect(() => {
      if (!target && !modalOpen && location.pathname === "/" && layout.active) {
        go(layout.active, true);
      }
    }, []);

    useEffect(() => {
      if (modalOpen) return;
      const add = ({ detail }) => {
        const key = typeof detail === "string" ? detail : detail?.key;
        const zone = edges.includes(detail?.zone) ? detail.zone : "centre";
        if (!parsePaneKey(key)) return;
        if (!routeKey || !layout.tree) go(key);
        else if (findLeaf(layout.tree, key)) activate(key);
        else place(key, layout.active, zone);
      };
      const command = ({ detail }) => {
        if (!findLeaf(layout.tree, detail?.key)) return;
        if (detail.action === "close") close(detail.key);
        if (detail.action === "maximise") {
          setLayout((current) => ({
            ...current,
            active: detail.key,
            maximised: !current.maximised,
          }));
          if (detail.key !== layout.active) go(detail.key, true);
        }
      };
      const pointerDrag = ({ detail }) => {
        if (detail.phase === "cancel") {
          setDrop(null);
          return;
        }
        const chrome = document.elementsFromPoint(detail.x, detail.y).find((element) =>
          element.classList.contains("t3-split-chrome") && root.current?.contains(element));
        const target = chrome?.dataset.t3SplitPane;
        const zone = target && dropZoneAt(chrome.getBoundingClientRect(), detail.x, detail.y);
        if (detail.phase === "move") {
          setDrop((old) => !target ? null
            : old?.key === target && old.zone === zone ? old : { key: target, zone });
          return;
        }
        setDrop(null);
        if (target) place(detail.key, target, zone);
      };
      window.addEventListener("t3-split-pointer-drag", pointerDrag);
      window.addEventListener("t3-split-add-chat", add);
      window.addEventListener("t3-split-pane-command", command);
      let iframeFocusTimer = null;
      const clearIframeFocusTimer = () => {
        if (iframeFocusTimer !== null) {
          clearTimeout(iframeFocusTimer);
          iframeFocusTimer = null;
        }
      };
      const activateFocusedPaneIframe = () => {
        const activeEl = document.activeElement ?? null;
        if (!activeEl || String(activeEl.tagName || "").toUpperCase() !== "IFRAME") return false;
        if (!root.current?.contains?.(activeEl)) return false;
        if (typeof activeEl.closest === "function" && activeEl.closest("[data-t3-warm-embed-chat]")) {
          return false;
        }
        const key = findSplitChatKeyForElement(activeEl);
        if (!key || key === layout.active || !findLeaf(layout.tree, key)) return false;
        activate(key);
        return true;
      };
      const onWindowBlur = () => {
        if (activateFocusedPaneIframe()) return;
        clearIframeFocusTimer();
        iframeFocusTimer = setTimeout(() => {
          iframeFocusTimer = null;
          activateFocusedPaneIframe();
        }, 0);
      };
      const onWindowFocus = () => {
        clearIframeFocusTimer();
        activateFocusedPaneIframe();
      };
      window.addEventListener("blur", onWindowBlur);
      window.addEventListener("focus", onWindowFocus);
      return () => {
        clearIframeFocusTimer();
        window.removeEventListener("blur", onWindowBlur);
        window.removeEventListener("focus", onWindowFocus);
        window.removeEventListener("t3-split-pointer-drag", pointerDrag);
        window.removeEventListener("t3-split-add-chat", add);
        window.removeEventListener("t3-split-pane-command", command);
      };
    }, [layout, routeKey, modalOpen, navigate]);

    const paneCount = layout.tree ? chatCount(layout.tree) : 0;
    useEffect(() => {
      publishPanes({ count: paneCount, maximised: layout.maximised && paneCount > 1 });
    }, [paneCount, layout.maximised]);
    useEffect(() => () => publishPanes({ count: 0, maximised: false }), []);
    // The sidebar keeps every chat that a pane shows visible, also in a collapsed section.
    const openKeys = layout.tree ? chatKeys(layout.tree).join("\n") : "";
    useEffect(() => {
      globalThis.__t3OpenChats = openKeys ? openKeys.split("\n") : [];
      window.dispatchEvent(new Event("t3-open-chats"));
    }, [openKeys]);

    const activeThreadKeyRef = useRef(null);
    const activeContextKey = routeKey ? (layout.active ?? routeKey) : null;
    activeThreadKeyRef.current = activeContextKey;

    const openThreadRef = useRef(null);
    openThreadRef.current = ({ environmentId, threadId }) => {
      const key = threadKey({ environmentId, threadId });
      setLayout((current) => {
        const next = applyRoute(current, key);
        return next.tree ? { ...next, tree: selectChat(next.tree, key) } : next;
      });
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId },
      });
      return { ok: true };
    };

    useEffect(() => {
      const openThread = (target) => openThreadRef.current?.(target) ?? {
        ok: false,
        error: "open_thread handler is not available",
      };
      const feedRegistry = getAttentionFeedRegistry();
      feedRegistry.start();
      void runtimeConfigStore.load();
      const disposeOpenThread = setHostOpenThreadHandler(openThread);
      const disposeComposer = installComposerBridge({
        composerBridge: getSharedComposerBridge(),
        openThread,
        resolveThreadId: (threadId) => getHostThreadIdResolver()?.(threadId) ?? null,
      });
      const disposeMomento = installMomentoBridge(undefined, {
        getThreadId: () => parseThreadKey(activeThreadKeyRef.current)?.threadId ?? null,
        handleTopLevelComposer: false,
        openThread,
      });
      return () => {
        warmEmbedRegistry?.syncPanes?.([]);
        feedRegistry.stop();
        disposeOpenThread();
        disposeComposer();
        disposeMomento();
      };
    }, []);

    const attentionFeedHost = jsx(AttentionFeedHost, {
      React,
      jsx,
    }, "attention-feed-host");

    // Keep chats as flat, keyed siblings so moving a pane preserves its mounted view.
    const leaves = [];
    const dividers = [];
    if (layout.tree) {
      measure(layout.tree, full, leaves, dividers);
    }
    const paneEntries = leaves.map(({ node, paneId }) => ({
      paneId,
      chatKeys: node.tabs,
    }));
    const paneMappingKey = paneEntries
      .map(({ paneId, chatKeys: keys }) => `${paneId}=${keys.join(",")}`)
      .join("|");
    warmEmbedRegistry?.syncPanes?.(paneEntries);
    useLayoutEffect(() => {
      warmEmbedRegistry?.flushPaneMapping?.();
    }, [warmEmbedRegistry, paneMappingKey]);

    const emptyFallback = fallback ?? (invalidDraft
      ? jsx("div", {
          className: "t3-split-invalid-draft",
          role: "status",
          children: "This draft link is invalid.",
        }, "invalid-draft")
      : null);

    if (!layout.tree) {
      return [attentionFeedHost, emptyFallback];
    }
    const hoveredSegment = hovered && dividers.find((segment) => segment.id === hovered.id);
    const highlighted = resizing ?? new Set(hoveredSegment
      ? (modHeld ? linkedSegments(dividers, hoveredSegment) : [hoveredSegment]).map((segment) => segment.id)
      : []);
    const show = Boolean(routeKey);
    const canMaximise = leaves.length > 1;
    const activeKey = show && !modalOpen && routeKey === layout.active ? layout.active : null;
    const anyMaximised = layout.maximised && canMaximise;
    return [
      attentionFeedHost,
      jsx(SidebarInset, {
        // The frame shows the same surface as the sidebar: surface-grain over the app background.
        className: "t3-split-workspace surface-grain",
        "data-t3-split-active": activeKey ?? undefined,
        hidden: !show,
        inert: modalOpen || !show,
        children: [
          jsx("div", {
            className: "t3-split-root",
            ref: root,
            children: [
              ...leaves.flatMap(({ node, box, paneId }) => {
                const focused = node.tabs.includes(layout.active);
                const visible = show && (!anyMaximised || focused);
                const rect = anyMaximised && focused ? full : box;
                const selected = node.selected;
                return [
                  ...node.tabs.map((key) => jsx(Chat, {
                    chatKey: key, active: key === activeKey,
                    hidden: !visible || key !== selected, modalOpen, box: rect,
                    onActivate: () => activate(key),
                    closePane,
                  }, "chat:" + key)),
                  visible && jsx("div", {
                    className: "t3-split-chrome",
                    "data-t3-split-pane": selected,
                    "data-t3-split-focused": focused || undefined,
                    "data-drop-zone": drop?.key === selected ? drop.zone : undefined,
                    style: position(rect),
                  }, "chrome:" + paneId),
                ];
              }),
              jsx("div", {
                className: "t3-warm-embed-host",
                style: { pointerEvents: "none" },
                children: leaves.map(({ node, box, paneId }) => {
                  const focused = node.tabs.includes(layout.active);
                  const visible = show && (!anyMaximised || focused);
                  const rect = anyMaximised && focused ? full : box;
                  return jsx(WarmComposerEmbedLayer, {
                    React,
                    jsx,
                    paneId,
                    chatKey: node.selected,
                    paneVisible: visible,
                    modalOpen,
                    box: rect,
                    onActivate: () => activate(node.selected),
                    warmEmbedRegistry,
                    runtimeConfigStore,
                    themeStore,
                    embedStateCache,
                    now,
                    untaggedStateGraceMs,
                  }, "warm-embeds:" + paneId);
                }),
              }, "warm-embed-host"),
              !anyMaximised && dividers.map((segment) => jsx(Divider, {
                segment,
                linked: highlighted.has(segment.id),
                onHover: setHovered,
                onStart: (event, grabbed) => startResize(event, grabbed, dividers),
                onChange: (ratio) => setLayout((current) => ({
                  ...current,
                  tree: resizeSplit(current.tree, segment.path, ratio),
                })),
              }, "divider:" + segment.id)),
            ],
          }, "split-root"),
        ],
      }, "split-workspace"),
      !show && emptyFallback,
    ];
  };
}
