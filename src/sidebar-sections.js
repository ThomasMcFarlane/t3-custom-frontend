// Sidebar section order, collapse state and drag-and-drop reordering.
const orderKey = "t3code:sidebar:section-order:v1";
const expandedKey = "t3code:sidebar:section-expanded:v1";
const dragType = "application/x-t3-sidebar-section";
export const sectionIds = ["pinned", "pending", "orchestrators", "everything", "working", "snoozed", "settled"];
const headerSections = new Map([
  ["trial-pinned-header", "pinned"],
  ["trial-pending-header", "pending"],
  ["orchestrator-shelf-header", "orchestrators"],
  ["everything-else-header", "everything"],
  ["working-shelf-header", "working"],
  ["snoozed-shelf-header", "snoozed"],
  ["settled-shelf-header", "settled"],
]);
// Markers that end the "Everything else" rows in the native list.
const shelfMarkers = new Set([
  "working-header", "snoozed-header", "settled-header", "settled-placeholder",
]);

function readJson(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A storage restriction affects persistence only.
  }
}

// A section that a saved order does not know yet goes to its default place.
function normaliseOrder(saved) {
  const order = Array.isArray(saved) ? saved.filter((id, index) =>
    sectionIds.includes(id) && saved.indexOf(id) === index) : [];
  for (const [index, id] of sectionIds.entries()) {
    if (order.includes(id)) continue;
    const previous = sectionIds.slice(0, index).reverse().find((other) => order.includes(other));
    order.splice(previous === undefined ? 0 : order.indexOf(previous) + 1, 0, id);
  }
  return order;
}

let state = {
  open: new Set(globalThis.__t3OpenChats ?? []),
  order: normaliseOrder(readJson(orderKey)),
  expanded: { pinned: true, pending: true, everything: true, ...readJson(expandedKey) },
};
const listeners = new Set();
// Chats that the split workspace shows. They stay visible in collapsed sections.
globalThis.addEventListener?.("t3-open-chats", () => {
  update({ open: new Set(globalThis.__t3OpenChats ?? []) });
});

