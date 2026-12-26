import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { connect as connectNet, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  challengeHeader,
  keyType,
  proof,
  proofHeader,
} from "../src/protocol.mjs";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));

function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

async function withServer(extraEnv, run) {
  const workDir = mkdtempSync(join(tmpdir(), "t3-infinity-server-test-"));
  let serverProc;
  try {
    const clientDir = join(workDir, "client");
    mkdirSync(clientDir, { recursive: true });
    const html = "<!doctype html><html><body>ok</body></html>\n";
    writeFileSync(join(clientDir, "index.html"), html);
    const digest = createHash("sha256").update(html).digest("hex");
    writeFileSync(
      join(workDir, "assets.json"),
      JSON.stringify([["index.html", Buffer.byteLength(html), digest]]),
    );

    const { privateKey, publicKey } = generateKeyPairSync(keyType);
    const keyFile = join(workDir, "signing-key.b64");
    writeFileSync(
      keyFile,
      privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    );

    const frontendPort = await freePort();
    const metricsPort = await freePort();
    const frontendHost = `127.0.0.1:${frontendPort}`;

    const env = {
      ...process.env,
      ASSET_DIR: workDir,
      DRAIN_GRACE_MS: "0",
      FRONTEND_HOST: frontendHost,
      FRONTEND_PORT: String(frontendPort),
      METRICS_PORT: String(metricsPort),
      SIGNING_KEY_FILE: keyFile,
      T3_INFINITY_CONFIG_FILE: join(workDir, "nonexistent-config.json"),
      ...extraEnv(workDir),
    };
    delete env.T3_INFINITY_DEFAULT_WIDGETS;
    const overrides = extraEnv(workDir);
    if (Object.hasOwn(overrides, "T3_INFINITY_DEFAULT_WIDGETS")) {
      env.T3_INFINITY_DEFAULT_WIDGETS = overrides.T3_INFINITY_DEFAULT_WIDGETS;
    }

    let stderr = "";
    serverProc = spawn(process.execPath, [join(rootDir, "src/server.mjs")], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    await new Promise((resolveReady, rejectReady) => {
      let stdout = "";
      const timer = setTimeout(() => {
        rejectReady(new Error(`Server startup timeout. stderr=${stderr}`));
      }, 10_000);
      serverProc.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
        if (stdout.includes("T3 Desktop frontend fingerprint:")) {
          clearTimeout(timer);
          resolveReady();
        }
      });
      serverProc.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });
      serverProc.once("exit", (code) => {
        clearTimeout(timer);
        rejectReady(new Error(`Server exited early (${code}): ${stderr}`));
      });
    });

    await run({
      baseUrl: `http://127.0.0.1:${frontendPort}`,
      metricsUrl: `http://127.0.0.1:${metricsPort}`,
      frontendHost,
      frontendPort,
      metricsPort,
      serverProc,
      publicKey,
      workDir,
      getStderr: () => stderr,
    });
  } finally {
    if (serverProc && serverProc.exitCode === null && serverProc.signalCode === null) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => serverProc.once("exit", r));
    }
    rmSync(workDir, { recursive: true, force: true });
  }
}

