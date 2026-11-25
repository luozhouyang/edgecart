import app from "@/server/app";
import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";

async function handle({ request }: { request: Request }) {
  try {
    return await app.fetch(request, env as unknown as CloudflareEnv);
  } catch (error) {
    console.error("Unhandled API error", error);
    throw error;
  }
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
