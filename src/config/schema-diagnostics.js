"use strict";

(() => {
  const getScope = () => {
    if (
      typeof globalThis !== "undefined" &&
      typeof self !== "undefined" &&
      globalThis === self &&
      (typeof window === "undefined" || window !== globalThis)
    ) {
      return globalThis;
    }
    if (typeof window !== "undefined" && window) {
      return window;
    }
    if (typeof globalThis !== "undefined" && globalThis) {
      return globalThis;
    }
    if (typeof self !== "undefined" && self) {
      return self;
    }
    return null;
  };

  const scope = getScope();
  const resolveGlobal = (key) => (scope ? scope[key] : undefined);

  const storageApi = resolveGlobal("__webpageAnnotatorStorage");
  const yamlAstApi = resolveGlobal("__webpageAnnotatorYamlAst");
  const urlMatchingApi = resolveGlobal("__webpageAnnotatorUrlMatching");
  if (!storageApi || !yamlAstApi || !urlMatchingApi) {
    throw new Error("schema-diagnostics.js の依存モジュールの読み込みに失敗しました。");
  }

  const { isPlainObject } = storageApi;
  const {
    escapeJsonPointerSegment,
    decodeJsonPointer,
    getNodeRangePair,
    resolveAstTarget,
    resolveRangeForPointer,
  } = yamlAstApi;
  const { URL_PATTERN_TYPE_WILDCARD, URL_PATTERN_TYPE_REGEX } = urlMatchingApi;

  const RULE_WARNING_PROP_REGEX =
    /^\/pages\/\d+\/rulesets\/\d+\/rules\/\d+\/(?:selector|color|padding)$/;
  const RULE_OBJECT_PATH_REGEX = /^\/pages\/\d+\/rulesets\/\d+\/rules\/\d+$/;

  const getContextLabel = (parsed, tokens) => {
    if (tokens.length === 0) {
      return "ルート";
    }
    if (tokens[0] === "pages" && tokens.length >= 2) {
      const pageIdx = Number(tokens[1]);
      const rawPage =
        isPlainObject(parsed) && Array.isArray(parsed.pages) ? parsed.pages[pageIdx] : null;
      const pageLabel =
        isPlainObject(rawPage) && typeof rawPage.name === "string" && rawPage.name.trim()
          ? `ページ "${rawPage.name.trim()}"`
          : `ページ #${pageIdx + 1}`;
      if (tokens.length >= 4 && tokens[2] === "rulesets") {
        const rsIdx = Number(tokens[3]);
        const rawRs =
          isPlainObject(rawPage) && Array.isArray(rawPage.rulesets)
            ? rawPage.rulesets[rsIdx]
            : null;
        const rsLabel =
          isPlainObject(rawRs) && typeof rawRs.name === "string" && rawRs.name.trim()
            ? `${pageLabel} > ルールセット "${rawRs.name.trim()}"`
            : `${pageLabel} > ルールセット #${rsIdx + 1}`;
        if (tokens.length >= 6 && tokens[4] === "rules") {
          const ruleIdx = Number(tokens[5]);
          return `${rsLabel} > ルール #${ruleIdx + 1}`;
        }
        return rsLabel;
      }
      return pageLabel;
    }
    return "ルート";
  };

  const formatSchemaErrorMessage = (err, parsed, { supportedVersion = "1.0" } = {}) => {
    const tokens = decodeJsonPointer(err.instancePath || "");
    const prop = tokens.length > 0 ? tokens[tokens.length - 1] : "";

    if (err.keyword === "additionalProperties") {
      const unknownKey = err.params && err.params.additionalProperty;
      const label = getContextLabel(parsed, tokens);
      if (tokens.length === 0) {
        return `未定義のキー '${unknownKey}' は使用できません。`;
      }
      return `${label}: 未定義のキー '${unknownKey}' は使用できません。`;
    }

    if (err.keyword === "required") {
      const missing = err.params && err.params.missingProperty;
      if (tokens.length === 0) {
        if (missing === "version") {
          return `'version' には "${supportedVersion}" を指定してください。`;
        }
        if (missing === "pages") {
          return "'pages' は配列で指定してください。";
        }
        return `必須キー '${missing}' が指定されていません。`;
      }
      const label = getContextLabel(parsed, tokens);
      if (missing === "name") {
        return `${label}: 'name' は空でない文字列で指定してください。`;
      }
      if (missing === "url_pattern") {
        return `${label}: 'url_pattern' は空でない文字列で指定してください。`;
      }
      if (missing === "rulesets") {
        return `${label}: 'rulesets' は配列で指定してください。`;
      }
      if (missing === "rules") {
        return `${label}: 'rules' は配列で指定してください。`;
      }
      return `${label}: 必須キー '${missing}' が指定されていません。`;
    }

    if (tokens.length === 0) {
      return "YAMLのルートは 'version' と 'pages' キーを持つオブジェクトである必要があります。";
    }

    if (tokens.length === 1 && tokens[0] === "version") {
      return `'version' には "${supportedVersion}" を指定してください。`;
    }

    if (tokens.length === 1 && tokens[0] === "pages") {
      if (err.keyword === "minItems") {
        return "'pages' には 1 件以上のページ定義を指定してください。";
      }
      return "'pages' は配列で指定してください。";
    }

    // Page object itself
    if (tokens.length === 2 && tokens[0] === "pages") {
      const pageIdx = Number(tokens[1]);
      return `ページ #${pageIdx + 1}: オブジェクトで指定してください。`;
    }

    // Ruleset object itself
    if (tokens.length === 4 && tokens[0] === "pages" && tokens[2] === "rulesets") {
      const label = getContextLabel(parsed, tokens);
      return `${label}: オブジェクトで指定してください。`;
    }

    const parentLabel = getContextLabel(parsed, tokens.slice(0, -1));
    switch (prop) {
      case "name":
        return `${parentLabel}: 'name' は空でない文字列で指定してください。`;
      case "url_pattern":
        return `${parentLabel}: 'url_pattern' は空でない文字列で指定してください。`;
      case "url_pattern_type":
        return `${parentLabel}: 'url_pattern_type' は "${URL_PATTERN_TYPE_WILDCARD}" または "${URL_PATTERN_TYPE_REGEX}" で指定してください。`;
      case "startNumber":
        return `${parentLabel}: 'startNumber' は 0 以上の整数で指定してください。`;
      case "numberingMode":
        return `${parentLabel}: 'numberingMode' は "global" または "perRule" で指定してください。`;
      case "rounded":
        return `${parentLabel}: 'rounded' は真偽値（true または false）で指定してください。`;
      case "fontSize":
        return `${parentLabel}: 'fontSize' は 1 以上の安全な整数で指定してください。`;
      case "rulesets":
        if (err.keyword === "minItems") {
          return `${parentLabel}: 'rulesets' には 1 件以上のルールセットを指定してください。`;
        }
        return `${parentLabel}: 'rulesets' は配列で指定してください。`;
      case "rules":
        return `${parentLabel}: 'rules' は配列で指定してください。`;
      case "prefix":
      case "suffix":
      case "text":
        return `${parentLabel}: '${prop}' は文字列で指定してください。`;
      default:
        return `${parentLabel}: '${prop}' の値が不正です (${err.message || err.keyword})。`;
    }
  };

  const mapAjvErrorsToDiagnostics = (
    ajvErrors,
    parsed,
    doc,
    yamlText,
    lineCounter,
    yamlApi,
    { supportedVersion = "1.0" } = {}
  ) => {
    const diagnostics = [];
    const compoundPaths = new Set();

    // Detect instancePaths that have anyOf/oneOf errors so child errors collapse to a single user-facing diagnostic
    for (const err of ajvErrors) {
      if (err.keyword === "anyOf" || err.keyword === "oneOf") {
        compoundPaths.add(err.instancePath || "");
      }
    }

    const emittedCompoundPaths = new Set();

    for (const err of ajvErrors) {
      if (!err || err.keyword === "if") {
        continue;
      }

      const instancePath = err.instancePath || "";

      // Reclassify rule selector/color/padding to semantic warning handling (never schema error)
      if (RULE_WARNING_PROP_REGEX.test(instancePath)) {
        continue;
      }
      if (
        RULE_OBJECT_PATH_REGEX.test(instancePath) &&
        err.keyword === "required" &&
        err.params &&
        err.params.missingProperty === "selector"
      ) {
        continue;
      }

      // Collapse anyOf/oneOf children into the parent compound error
      if (compoundPaths.has(instancePath)) {
        if (err.keyword !== "anyOf" && err.keyword !== "oneOf") {
          continue;
        }
        if (emittedCompoundPaths.has(instancePath)) {
          continue;
        }
        emittedCompoundPaths.add(instancePath);
      }

      let targetPointer = instancePath;
      let rangeMode = "value";

      if (err.keyword === "additionalProperties" && err.params && err.params.additionalProperty) {
        const escapedProp = escapeJsonPointerSegment(err.params.additionalProperty);
        targetPointer = instancePath ? `${instancePath}/${escapedProp}` : `/${escapedProp}`;
        rangeMode = "key";
      } else if (err.keyword === "required") {
        rangeMode = "parent";
      } else if (
        err.keyword === "minLength" ||
        err.keyword === "maxLength" ||
        err.keyword === "pattern"
      ) {
        const target = resolveAstTarget(doc, instancePath, yamlApi);
        const valRange = getNodeRangePair(target.node);
        const isEmptyScalar =
          !valRange ||
          valRange[1] <= valRange[0] ||
          (yamlApi.isScalar(target.node) && target.node.value === "");
        rangeMode = isEmptyScalar ? "pair" : "value";
      } else if (err.keyword === "minItems" || err.keyword === "maxItems") {
        rangeMode = "value";
      }

      const pos = resolveRangeForPointer(doc, targetPointer, yamlText, lineCounter, yamlApi, {
        mode: rangeMode,
      });
      const message = formatSchemaErrorMessage(err, parsed, { supportedVersion });

      diagnostics.push({
        severity: "error",
        from: pos.from,
        to: pos.to,
        line: pos.line,
        col: pos.col,
        message,
        instancePath: targetPointer,
        source: "schema",
      });
    }

    return diagnostics;
  };

  const exported = {
    getContextLabel,
    formatSchemaErrorMessage,
    mapAjvErrorsToDiagnostics,
  };

  if (scope) {
    scope.__webpageAnnotatorSchemaDiagnostics = exported;
  }
})();
