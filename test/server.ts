// A small local server for auto-wait's network checks (docs/Status/How-it-works/auto-wait.md,
// section 9): pages that fetch need a real server. Serves test/pages and one slow endpoint.
//
//   node test/server.ts         then open http://127.0.0.1:8123/test_network.html
//   /api/slow?ms=1000           answers after `ms` milliseconds (at most 30 s)
//
// Listens on 127.0.0.1 only, so no other machine can reach it.

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, sep } from "node:path";

const PORT = Number(process.env.PORT ?? 8123);
const PAGES = join(import.meta.dirname, "pages");
const MAX_DELAY_MS = 30_000;
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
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