test("GET /t3-infinity-version.json returns signed 200 with instance hash", async () => {
  await withServer(() => ({}), async ({ baseUrl, publicKey }) => {
    const challenge = "aabbccddeeff00112233445566778899";
    const res = await fetch(`${baseUrl}/t3-infinity-version.json`, {
      headers: { [challengeHeader]: challenge },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(res.headers.get("cache-control"), "no-store");

    const bodyText = await res.text();
    const parsed = JSON.parse(bodyText);
    const instance = res.headers.get(challengeHeader);
    assert.equal(parsed.version, instance);
    assert.match(parsed.version, /^[a-f0-9]{64}$/);

    const sig = Buffer.from(res.headers.get(proofHeader), "base64url");
    const bodyDigest = createHash("sha256").update(bodyText, "utf8").digest("hex");
    assert.equal(
      verify(
        null,
        proof(challenge, instance, "/t3-infinity-version.json", 200, "application/json; charset=utf-8", bodyDigest),
        publicKey,
        sig,
      ),
      true,
    );
  });
});

test("mo-nfr1m4 F3: /t3-infinity-version.json returns embedded build version from index.html when present", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "t3-infinity-version-meta-test-"));
  let serverProc;
  try {
    const clientDir = join(workDir, "client");
    mkdirSync(clientDir, { recursive: true });
    const embeddedVersion = "deadbeef0123456789abcdef0123456789abcdef0123456789abcdef01234567";
    const html = `<!doctype html><html><head><meta name="t3-infinity-build-version" content="${embeddedVersion}"></head><body>ok</body></html>\n`;
    writeFileSync(join(clientDir, "index.html"), html);
    const digest = createHash("sha256").update(html).digest("hex");
    writeFileSync(
      join(workDir, "assets.json"),
      JSON.stringify([["index.html", Buffer.byteLength(html), digest]]),
    );

    const { privateKey } = generateKeyPairSync(keyType);
    const keyFile = join(workDir, "signing-key.b64");
    writeFileSync(
      keyFile,
      privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    );

    const frontendPort = await freePort();
    const metricsPort = await freePort();
    const webPort = await freePort();
    serverProc = spawn(process.execPath, [join(rootDir, "src/server.mjs")], {
      env: {
        ...process.env,
        ASSET_DIR: workDir,
        DRAIN_GRACE_MS: "0",
        FRONTEND_HOST: `127.0.0.1:${frontendPort}`,
        FRONTEND_PORT: String(frontendPort),
        METRICS_PORT: String(metricsPort),
        WEB_PORT: String(webPort),
        SIGNING_KEY_FILE: keyFile,
        T3_INFINITY_CONFIG_FILE: join(workDir, "nonexistent-config.json"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await new Promise((resolveReady, rejectReady) => {
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => rejectReady(new Error(`Server startup timeout: ${stderr}`)), 10_000);
      serverProc.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
        if (stdout.includes("T3 Infinity web frontend listening on port")) {
          clearTimeout(timer);
          resolveReady();
        }
      });
      serverProc.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
      serverProc.once("exit", (code) => {
        clearTimeout(timer);
        rejectReady(new Error(`Server exited early (${code}): ${stderr}`));
      });
    });

    const webRes = await fetch(`http://127.0.0.1:${webPort}/t3-infinity-version.json`);
    assert.equal(webRes.status, 200);
    assert.deepEqual(await webRes.json(), { version: embeddedVersion });

    const desktopRes = await fetch(`http://127.0.0.1:${frontendPort}/t3-infinity-version.json`, {
      headers: { [challengeHeader]: "aabbccddeeff00112233445566778899" },
    });
    assert.equal(desktopRes.status, 200);
    assert.deepEqual(await desktopRes.json(), { version: embeddedVersion });
    assert.notEqual(desktopRes.headers.get(challengeHeader), embeddedVersion);
  } finally {
    if (serverProc && serverProc.exitCode === null && serverProc.signalCode === null) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => serverProc.once("exit", r));
    }
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("GET /t3-infinity-config.json returns signed 200 empty defaultWidgets when unconfigured", async () => {
  await withServer(() => ({}), async ({ baseUrl, publicKey }) => {
    const challenge = "11223344556677889900aabbccddeeff";
    const res = await fetch(`${baseUrl}/t3-infinity-config.json`, {
      headers: { [challengeHeader]: challenge },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(res.headers.get("cache-control"), "no-store");

    const bodyText = await res.text();
    assert.deepEqual(JSON.parse(bodyText), { defaultWidgets: [], rightPanels: [] });

    const instance = res.headers.get(challengeHeader);
    const sig = Buffer.from(res.headers.get(proofHeader), "base64url");
    const bodyDigest = createHash("sha256").update(bodyText, "utf8").digest("hex");
    assert.equal(
      verify(
        null,
        proof(challenge, instance, "/t3-infinity-config.json", 200, "application/json; charset=utf-8", bodyDigest),
        publicKey,
        sig,
      ),
      true,
    );
  });
});

test("GET /t3-infinity-config.json loads T3_INFINITY_CONFIG_FILE, merges T3_INFINITY_DEFAULT_WIDGETS, and blocks unsafe URLs", async () => {
  await withServer(
    (workDir) => {
      const cfgPath = join(workDir, "config.json");
      writeFileSync(
        cfgPath,
        JSON.stringify({
          defaultWidgets: [
            {
              widgetId: "board-dock",
              kind: "url",
              title: "File Board",
              url: "https://widgets.example.com/dock?scope={scope}&project={project}",
              attentionFeed: "https://widgets.example.com/feed",
              defaultCollapsed: false,
              scopes: ["inbox", "project", "thread"],
            },
            {
              widgetId: "file-only",
              kind: "url",
              title: "Status",
              url: "https://status.example.com/bar",
              scopes: ["project"],
            },
            {
              widgetId: "xss-url",
              kind: "url",
              title: "Bad JS",
              url: "javascript:alert(1)",
            },
            {
              widgetId: "data-url",
              kind: "url",
              title: "Bad Data",
              url: "data:text/html,<script>alert(1)</script>",
            },
            {
              widgetId: "bad-feed",
              kind: "url",
              title: "Bad Feed",
              url: "https://ok.example.com/dock",
              attentionFeed: "javascript:alert(2)",
            },
          ],
        }),
      );
      return {
        T3_INFINITY_CONFIG_FILE: cfgPath,
        T3_INFINITY_DEFAULT_WIDGETS: JSON.stringify([
          {
            widgetId: "board-dock",
            kind: "url",
            title: "Env Board Override",
            url: "https://widgets.example.com/dock-v2?scope={scope}&thread={threadId}",
            attentionFeed: "https://widgets.example.com/feed-v2",
            defaultCollapsed: true,
          },
          {
            widgetId: "env-extra",
            kind: "url",
            title: "Env Extra",
            url: "http://127.0.0.1:4100/panel",
          },
        ]),
      };
    },
    async ({ baseUrl }) => {
      const res = await fetch(`${baseUrl}/t3-infinity-config.json`, {
        headers: { [challengeHeader]: "aabbccddeeff00112233445566778899" },
      });
      assert.equal(res.status, 200);
      const payload = await res.json();
      assert.deepEqual(payload, {
        rightPanels: [],
        defaultWidgets: [
          {
            widgetId: "board-dock",
            kind: "url",
            title: "Env Board Override",
            url: "https://widgets.example.com/dock-v2?scope={scope}&thread={threadId}",
            attentionFeed: "https://widgets.example.com/feed-v2",
            defaultCollapsed: true,
          },
          {
            widgetId: "file-only",
            kind: "url",
            title: "Status",
            url: "https://status.example.com/bar",
            scopes: ["project"],
          },
          {
            widgetId: "env-extra",
            kind: "url",
            title: "Env Extra",
            url: "http://127.0.0.1:4100/panel",
          },
        ],
      });
    },
  );
});

test("GET /t3-infinity-config.json falls back safely and logs warning on malformed config file", async () => {
  await withServer(
    (workDir) => {
      const cfgPath = join(workDir, "broken.json");
      writeFileSync(cfgPath, "{ not valid json");
      return {
        T3_INFINITY_CONFIG_FILE: cfgPath,
        T3_INFINITY_DEFAULT_WIDGETS: JSON.stringify({
          defaultWidgets: [
            { widgetId: "fallback", kind: "url", title: "Fallback", url: "https://fallback.example.com/dock" },
          ],
        }),
      };
    },
    async ({ baseUrl, getStderr }) => {
      const res = await fetch(`${baseUrl}/t3-infinity-config.json`, {
        headers: { [challengeHeader]: "00112233445566778899aabbccddeeff" },
      });
      assert.equal(res.status, 200);
      const payload = await res.json();
      assert.equal(payload.defaultWidgets.length, 1);
      assert.equal(payload.defaultWidgets[0].widgetId, "fallback");
      assert.match(getStderr(), /failed to load config file/i);
    },
  );
});

function runHealthProbe(args, env) {
  return new Promise((resolveProbe) => {
    const proc = spawn(process.execPath, [join(rootDir, "src/health.mjs"), ...args], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    proc.once("exit", (code) => resolveProbe({ code, stderr }));
  });
}

test("mo-cbcx5p: SIGTERM ends watches immediately, refuses late watches, flips /readyz to 503, and drains signed assets", async () => {
  await withServer(
    () => ({ DRAIN_GRACE_MS: "2500", DRAIN_FORCE_CLOSE_MS: "250" }),
    async ({ baseUrl, metricsUrl, frontendHost, frontendPort, metricsPort, serverProc }) => {
      const probeEnv = {
        ...process.env,
        POD_IP: "127.0.0.1",
        FRONTEND_HOST: frontendHost,
        FRONTEND_PORT: String(frontendPort),
        METRICS_PORT: String(metricsPort),
      };

      // Before SIGTERM: both readiness and liveness are healthy.
      assert.equal((await fetch(`${metricsUrl}/readyz`)).status, 200);
      assert.equal((await fetch(`${metricsUrl}/healthz`)).status, 200);
      assert.equal((await runHealthProbe(["--readiness"], probeEnv)).code, 0);
      assert.equal((await runHealthProbe(["--liveness"], probeEnv)).code, 0);

      // Start an SSE watch before SIGTERM so we verify it closes immediately on SIGTERM.
      const watchController = new AbortController();
      const watchRes = await fetch(`${baseUrl}/@t3code/desktop-frontend`, {
        headers: { [challengeHeader]: "11223344556677889900aabbccddeeff" },
        signal: watchController.signal,
      });
      assert.equal(watchRes.status, 200);
      const watchReader = watchRes.body.getReader();
      const firstChunk = await watchReader.read();
      assert.equal(firstChunk.done, false);

      const exitPromise = new Promise((resolveExit) => serverProc.once("exit", resolveExit));
      const sigtermAt = Date.now();
      serverProc.kill("SIGTERM");
      // Duplicate SIGTERM must be ignored rather than terminating immediately.
      serverProc.kill("SIGTERM");

      // Active watch ends promptly on SIGTERM so T3 Desktop reconnects to the surge pod.
      const endChunk = await watchReader.read();
      assert.equal(endChunk.done, true);
      assert.ok(Date.now() - sigtermAt < 1500, "existing watch should close immediately on SIGTERM");

      // Immediately after SIGTERM: /readyz and --readiness fail, late watches return 503 with Connection: close.
      assert.equal((await fetch(`${metricsUrl}/readyz`)).status, 503);
      assert.equal((await fetch(`${metricsUrl}/healthz`)).status, 200);
      const readyDuringDrain = await runHealthProbe(["--readiness"], probeEnv);
      assert.notEqual(readyDuringDrain.code, 0);

      const lateWatch = await fetch(`${baseUrl}/@t3code/desktop-frontend`, {
        headers: { [challengeHeader]: "223344556677889900aabbccddeeff11" },
      });
      assert.equal(lateWatch.status, 503);
      assert.equal(lateWatch.headers.get("connection"), "close");

      // Signed assets and invalid requests continue serving with Connection: close during drain.
      const docDuringDrain = await fetch(`${baseUrl}/`, {
        headers: { [challengeHeader]: "aabbccddeeff00112233445566778899" },
      });
      assert.equal(docDuringDrain.status, 200);
      assert.equal(docDuringDrain.headers.get("connection"), "close");
      assert.match(await docDuringDrain.text(), /<body>ok<\/body>/);

      const badDuringDrain = await fetch(`${baseUrl}/`);
      assert.equal(badDuringDrain.status, 404);
      assert.equal(badDuringDrain.headers.get("connection"), "close");

      // Drain window completes and process exits 0.
      const exitCode = await exitPromise;
      assert.equal(exitCode, 0);
    },
  );
});

test("mo-cbcx5p R2: blank DRAIN_GRACE_MS keeps default drain and stalled socket exits via SIGINT force-close", async () => {
  await withServer(
    () => ({ DRAIN_GRACE_MS: "   " }),
    async ({ baseUrl, serverProc }) => {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(serverProc.exitCode, null, "blank DRAIN_GRACE_MS must not exit immediately");
      const doc = await fetch(`${baseUrl}/`, {
        headers: { [challengeHeader]: "aabbccddeeff00112233445566778899" },
      });
      assert.equal(doc.status, 200);
      assert.equal(doc.headers.get("connection"), "close");
      await doc.text();
      serverProc.kill("SIGKILL");
      await new Promise((r) => serverProc.once("exit", r));
    },
  );

  await withServer(
    () => ({ DRAIN_GRACE_MS: "100", DRAIN_FORCE_CLOSE_MS: "150" }),
    async ({ frontendPort, frontendHost, serverProc }) => {
      // Open a raw socket with an incomplete/stalled request so closeIdleConnections alone would wait.
      const socket = connectNet(frontendPort, "127.0.0.1");
      await new Promise((resolveConnect, rejectConnect) => {
        socket.once("connect", resolveConnect);
        socket.once("error", rejectConnect);
      });
      socket.write(`GET / HTTP/1.1\r\nHost: ${frontendHost}\r\n`);

      const exitPromise = new Promise((resolveExit) => serverProc.once("exit", resolveExit));
      const startedAt = Date.now();
      serverProc.kill("SIGINT");
      const exitCode = await exitPromise;
      socket.destroy();
      assert.equal(exitCode, 0);
      assert.ok(Date.now() - startedAt < 3000, "stalled socket should be force-closed promptly");
    },
  );
});

async function withWebServer(extraEnv, run) {
  const workDir = mkdtempSync(join(tmpdir(), "t3-infinity-web-test-"));
  let serverProc;
  try {
    const clientDir = join(workDir, "client");
    mkdirSync(join(clientDir, "assets"), { recursive: true });
    const files = {
      "index.html": Buffer.from("<!doctype html><html><head><link rel=\"manifest\" href=\"/manifest.webmanifest\"></head><body>web-ok</body></html>\n"),
      "manifest.webmanifest": Buffer.from(JSON.stringify({
        name: "T3 Infinity",
        short_name: "T3",
        start_url: "/",
        display: "standalone",
        background_color: "#0b0d12",
        theme_color: "#0b0d12",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
        ],
      })),
      "icon-192.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
      "icon-512.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]),
      "assets/app-abc123.js": Buffer.from("console.log('ok');\n"),
    };
    const manifestEntries = [];
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(clientDir, name), content);
      manifestEntries.push([name, content.byteLength, createHash("sha256").update(content).digest("hex")]);
    }
    writeFileSync(join(workDir, "assets.json"), JSON.stringify(manifestEntries));

    const { privateKey } = generateKeyPairSync(keyType);
    const keyFile = join(workDir, "signing-key.b64");
    writeFileSync(
      keyFile,
      privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    );

    const frontendPort = await freePort();
    const metricsPort = await freePort();
    const webPort = await freePort();
    const frontendHost = `127.0.0.1:${frontendPort}`;
    const env = {
      ...process.env,
      ASSET_DIR: workDir,
      DRAIN_GRACE_MS: "0",
      FRONTEND_HOST: frontendHost,
      FRONTEND_PORT: String(frontendPort),
      METRICS_PORT: String(metricsPort),
      SIGNING_KEY_FILE: keyFile,
      T3_INFINITY_CONFIG_FILE: join(workDir, "nonexistent-config.json"),
      ...extraEnv({ workDir, webPort }),
    };
    delete env.T3_INFINITY_DEFAULT_WIDGETS;
    delete env.T3_INFINITY_RIGHT_PANELS;

    let stdout = "";
    let stderr = "";
    serverProc = spawn(process.execPath, [join(rootDir, "src/server.mjs")], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const waitWeb = Boolean(env.WEB_PORT && String(env.WEB_PORT).trim() !== "");
    await new Promise((resolveReady, rejectReady) => {
      const timer = setTimeout(() => {
        rejectReady(new Error(`Server startup timeout. stdout=${stdout} stderr=${stderr}`));
      }, 10_000);
      serverProc.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
        const ready = stdout.includes("T3 Desktop frontend fingerprint:") &&
          (!waitWeb || stdout.includes("T3 Infinity web frontend listening on port"));
        if (ready) {
          clearTimeout(timer);
          resolveReady();
        }
      });
      serverProc.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });
      serverProc.once("exit", (code) => {
        clearTimeout(timer);
        rejectReady(new Error(`Server exited early (${code}): ${stderr}`));
      });
    });

    await run({
      baseUrl: `http://127.0.0.1:${frontendPort}`,
      webUrl: `http://127.0.0.1:${webPort}`,
      metricsUrl: `http://127.0.0.1:${metricsPort}`,
      webPort,
      serverProc,
      stdout: () => stdout,
    });
  } finally {
    if (serverProc && serverProc.exitCode === null && serverProc.signalCode === null) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => serverProc.once("exit", r));
    }
    rmSync(workDir, { recursive: true, force: true });
  }
}

