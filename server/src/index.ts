import { isIP } from "node:net";
import path from "node:path";
import express from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { loadConfig, type Config } from "./config";
import { initDb } from "./db";
import { fillUpload } from "./imageSources";
import { handleMcpRequest } from "./mcp";
import { createPassService } from "./passService";
import { getPass } from "./store";
import { secretsMatch } from "./updatable";
import { ApiError, MAX_IMAGE_BYTES } from "./validate";
import { walletWebServiceRouter } from "./webService";

/**
 * Whose requests the rate limit counts together. Behind Cloudflare, Railway
 * sets X-Forwarded-For to Cloudflare's address, which visitors share, so the
 * visitor's own comes from CF-Connecting-IP. A caller that doesn't go through
 * Cloudflare can fake that header, so only the rate limit may use it.
 */
function rateLimitKey(req: express.Request): string {
  const visitor = req.get("cf-connecting-ip") ?? "";
  return ipKeyGenerator(isIP(visitor) ? visitor : (req.ip ?? ""));
}

/** The full app minus startup: importable by tests without a listener or env. */
export function createApp(config: Config): express.Express {
  const app = express();
  app.disable("x-powered-by");
  const passes = createPassService(config);
  const publicDir = path.join(__dirname, "../public");
  // Railway terminates TLS at its proxy; trust it so req.protocol is https.
  // NOTE: `trust proxy: true` also takes req.ip from X-Forwarded-For. Railway
  // replaces what a client sends there; another host's proxy may not.
  app.set("trust proxy", true);

  function requireApiToken(req: express.Request): void {
    const match = /^Bearer\s+(.+)$/i.exec(req.get("authorization") ?? "");
    if (!match || !secretsMatch(match[1], config.apiToken)) {
      throw new ApiError(401, "Missing or invalid API token");
    }
  }

  /** Scheme and host the caller used; download links are built from it. */
  function requestOrigin(req: express.Request): string {
    return `${req.protocol}://${req.get("host")}`;
  }

  // Not on /healthz — the Docker HEALTHCHECK polls it every 30 seconds and
  // Railway may poll it too.
  const limiter = rateLimit({
    windowMs: 60_000,
    limit: 120,
    keyGenerator: rateLimitKey,
    standardHeaders: "draft-7",
    legacyHeaders: false,
  });
  app.use("/v1", limiter);
  app.use("/api", limiter);
  app.use("/mcp", limiter);

  // Authenticate before any body is buffered: uploads accept megabytes.
  app.use("/api", (req, _res, next) => {
    // Two routes are authenticated by an unguessable id in the path instead
    // of the token: the signed-pass download link (exactly one segment after
    // /passes — the bare list route and the two-segment /spec route must stay
    // behind the token) and the one-time image upload URL.
    if (req.method === "GET" && /^\/passes\/[^/]+$/.test(req.path)) {
      return next();
    }
    if (req.method === "PUT" && /^\/uploads\/[^/]+$/.test(req.path)) {
      return next();
    }
    requireApiToken(req);
    next();
  });
  app.use("/mcp", (req, _res, next) => {
    requireApiToken(req);
    next();
  });

  // Specs carry image refs, not image data, so a pass body is a few KB of
  // fields plus whatever localizations hold. Device registration, log
  // callbacks and health send a few hundred bytes. Image bytes arrive only on
  // the upload route, which parses its own raw body.
  const smallJson = express.json({ limit: "100kb" });
  const passJson = express.json({ limit: "1mb" });
  app.use((req, res, next) => {
    if (
      req.method === "POST" &&
      (req.path === "/api/passes" || req.path === "/mcp")
    ) {
      return next();
    }
    if (
      req.method === "PUT" &&
      (req.path.startsWith("/api/passes/") || req.path.startsWith("/api/uploads/"))
    ) {
      return next();
    }
    return smallJson(req, res, next);
  });

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });

  app.get(["/", "/docs", "/docs/"], (_req, res) => {
    res
      .set({
        "Cache-Control": "public, max-age=300",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; img-src data:; " +
          "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "X-Content-Type-Options": "nosniff",
      })
      // An absolute path would 404 when any parent folder starts with a dot;
      // the check skips `root`.
      .sendFile("index.html", { root: publicDir });
  });

  app.post("/api/passes", passJson, async (req, res, next) => {
    try {
      requireApiToken(req);
      res.status(201).json(await passes.create(req.body, requestOrigin(req)));
    } catch (err) {
      next(err);
    }
  });

  /** Registered (updatable) passes. The :id download route below serves ephemeral ids. */
  app.get("/api/passes", (req, res) => {
    requireApiToken(req);
    res.json(passes.list());
  });

  app.put("/api/passes/:serialNumber", passJson, async (req, res, next) => {
    try {
      requireApiToken(req);
      res.json(await passes.update(req.params.serialNumber, req.body));
    } catch (err) {
      next(err);
    }
  });

  app.delete("/api/passes/:serialNumber", (req, res) => {
    requireApiToken(req);
    res.json(passes.remove(req.params.serialNumber));
  });

  /** The stored spec and artwork summary for an updatable pass, for read-modify-write updates. */
  app.get("/api/passes/:serialNumber/spec", async (req, res, next) => {
    try {
      requireApiToken(req);
      res.json(await passes.getSpec(req.params.serialNumber));
    } catch (err) {
      next(err);
    }
  });

  /** Mint a fresh short-lived download link for a stored updatable pass. */
  app.post("/api/passes/:serialNumber/download", async (req, res, next) => {
    try {
      requireApiToken(req);
      res
        .status(201)
        .json(await passes.mintDownload(req.params.serialNumber, requestOrigin(req)));
    } catch (err) {
      next(err);
    }
  });

  /** Reserve a one-time upload URL for a source image, referenced as upload:<id>. */
  app.post("/api/uploads", (req, res) => {
    requireApiToken(req);
    res.status(201).json(passes.prepareUpload(requestOrigin(req)));
  });

  /** The upload URL itself: its unguessable id authorizes one raw image body. */
  app.put(
    "/api/uploads/:id",
    express.raw({ type: () => true, limit: MAX_IMAGE_BYTES }),
    async (req, res, next) => {
      try {
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        res.status(201).json(await fillUpload(req.params.id, body));
      } catch (err) {
        next(err);
      }
    }
  );

  app.get("/api/passes/:id", (req, res) => {
    const entry = getPass(req.params.id);
    if (!entry) {
      throw new ApiError(
        404,
        "Pass not found or expired — create the pass again or mint a new download link"
      );
    }
    res
      .set({
        "Content-Type": "application/vnd.apple.pkpass",
        "Content-Disposition": `attachment; filename="${entry.filename}"`,
        "Cache-Control": "no-store",
      })
      .send(entry.buffer);
  });

  // MCP over Streamable HTTP, stateless: the same operations as the routes
  // above, behind the same token. GET (server-initiated stream) and DELETE
  // (session teardown) have no meaning without sessions.
  app.post("/mcp", passJson, (req, res, next) => {
    handleMcpRequest(passes, requestOrigin(req), req, res).catch((err) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      next(err);
    });
  });
  const methodNotAllowed = (_req: express.Request, res: express.Response) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed." },
      id: null,
    });
  };
  app.get("/mcp", methodNotAllowed);
  app.delete("/mcp", methodNotAllowed);

  app.use(walletWebServiceRouter(config));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (err instanceof ApiError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      if (err instanceof SyntaxError && "body" in err) {
        res.status(400).json({ error: "Request body is not valid JSON" });
        return;
      }
      // body-parser signals rejections (413 too large, 415 bad type) as
      // http-errors with a 4xx statusCode; pass those through instead of
      // collapsing them into a 500.
      if (
        err instanceof Error &&
        "statusCode" in err &&
        typeof err.statusCode === "number" &&
        err.statusCode >= 400 &&
        err.statusCode < 500
      ) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error(err);
      res.status(500).json({ error: "Internal server error" });
    }
  );

  return app;
}

if (require.main === module) {
  const config = loadConfig();
  initDb(config.dataDir);
  if (!config.apns) {
    console.warn(
      "APNs is not configured (APNS_KEY_ID/APNS_KEY_BASE64) — updatable passes " +
        "will update only when iOS refreshes them on its own."
    );
  }
  if (config.hark) {
    console.log(
      `Hark delivery is enabled (HARK_URL=${config.hark.url}) — every minted pass ` +
        "is sent to the iPhone as a notification."
    );
  }
  const app = createApp(config);
  app.listen(config.port, (err) => {
    // Express calls this for a failed listen too, e.g. a port already in use.
    if (err) throw err;
    console.log(`pocketful server listening on :${config.port}`);
  });
}
