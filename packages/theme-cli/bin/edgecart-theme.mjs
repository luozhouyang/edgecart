#!/usr/bin/env node
/**
 * EdgeCart theme CLI (plain ESM, no build step).
 *
 * Commands:
 *   validate <dir|zip> [--registry registry.json]
 *   pack <dir> -o <out.zip>
 *
 * `validate` and `pack` import the TypeScript theme packages directly, so they
 * re-exec Node with `--experimental-strip-types` when it is missing. The
 * packages use bundler-style extensionless imports, so a small resolve hook
 * teaches Node to append `.ts` for relative specifiers without an extension.
 */
import { spawnSync } from "node:child_process";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const STRIP_TYPES_FLAG = "--experimental-strip-types";
const TS_IMPORT_COMMANDS = new Set(["validate", "pack"]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      const relative = specifier.startsWith("./") || specifier.startsWith("../");
      const hasExtension = /\.[A-Za-z0-9]+$/.test(specifier);
      if (relative && !hasExtension) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw error;
    }
  },
});

const USAGE = `EdgeCart theme CLI

Usage:
  edgecart-theme validate <dir|zip> [--registry registry.json]
  edgecart-theme pack <dir> -o <out.zip>

Commands:
  validate   Check the theme package structure, manifest, templates and CSS.
             With --registry, also check section and plugin-slot names against
             a host registry of the form {"sections": [...], "slots": [...]}.
  pack       Zip a theme directory, preserving relative paths, and re-read the
             archive to verify path safety.`;

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") {
      flags.help = true;
      continue;
    }
    if (argument.startsWith("-") && argument !== "-") {
      const long = argument.startsWith("--");
      const body = long ? argument.slice(2) : argument.slice(1);
      const equals = body.indexOf("=");
      if (equals !== -1) {
        flags[body.slice(0, equals)] = body.slice(equals + 1);
        continue;
      }
      const next = argv[index + 1];
      if (next === undefined || (next.startsWith("-") && next !== "-")) {
        flags[body] = true;
      } else {
        flags[body] = next;
        index += 1;
      }
      continue;
    }
    positional.push(argument);
  }
  return { positional, flags };
}

async function runValidate(positional, flags) {
  const { validateCommand } = await import(
    new URL("../src/commands/validate.ts", import.meta.url).href
  );
  return await validateCommand(positional, flags);
}

async function runPack(positional, flags) {
  const { packCommand } = await import(
    new URL("../src/commands/pack.ts", import.meta.url).href
  );
  return await packCommand(positional, flags);
}

async function main(argv) {
  const { positional, flags } = parseArgs(argv);
  const command = positional[0];

  if (!command || command === "help" || flags.help) {
    console.log(USAGE);
    return command ? 0 : 1;
  }

  if (TS_IMPORT_COMMANDS.has(command)) {
    const alreadyStripped =
      process.execArgv.includes(STRIP_TYPES_FLAG) ||
      (process.env.NODE_OPTIONS ?? "").includes(STRIP_TYPES_FLAG);
    if (!alreadyStripped) {
      const result = spawnSync(
        process.execPath,
        [
          STRIP_TYPES_FLAG,
          fileURLToPath(import.meta.url),
          ...process.argv.slice(2),
        ],
        { stdio: "inherit" }
      );
      if (result.error) {
        console.error(
          `Failed to start Node with ${STRIP_TYPES_FLAG}: ${result.error.message}`
        );
        return 1;
      }
      return result.status ?? 1;
    }
    return command === "validate"
      ? await runValidate(positional, flags)
      : await runPack(positional, flags);
  }

  console.error(`Unknown command: ${command}`);
  console.error(USAGE);
  return 1;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
