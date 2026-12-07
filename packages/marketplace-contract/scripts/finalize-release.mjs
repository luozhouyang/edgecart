import { copyFileSync, readFileSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";

const source = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
const pkg = {
  name: source.name,
  version: source.version,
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

await writeFile(
  new URL("../dist/package.json", import.meta.url),
  `${JSON.stringify(pkg, null, 2)}\n`,
);
copyFileSync(
  new URL("../README.md", import.meta.url),
  new URL("../dist/README.md", import.meta.url),
);

// The tsc-emitted declaration inputs are build intermediates only.
rmSync(new URL("../.types", import.meta.url), { recursive: true, force: true });
