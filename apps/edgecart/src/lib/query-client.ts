import { QueryClient } from "@tanstack/react-query";

/**
 * Creates a request-scoped client for server rendering and a stable client
 * for the browser session. Never hoist this instance to module scope: the
 * Cloudflare Worker serves multiple stores and users from one isolate.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        refetchOnWindowFocus: false,
        retry: false,
      },
      mutations: {
        retry: false,
      },
    },
  });
}