function update(next) {
  state = { ...state, ...next };
  if (next.order) writeJson(orderKey, state.order);
  if (next.expanded) writeJson(expandedKey, state.expanded);
  for (const listener of listeners) listener();
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSidebarSections(React) {
  return React.useSyncExternalStore(subscribe, () => state, () => state);
}

export function toggleSection(id) {
  update({ expanded: { ...state.expanded, [id]: state.expanded[id] === false } });
}

export function moveSection(source, target, after) {
  if (source === target || !sectionIds.includes(source) || !sectionIds.includes(target)) return;
  const order = state.order.filter((id) => id !== source);
  order.splice(order.indexOf(target) + (after ? 1 : 0), 0, source);
  update({ order });
}

let dragged = null;

function clearDropMarks() {
  for (const node of document.querySelectorAll("[data-t3-section-drop]")) {
    node.removeAttribute("data-t3-section-drop");
  }
}

function dropsAfter(event) {
  const bounds = event.currentTarget.getBoundingClientRect();
  return event.clientY > bounds.top + bounds.height / 2;
}

// Wrap a section header so that it can be dragged above or below another header.
function scrollParent(node) {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

// A stuck header is away from the place that it has in the list flow.
// A click on it scrolls the list to its section instead of toggling it.
function revealStuckHeader(event) {
  const header = event.currentTarget.closest("li");
  const scroller = header && scrollParent(header);
  if (!scroller) return;
  const previous = header.previousElementSibling;
  const flowTop = previous ? previous.getBoundingClientRect().bottom + 1
    : header.parentElement.getBoundingClientRect().top;
  const offset = flowTop - header.getBoundingClientRect().top;
  if (Math.abs(offset) < 2) return;
  event.preventDefault();
  event.stopPropagation();
  scroller.scrollBy({ top: offset, behavior: "smooth" });
}

export function sectionDragWrap(jsx, id, child) {
  return jsx("div", {
    className: "t3-section-drag",
    "data-t3-section": id,
    draggable: true,
    title: "Drag to reorder sections",
    onClickCapture: revealStuckHeader,
    onDragStart: (event) => {
      dragged = id;
      event.dataTransfer.setData(dragType, id);
      event.dataTransfer.effectAllowed = "move";
    },
    onDragOver: (event) => {
      if (!dragged || dragged === id || !event.dataTransfer.types.includes(dragType)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const side = dropsAfter(event) ? "after" : "before";
      if (event.currentTarget.dataset.t3SectionDrop !== side) {
        clearDropMarks();
        event.currentTarget.dataset.t3SectionDrop = side;
      }
    },
    onDragLeave: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        event.currentTarget.removeAttribute("data-t3-section-drop");
      }
    },
    onDrop: (event) => {
      if (!dragged || event.dataTransfer.getData(dragType) !== dragged) return;
      event.preventDefault();
      moveSection(dragged, id, dropsAfter(event));
      dragged = null;
      clearDropMarks();
    },
    onDragEnd: () => {
      dragged = null;
      clearDropMarks();
    },
    children: child,
  });
}

// A collapsed section keeps the open chat and every chat that a pane shows.
export function shownInView(key, routeKey) {
  return key === routeKey || state.open.has(key);
}

// Pinned rows get their own section above "Everything else". The headers are list
// entries, so the native row loop renders every row in its usual way.
export function pinnedSection(items, pinnedHeader, pinnedExpanded, everythingHeader, everythingExpanded, routeKey) {
  const pinned = items.filter((item) => item.section === "pinned");
  const rest = everythingRows(items.filter((item) => item.section !== "pinned"), everythingExpanded, routeKey);
  const header = (element) => ({ kind: "trial-header", element });
  return [
    ...(pinned.length ? [header(pinnedHeader)] : []),
    ...(pinnedExpanded ? pinned : pinned.filter((item) => item.kind === "thread" && shownInView(item.key, routeKey))),
    header(everythingHeader),
    ...rest,
  ];
}

// Collapsing "Everything else" hides its rows except the open chat.
export function everythingRows(items, expanded, routeKey) {
  if (expanded) return items;
  let inShelves = false;
  return items.filter((item) => {
    if (item.kind !== "thread" && item.kind !== "group" && shelfMarkers.has(item.marker)) inShelves = true;
    return inShelves || (item.kind === "thread" && shownInView(item.key, routeKey));
  });
}

function withoutAuto(className) {
  return typeof className === "string"
    ? className.split(/\s+/).filter((name) => name && name !== "mt-auto" && name !== "mx-0.5").join(" ")
    : className;
}

function settledMore(element) {
  return element?.props?.children?.props?.["data-sidebar-row"] === "settled:more";
}

// Arrange the sidebar list by section. The first header after "Everything else"
// keeps the native bottom alignment of the shelves. Headers stick to the top and
// bottom of the list in section order, so every count stays visible.
export function orderSidebarSections(React, children, order) {
  const lead = [];
  const sections = new Map(sectionIds.map((id) => [id, []]));
  let current = null;
  for (const element of children.flat()) {
    if (!element) continue;
    const id = headerSections.get(element.key);
    if (id) current = id;
    if (settledMore(element)) sections.get("settled").push(element);
    else if (current) sections.get(current).push(element);
    else lead.push(element);
  }
  const result = [...lead];
  const present = order.filter((id) => {
    const [header] = sections.get(id);
    return header && headerSections.get(header.key) === id;
  });
  let alignNext = false;
  for (const id of order) {
    const items = sections.get(id);
    if (!items.length) continue;
    const [header, ...rows] = items;
    const position = present.indexOf(id);
    if (position < 0) {
      result.push(...items);
      continue;
    }
    const className = [
      withoutAuto(header.props.className),
      alignNext ? "mt-auto" : "",
      "t3-section-sticky",
      `t3-sticky-top-${position}`,
      `t3-sticky-bottom-${present.length - 1 - position}`,
    ].filter(Boolean).join(" ");
    result.push(React.cloneElement(header, { className }), ...rows);
    alignNext = id === "everything";
  }
  return result;
}
