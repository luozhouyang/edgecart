import { ssrSuite } from "./vitest.ssr.shared.mts";

/**
 * Route-level SSR tests against the production Worker bundle.
 * `pnpm test:ssr-routes` builds the app before running this suite.
 */
export default ssrSuite({
  engine: "on",
  include: ["tests/ssr/storefront-routes.test.ts"],
});
