import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { Config } from "./config";
import { initDb } from "./db";
import { createApp } from "./index";
import { SOURCE_PNG } from "./testSupport";

// Plan 004's verification matrix: middleware ordering is the one thing
// typechecking cannot confirm, so every row runs against the real app over
// HTTP. Signing needs real certificates, so the "pass creates" row asserts
// 422 — the request cleared auth and both body parsers and failed only at
// the signing step, which is exactly what this plan changes.

const API_TOKEN = "test-api-token";

function testConfig(dataDir: string): Config {
  return {
    port: 0,
    passTypeIdentifier: "pass.test.pocketful",
    teamIdentifier: "TESTTEAM01",
    organizationName: "Pocketful Tests",
    apiToken: API_TOKEN,
    passTtlSeconds: 900,
    passStoreMaxBytes: 128 * 1024 * 1024,
    dataDir,
    certs: {
      wwdr: Buffer.from("dummy"),
      signerCert: Buffer.from("dummy"),
      signerKey: Buffer.from("dummy"),
    },
  };
}

let server: Server;
let base: string;

before(async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "pocketful-intake-"));
  initDb(dataDir);
  const app = createApp(testConfig(dataDir));
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
});

test("health stays open", async () => {
  const res = await fetch(`${base}/healthz`);
  assert.equal(res.status, 200);
});

test("responses do not name the framework", async () => {
  const res = await fetch(`${base}/healthz`);
  assert.equal(res.headers.get("x-powered-by"), null);
});

test("docs are served at the root without authentication", async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^text\/html/);
  assert.match(await res.text(), /Pocketful docs/);
});

test("docs have a stable /docs URL", async () => {
  const res = await fetch(`${base}/docs`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Build passes\. Keep the keys\./);
});

test("the pass list requires a token", async () => {
  const res = await fetch(`${base}/api/passes`);
  assert.equal(res.status, 401);
});

test("the pass list works with the token", async () => {
  const res = await fetch(`${base}/api/passes`, {
    headers: { authorization: `Bearer ${API_TOKEN}` },
  });
  assert.equal(res.status, 200);
});

test("a wrong token is rejected", async () => {
  const res = await fetch(`${base}/api/passes`, {
    headers: { authorization: "Bearer wrong" },
  });
  assert.equal(res.status, 401);
});

test("the download route stays open — 404, not 401", async () => {
  const res = await fetch(`${base}/api/passes/does-not-exist`);
  assert.equal(res.status, 404);
});

test("the stored-spec route is not swept into the download exemption", async () => {
  const res = await fetch(`${base}/api/passes/some-serial/spec`);
  assert.equal(res.status, 401);
});

