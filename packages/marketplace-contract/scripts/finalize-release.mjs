import { rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";

const pkg = {
  name: "@edgecart/marketplace-contract",
  version: "1.0.0",
  description:
    "Shared wire and cryptographic contract between EdgeCart and the plugin marketplace.",
  type: "module",
  sideEffects: false,
  main: "./index.js",
  types: "./index.d.ts",
  exports: {
    ".": {
      types: "./index.d.ts",
      default: "./index.js",
    },
  },
  files: ["index.js", "index.d.ts", "README.md"],
  license: "UNLICENSED",
};

await writeFile(new URL("../dist/package.json", import.meta.url), `${JSON.stringify(pkg, null, 2)}\n`);

// The tsc-emitted declaration inputs are build intermediates only.
rmSync(new URL("../.types", import.meta.url), { recursive: true, force: true });
