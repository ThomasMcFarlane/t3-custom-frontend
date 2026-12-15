// Browser storage keeps the order local to this desktop profile and its environment.
const listeners = new Set();
const prefix = "t3code:sidebar:provider-order:";
const empty = Object.freeze([]);
const cache = new Map();

function orderPreference(environmentId) {
  let raw;
  try {
    raw = localStorage.getItem(prefix + environmentId);
  } catch {
    return empty;
  }
  const cached = cache.get(environmentId);
  if (cached?.raw === raw) return cached.order;
  let order = empty;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) order = parsed.filter(id => typeof id === "string");
  } catch {
    // A missing or malformed preference uses the release order.
  }
  cache.set(environmentId, { raw, order });
  return order;
}

function subscribe(listener) {
  listeners.add(listener);
  const onStorage = event => {
    if (event.key === null || event.key.startsWith(prefix)) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useTrialProviderOrder(React, environmentId) {
  return React.useSyncExternalStore(subscribe, () => orderPreference(environmentId), () => empty);
}

export function trialOrderProviders(providers, order) {
  if (order.length === 0) return providers;
  const rank = new Map(order.map((id, index) => [id, index]));
  return providers.toSorted((left, right) =>
    (rank.get(left.instanceId) ?? order.length) - (rank.get(right.instanceId) ?? order.length));
}

function moveProvider(environmentId, rows, index, offset) {
  const ids = rows.map(row => row.instanceId);
  // Keep a preference when a provider is temporarily absent from this settings view.
  const displayIds = new Set(ids);
  const remaining = orderPreference(environmentId).filter(id => !displayIds.has(id));
  const target = index + offset;
  [ids[index], ids[target]] = [ids[target], ids[index]];
  try {
    localStorage.setItem(prefix + environmentId, JSON.stringify([...ids, ...remaining]));
  } catch {
    return;
  }
  for (const listener of listeners) listener();
}

export function trialProviderSettingsRow(jsx, environmentId, rows, row, index, label, render) {
  const button = (direction, offset, icon) => jsx.jsx("button", {
    type: "button",
    className: "size-6 rounded text-muted-foreground hover:bg-muted focus-visible:ring-2 disabled:opacity-25",
    disabled: index + offset < 0 || index + offset >= rows.length,
    "aria-label": `Move ${label} ${direction}`,
    title: `Move ${label} ${direction}`,
    onClick: () => moveProvider(environmentId, rows, index, offset),
    children: icon,
  });
  return jsx.jsxs("div", {
    className: "flex items-center",
    children: [
      jsx.jsx("div", { className: "min-w-0 flex-1", children: render(row, "list") }),
      jsx.jsxs("div", { className: "flex shrink-0 items-center pe-2", children: [
        button("up", -1, "↑"), button("down", 1, "↓"),
      ] }),
    ],
  }, row.instanceId);
}