test("an unauthenticated pass creation is rejected without parsing", async () => {
  // The body is far over the 100kb default limit; only the auth middleware
  // running before any parser can produce a 401 here rather than a 413.
  const res = await fetch(`${base}/api/passes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pad: "a".repeat(200_000) }),
  });
  assert.equal(res.status, 401);
});

test("a big body to the log sink is refused", async () => {
  const res = await fetch(`${base}/v1/log`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ logs: ["a".repeat(200_000)] }),
  });
  assert.equal(res.status, 413);
});

test("a normal log callback still returns 200", async () => {
  const res = await fetch(`${base}/v1/log`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ logs: ["Wallet refreshed the pass"] }),
  });
  assert.equal(res.status, 200);
});

const authed = { authorization: `Bearer ${API_TOKEN}` };

async function prepareUpload(): Promise<{ ref: string; uploadUrl: string }> {
  const res = await fetch(`${base}/api/uploads`, { method: "POST", headers: authed });
  assert.equal(res.status, 201);
  return (await res.json()) as { ref: string; uploadUrl: string };
}

test("reserving an upload URL requires the token", async () => {
  const res = await fetch(`${base}/api/uploads`, { method: "POST" });
  assert.equal(res.status, 401);
});

test("an image goes to its one-time URL without the token, once, and a pass can use it", async () => {
  const { ref, uploadUrl } = await prepareUpload();
  assert.ok(uploadUrl.startsWith(`${base}/api/uploads/`));

  const put = await fetch(uploadUrl, { method: "PUT", body: new Uint8Array(SOURCE_PNG) });
  assert.equal(put.status, 201);
  assert.deepEqual(await put.json(), { ref, bytes: SOURCE_PNG.byteLength, width: 1200, height: 1500 });
  const again = await fetch(uploadUrl, { method: "PUT", body: new Uint8Array(SOURCE_PNG) });
  assert.equal(again.status, 409);

  // 422: auth, the JSON parser, ref resolution and validation all passed;
  // only signing with the dummy certificates failed.
  const res = await fetch(`${base}/api/passes`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authed },
    body: JSON.stringify({ style: "generic", description: "Intake test pass", images: { icon: ref } }),
  });
  assert.equal(res.status, 422);
  assert.match(((await res.json()) as { error: string }).error, /Failed to build pass/);
});

test("an upload over 4 MB is refused by its parser", async () => {
  const { uploadUrl } = await prepareUpload();
  const res = await fetch(uploadUrl, { method: "PUT", body: new Uint8Array(4 * 1024 * 1024 + 1) });
  assert.equal(res.status, 413);
});

test("a pass creation without a JSON body is a 400, not a 500", async () => {
  // Express leaves req.body undefined when no parser ran.
  const res = await fetch(`${base}/api/passes`, { method: "POST", headers: authed });
  assert.equal(res.status, 400);
  assert.match(((await res.json()) as { error: string }).error, /must be a JSON object/);
});

test("a pass body over 1 MB is refused now that images travel as refs", async () => {
  const res = await fetch(`${base}/api/passes`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authed },
    body: JSON.stringify({ pad: "a".repeat(1_100_000) }),
  });
  assert.equal(res.status, 413);
});

test("the public surface is rate limited after 120 requests in a minute", async () => {
  // A fresh app instance so this test's hammering cannot 429 the others.
  const dataDir = mkdtempSync(path.join(tmpdir(), "pocketful-ratelimit-"));
  initDb(dataDir);
  const app = createApp(testConfig(dataDir));
  const local = app.listen(0);
  await new Promise((resolve) => local.once("listening", resolve));
  const port = (local.address() as AddressInfo).port;
  try {
    let limited = 0;
    for (let i = 0; i < 121; i += 1) {
      const res = await fetch(`http://127.0.0.1:${port}/api/passes/nope`);
      if (res.status === 429) limited += 1;
    }
    assert.equal(limited, 1);
  } finally {
    local.close();
  }
});

test("the rate limit counts each visitor behind Cloudflare separately", async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "pocketful-ratelimit-"));
  initDb(dataDir);
  const local = createApp(testConfig(dataDir)).listen(0);
  await new Promise((resolve) => local.once("listening", resolve));
  const port = (local.address() as AddressInfo).port;
  const remaining = async (headers: Record<string, string>) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/passes/nope`, { headers });
    return Number(/remaining=(\d+)/.exec(res.headers.get("ratelimit") ?? "")?.[1]);
  };
  try {
    // One Cloudflare address, two visitors.
    const edge = { "x-forwarded-for": "172.70.0.1" };
    assert.equal(await remaining({ ...edge, "cf-connecting-ip": "203.0.113.1" }), 119);
    assert.equal(await remaining({ ...edge, "cf-connecting-ip": "203.0.113.2" }), 119);
    // The first visitor again, through another Cloudflare address.
    assert.equal(
      await remaining({ "x-forwarded-for": "172.70.0.2", "cf-connecting-ip": "203.0.113.1" }),
      118
    );
    // Without a usable header, the proxy's address counts.
    assert.equal(await remaining(edge), 119);
    assert.equal(await remaining({ ...edge, "cf-connecting-ip": "nonsense" }), 118);
  } finally {
    local.close();
  }
});
