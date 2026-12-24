import { afterEach, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({ APP_VARIANT: process.env.APP_VARIANT }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "dev.dynacom.t3infinity", "T3 Infinity"],
  ["production", "dev.dynacom.t3infinity", "T3 Infinity"],
  ["preview", "dev.dynacom.t3infinity.preview", "T3 Infinity Preview"],
  ["development", "dev.dynacom.t3infinity.dev", "T3 Infinity Dev"],
])(
  "keeps the T3 Infinity iOS and Android identifiers for APP_VARIANT=%j",
  async (value, identifier, appName) => {
    const config = await loadConfig(value);
    expect(config.name).toBe(appName);
    expect(config.ios?.bundleIdentifier).toBe(identifier);
    expect(config.android?.package).toBe(identifier);
    expect(config.updates?.enabled).toBe(false);
    expect(config.android?.intentFilters?.[0]?.data).toEqual([
      { scheme: "https", host: "t3.hq0.dynacom.dev", pathPrefix: "/threads/" },
      { scheme: "https", host: "t3.dynacom.dev", pathPrefix: "/threads/" },
    ]);
  },
);
