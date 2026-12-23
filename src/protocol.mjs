// Wire format from packages/shared/src/devProxy.ts at T3 commit 561a03aee5f1a6ce9889d5f455a1261ee071ce4f.
export const challengeHeader = "x-t3code-desktop-frontend";
export const keyHeader = "x-t3code-frontend-key";
export const proofHeader = "x-t3code-frontend-proof";
export const watchPath = "/@t3code/desktop-frontend";
export const keyType = "ml-dsa-44";
export const heartbeatMs = 15_000;
export const maxAssetBytes = 64 * 1024 * 1024;
const backendPaths = ["/api", "/oauth", "/.well-known", "/ws", "/mcp"];

export function isBackendPath(path) {
  return backendPaths.some((prefix) => path === prefix || path.startsWith(prefix + "/"));
}

export function parseFrontendHosts(raw) {
  if (typeof raw !== "string") return [];
  const hosts = [];
  const seen = new Set();
  for (const part of raw.split(",")) {
    const normalized = part.trim().toLowerCase();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    hosts.push(normalized);
  }
  return hosts;
}

export function proof(challenge, instance, url, status, type, digest) {
  return Buffer.from(JSON.stringify(["t3code-frontend-v1", challenge, instance, url, status, type, digest]));
}
