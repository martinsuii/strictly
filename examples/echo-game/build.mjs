#!/usr/bin/env node
/**
 * Bundle the browser entry point once with esbuild.
 *
 * esbuild is a **devDependency only**: the published packages never depend on
 * it, and the demo is the only place a bundler is used.
 */
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

await build({
  entryPoints: [join(here, "client/app.ts")],
  outfile: join(here, "public/app.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  sourcemap: true,
  logLevel: "info",
});
