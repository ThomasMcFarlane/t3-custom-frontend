/**
 * Preserve active or retryable voice input sessions across transient server
 * reconnects when `disabled` flips true or `prepared` temporarily turns null.
 */

export const ACTIVE_VOICE_PHASES = new Set([
  "preparing",
  "recording",
  "transcribing",
  "post-processing",
]);

export const VOICE_ACTIVE_REGISTRY_KEY = Symbol.for("t3.custom.hasActiveVoiceSession");

const pendingDisposeCleanups = new WeakMap();
const trackedSessionMaps = new Set();

export function hasActiveVoiceSession(sessionMaps = trackedSessionMaps) {
  for (const sessions of sessionMaps) {
    if (!sessions || typeof sessions.keys !== "function") continue;
    for (const session of sessions.keys()) {
      if (shouldPreserveVoiceSession(session)) return true;
    }
  }
  return false;
}

export function getActiveVoiceSessionPhases(sessionMaps = trackedSessionMaps) {
  const phases = [];
  for (const sessions of sessionMaps) {
    if (!sessions || typeof sessions.keys !== "function") continue;
    for (const session of sessions.keys()) {
      if (shouldPreserveVoiceSession(session)) {
        phases.push(session?.state?.phase ?? "active");
      }
    }
  }
  return phases;
}

export function resetTrackedVoiceSessionsForTests() {
  trackedSessionMaps.clear();
}

globalThis[VOICE_ACTIVE_REGISTRY_KEY] = () => hasActiveVoiceSession();

export function isVoiceSessionActive(session) {
  const phase = session?.state?.phase;
  return typeof phase === "string" && ACTIVE_VOICE_PHASES.has(phase);
}

export function isRetryableVoiceError(session) {
  return (
    session?.state?.phase === "error" &&
    session?.state?.errorCode === "transcription-failed"
  );
}

export function shouldPreserveVoiceSession(session, ownerKey) {
  if (!session || session.disposed) return false;
  if (ownerKey !== undefined && session.ownerKey !== ownerKey) return false;
  return isVoiceSessionActive(session) || isRetryableVoiceError(session);
}

export function matchesVoiceDestination(sessionKey, key, { checkOnDevice = true } = {}) {
  return (
    sessionKey.grantId === key.grantId &&
    sessionKey.cloudProvider === key.cloudProvider &&
    sessionKey.cloudModel === key.cloudModel &&
    (!checkOnDevice || Boolean(sessionKey.onDevice) === Boolean(key.onDevice))
  );
}

export function matchVoiceSession(session, key) {
  if (!matchesVoiceDestination(session.key, key)) return false;
  if (session.key.prepared === key.prepared) return true;
  if (!key.onDevice && shouldPreserveVoiceSession(session)) return true;
  return false;
}

function notifyListeners(listeners) {
  for (const listener of listeners) listener();
}

function clearPendingDispose(session) {
  const unsubscribe = pendingDisposeCleanups.get(session);
  if (!unsubscribe) return;
  pendingDisposeCleanups.delete(session);
  unsubscribe();
}

function disposeSession(sessions, listeners, session) {
  clearPendingDispose(session);
  if (!sessions.has(session)) return;
  sessions.delete(session);
  session.dispose();
  notifyListeners(listeners);
}

export function selectVoiceSession(sessions, key, ready) {
  if (!key) return null;
  if (ready) {
    for (const session of sessions.keys()) {
      if (matchVoiceSession(session, key)) return session;
    }
    return null;
  }
  if (key.grantId == null) return null;
  for (const session of sessions.keys()) {
    if (
      matchesVoiceDestination(session.key, key, { checkOnDevice: false }) &&
      shouldPreserveVoiceSession(session)
    ) {
      return session;
    }
  }
  return null;
}

export function acquireVoiceSession(sessions, listeners, key, createSession) {
  trackedSessionMaps.add(sessions);
  let session = null;
  for (const existing of sessions.keys()) {
    if (matchVoiceSession(existing, key)) {
      session = existing;
      break;
    }
  }
  if (session) {
    clearPendingDispose(session);
    if (!key.onDevice && key.prepared != null) {
      session.key.prepared = key.prepared;
    }
  } else {
    session = createSession(key);
  }

  sessions.set(session, (sessions.get(session) ?? 0) + 1);
  notifyListeners(listeners);

  let released = false;
  return () => {
    if (released) return;
    released = true;

    const remaining = (sessions.get(session) ?? 1) - 1;
    if (remaining > 0) {
      sessions.set(session, remaining);
      return;
    }

    if (shouldPreserveVoiceSession(session)) {
      if (!session.key.onDevice) {
        session.key.prepared = null;
      }
      sessions.set(session, 0);
      if (!pendingDisposeCleanups.has(session) && typeof session.subscribe === "function") {
        const unsubscribe = session.subscribe(() => {
          if ((sessions.get(session) ?? 0) === 0 && !shouldPreserveVoiceSession(session)) {
            disposeSession(sessions, listeners, session);
          }
        });
        pendingDisposeCleanups.set(session, unsubscribe);
      }
      return;
    }

    disposeSession(sessions, listeners, session);
  };
}