test("mo-9j3rm4: browser listener is disabled when WEB_PORT is unset", async () => {
  await withWebServer(
    () => ({ WEB_PORT: "" }),
    async ({ webUrl, stdout }) => {
      assert.doesNotMatch(stdout(), /web frontend listening/i);
      await assert.rejects(fetch(`${webUrl}/`));
    },
  );
});

test("mo-9j3rm4: browser listener serves SPA, config, manifest, icons, and assets without desktop challenge headers", async () => {
  await withWebServer(
    ({ webPort }) => ({ WEB_PORT: String(webPort) }),
    async ({ baseUrl, webUrl, metricsUrl }) => {
      // Root and index.html
      for (const path of ["/", "/index.html"]) {
        const res = await fetch(`${webUrl}${path}`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
        assert.equal(res.headers.get("cache-control"), "no-cache");
        assert.equal(res.headers.get("x-content-type-options"), "nosniff");
        assert.equal(res.headers.get("content-security-policy"), "frame-ancestors 'none'");
        assert.equal(res.headers.get("x-frame-options"), "DENY");
        assert.ok(res.headers.get("etag"), "HTML response should include ETag");
        assert.equal(res.headers.get(proofHeader), null);
        assert.match(await res.text(), /web-ok/);
      }

      // SPA fallback with Accept: text/html
      const spa = await fetch(`${webUrl}/thread/123`, {
        headers: { Accept: "text/html" },
      });
      assert.equal(spa.status, 200);
      assert.equal(spa.headers.get("content-security-policy"), "frame-ancestors 'none'");
      assert.equal(spa.headers.get("x-frame-options"), "DENY");
      assert.equal(spa.headers.get("x-content-type-options"), "nosniff");
      assert.match(await spa.text(), /web-ok/);

      // Runtime config
      const cfg = await fetch(`${webUrl}/t3-infinity-config.json`);
      assert.equal(cfg.status, 200);
      assert.equal(cfg.headers.get("content-type"), "application/json; charset=utf-8");
      assert.equal(cfg.headers.get("cache-control"), "no-store");
      assert.equal(cfg.headers.get("x-content-type-options"), "nosniff");
      assert.deepEqual(await cfg.json(), { defaultWidgets: [], rightPanels: [] });

      // Version endpoint (GET, HEAD, POST 405)
      const verGet = await fetch(`${webUrl}/t3-infinity-version.json`);
      assert.equal(verGet.status, 200);
      assert.equal(verGet.headers.get("content-type"), "application/json; charset=utf-8");
      assert.equal(verGet.headers.get("cache-control"), "no-store");
      assert.equal(verGet.headers.get("x-content-type-options"), "nosniff");
      const verBody = await verGet.json();
      assert.match(verBody.version, /^[a-f0-9]{64}$/);

      const verHead = await fetch(`${webUrl}/t3-infinity-version.json`, { method: "HEAD" });
      assert.equal(verHead.status, 200);
      assert.equal(verHead.headers.get("cache-control"), "no-store");
      assert.equal((await verHead.text()).length, 0);

      const verPost = await fetch(`${webUrl}/t3-infinity-version.json`, { method: "POST" });
      assert.equal(verPost.status, 405);

      // Manifest and icons
      const manifestRes = await fetch(`${webUrl}/manifest.webmanifest`);
      assert.equal(manifestRes.status, 200);
      assert.equal(manifestRes.headers.get("content-type"), "application/manifest+json");
      assert.equal(manifestRes.headers.get("cache-control"), "no-cache");
      assert.equal(manifestRes.headers.get("x-content-type-options"), "nosniff");
      const manifestJson = await manifestRes.json();
      assert.equal(manifestJson.display, "standalone");

      for (const icon of ["/icon-192.png", "/icon-512.png"]) {
        const iconRes = await fetch(`${webUrl}${icon}`);
        assert.equal(iconRes.status, 200);
        assert.equal(iconRes.headers.get("content-type"), "image/png");
        assert.equal(iconRes.headers.get("x-content-type-options"), "nosniff");
      }

      // Patched /assets/* files use no-cache + ETag/304 rather than immutable caching
      const assetRes = await fetch(`${webUrl}/assets/app-abc123.js`);
      assert.equal(assetRes.status, 200);
      assert.equal(assetRes.headers.get("cache-control"), "no-cache");
      assert.equal(assetRes.headers.get("x-content-type-options"), "nosniff");
      const assetEtag = assetRes.headers.get("etag");
      assert.ok(assetEtag, "asset response should include ETag");
      await assetRes.text();

      const asset304 = await fetch(`${webUrl}/assets/app-abc123.js`, {
        headers: { "If-None-Match": assetEtag },
      });
      assert.equal(asset304.status, 304);
      assert.equal(asset304.headers.get("etag"), assetEtag);
      assert.equal(asset304.headers.get("x-content-type-options"), "nosniff");
      assert.equal((await asset304.text()).length, 0);

      // HEAD works
      const headRes = await fetch(`${webUrl}/`, { method: "HEAD" });
      assert.equal(headRes.status, 200);
      assert.equal((await headRes.text()).length, 0);

      // Non-GET/HEAD rejected
      const postRes = await fetch(`${webUrl}/`, { method: "POST" });
      assert.equal(postRes.status, 405);

      // Backend paths (including percent-encoded) return 404
      for (const blocked of ["/api/foo", "/%61pi/foo", "/ws", "/oauth/callback", "/.well-known/openid-configuration", "/mcp"]) {
        const res = await fetch(`${webUrl}${blocked}`, { headers: { Accept: "text/html" } });
        assert.equal(res.status, 404, `expected 404 for ${blocked}`);
      }

      // Raw path traversal targets (unnormalized by fetch) return 404
      const webPortNum = Number(new URL(webUrl).port);
      const sendRawPath = (rawPath) => new Promise((resolveRes, rejectRes) => {
        const sock = connectNet(webPortNum, "127.0.0.1", () => {
          sock.write(`GET ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1:${webPortNum}\r\nAccept: text/html\r\nConnection: close\r\n\r\n`);
        });
        let data = "";
        sock.on("data", (chunk) => { data += chunk.toString(); });
        sock.on("end", () => resolveRes(data));
        sock.on("error", rejectRes);
      });
      for (const rawBlocked of ["/../secret", "/%2e%2e/secret", "/assets/..\\secret", "//evil.example.com/"]) {
        const rawRes = await sendRawPath(rawBlocked);
        assert.match(rawRes, /^HTTP\/1\.1 404 /, `expected 404 for raw target ${rawBlocked}`);
      }

      // Desktop listener still requires x-t3code-desktop-frontend and still serves valid signed requests
      const desktopBad = await fetch(`${baseUrl}/`);
      assert.equal(desktopBad.status, 404);
      const desktopGood = await fetch(`${baseUrl}/`, {
        headers: { [challengeHeader]: "11223344556677889900aabbccddeeff" },
      });
      assert.equal(desktopGood.status, 200);
      assert.ok(desktopGood.headers.get(proofHeader), "desktop listener must still return ML-DSA-44 proof");
      await desktopGood.text();

      // Metrics counter tracks browser requests
      const metricsText = await (await fetch(`${metricsUrl}/metrics`)).text();
      assert.match(metricsText, /t3_sidebar_requests_total\{status="200"\}/);
      assert.match(metricsText, /t3_sidebar_requests_total\{status="304"\}/);
    },
  );
});

test("mo-9j3rm4: browser listener enforces WEB_HOST when set", async () => {
  await withWebServer(
    ({ webPort }) => ({ WEB_PORT: String(webPort), WEB_HOST: "t3.dynacom.dev" }),
    async ({ webPort }) => {
      const sendRaw = (hostHeader) => new Promise((resolveRes, rejectRes) => {
        const sock = connectNet(webPort, "127.0.0.1", () => {
          sock.write(`GET / HTTP/1.1\r\nHost: ${hostHeader}\r\nConnection: close\r\n\r\n`);
        });
        let data = "";
        sock.on("data", (chunk) => { data += chunk.toString(); });
        sock.on("end", () => resolveRes(data));
        sock.on("error", rejectRes);
      });

      const okExact = await sendRaw("t3.dynacom.dev");
      assert.match(okExact, /^HTTP\/1\.1 200 /);

      const okWithPort = await sendRaw(`t3.dynacom.dev:${webPort}`);
      assert.match(okWithPort, /^HTTP\/1\.1 200 /);

      const badHost = await sendRaw("evil.example.com");
      assert.match(badHost, /^HTTP\/1\.1 404 /);

      const badVersionHost = await new Promise((resolveRes, rejectRes) => {
        const sock = connectNet(webPort, "127.0.0.1", () => {
          sock.write(`GET /t3-infinity-version.json HTTP/1.1\r\nHost: evil.example.com\r\nConnection: close\r\n\r\n`);
        });
        let data = "";
        sock.on("data", (chunk) => { data += chunk.toString(); });
        sock.on("end", () => resolveRes(data));
        sock.on("error", rejectRes);
      });
      assert.match(badVersionHost, /^HTTP\/1\.1 404 /);

      for (const tricky of ["t3.dynacom.dev.evil.com", "user@t3.dynacom.dev", "t3.dynacom.dev:abc"]) {
        const res = await sendRaw(tricky);
        assert.match(res, /^HTTP\/1\.1 404 /, `expected 404 for Host: ${tricky}`);
      }
    },
  );
});

test("mo-9j3rm4: invalid WEB_PORT fails fast instead of silently disabling listener", async () => {
  for (const invalid of ["65536", "0", "1e3", "5174abc"]) {
    await assert.rejects(
      withWebServer(() => ({ WEB_PORT: invalid }), async () => {}),
      /Invalid WEB_PORT value/,
      `expected startup failure for WEB_PORT=${invalid}`,
    );
  }
});

test("mo-9j3rm4: web listener sets Connection: close during SIGTERM drain and exits 0", async () => {
  await withWebServer(
    ({ webPort }) => ({ WEB_PORT: String(webPort), DRAIN_GRACE_MS: "1500", DRAIN_FORCE_CLOSE_MS: "200" }),
    async ({ webUrl, serverProc }) => {
      const exitPromise = new Promise((resolveExit) => serverProc.once("exit", resolveExit));
      serverProc.kill("SIGTERM");
      const res = await fetch(`${webUrl}/`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("connection"), "close");
      await res.text();
      const exitCode = await exitPromise;
      assert.equal(exitCode, 0);
    },
  );
});
