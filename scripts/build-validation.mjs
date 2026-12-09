import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv from "ajv";
import standaloneCode from "ajv/dist/standalone/index.js";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const schemaPath = path.join(projectRoot, "schema.json");
const entryPoint = path.join(projectRoot, "src/validation/validation-bundle-entry.js");
const outfile = path.join(projectRoot, "lib/validation.bundle.js");

const FORBIDDEN_PATTERNS = [
  { label: "eval()", regex: /\beval\s*\(/ },
  { label: "new Function()", regex: /\bnew\s+Function\s*\(/ },
];

async function generateStandaloneValidatorCode() {
  const schemaRaw = await readFile(schemaPath, "utf8");
  const schema = JSON.parse(schemaRaw);
  const ajv = new Ajv({
    allErrors: true,
    coerceTypes: false,
    useDefaults: false,
    strict: true,
    code: {
      source: true,
      esm: true,
    },
  });
  const validate = ajv.compile(schema);
  return standaloneCode(ajv, validate);
}

async function main() {
  const validatorCode = await generateStandaloneValidatorCode();

  const virtualValidatorPlugin = {
    name: "virtual-ajv-standalone-validator",
    setup(build) {
      build.onResolve({ filter: /^virtual:ajv-standalone-validator$/ }, () => ({
        path: "virtual:ajv-standalone-validator",
        namespace: "virtual-ajv",
      }));
      build.onLoad({ filter: /.*/, namespace: "virtual-ajv" }, () => ({
        contents: validatorCode,
        loader: "js",
        resolveDir: projectRoot,
      }));
    },
  };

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
    plugins: [virtualValidatorPlugin],
  });

  const bundledSource = await readFile(outfile, "utf8");
  for (const { label, regex } of FORBIDDEN_PATTERNS) {
    if (regex.test(bundledSource)) {
      throw new Error(
        `CSP violation check failed: generated validation bundle contains forbidden pattern ${label}`
      );
    }
  }

  console.log(`Built ${path.relative(projectRoot, outfile)} (${bundledSource.length} bytes)`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
