import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { pluginKernelConfig } from "../edgecart-plugins/worker-config.ts";

export default defineConfig({
  server: {
    port: 3000,
  },
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [
    cloudflare({
      viteEnvironment: { name: "ssr" },
      auxiliaryWorkers: [
        {
          devOnly: true,
          config: {
            ...pluginKernelConfig(),
            entrypoint: fileURLToPath(
              new URL("../edgecart-plugins/src/index.ts", import.meta.url)
            ),
          },
        },
      ],
    }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
});
