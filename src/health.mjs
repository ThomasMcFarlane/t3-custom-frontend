import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { request } from "node:http";
import { challengeHeader, keyHeader, keyType, proof, proofHeader, watchPath } from "./protocol.mjs";

const origin = new URL(`http://${process.env.POD_IP ?? "127.0.0.1"}:${process.env.FRONTEND_PORT ?? 5173}`);
const metricsOrigin = new URL(`http://${process.env.POD_IP ?? "127.0.0.1"}:${process.env.METRICS_PORT ?? 9464}`);
const livenessOnly = process.argv.includes("--liveness");

function get(path, challenge) {
  return new Promise((resolve, reject) => {
    const req = request(new URL(path, origin), {
      headers: { Host: process.env.FRONTEND_HOST, [challengeHeader]: challenge },
      signal: AbortSignal.timeout(3_000),
    }, resolve);
    req.once("error", reject);
    req.end();
  });
}

function getProbe(path) {
  return new Promise((resolve, reject) => {
    const req = request(new URL(path, metricsOrigin), {
      signal: AbortSignal.timeout(3_000),
    }, (res) => {
      res.resume();
      res.once("end", () => resolve(res.statusCode));
    });
    req.once("error", reject);
    req.end();
  });
}

if (!livenessOnly) {
  const readyStatus = await getProbe("/readyz");
  if (readyStatus !== 200) {
    throw new Error(`Readiness probe failed with status ${readyStatus}`);
  }
}

const challenge = randomBytes(16).toString("hex");
const watch = await get(watchPath, challenge);
const instance = watch.headers[challengeHeader];
const key = createPublicKey({
  key: Buffer.from(watch.headers[keyHeader], "base64url"),
  format: "der",
  type: "spki",
});
const watchSignature = Buffer.from(watch.headers[proofHeader], "base64url");
let connected = false;
for await (const chunk of watch) {
  if (watch.statusCode !== 200 || watch.headers["content-type"] !== "text/event-stream" ||
      key.asymmetricKeyType !== keyType || !verify(null, proof(challenge, instance), key, watchSignature) ||
      !chunk.length) throw new Error("Desktop watch verification failed");
  connected = true;
  break;
}
if (!connected) throw new Error("Desktop watch closed before sending data");

const assetChallenge = randomBytes(16).toString("hex");
const document = await get("/", assetChallenge);
const digest = createHash("sha256");
let size = 0;
for await (const chunk of document) {
  digest.update(chunk);
  size += chunk.length;
}
const status = document.statusCode;
const type = document.headers["content-type"];
const assetProof = proof(assetChallenge, instance, "/", status, type, digest.digest("hex"));
if (status !== 200 || document.headers[challengeHeader] !== instance || !size ||
    !verify(null, assetProof, key, Buffer.from(document.headers[proofHeader], "base64url"))) {
  throw new Error("Desktop document verification failed");
}
