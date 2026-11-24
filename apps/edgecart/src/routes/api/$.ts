import app from "@/server/app";
import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";

function handle({ request }: { request: Request }) {
  return app.fetch(request, env as unknown as CloudflareEnv);
}

export const Route = createFileRoute("/api/$")({
  server: {
    handlers: {
      GET: handle,
      POST: handle,
      PUT: handle,
      PATCH: handle,
      DELETE: handle,
      OPTIONS: handle,
    },
  },
});
