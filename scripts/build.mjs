// Builds dist/: once as ES modules, once as CommonJS, each with its own type declarations.
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const data = (name) => readFileSync(join(root, "data", name), "utf8");

// The data becomes part of the code, so that a bundler can't lose it. data/ itself is what people edit.
const parts = ["names", "networks", "providers", "rules", "sources", "words"].map(
  (name) => `export const ${name} = ${data(`${name}.json`).trim()};\n`,
);
writeFileSync(
  join(root, "src/data.ts"),
  ["// Made from data/ by scripts/build.mjs. Don't edit it here.\n", ...parts, `export const css = ${JSON.stringify(data("human.css"))};\n`].join("\n"),
);

const typescript = createRequire(import.meta.url).resolve("typescript/package.json");
const tsc = join(dirname(typescript), "bin/tsc");
rmSync(join(root, "dist"), { recursive: true, force: true });
for (const project of ["tsconfig.json", "tsconfig.cjs.json"]) {
  execFileSync(process.execPath, [tsc, "-p", join(root, project)], { stdio: "inherit" });
}
writeFileSync(join(root, "dist/cjs/package.json"), '{ "type": "commonjs" }\n');
