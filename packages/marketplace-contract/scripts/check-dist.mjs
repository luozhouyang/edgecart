import { readFileSync } from "node:fs";

const js = readFileSync(new URL("../dist/index.js", import.meta.url), "utf8");
const dts = readFileSync(new URL("../dist/index.d.ts", import.meta.url), "utf8");

if (js.includes("@edgecart/") || dts.includes("from \"@edgecart/")) {
  throw new Error("dist still references a workspace package");
}
if (/export function\s+\w+\([^)]*\)[^{;]*\{/.test(dts)) {
  throw new Error("dist/index.d.ts contains an implementation body");
}

const contract = await import("../dist/index.js");
const expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
if ((await contract.sha256Hex("abc")) !== expected) {
  throw new Error("sha256Hex smoke check failed");
}
if (contract.compareSemver("1.2.3", "1.3.0") >= 0) {
  throw new Error("compareSemver smoke check failed");
}
if (typeof contract.parsePluginManifest !== "function") {
  throw new Error("parsePluginManifest is missing from the standalone artifact");
}
