import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "../..");
const appDir = resolve(repoRoot, "apps/edgecart");
const previewConfigs = new Map();

/**
 * Writes a temporary Vite config that previews the built Worker with the
 * given isolated local state and env directory. The file lives under the app
 * directory so its imports resolve against the app's dependencies.
 *
 * The built Worker config is also patched to drop the optional plugin kernel
 * service binding, keeping browser tests self-contained in a single Worker.
 */
export function writeIsolatedPreviewConfig({ persistDir, envDir }) {
  const configDir = join(appDir, ".cloudflare");
  mkdirSync(configDir, { recursive: true });
  const configPath = join(
    configDir,
    `e2e-preview-${process.pid}-${Date.now()}.mjs`
  );
  const source = `import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    cloudflare({
      viteEnvironment: { name: "ssr" },
      persistState: { path: ${JSON.stringify(persistDir)} },
    }),
  ],
  envDir: ${JSON.stringify(envDir)},
});
`;
  writeFileSync(configPath, source, "utf8");

  const buildConfigPath = join(
    appDir,
    ".cloudflare/output/v1/workers/default/worker.config.json"
  );
  if (existsSync(buildConfigPath)) {
    const original = readFileSync(buildConfigPath, "utf8");
    const config = JSON.parse(original);
    if (config.env?.PLUGIN_KERNEL) {
      delete config.env.PLUGIN_KERNEL;
      writeFileSync(buildConfigPath, JSON.stringify(config), "utf8");
      previewConfigs.set(configPath, { buildConfigPath, original });
    }
  }

  return configPath;
}

export function writeTestDevVars(envDir, variables) {
  mkdirSync(envDir, { recursive: true });
  const lines = Object.entries(variables).map(([key, value]) => `${key}=${value}`);
  writeFileSync(join(envDir, ".dev.vars"), `${lines.join("\n")}\n`, "utf8");
}

export function removeIsolatedPreviewConfig(configPath) {
  if (!configPath) return;
  const backup = previewConfigs.get(configPath);
  if (backup) {
    writeFileSync(backup.buildConfigPath, backup.original, "utf8");
    previewConfigs.delete(configPath);
  }
  rmSync(configPath, { force: true });
}
