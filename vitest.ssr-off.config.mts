import { ssrSuite } from "./vitest.ssr.shared.mts";

/** Route-level SSR tests with the `THEME_ENGINE=off` kill switch enabled. */
export default ssrSuite({
  engine: "off",
  include: ["tests/ssr/engine-off/storefront-routes.test.ts"],
});
