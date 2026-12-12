// A small local server for the checks in docs/Status/How-it-works/auto-wait.md and inspect.md:
// pages that fetch need a real server. Serves test/pages and these endpoints:
//
//   node test/server.ts         then open http://127.0.0.1:8123/test_network.html
//   /api/slow?ms=1000           answers after `ms` milliseconds (at most 30 s)
//   /api/status?code=500        answers {"error": …} with that status
//   /api/login                  answers a fake login token, for the secret-hiding checks
//   /api/long?chars=25000       answers JSON text that long (at most 100,000 characters)
//   /api/authors?shipping=fast  answers its parameters back
//
// Listens on 127.0.0.1 only, so no other machine can reach it.

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";

const PORT = Number(process.env.PORT ?? 8123);
const PAGES = join(import.meta.dirname, "pages");
const MAX_DELAY_MS = 30_000;
const MAX_LONG_CHARS = 100_000;
/** A fake token in the real JWT format, so the reply has something to hide. */
const FAKE_JWT =
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/api/slow") {
    const ms = Math.min(Number(url.searchParams.get("ms")) || 0, MAX_DELAY_MS);
    setTimeout(() => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ waited: ms }));
    }, ms);
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    answer(response, url);
    return;
  }
  // Files from test/pages only: the normalised path must stay inside it, so ../ cannot escape.
  const file = normalize(join(PAGES, url.pathname));
  if (!file.startsWith(PAGES + sep)) {
    response.writeHead(403).end();
    return;
  }
  try {
    const body = await readFile(file);
    response.writeHead(200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
    });
    response.end(body);
  } catch {
    response.writeHead(404).end("Not found");
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Test server: http://127.0.0.1:${PORT}/test_network.html`);
});

/** The JSON endpoints other than /api/slow. Request bodies are not read: replies are fixed. */
function answer(response: ServerResponse, url: URL): void {
  const json = (status: number, value: unknown) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(value));
  };
  if (url.pathname === "/api/status") {
    const code = Number(url.searchParams.get("code")) || 500;
    json(code, { error: "email already registered" });
  } else if (url.pathname === "/api/login") {
    json(200, { ok: true, access_token: FAKE_JWT });
  } else if (url.pathname === "/api/long") {
    const chars = Math.min(
      Number(url.searchParams.get("chars")) || 0,
      MAX_LONG_CHARS,
    );
    json(200, { text: "x".repeat(chars) });
  } else if (url.pathname === "/api/authors") {
    json(200, Object.fromEntries(url.searchParams));
  } else {
    json(404, { error: "no such endpoint" });
  }
}
