import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig(({ mode, command }) => {
  const integration = mode === "integration" && command === "serve";
  // Talks to the CloudBase test environment; not a deployable build yet.
  const admin = mode === "admin" && command === "serve";
  if (!integration && !admin && !["demo", "test"].includes(mode))
    throw Error("Cloud deployment not configured");
  return {
    server: {
      fs: {
        deny: [
          ".env",
          ".env.*",
          "*.{crt,pem}",
          "**/.git/**",
          "**/.seechina-local/**",
          "**/docx/**",
        ],
      },
    },
    plugins: [
      react(),
      tailwind(),
      {
        name: "demo-api",
        configureServer(server) {
          if (integration) {
            const port = server.config.server.port;
            server.middlewares.use(async (req, res, next) => {
              if (!req.url?.startsWith("/api/")) return next();
              res.setHeader("Content-Type", "application/json");
              res.setHeader("Cache-Control", "no-store");
              const backend = `http://127.0.0.1:${port === 3201 ? 3101 : 3100}`;
              if (
                req.method === "GET" &&
                /^\/api\/videos(?:\?page=\d+&size=3|\/media\/[a-f0-9-]{36})$/.test(
                  req.url,
                )
              ) {
                try {
                  const response = await fetch(backend + req.url, {
                    redirect: "error",
                    signal: AbortSignal.timeout(15000),
                  });
                  const bytes = Buffer.from(await response.arrayBuffer());
                  res.setHeader(
                    "Content-Type",
                    response.headers.get("content-type") ??
                      "application/octet-stream",
                  );
                  res.writeHead(response.status).end(bytes);
                } catch {
                  res.writeHead(503).end("{}");
                }
                return;
              }
              if (
                !["/api/applications", "/api/events"].includes(req.url) ||
                req.method !== "POST" ||
                req.headers.origin !== `http://127.0.0.1:${port}` ||
                req.headers["content-type"] !== "application/json"
              ) {
                res.writeHead(403).end("{}");
                return;
              }
              try {
                let body = "";
                req.setEncoding("utf8");
                for await (const chunk of req) {
                  body += chunk;
                  if (Buffer.byteLength(body) > 65536) {
                    res.writeHead(413).end("{}");
                    return;
                  }
                }
                const response = await fetch(backend + req.url, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body,
                  redirect: "error",
                  signal: AbortSignal.timeout(8000),
                });
                const json = await response.text();
                res.writeHead(response.status).end(json);
              } catch {
                res.writeHead(503).end("{}");
              }
            });
            return;
          }
          server.middlewares.use("/api", (_, res) => {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end('{"error":"demo_only"}');
          });
        },
      },
    ],
  };
});
