import { build } from "esbuild";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function bundle(entry, outfile, banner) {
  await mkdir(dirname(outfile), { recursive: true });
  await build({
    entryPoints: [resolve(root, entry)],
    outfile: resolve(root, outfile),
    bundle: true,
    format: "iife",
    platform: "neutral",
    target: "es2016",
    legalComments: "none",
    banner: banner ? { js: banner } : undefined,
    logLevel: "info",
  });
}

await bundle("src/index.ts", "package/scrolltile/contents/code/main.js", "// Generated from src/ by `npm run build`. Do not edit.");
await bundle(
  "effect/src/index.ts",
  "effect/scrolltile-motion/contents/code/main.js",
  "// Generated from effect/src/ by `npm run build`. Do not edit.",
);
