/**
 * Lightweight bridge between the t3-infinity web frontend and the native
 * T3 Infinity Android WebView shell (`window.T3InfinityAndroid`).
 *
 * Pure no-op on desktop and standard mobile browsers where the native bridge
 * object is absent.
 */

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function getAndroidBridge(win = globalThis.window) {
  const bridge = win?.T3InfinityAndroid;
  if (!bridge || typeof bridge !== "object") return null;
  return bridge;
}

export function isAndroidShell(win = globalThis.window) {
  return getAndroidBridge(win) !== null;
}

export function syncAndroidTheme(hexColor, isDark = true, win = globalThis.window) {
  const bridge = getAndroidBridge(win);
  if (!bridge || typeof bridge.setThemeColor !== "function") return false;
  const cleaned = typeof hexColor === "string" ? hexColor.trim() : "";
  if (!HEX_COLOR_RE.test(cleaned)) return false;
  try {
    bridge.setThemeColor(cleaned, Boolean(isDark));
    return true;
  } catch {
    return false;
  }
}

export function syncAndroidMetadata({ groups = [], threads = [] } = {}, win = globalThis.window) {
  const bridge = getAndroidBridge(win);
  if (!bridge || typeof bridge.syncMetadata !== "function") return false;
  const cleanScopes = (list) =>
    (Array.isArray(list) ? list : [])
      .map((item) => ({
        id: typeof item?.id === "string" ? item.id.trim() : "",
        name: typeof item?.name === "string" ? item.name.trim() : "",
      }))
      .filter((item) => item.id && item.name)
      .slice(0, 150);

  try {
    bridge.syncMetadata(
      JSON.stringify({
        groups: cleanScopes(groups),
        threads: cleanScopes(threads),
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export function notifyAndroidThread(
  {
    threadKey = "",
    threadId = "",
    environmentId = null,
    title = "",
    body = "",
    kind = "activity",
    groupId = null,
    groupName = null,
  } = {},
  win = globalThis.window,
) {
  const bridge = getAndroidBridge(win);
  if (!bridge || typeof bridge.notify !== "function") return false;
  const cleanThreadId = typeof threadId === "string" ? threadId.trim() : "";
  const cleanEnv = typeof environmentId === "string" ? environmentId.trim() : "";
  const cleanKey =
    (typeof threadKey === "string" ? threadKey.trim() : "") ||
    (cleanEnv && cleanThreadId ? `${cleanEnv}:${cleanThreadId}` : cleanThreadId);
  if (!cleanThreadId || !cleanKey) return false;

  try {
    return Boolean(
      bridge.notify(
        JSON.stringify({
          threadKey: cleanKey,
          threadId: cleanThreadId,
          environmentId: cleanEnv || null,
          title: typeof title === "string" ? title.trim() : "",
          body: typeof body === "string" ? body.trim() : "",
          kind: kind === "needs_input" ? "needs_input" : "activity",
          groupId: typeof groupId === "string" && groupId.trim() ? groupId.trim() : null,
          groupName: typeof groupName === "string" && groupName.trim() ? groupName.trim() : null,
        }),
      ),
    );
  } catch {
    return false;
  }
}

export function clearAndroidThreadNotification(threadKey, win = globalThis.window) {
  const bridge = getAndroidBridge(win);
  if (!bridge || typeof bridge.clearThreadNotifications !== "function") return false;
  const cleanKey = typeof threadKey === "string" ? threadKey.trim() : "";
  if (!cleanKey) return false;
  try {
    bridge.clearThreadNotifications(cleanKey);
    return true;
  } catch {
    return false;
  }
}

export function openAndroidNotificationSettings(
  { scopeType = "", scopeId = "", scopeName = "" } = {},
  win = globalThis.window,
) {
  const bridge = getAndroidBridge(win);
  if (!bridge || typeof bridge.openNotificationSettings !== "function") return false;
  try {
    bridge.openNotificationSettings(
      typeof scopeType === "string" ? scopeType.trim() : "",
      typeof scopeId === "string" ? scopeId.trim() : "",
      typeof scopeName === "string" ? scopeName.trim() : "",
    );
    return true;
  } catch {
    return false;
  }
}

export function registerAndroidDeepLinkHandler(onOpenThread, win = globalThis.window) {
  if (!win || typeof onOpenThread !== "function") return () => {};
  const handler = (payload) => {
    if (!payload || typeof payload !== "object") return false;
    const threadId = typeof payload.threadId === "string" ? payload.threadId.trim() : "";
    if (!threadId) return false;
    const environmentId =
      typeof payload.environmentId === "string" && payload.environmentId.trim()
        ? payload.environmentId.trim()
        : null;
    const threadKey =
      typeof payload.threadKey === "string" && payload.threadKey.trim()
        ? payload.threadKey.trim()
        : environmentId
          ? `${environmentId}:${threadId}`
          : threadId;
    return Boolean(onOpenThread({ threadId, environmentId, threadKey }));
  };
  win.__t3InfinityOpenThread = handler;
  return () => {
    if (win.__t3InfinityOpenThread === handler) {
      delete win.__t3InfinityOpenThread;
    }
  };
}
