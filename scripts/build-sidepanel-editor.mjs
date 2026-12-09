import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const entryPoint = path.join(projectRoot, "src/editor/codemirror-editor.js");
const outfile = path.join(projectRoot, "lib/sidepanel-editor.bundle.js");

const FORBIDDEN_PATTERNS = [
  { label: "eval()", regex: /\beval\s*\(/ },
  { label: "new Function()", regex: /\bnew\s+Function\s*\(/ },
];

async function main() {
  // MV3 CSP 準拠のため、sourcemap は出力せず（eval 系 sourcemap・別ファイル参照ともに不使用）
  // 単一のローカル IIFE バンドルとして lib/sidepanel-editor.bundle.js を生成する。
  await esbuild.build({
    entryPoints: [entryPoint],
    outfile,
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["chrome114"],
    sourcemap: false,
    minify: true,
    legalComments: "eof",
    charset: "utf8",
  });

  const bundledSource = await readFile(outfile, "utf8");
  for (const { label, regex } of FORBIDDEN_PATTERNS) {
    if (regex.test(bundledSource)) {
      throw new Error(
        `CSP violation check failed: generated bundle contains forbidden pattern ${label}`
      );
    }
  }

  console.log(`Built ${path.relative(projectRoot, outfile)} (${bundledSource.length} bytes)`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
