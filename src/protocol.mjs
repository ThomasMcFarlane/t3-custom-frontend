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

export function proof(challenge, instance, url, status, type, digest) {
  return Buffer.from(JSON.stringify(["t3code-frontend-v1", challenge, instance, url, status, type, digest]));
}

export function parseComposerEmbeds(raw) {
  let list = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      list = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const embeds = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const rawUrl = typeof item.url === "string" ? item.url.trim() : "";
    if (!id || !rawUrl || seen.has(id)) continue;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      seen.add(id);
      embeds.push({ id, url: parsed.href });
    } catch {
      continue;
    }
  }
  return embeds;
}
