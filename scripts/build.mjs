#!/usr/bin/env node
/**
 * Build helper for a single workspace package.
 *
 * Compiles the package twice (ESM + CJS) with `tsc`, then drops a scoped
 * `package.json` into each output directory so Node resolves the `.js` files
 * with the correct module system regardless of the package root's `"type"`.
 *
 * Run via `npm run build` from inside a package directory.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const packageDir = process.cwd();
const tsc = join(repoRoot, "node_modules", "typescript", "bin", "tsc");

const targets = [
  { config: "tsconfig.esm.json", outDir: "dist/esm", type: "module" },
  { config: "tsconfig.cjs.json", outDir: "dist/cjs", type: "commonjs" },
];

rmSync(join(packageDir, "dist"), { recursive: true, force: true });

for (const target of targets) {
  execFileSync(process.execPath, [tsc, "-p", target.config], {
    cwd: packageDir,
    stdio: "inherit",
  });

  const outDir = join(packageDir, target.outDir);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "package.json"), `{ "type": "${target.type}" }\n`);
}
