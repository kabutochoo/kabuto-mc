// Run from GokusenMC. D1 and R2 data are in-memory and discarded on exit.
// PORT=18968 node tests/worker-harness.mjs
// URL=http://127.0.0.1:18968 node tests/smoke.mjs
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function createWorkerEnv() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync("./drizzle/0000_arena.sql", "utf8"));
  const DB = {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const bound = (...args) => ({
        bind: bound,
        async first() {
          return stmt.get(...args) ?? null;
        },
        async run() {
          const { changes } = stmt.run(...args);
          return { success: true, meta: { changes } };
        },
      });
      return bound();
    },
  };
  const files = new Map();
  const BUCKET = {
    async put(key, bytes, options = {}) {
      if (options.onlyIf?.get("If-None-Match") === "*" && files.has(key))
        return null;
      files.set(key, {
        bytes: new Uint8Array(bytes),
        httpMetadata: { ...options.httpMetadata },
      });
      return { key, size: bytes.byteLength };
    },
    async get(key) {
      const file = files.get(key);
      return file
        ? {
            key,
            body: file.bytes.slice(),
            size: file.bytes.length,
            httpMetadata: { ...file.httpMetadata },
          }
        : null;
    },
    async delete(key) {
      files.delete(key);
    },
  };
  return {
    DB,
    BUCKET,
    BEAT_KEY_SHA256: process.env.BEAT_KEY_SHA256,
    close() {
      files.clear();
      sqlite.close();
    },
  };
}
if (import.meta.main) {
  const entry = process.env.WORKER_ENTRY || "./dist/index.mjs";
  const { default: worker } = await import(pathToFileURL(resolve(entry)).href);
  const env = createWorkerEnv();
  const allowed = new Set([
    "/",
    "/booth.js",
    "/session",
    "/ice",
    "/publish",
    "/tracks",
    "/health",
    "/support",
    "/privacy",
    "/terms",
  ]);
  const host = "127.0.0.1";
  const port = Number(process.env.PORT ?? 18968);
  let origin;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, origin);
      const publish = url.pathname === "/publish";
      const post =
        publish || url.pathname === "/session" || url.pathname === "/ice";
      const beat = /^\/beats\/[0-9a-f-]{36}\.m4a$/.test(url.pathname);
      if (
        url.origin !== origin ||
        (!allowed.has(url.pathname) && !beat) ||
        (req.headers.origin && req.headers.origin !== origin) ||
        req.method !== (post ? "POST" : "GET")
      )
        return res.writeHead(404).end();
      const init = { method: req.method, headers: req.headers };
      if (req.method === "POST") {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > (publish ? 16 * 1024 * 1024 : 128000))
            return res.writeHead(413).end();
          chunks.push(chunk);
        }
        init.body = Buffer.concat(chunks);
      }
      const result = await worker.fetch(new Request(url, init), env);
      const bytes = Buffer.from(await result.arrayBuffer());
      res
        .writeHead(result.status, Object.fromEntries(result.headers))
        .end(bytes);
    } catch (error) {
      console.error("Local worker request failed", error.name);
      res.writeHead(500).end();
    }
  });
  server.listen(port, host, () => {
    origin = `http://${host}:${server.address().port}`;
    console.log("Local Worker ready at", origin);
  });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => server.close(() => env.close()));
  }
}
