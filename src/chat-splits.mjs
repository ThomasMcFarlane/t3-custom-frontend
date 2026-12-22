import { createMomentoBar } from "./momento-bar.mjs";
import { installMomentoBridge } from "./momento-bridge.mjs";
import { getMomentoStore } from "./momento-live.mjs";

const storageKey = "t3code:hosted-chat-splits:v1";
const maxSavedTreeDepth = 256;
const edges = ["left", "right", "top", "bottom"];
const full = { x: 0, y: 0, width: 100, height: 100 };

const threadKey = ({ environmentId, threadId }) => environmentId + ":" + threadId;

export function parseThreadKey(key) {
  if (typeof key !== "string" || key.length > 1024) return null;
  const separator = key.indexOf(":");
  if (separator <= 0 || separator === key.length - 1) return null;
  return { environmentId: key.slice(0, separator), threadId: key.slice(separator + 1) };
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
  if (!destination || !parseThreadKey(source) || source === target) return tree;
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
    leaves.push({ node, box });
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

const breadcrumbTextByKey = new Map();
let breadcrumbEventScheduled = false;

function scheduleMicrotask(fn) {
  if (typeof globalThis.queueMicrotask === "function") {
    globalThis.queueMicrotask(fn);
  } else {
    Promise.resolve().then(fn);
  }
}

function collectElementText(node, parts, depth = 0) {
  if (node == null || typeof node === "boolean" || depth > 8) return;
  if (typeof node === "string" || typeof node === "number") {
    const trimmed = String(node).trim();
    if (trimmed) parts.push(trimmed);
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node) collectElementText(child, parts, depth + 1);
    return;
  }
  if (typeof node === "object" && node.props) {
    if (typeof node.props.title === "string" && node.props.title.trim()) {
      parts.push(node.props.title.trim());
    }
    collectElementText(node.props.children, parts, depth + 1);
  }
}

function recordBreadcrumbText(chatKey, element) {
  const parts = [];
  collectElementText(element, parts);
  const text = parts.join(" / ");
  if (!text || breadcrumbTextByKey.get(chatKey) === text) return;
  breadcrumbTextByKey.set(chatKey, text);
  if (breadcrumbEventScheduled) return;
  breadcrumbEventScheduled = true;
  scheduleMicrotask(() => {
    breadcrumbEventScheduled = false;
    if (typeof globalThis.window?.dispatchEvent === "function" && typeof Event === "function") {
      globalThis.window.dispatchEvent(new Event("t3-breadcrumb-metadata"));
    }
  });
}

export function buildChatMomentoContext(chatKey, directContext = null) {
  const meta = chatKey && globalThis.__t3ThreadMetadata instanceof Map
    ? globalThis.__t3ThreadMetadata.get(chatKey) ?? null
    : null;
  const breadcrumbText = chatKey ? breadcrumbTextByKey.get(chatKey) ?? null : null;
  const direct = directContext && typeof directContext === "object" ? directContext : null;
  if (!meta && !breadcrumbText && !direct) return null;
  return {
    ...(meta ?? {}),
    ...(direct ?? {}),
    threadTitle: direct?.threadTitle ?? direct?.title ?? meta?.title ?? null,
    breadcrumbText: direct?.breadcrumbText ?? breadcrumbText,
  };
}

let cachedChatMomentoBar = null;
let cachedChatMomentoReact = null;
let cachedChatMomentoJsx = null;
let cachedChatMomentoHost = null;

function getChatMomentoHostComponent(React, jsx) {
  if (
    cachedChatMomentoHost &&
    cachedChatMomentoReact === React &&
    cachedChatMomentoJsx === jsx
  ) {
    return cachedChatMomentoHost;
  }
  cachedChatMomentoReact = React;
  cachedChatMomentoJsx = jsx;
  cachedChatMomentoBar = createMomentoBar({ React, jsx, store: getMomentoStore() });
  const Bar = cachedChatMomentoBar;
  cachedChatMomentoHost = function ChatMomentoBarHost({ chatKey = null, directContext = null } = {}) {
    const [, setMetaVersion] = React.useState(0);
    React.useEffect(() => {
      const bump = () => setMetaVersion((value) => value + 1);
      globalThis.window?.addEventListener?.("t3-thread-metadata", bump);
      globalThis.window?.addEventListener?.("t3-breadcrumb-metadata", bump);
      return () => {
        globalThis.window?.removeEventListener?.("t3-thread-metadata", bump);
        globalThis.window?.removeEventListener?.("t3-breadcrumb-metadata", bump);
      };
    }, []);
    const chatContext = buildChatMomentoContext(chatKey, directContext) ?? {};
    return jsx(Bar, { chatKey, chatContext });
  };
  return cachedChatMomentoHost;
}

/**
 * Render the per-chat Momento bar inside a chat panel's composer stack.
 * Subscribes to metadata/breadcrumb updates so project resolution stays reactive
 * for this specific chat without touching other split panes.
 */
