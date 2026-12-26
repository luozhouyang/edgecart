import { defineConfig, defineWorker } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { pluginKernelConfig } from "./worker-config.ts";

export const pluginKernel = defineWorker({
  ...pluginKernelConfig(),
  entrypoint,
});

export default defineConfig({ worker: pluginKernel });
