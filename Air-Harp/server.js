import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)));
const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT) || 8080;

const MIME = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".task": "application/octet-stream",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
};

function send(response, status, body, headers = {}) {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(status, headers);
  response.end(body);
}

/** Reject any path containing a hidden segment (e.g. /.git/config). */
function hasHiddenSegment(pathname) {
  return pathname.split("/").some((segment) => segment.startsWith(".") && segment.length > 0);
}

const server = createServer(async (request, response) => {
  try {
    if (request.method !== "GET" && request.method !== "HEAD") {
      send(response, 405, "Method not allowed", { Allow: "GET, HEAD" });
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(
        new URL(request.url ?? "/", "http://localhost").pathname,
      );
    } catch {
      send(response, 400, "Bad request");
      return;
    }

    if (pathname.includes("\0") || hasHiddenSegment(pathname)) {
      send(response, 404, "Not found");
      return;
    }

    const requestPath = pathname === "/" ? "/index.html" : pathname;
    const filePath = resolve(join(ROOT, requestPath));

    if (filePath !== ROOT && !filePath.startsWith(`${ROOT}${sep}`)) {
      send(response, 403, "Forbidden");
      return;
    }

    const info = await stat(filePath);
    if (!info.isFile()) {
      send(response, 404, "Not found");
      return;
    }

    response.writeHead(200, {
      "Content-Type": MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream",
      "Content-Length": info.size,
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });

    if (request.method === "HEAD") {
      response.end();
      return;
    }

    const stream = createReadStream(filePath);
    stream.on("error", (error) => {
      console.error("Could not read file:", error);
      response.destroy();
    });
    response.on("close", () => stream.destroy());
    stream.pipe(response);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
      send(response, 404, "Not found");
      return;
    }
    console.error(error);
    send(response, 500, "Server error");
  }
});

server.on("error", (error) => {
  if (error?.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use. Try another one: PORT=${PORT + 1} npm start`);
  } else {
    console.error("Server error:", error);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const shownHost = HOST === "127.0.0.1" || HOST === "::1" ? "localhost" : HOST;
  console.log(`Air Harp is playing at http://${shownHost}:${PORT}`);
  console.log("Press Ctrl+C to stop.");
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
  });
}
