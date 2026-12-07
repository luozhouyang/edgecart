import { fileURLToPath } from "node:url";

import { defineConfig } from "vite-plus";

const dtsEntry = fileURLToPath(new URL(".types/self/index.d.ts", import.meta.url));
const dtsTsconfig = fileURLToPath(new URL(".types/tsconfig.json", import.meta.url));

const shared = {
  format: ["esm"] as const,
  platform: "neutral" as const,
  target: "es2022",
  outDir: "dist",
  outExtensions: () => ({ js: ".js", dts: ".d.ts" }),
  deps: {
    // The marketplace installs one standalone artifact, so the workspace
    // SDK/contract packages must be inlined in both JS and declarations.
    alwaysBundle: [
      "@edgecart/plugin-sdk",
      "@edgecart/contract",
      "@edgecart/infra",
    ],
    dts: {
      alwaysBundle: [
        "@edgecart/plugin-sdk",
        "@edgecart/contract",
        "@edgecart/infra",
      ],
    },
  },
};

export default defineConfig({
  // Two sequential passes: the JavaScript bundle first (cleans dist), then the
  // declaration-only bundle built from tsc-emitted declarations.
  pack:
    process.env.PACK_TARGET === "dts"
      ? [
          {
            ...shared,
            entry: [dtsEntry],
            dts: { dtsOnly: true, tsconfig: dtsTsconfig },
            clean: false,
          },
        ]
      : [
          {
            ...shared,
            entry: ["src/index.ts"],
            dts: false,
            clean: true,
          },
        ],
});
