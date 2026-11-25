import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Node's type-stripping runs TypeScript as-is, so extensionless relative
 * imports (`./errors`) that bundlers resolve do not resolve here. Map them to
 * `.ts` files / `index.ts` the same way the bundler does.
 */
registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL ?? "";
    const isRelative =
      specifier.startsWith("./") || specifier.startsWith("../");

    if (isRelative && parent.endsWith(".ts")) {
      const url = new URL(specifier, parent);
      const hasExtension = /\.[cm]?[jt]sx?$/.test(url.pathname);

      if (!hasExtension) {
        for (const candidate of [`${url.href}.ts`, `${url.href}/index.ts`]) {
          if (existsSync(fileURLToPath(candidate))) {
            return { url: candidate, shortCircuit: true };
          }
        }
      }
    }

    return nextResolve(specifier, context);
  },
});
