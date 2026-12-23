import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  challengeHeader,
  keyType,
  parseFrontendHosts,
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
      frontendPort,
      publicKey,
      workDir,
      getStderr: () => stderr,
    });
  } finally {
    if (serverProc && serverProc.exitCode === null) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => serverProc.once("exit", r));
    }
    rmSync(workDir, { recursive: true, force: true });
  }
}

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

function httpGetWithHost(port, path, host, challenge) {
  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: "GET",
        headers: {
          Host: host,
          [challengeHeader]: challenge,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolveReq({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.once("error", rejectReq);
    req.end();
  });
}

test("parseFrontendHosts trims, lowercases, deduplicates, and ignores empty entries", () => {
  assert.deepEqual(parseFrontendHosts(undefined), []);
  assert.deepEqual(parseFrontendHosts("  ,  "), []);
  assert.deepEqual(
    parseFrontendHosts("100.69.199.83:5173, T3-Infinity.Dynacom.Dev , 100.69.199.83:5173, "),
    ["100.69.199.83:5173", "t3-infinity.dynacom.dev"],
  );
});

test("FRONTEND_HOST supports comma-separated hosts and health.mjs succeeds against multi-host server", async () => {
  const multiHost = "100.69.199.83:5173, t3-infinity.dynacom.dev";
  await withServer(
    () => ({ FRONTEND_HOST: multiHost }),
    async ({ frontendPort, publicKey }) => {
      for (const host of ["100.69.199.83:5173", "t3-infinity.dynacom.dev", "T3-Infinity.Dynacom.Dev"]) {
        const challenge = "11223344556677889900aabbccddeeff";
        const docRes = await httpGetWithHost(frontendPort, "/", host, challenge);
        assert.equal(docRes.status, 200, `Expected 200 for / with Host: ${host}`);

        const cfgRes = await httpGetWithHost(frontendPort, "/t3-infinity-config.json", host, challenge);
        assert.equal(cfgRes.status, 200, `Expected 200 for /t3-infinity-config.json with Host: ${host}`);
        const instance = cfgRes.headers[challengeHeader];
        const sig = Buffer.from(cfgRes.headers[proofHeader], "base64url");
        const digest = createHash("sha256").update(cfgRes.body, "utf8").digest("hex");
        assert.equal(
          verify(null, proof(challenge, instance, "/t3-infinity-config.json", 200, "application/json; charset=utf-8", digest), publicKey, sig),
          true,
        );
      }

      const rejected = await httpGetWithHost(
        frontendPort,
        "/",
        "unlisted.example.com",
        "11223344556677889900aabbccddeeff",
      );
      assert.equal(rejected.status, 404);

      await new Promise((resolveHealth, rejectHealth) => {
        const healthProc = spawn(process.execPath, [join(rootDir, "src/health.mjs")], {
          env: {
            ...process.env,
            POD_IP: "127.0.0.1",
            FRONTEND_PORT: String(frontendPort),
            FRONTEND_HOST: multiHost,
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let healthErr = "";
        healthProc.stderr.on("data", (c) => { healthErr += c.toString(); });
        healthProc.once("exit", (code) => {
          if (code === 0) resolveHealth();
          else rejectHealth(new Error(`health.mjs failed (${code}): ${healthErr}`));
        });
      });
    },
  );
});