export function renderChatMomentoBar(React, jsx, { chatKey = null, directContext = null } = {}) {
  const Host = getChatMomentoHostComponent(React, jsx);
  return jsx(Host, { chatKey, directContext }, "t3-chat-momento-bar");
}

function buildActiveThreadContext(chatKey) {
  return buildChatMomentoContext(chatKey);
}

// Prepend the pane controls to the thread breadcrumb row, left of the project icon.
export function splitBreadcrumb(React, jsx, element, chatKey) {
  if (!React.isValidElement(element) || !parseThreadKey(chatKey)) return element;
  recordBreadcrumbText(chatKey, element);
  const children = React.Children.toArray(element.props.children);
  return React.cloneElement(element, undefined,
    jsx("span", {
      className: "t3-split-breadcrumb-controls",
      "data-thread-selection-safe": true,
      children: jsx(PaneControls, { React, jsx, chatKey }),
    }, "t3-split-controls"),
    ...children);
}

export function ownsSplitEvent(key, target) {
  const workspace = document.querySelector("[data-t3-split-active]");
  if (workspace?.dataset.t3SplitActive !== key) return false;
  const chat = target instanceof Element ? target.closest("[data-t3-split-chat]") : null;
  return chat === null || chat.dataset.t3SplitChat === key;
}

export function createSplitWorkspace({
  React, jsx, SidebarInset, ThreadRouteView, useNavigate, ComposerContext,
}) {
  const { use, useEffect, useLayoutEffect, useRef, useState } = React;
  const momentoStore = getMomentoStore();

  function Chat({ chatKey, active, hidden, modalOpen, box, onActivate }) {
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
    const [target] = useState(() => ({ kind: "server", threadRef: parseThreadKey(chatKey) }));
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
        children: jsx(ThreadRouteView, {
          target, background: modalOpen, split: { inactive: !active, hidden },
        }),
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
    const routeKey = target?.kind === "server" ? threadKey(target.threadRef) : null;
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
      const tree = removeChat(layout.tree, key);
      const sibling = group.tabs.find((tab) => tab !== key);
      const active = layout.active === key
        ? (sibling ?? (tree && firstLeaf(tree).selected))
        : layout.active;
      setLayout({ tree, active, maximised: layout.maximised && Boolean(tree) });
      if (active !== layout.active) go(active, true);
    }

    useEffect(() => {
      try {
        localStorage.setItem(storageKey, JSON.stringify(layout));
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
        if (!parseThreadKey(key)) return;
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
      return () => {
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
    useEffect(() => {
      if (typeof momentoStore.acquireStream === "function") {
        return momentoStore.acquireStream();
      }
      momentoStore.start();
      return () => momentoStore.stop();
    }, []);
    useEffect(
      () =>
        installMomentoBridge(momentoStore, {
          getThreadId: () => parseThreadKey(activeThreadKeyRef.current)?.threadId ?? null,
        }),
      [],
    );
    useEffect(() => {
      const syncContext = () => {
        momentoStore.setActiveContext(buildActiveThreadContext(activeContextKey));
      };
      syncContext();
      window.addEventListener("t3-thread-metadata", syncContext);
      window.addEventListener("t3-breadcrumb-metadata", syncContext);
      return () => {
        window.removeEventListener("t3-thread-metadata", syncContext);
        window.removeEventListener("t3-breadcrumb-metadata", syncContext);
      };
    }, [activeContextKey]);

    if (!layout.tree) return fallback;

    // Keep chats as flat, keyed siblings so moving a pane preserves its mounted view.
    const leaves = [];
    const dividers = [];
    measure(layout.tree, full, leaves, dividers);
    const hoveredSegment = hovered && dividers.find((segment) => segment.id === hovered.id);
    const highlighted = resizing ?? new Set(hoveredSegment
      ? (modHeld ? linkedSegments(dividers, hoveredSegment) : [hoveredSegment]).map((segment) => segment.id)
      : []);
    const show = Boolean(routeKey);
    const canMaximise = leaves.length > 1;
    const activeKey = show && !modalOpen && routeKey === layout.active ? layout.active : null;
    const anyMaximised = layout.maximised && canMaximise;
    return [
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
              ...leaves.flatMap(({ node, box }) => {
                const focused = node.tabs.includes(layout.active);
                const visible = show && (!anyMaximised || focused);
                const rect = anyMaximised && focused ? full : box;
                const selected = node.selected;
                return [
                  ...node.tabs.map((key) => jsx(Chat, {
                    chatKey: key, active: key === activeKey,
                    hidden: !visible || key !== selected, modalOpen, box: rect,
                    onActivate: () => activate(key),
                  }, "chat:" + key)),
                  visible && jsx("div", {
                    className: "t3-split-chrome",
                    "data-t3-split-pane": selected,
                    "data-t3-split-focused": focused || undefined,
                    "data-drop-zone": drop?.key === selected ? drop.zone : undefined,
                    style: position(rect),
                  }, "chrome:" + node.tabs[0]),
                ];
              }),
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
      !show && fallback,
    ];
  };
}
