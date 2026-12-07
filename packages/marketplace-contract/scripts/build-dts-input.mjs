import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const typesDir = join(packageRoot, ".types");

rmSync(typesDir, { recursive: true, force: true });
mkdirSync(typesDir, { recursive: true });

function emitDeclarations(pkg, outDir) {
  execFileSync(
    "pnpm",
    [
      "--filter",
      `@edgecart/${pkg}`,
      "exec",
      "tsc",
      "-p",
      "tsconfig.json",
      "--noEmit",
      "false",
      "--emitDeclarationOnly",
      "--declaration",
      "--outDir",
      outDir,
    ],
    { cwd: repoRoot, stdio: "inherit" },
  );
}

emitDeclarations("marketplace-contract", join(typesDir, "self"));
emitDeclarations("infra", join(typesDir, "deps/infra"));
emitDeclarations("contract", join(typesDir, "deps/contract"));
emitDeclarations("plugin-sdk", join(typesDir, "deps/plugin-sdk"));

// Resolve the package imports in the emitted declarations to the declaration
// files above so vp pack can bundle them without the workspace sources.
writeFileSync(
  join(typesDir, "tsconfig.json"),
  `${JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        lib: ["ES2022", "DOM", "DOM.Iterable"],
        module: "ESNext",
        moduleResolution: "Bundler",
        strict: true,
        skipLibCheck: true,
        baseUrl: ".",
        paths: {
          "@edgecart/plugin-sdk": ["deps/plugin-sdk/index.d.ts"],
          "@edgecart/contract": ["deps/contract/index.d.ts"],
          "@edgecart/infra": ["deps/infra/index.d.ts"],
        },
      },
      include: ["**/*.d.ts"],
    },
    null,
    2,
  )}\n`,
);
