/**
 * Bridge between the t3-infinity web frontend and the native T3 Infinity
 * Android WebView shell (`window.T3InfinityAndroid` WebMessageListener).
 *
 * Pure no-op on desktop and standard mobile browsers where the native
 * WebMessageListener object is absent.
 */

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const RGB_RE = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9.]+))?\s*\)$/;
const VALID_NOTIFICATION_KINDS = new Set([
  "needs_input",
  "question",
  "approval",
  "input",
  "error",
  "activity",
]);

export function getAndroidBridge(win = globalThis.window) {
  const bridge = win?.T3InfinityAndroid;
  if (!bridge || typeof bridge !== "object" || typeof bridge.postMessage !== "function") {
    return null;
  }
  return bridge;
}

export function isAndroidShell(win = globalThis.window) {
  return getAndroidBridge(win) !== null;
}

function postAndroidMessage(payload, win = globalThis.window) {
  const bridge = getAndroidBridge(win);
  if (!bridge) return false;
  try {
    bridge.postMessage(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function parseCssColorToHex(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (HEX_COLOR_RE.test(trimmed)) return trimmed.toLowerCase();
  const rgbMatch = RGB_RE.exec(trimmed);
  if (!rgbMatch) return null;
  const alpha = rgbMatch[4] !== undefined ? Number(rgbMatch[4]) : 1;
  if (!Number.isFinite(alpha) || alpha === 0) return null;
  const channels = [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  if (channels.some((c) => !Number.isFinite(c) || c < 0 || c > 255)) return null;
  return (
    "#" +
    channels
      .map((c) => Math.round(c).toString(16).padStart(2, "0"))
      .join("")
  );
}

export function isDarkHex(hexColor) {
  if (typeof hexColor !== "string" || !HEX_COLOR_RE.test(hexColor.trim())) return true;
  const clean = hexColor.trim().slice(1);
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance < 128;
}

export function signalAndroidBridgeReady(win = globalThis.window) {
  return postAndroidMessage({ type: "bridge_ready" }, win);
}

export function syncAndroidTheme(hexColor, isDark = true, win = globalThis.window) {
  const cleaned = typeof hexColor === "string" ? hexColor.trim() : "";
  if (!HEX_COLOR_RE.test(cleaned)) return false;
  return postAndroidMessage(
    {
      type: "set_theme_color",
      hexColor: cleaned,
      isDark: Boolean(isDark),
    },
    win,
  );
}

export function syncAndroidMetadata({ groups = [], threads = [] } = {}, win = globalThis.window) {
  const cleanScopes = (list) =>
    (Array.isArray(list) ? list : [])
      .map((item) => ({
        id: typeof item?.id === "string" ? item.id.trim() : "",
        name: typeof item?.name === "string" ? item.name.trim() : "",
      }))
      .filter((item) => item.id && item.name);

  return postAndroidMessage(
    {
      type: "sync_metadata",
      groups: cleanScopes(groups),
      threads: cleanScopes(threads),
    },
    win,
  );
}

export function normaliseNotificationKind(kind) {
  if (typeof kind !== "string") return "activity";
  const cleaned = kind.trim().toLowerCase();
  if (VALID_NOTIFICATION_KINDS.has(cleaned)) return cleaned;
  if (cleaned === "widget_attention") return "needs_input";
  return "activity";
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
  const cleanThreadId = typeof threadId === "string" ? threadId.trim() : "";
  const cleanEnv = typeof environmentId === "string" ? environmentId.trim() : "";
  const cleanKey =
    (typeof threadKey === "string" ? threadKey.trim() : "") ||
    (cleanEnv && cleanThreadId ? `${cleanEnv}:${cleanThreadId}` : cleanThreadId);
  if (!cleanThreadId || !cleanKey) return false;

  const payload = {
    type: "notify",
    threadKey: cleanKey,
    threadId: cleanThreadId,
    title: typeof title === "string" ? title.trim() : "",
    body: typeof body === "string" ? body.trim() : "",
    kind: normaliseNotificationKind(kind),
  };
  if (cleanEnv) payload.environmentId = cleanEnv;
  const cleanGroupId = typeof groupId === "string" ? groupId.trim() : "";
  const cleanGroupName = typeof groupName === "string" ? groupName.trim() : "";
  if (cleanGroupId) payload.groupId = cleanGroupId;
  if (cleanGroupName) payload.groupName = cleanGroupName;

  return postAndroidMessage(payload, win);
}

export function clearAndroidThreadNotification(threadKey, win = globalThis.window) {
  const cleanKey = typeof threadKey === "string" ? threadKey.trim() : "";
  if (!cleanKey) return false;
  return postAndroidMessage(
    {
      type: "clear_thread_notifications",
      threadKey: cleanKey,
    },
    win,
  );
}

export function openAndroidNotificationSettings(
  { scopeType = "", scopeId = "", scopeName = "" } = {},
  win = globalThis.window,
) {
  const payload = { type: "open_notification_settings" };
  const cleanType = typeof scopeType === "string" ? scopeType.trim() : "";
  const cleanId = typeof scopeId === "string" ? scopeId.trim() : "";
  const cleanName = typeof scopeName === "string" ? scopeName.trim() : "";
  if (cleanType) payload.scopeType = cleanType;
  if (cleanId) payload.scopeId = cleanId;
  if (cleanName) payload.scopeName = cleanName;
  return postAndroidMessage(payload, win);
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

/**
 * React hook wired into the main T3 sidebar to synchronize theme, sidebar
 * groups/threads, pending notifications, and deep-link navigation with the
 * native Android shell. Strict no-op outside the Android WebView shell.
 */
export function useAndroidShellBridge(
  React,
  {
    threads = null,
    pendingRequests = [],
    customGroups = [],
    customGroupThreads = null,
    activeThreadKey = null,
    getKey = null,
    onOpenThread = null,
    win = globalThis.window,
  } = {},
) {
  const openThreadRef = React.useRef(onOpenThread);
  openThreadRef.current = onOpenThread;
  const lastMetadataSigRef = React.useRef("");
  const seenPendingRef = React.useRef(null);

  React.useEffect(() => {
    if (!isAndroidShell(win)) return;
    const unregister = registerAndroidDeepLinkHandler(
      (target) => Boolean(openThreadRef.current?.(target)),
      win,
    );
    signalAndroidBridgeReady(win);
    return unregister;
  }, [win]);

  React.useEffect(() => {
    if (!isAndroidShell(win) || !win?.document?.documentElement) return;
    const doc = win.document;
    const pushTheme = () => {
      const style = win.getComputedStyle?.(doc.body || doc.documentElement);
      const rootStyle = win.getComputedStyle?.(doc.documentElement);
      const hex =
        parseCssColorToHex(style?.backgroundColor) ||
        parseCssColorToHex(rootStyle?.backgroundColor) ||
        "#000000";
      syncAndroidTheme(hex, isDarkHex(hex), win);
    };
    pushTheme();
    if (typeof win.MutationObserver !== "function") return;
    const observer = new win.MutationObserver(pushTheme);
    observer.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme-id", "data-theme"],
    });
    return () => observer.disconnect();
  }, [win]);

  React.useEffect(() => {
    if (!isAndroidShell(win)) return;
    const groupsPayload = (Array.isArray(customGroups) ? customGroups : [])
      .map((g) => ({
        id: typeof g?.id === "string" ? g.id.trim() : "",
        name: typeof g?.name === "string" ? g.name.trim() : "",
      }))
      .filter((g) => g.id && g.name);

    const threadEntries =
      threads instanceof Map
        ? [...threads.entries()]
        : Array.isArray(threads)
          ? threads.map((th) => [typeof getKey === "function" ? getKey(th) : th?.id, th])
          : [];
    const threadsPayload = threadEntries
      .map(([key, th]) => ({
        id: typeof key === "string" ? key.trim() : "",
        name: typeof th?.title === "string" ? th.title.trim() : "",
      }))
      .filter((t) => t.id && t.name);

    const sig = JSON.stringify([groupsPayload, threadsPayload]);
    if (sig === lastMetadataSigRef.current) return;
    lastMetadataSigRef.current = sig;
    syncAndroidMetadata({ groups: groupsPayload, threads: threadsPayload }, win);
  }, [customGroups, threads, getKey, win]);

  React.useEffect(() => {
    if (!isAndroidShell(win)) return;
    if (typeof activeThreadKey === "string" && activeThreadKey.trim()) {
      clearAndroidThreadNotification(activeThreadKey.trim(), win);
    }
  }, [activeThreadKey, win]);

  React.useEffect(() => {
    if (!isAndroidShell(win)) return;
    const requests = Array.isArray(pendingRequests) ? pendingRequests : [];
    const currentKeys = new Set();

    const groupByThreadKey = new Map();
    if (customGroupThreads instanceof Map && Array.isArray(customGroups)) {
      const groupNameById = new Map(customGroups.map((g) => [g.id, g.name]));
      for (const [groupId, entries] of customGroupThreads.entries()) {
        const groupName = groupNameById.get(groupId) || "";
        for (const entry of Array.isArray(entries) ? entries : []) {
          if (entry?.key) groupByThreadKey.set(entry.key, { groupId, groupName });
        }
      }
    }

    const prevSeen = seenPendingRef.current;
    for (const req of requests) {
      const envId = typeof req?.ref?.environmentId === "string" ? req.ref.environmentId.trim() : "";
      const threadId = typeof req?.ref?.threadId === "string" ? req.ref.threadId.trim() : "";
      const threadKey =
        (typeof req?.threadKey === "string" && req.threadKey.trim()) ||
        (envId && threadId ? `${envId}:${threadId}` : threadId);
      if (!threadKey || !threadId) continue;
      const reqId = typeof req?.id === "string" && req.id.trim() ? req.id.trim() : req?.kind || "pending";
      const dedupeKey = `${threadKey}::${reqId}`;
      currentKeys.add(dedupeKey);

      if (prevSeen !== null && !prevSeen.has(dedupeKey) && threadKey !== activeThreadKey) {
        const threadObj = threads instanceof Map ? threads.get(threadKey) : null;
        const groupInfo = groupByThreadKey.get(threadKey) || null;
        const title =
          (typeof threadObj?.title === "string" && threadObj.title.trim()) ||
          (typeof req?.title === "string" && req.title.trim()) ||
          "T3 Infinity";
        const body =
          (typeof req?.label === "string" && req.label.trim()) ||
          (req?.kind === "approval" ? "Approval required" : "Input required");
        notifyAndroidThread(
          {
            threadKey,
            threadId,
            environmentId: envId || null,
            title,
            body,
            kind: req?.kind || "needs_input",
            groupId: groupInfo?.groupId || null,
            groupName: groupInfo?.groupName || null,
          },
          win,
        );
      }
    }
    seenPendingRef.current = currentKeys;
  }, [pendingRequests, threads, customGroups, customGroupThreads, activeThreadKey, win]);
}
