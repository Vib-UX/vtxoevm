import { readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

// Vercel's Node runtime disables require() of ES modules. @bitcoinerlab/descriptors-scure
// is CommonJS and require()s ESM-only @noble and @scure packages, which crashes every request.
const pkgDir = "node_modules/@bitcoinerlab/descriptors-scure";
const outfile = `${pkgDir}/dist/vercel.cjs`;

await build({
  entryPoints: [`${pkgDir}/dist/index.js`],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile,
  logLevel: "warning",
  external: ["@ledgerhq/ledger-bitcoin"],
});

const pkgPath = `${pkgDir}/package.json`;
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
pkg.main = "./dist/vercel.cjs";
pkg.exports["."].default = "./dist/vercel.cjs";
writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
console.log("patched @bitcoinerlab/descriptors-scure to a CommonJS bundle");
