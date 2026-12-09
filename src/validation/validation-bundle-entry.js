import {
  LineCounter,
  isAlias,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
  parseAllDocuments,
  parseDocument,
  stringify,
} from "yaml";
import validateSchemaFn from "virtual:ajv-standalone-validator";
import schema from "../../schema.json";
import {
  MAX_SELECTOR_LENGTH,
  MAX_SELECTOR_NESTING_DEPTH,
  validateCssSelector,
} from "./selector-validator.js";

function validateSchema(data) {
  const valid = Boolean(validateSchemaFn(data));
  const errors = valid || !Array.isArray(validateSchemaFn.errors) ? [] : validateSchemaFn.errors.slice();
  return { valid, errors };
}

const validationApi = {
  yaml: {
    LineCounter,
    parseDocument,
    parseAllDocuments,
    stringify,
    isMap,
    isSeq,
    isScalar,
    isPair,
    isAlias,
    isNode,
  },
  schema,
  validateSchema,
  validateCssSelector,
  MAX_SELECTOR_LENGTH,
  MAX_SELECTOR_NESTING_DEPTH,
};

if (typeof globalThis !== "undefined") {
  globalThis.__webpageAnnotatorValidation = validationApi;
}
if (typeof window !== "undefined") {
  window.__webpageAnnotatorValidation = validationApi;
}
if (typeof self !== "undefined") {
  self.__webpageAnnotatorValidation = validationApi;
}
