import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  challengeHeader,
  isBackendPath,
  keyType,
  proof,
  proofHeader,
  watchPath,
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

test("isBackendPath identifies backend routes and prefixes", () => {
  assert.equal(isBackendPath("/api"), true);
  assert.equal(isBackendPath("/api/v1/threads"), true);
  assert.equal(isBackendPath("/ws"), true);
  assert.equal(isBackendPath("/mcp/tools"), true);
  assert.equal(isBackendPath("/oauth/callback"), true);
  assert.equal(isBackendPath("/.well-known/openid-configuration"), true);
  assert.equal(isBackendPath("/assets/main.js"), false);
  assert.equal(isBackendPath("/apiary"), false);
  assert.equal(isBackendPath("/"), false);
});

test("proof serialises tuple in canonical JSON format", () => {
  const buf = proof("abc", "inst", "/", 200, "text/html", "deadbeef");
  assert.deepEqual(JSON.parse(buf.toString("utf8")), [
    "t3code-frontend-v1",
    "abc",
    "inst",
    "/",
    200,
    "text/html",
    "deadbeef",
  ]);
});

test("server.mjs serves signed assets and passes health.mjs verification", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "t3-frontend-test-"));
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

    serverProc = spawn(process.execPath, [join(rootDir, "src/server.mjs")], {
      env: {
        ...process.env,
        ASSET_DIR: workDir,
        DRAIN_GRACE_MS: "0",
        FRONTEND_HOST: frontendHost,
        FRONTEND_PORT: String(frontendPort),
        METRICS_PORT: String(metricsPort),
        SIGNING_KEY_FILE: keyFile,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    await new Promise((resolveReady, rejectReady) => {
      let stdout = "";
      let stderr = "";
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

    // Run health.mjs against the live server.
    const healthCode = await new Promise((resolveCode, rejectCode) => {
      const proc = spawn(process.execPath, [join(rootDir, "src/health.mjs")], {
        env: {
          ...process.env,
          POD_IP: "127.0.0.1",
          FRONTEND_HOST: frontendHost,
          FRONTEND_PORT: String(frontendPort),
          METRICS_PORT: String(metricsPort),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let err = "";
      proc.stderr.on("data", (chunk) => { err += chunk.toString(); });
      proc.once("error", rejectCode);
      proc.once("exit", (code) => {
        if (code !== 0) rejectCode(new Error(`health.mjs failed (${code}): ${err}`));
        else resolveCode(code);
      });
    });
    assert.equal(healthCode, 0);

    // /t3-custom-config.json is no longer served (returns signed 404).
    const configChallenge = "abcdef0123456789abcdef0123456789";
    const configRes = await fetch(`http://127.0.0.1:${frontendPort}/t3-custom-config.json`, {
      headers: { [challengeHeader]: configChallenge },
    });
    assert.equal(configRes.status, 404);
    const configInstance = configRes.headers.get(challengeHeader);
    const configSig = Buffer.from(configRes.headers.get(proofHeader), "base64url");
    const emptyDigest = createHash("sha256").update("").digest("hex");
    assert.equal(
      verify(
        null,
        proof(configChallenge, configInstance, "/t3-custom-config.json", 404, "", emptyDigest),
        publicKey,
        configSig,
      ),
      true,
    );

    // Backend paths and invalid host headers return 404.
    const badPathRes = await fetch(`http://127.0.0.1:${frontendPort}/api/test`, {
      headers: { [challengeHeader]: "0123456789abcdef0123456789abcdef" },
    });
    assert.equal(badPathRes.status, 404);

    // Metrics endpoint returns Prometheus counters.
    const metricsRes = await fetch(`http://127.0.0.1:${metricsPort}/metrics`);
    assert.equal(metricsRes.status, 200);
    const metricsText = await metricsRes.text();
    assert.match(metricsText, /t3_sidebar_requests_total/);
    assert.match(metricsText, /t3_sidebar_watch_connections/);

    // Verify watchPath constant matches expected endpoint.
    assert.equal(watchPath, "/@t3code/desktop-frontend");
  } finally {
    if (serverProc && serverProc.exitCode === null) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => serverProc.once("exit", r));
    }
    rmSync(workDir, { recursive: true, force: true });
  }
});
