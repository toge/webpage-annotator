"use strict";

(() => {
  const SUPPORTED_VERSION = "1.0";
  const LEGACY_STORAGE_KEY = "yamlConfig";
  const LEGACY_STORAGE_PREFIX = "yamlConfig:";
  const DEFAULT_COLOR = "#FF3B30";
  const DEFAULT_PADDING = 0;
  const DEFAULT_START_NUMBER = 1;
  const DEFAULT_PREFIX = "";
  const DEFAULT_SUFFIX = "";
  const DEFAULT_TEXT = null;
  const NUMBERING_MODE_GLOBAL = "global";
  const NUMBERING_MODE_PER_RULE = "perRule";
  const DEFAULT_NUMBERING_MODE = NUMBERING_MODE_GLOBAL;
  const VALID_NUMBERING_MODES = new Set([NUMBERING_MODE_GLOBAL, NUMBERING_MODE_PER_RULE]);
  const DEFAULT_ROUNDED = false;
  const DEFAULT_FONT_SIZE = 11;
  const URL_PATTERN_TYPE_WILDCARD = "wildcard";
  const URL_PATTERN_TYPE_REGEX = "regex";
  const DEFAULT_URL_PATTERN_TYPE = URL_PATTERN_TYPE_WILDCARD;
  const VALID_URL_PATTERN_TYPES = new Set([URL_PATTERN_TYPE_WILDCARD, URL_PATTERN_TYPE_REGEX]);
  const MAX_ALIAS_COUNT = 100;
  const MAX_DIAGNOSIS_CACHE_ENTRIES = 16;

  const DEFAULT_YAML = [
    'version: "1.0"',
    "pages:",
    '  - name: "サンプルページ"',
    '    url_pattern: "*"',
    "    startNumber: 1",
    '    numberingMode: "global"',
    "    rounded: false",
    "    rulesets:",
    '      - name: "画面構成説明"',
    "        rules:",
    '          - selector: "a"',
    '            color: "#FF3B30"',
    "            padding: 2",
    "          - selector: \"button, input[type='submit']\"",
    '            color: "#007AFF"',
    "            padding: 4",
    '      - name: "操作手順説明"',
    '        numberingMode: "perRule"',
    "        rules:",
    "          - selector: \"button, input[type='submit']\"",
    '            color: "#00AA99"',
    "            padding: 4",
    '            prefix: "手順-"',
  ].join("\n");

  const diagnosisCache = new Map();

  const getValidationBundle = () => {
    if (typeof window !== "undefined" && window && window.__webpageAnnotatorValidation) {
      return window.__webpageAnnotatorValidation;
    }
    if (typeof globalThis !== "undefined" && globalThis && globalThis.__webpageAnnotatorValidation) {
      return globalThis.__webpageAnnotatorValidation;
    }
    if (typeof self !== "undefined" && self && self.__webpageAnnotatorValidation) {
      return self.__webpageAnnotatorValidation;
    }
    return undefined;
  };

  const requireValidationBundle = () => {
    const bundle = getValidationBundle();
    if (
      !bundle ||
      !bundle.yaml ||
      typeof bundle.yaml.parseAllDocuments !== "function" ||
      typeof bundle.yaml.parseDocument !== "function" ||
      typeof bundle.yaml.stringify !== "function" ||
      typeof bundle.yaml.LineCounter !== "function" ||
      typeof bundle.validateSchema !== "function" ||
      typeof bundle.validateCssSelector !== "function"
    ) {
      throw new Error("YAML検証モジュールの読み込みに失敗しました。");
    }
    return bundle;
  };

  const isPlainObject = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value);

  const formatInvalidValue = (value) => {
    if (typeof value === "string") {
      return `"${value}"`;
    }
    try {
      const serialized = JSON.stringify(value);
      return serialized !== undefined ? serialized : String(value);
    } catch (_error) {
      return String(value);
    }
  };

  const isCatchAllPattern = (pattern, patternType = DEFAULT_URL_PATTERN_TYPE) => {
    if (typeof pattern !== "string") {
      return false;
    }
    const trimmed = pattern.trim();
    const resolvedType =
      patternType === undefined || patternType === null ? DEFAULT_URL_PATTERN_TYPE : patternType;
    if (resolvedType === URL_PATTERN_TYPE_WILDCARD) {
      return /^\*+$/.test(trimmed);
    }
    if (resolvedType === URL_PATTERN_TYPE_REGEX) {
      return trimmed === ".*" || trimmed === "^.*$" || trimmed === "^.*";
    }
    return false;
  };

  const escapeRegExp = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const wildcardToRegExpSource = (pattern) =>
    String(pattern)
      .split("*")
      .map((segment) => escapeRegExp(segment))
      .join(".*");

  const resolveUrlPatternType = (rawValue, label) => {
    if (rawValue === undefined || rawValue === null) {
      return DEFAULT_URL_PATTERN_TYPE;
    }
    if (typeof rawValue !== "string" || !VALID_URL_PATTERN_TYPES.has(rawValue)) {
      throw new Error(
        `${label}: 'url_pattern_type' は "${URL_PATTERN_TYPE_WILDCARD}" または "${URL_PATTERN_TYPE_REGEX}" で指定してください。`
      );
    }
    return rawValue;
  };

  const compileUrlPattern = (urlPattern, urlPatternType, pageLabel) => {
    if (urlPatternType === URL_PATTERN_TYPE_WILDCARD) {
      return new RegExp(`^(?:${wildcardToRegExpSource(urlPattern)})$`);
    }
    try {
      new RegExp(urlPattern);
      return new RegExp(`^(?:${urlPattern})$`);
    } catch (regexError) {
      throw new Error(`${pageLabel}: 'url_pattern' の正規表現が不正です (${regexError.message})。`);
    }
  };

  const isValidCssColor = (color) => {
    if (typeof CSS !== "undefined" && typeof CSS.supports === "function") {
      return CSS.supports("color", color);
    }
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      const probe = document.createElement("span");
      probe.style.color = "";
      probe.style.color = color;
      return probe.style.color !== "";
    }
    return true;
  };

  const resolveStartNumber = (rawValue, fallback, label) => {
    if (rawValue === undefined || rawValue === null) {
      return fallback;
    }
    if (typeof rawValue !== "number" || !Number.isSafeInteger(rawValue) || rawValue < 0) {
      throw new Error(`${label}: 'startNumber' は 0 以上の整数で指定してください。`);
    }
    return rawValue;
  };

  const resolveNumberingMode = (rawValue, fallback, label) => {
    if (rawValue === undefined || rawValue === null) {
      return fallback;
    }
    if (typeof rawValue !== "string" || !VALID_NUMBERING_MODES.has(rawValue)) {
      throw new Error(`${label}: 'numberingMode' は "global" または "perRule" で指定してください。`);
    }
    return rawValue;
  };

  const resolveRounded = (rawValue, fallback, label) => {
    if (rawValue === undefined || rawValue === null) {
      return fallback;
    }
    if (typeof rawValue !== "boolean") {
      throw new Error(`${label}: 'rounded' は真偽値（true または false）で指定してください。`);
    }
    return rawValue;
  };

  const resolveFontSize = (rawValue, fallback, label) => {
    if (rawValue === undefined || rawValue === null) {
      return fallback;
    }
    if (typeof rawValue !== "number" || !Number.isSafeInteger(rawValue) || rawValue < 1) {
      throw new Error(`${label}: 'fontSize' は 1 以上の安全な整数で指定してください。`);
    }
    return rawValue;
  };

  // --- JSON Pointer & YAML AST position utilities ---

  const escapeJsonPointerSegment = (segment) =>
    String(segment).replace(/~/g, "~0").replace(/\//g, "~1");

  const decodeJsonPointer = (pointer) => {
    if (typeof pointer !== "string" || pointer === "" || pointer === "/") {
      return [];
    }
    return pointer
      .replace(/^\//, "")
      .split("/")
      .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  };

  const buildJsonPointer = (segments) =>
    segments.length === 0 ? "" : `/${segments.map(escapeJsonPointerSegment).join("/")}`;

  const getNodeRangePair = (node) => {
    if (!node || !Array.isArray(node.range) || node.range.length < 2) {
      return null;
    }
    const start = node.range[0];
    const end = node.range[1];
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      return null;
    }
    return [start, end];
  };

  const getPairRange = (pair) => {
    if (!pair) {
      return null;
    }
    const keyRange = getNodeRangePair(pair.key);
    const valRange = getNodeRangePair(pair.value);
    if (keyRange && valRange) {
      return [keyRange[0], Math.max(keyRange[1], valRange[1])];
    }
    return keyRange || valRange || null;
  };

  const getLineCol = (lineCounter, offset, yamlText) => {
    if (lineCounter && typeof lineCounter.linePos === "function") {
      try {
        const clamped = Math.max(0, Math.min(offset, yamlText.length));
        const pos = lineCounter.linePos(clamped);
        if (pos && Number.isFinite(pos.line) && Number.isFinite(pos.col)) {
          return { line: pos.line, col: pos.col };
        }
      } catch (_err) {
        // fall through to manual computation
      }
    }
    let line = 1;
    let col = 1;
    const limit = Math.max(0, Math.min(offset, yamlText.length));
    for (let i = 0; i < limit; i += 1) {
      if (yamlText[i] === "\n") {
        line += 1;
        col = 1;
      } else {
        col += 1;
      }
    }
    return { line, col };
  };

  const normalizeRange = (rawRange, yamlText, lineCounter, { allowEmptyPoint = false } = {}) => {
    const length = typeof yamlText === "string" ? yamlText.length : 0;
    if (length === 0) {
      return { from: 0, to: 0, line: 1, col: 1 };
    }
    let from = 0;
    let to = Math.min(1, length);
    if (Array.isArray(rawRange) && rawRange.length >= 2) {
      const rawStart = Number.isFinite(rawRange[0]) ? rawRange[0] : 0;
      const rawEnd = Number.isFinite(rawRange[1]) ? rawRange[1] : rawStart;
      from = Math.max(0, Math.min(rawStart, length));
      to = Math.max(from, Math.min(rawEnd, length));
    }
    if (!allowEmptyPoint && to <= from) {
      if (from < length) {
        to = from + 1;
      } else {
        from = Math.max(0, length - 1);
        to = length;
      }
    }
    const { line, col } = getLineCol(lineCounter, from, yamlText);
    return { from, to, line, col };
  };

  const findPairInMap = (mapNode, key, doc, yamlApi, visited = new Set()) => {
    if (!mapNode || !yamlApi.isMap(mapNode) || !Array.isArray(mapNode.items)) {
      return null;
    }
    if (visited.has(mapNode)) {
      return null;
    }
    visited.add(mapNode);

    const mergePairs = [];
    for (const pair of mapNode.items) {
      if (!yamlApi.isPair(pair)) {
        continue;
      }
      const keyVal = yamlApi.isScalar(pair.key) ? String(pair.key.value) : null;
      if (keyVal === "<<") {
        mergePairs.push(pair);
        continue;
      }
      if (keyVal === key) {
        return { pair, viaMerge: false, aliasNode: null };
      }
    }

    // Search merged maps (<<: *anchor or <<: [*a, *b])
    for (const mergePair of mergePairs) {
      const val = mergePair.value;
      const candidates = yamlApi.isSeq(val) ? val.items : [val];
      for (const candidate of candidates) {
        let target = candidate;
        let aliasNode = null;
        if (yamlApi.isAlias(candidate) && typeof candidate.resolve === "function") {
          aliasNode = candidate;
          target = candidate.resolve(doc);
        }
        if (yamlApi.isMap(target)) {
          const found = findPairInMap(target, key, doc, yamlApi, visited);
          if (found) {
            return {
              pair: found.pair,
              viaMerge: true,
              aliasNode: found.aliasNode || aliasNode || mergePair.key,
            };
          }
        }
      }
    }
    return null;
  };

  const resolveAstTarget = (doc, instancePath, yamlApi) => {
    if (!doc || !doc.contents) {
      return {
        node: null,
        pair: null,
        parentNode: null,
        aliasNode: null,
      };
    }

    const tokens = decodeJsonPointer(instancePath);
    let current = doc.contents;
    let parentNode = null;
    let currentPair = null;
    let aliasNode = null;

    const unwrapAlias = (node) => {
      let cur = node;
      let seenAlias = null;
      let guard = 0;
      while (cur && yamlApi.isAlias(cur) && typeof cur.resolve === "function" && guard < 32) {
        if (!seenAlias) {
          seenAlias = cur;
        }
        cur = cur.resolve(doc);
        guard += 1;
      }
      return { resolved: cur, alias: seenAlias };
    };

    for (const token of tokens) {
      const { resolved, alias } = unwrapAlias(current);
      if (alias && !aliasNode) {
        aliasNode = alias;
      }
      parentNode = resolved || current;
      currentPair = null;

      if (yamlApi.isMap(resolved)) {
        const found = findPairInMap(resolved, token, doc, yamlApi);
        if (!found) {
          return {
            node: null,
            pair: null,
            parentNode: resolved,
            aliasNode: aliasNode || null,
          };
        }
        currentPair = found.pair;
        if (found.aliasNode) {
          aliasNode = found.aliasNode;
        }
        current = found.pair.value;
      } else if (yamlApi.isSeq(resolved) && Array.isArray(resolved.items)) {
        const index = Number(token);
        if (!Number.isInteger(index) || index < 0 || index >= resolved.items.length) {
          return {
            node: null,
            pair: null,
            parentNode: resolved,
            aliasNode: aliasNode || null,
          };
        }
        current = resolved.items[index];
      } else {
        return {
          node: null,
          pair: null,
          parentNode: resolved || parentNode,
          aliasNode: aliasNode || null,
        };
      }
    }

    const finalUnwrap = unwrapAlias(current);
    return {
      node: current,
      resolvedNode: finalUnwrap.resolved,
      pair: currentPair,
      parentNode,
      aliasNode: finalUnwrap.alias || aliasNode,
    };
  };

  const resolveRangeForPointer = (
    doc,
    instancePath,
    yamlText,
    lineCounter,
    yamlApi,
    { mode = "value" } = {}
  ) => {
    const target = resolveAstTarget(doc, instancePath, yamlApi);
    const docRange = doc && doc.contents ? getNodeRangePair(doc.contents) : null;
    const parentRange = getNodeRangePair(target.parentNode);

    const pickNonEmpty = (range) =>
      range && Number.isFinite(range[0]) && Number.isFinite(range[1]) && range[1] > range[0]
        ? range
        : null;

    let chosen = null;
    if (mode === "key") {
      chosen =
        pickNonEmpty(target.pair ? getNodeRangePair(target.pair.key) : null) ||
        pickNonEmpty(getPairRange(target.pair)) ||
        pickNonEmpty(getNodeRangePair(target.aliasNode)) ||
        pickNonEmpty(parentRange) ||
        pickNonEmpty(docRange);
    } else if (mode === "parent") {
      chosen =
        pickNonEmpty(getNodeRangePair(target.node)) ||
        pickNonEmpty(getPairRange(target.pair)) ||
        pickNonEmpty(parentRange) ||
        pickNonEmpty(getNodeRangePair(target.aliasNode)) ||
        pickNonEmpty(docRange);
    } else if (mode === "pair") {
      chosen =
        pickNonEmpty(getPairRange(target.pair)) ||
        pickNonEmpty(getNodeRangePair(target.node)) ||
        pickNonEmpty(getNodeRangePair(target.aliasNode)) ||
        pickNonEmpty(parentRange) ||
        pickNonEmpty(docRange);
    } else {
      // mode === "value" (default)
      chosen =
        pickNonEmpty(getNodeRangePair(target.node)) ||
        pickNonEmpty(getNodeRangePair(target.resolvedNode)) ||
        pickNonEmpty(getPairRange(target.pair)) ||
        pickNonEmpty(getNodeRangePair(target.aliasNode)) ||
        pickNonEmpty(parentRange) ||
        pickNonEmpty(docRange);
    }

    return normalizeRange(chosen, yamlText, lineCounter);
  };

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

  const RULE_WARNING_PROP_REGEX = /^\/pages\/\d+\/rulesets\/\d+\/rules\/\d+\/(?:selector|color|padding)$/;
  const RULE_OBJECT_PATH_REGEX = /^\/pages\/\d+\/rulesets\/\d+\/rules\/\d+$/;

  const formatSchemaErrorMessage = (err, parsed) => {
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
          return `'version' には "${SUPPORTED_VERSION}" を指定してください。`;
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
      return `'version' には "${SUPPORTED_VERSION}" を指定してください。`;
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

  const mapAjvErrorsToDiagnostics = (ajvErrors, parsed, doc, yamlText, lineCounter, yamlApi) => {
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
      const message = formatSchemaErrorMessage(err, parsed);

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

  const diagnoseConfig = (yamlText) => {
    const validation = requireValidationBundle();
    const yamlApi = validation.yaml;

    const hasDomSelectorCheck =
      typeof document !== "undefined" && typeof document.createDocumentFragment === "function";
    const hasCssSupports = typeof CSS !== "undefined" && typeof CSS.supports === "function";
    const cacheKey = `${hasDomSelectorCheck ? "1" : "0"}:${hasCssSupports ? "1" : "0"}:${
      typeof yamlText === "string" ? yamlText : ""
    }`;

    if (typeof yamlText === "string" && diagnosisCache.has(cacheKey)) {
      return diagnosisCache.get(cacheKey);
    }

    const pushDiagnosticUnique = (list, seenKeys, diag) => {
      const key = `${diag.severity}|${diag.from}|${diag.to}|${diag.instancePath || ""}|${diag.message}`;
      if (seenKeys.has(key)) {
        return;
      }
      seenKeys.add(key);
      list.push(diag);
    };

    const finalize = (diagnostics, resolvedConfig) => {
      diagnostics.sort((a, b) => {
        if (a.from !== b.from) {
          return a.from - b.from;
        }
        if (a.to !== b.to) {
          return a.to - b.to;
        }
        if (a.severity !== b.severity) {
          return a.severity === "error" ? -1 : 1;
        }
        return 0;
      });
      const errors = diagnostics.filter((d) => d.severity === "error");
      const warnings = diagnostics.filter((d) => d.severity === "warning");
      const result = {
        ok: errors.length === 0,
        config: errors.length === 0 ? resolvedConfig : null,
        diagnostics,
        errors,
        warnings,
      };
      if (typeof yamlText === "string") {
        if (diagnosisCache.size >= MAX_DIAGNOSIS_CACHE_ENTRIES) {
          const oldestKey = diagnosisCache.keys().next().value;
          diagnosisCache.delete(oldestKey);
        }
        diagnosisCache.set(cacheKey, result);
      }
      return result;
    };

    if (typeof yamlText !== "string" || !yamlText.trim()) {
      const isEmptyString = typeof yamlText !== "string" || yamlText.length === 0;
      const pos = isEmptyString
        ? { from: 0, to: 0, line: 1, col: 1 }
        : normalizeRange([0, 1], yamlText, null);
      return finalize(
        [
          {
            severity: "error",
            from: pos.from,
            to: pos.to,
            line: pos.line,
            col: pos.col,
            message: "YAMLを入力してください。",
            instancePath: "",
            source: "syntax",
          },
        ],
        null
      );
    }

    const lineCounter = new yamlApi.LineCounter();
    let docs;
    try {
      docs = yamlApi.parseAllDocuments(yamlText, {
        lineCounter,
        prettyErrors: true,
        version: "1.2",
        merge: true,
        customTags: ["timestamp"],
        uniqueKeys: true,
      });
    } catch (error) {
      const pos = normalizeRange(error && error.pos ? error.pos : [0, 1], yamlText, lineCounter);
      return finalize(
        [
          {
            severity: "error",
            from: pos.from,
            to: pos.to,
            line: pos.line,
            col: pos.col,
            message: `YAML構文エラー: ${error && error.message ? error.message : String(error)}`,
            instancePath: "",
            source: "syntax",
          },
        ],
        null
      );
    }

    const diagnostics = [];
    const seenKeys = new Set();

    if (!Array.isArray(docs) || docs.length === 0) {
      const pos = normalizeRange([0, 1], yamlText, lineCounter);
      pushDiagnosticUnique(diagnostics, seenKeys, {
        severity: "error",
        from: pos.from,
        to: pos.to,
        line: pos.line,
        col: pos.col,
        message: "YAMLを入力してください。",
        instancePath: "",
        source: "syntax",
      });
      return finalize(diagnostics, null);
    }

    if (docs.length > 1) {
      const secondDoc = docs[1];
      const secondRange = secondDoc && Array.isArray(secondDoc.range) ? secondDoc.range : [0, 1];
      const pos = normalizeRange(secondRange, yamlText, lineCounter);
      pushDiagnosticUnique(diagnostics, seenKeys, {
        severity: "error",
        from: pos.from,
        to: pos.to,
        line: pos.line,
        col: pos.col,
        message: "YAML構文エラー: 複数のYAMLドキュメントは指定できません。",
        instancePath: "",
        source: "syntax",
      });
    }

    for (const docItem of docs) {
      if (docItem && Array.isArray(docItem.errors)) {
        for (const syntaxErr of docItem.errors) {
          const rawPos = syntaxErr && Array.isArray(syntaxErr.pos) ? syntaxErr.pos : [0, 1];
          const pos = normalizeRange(rawPos, yamlText, lineCounter);
          pushDiagnosticUnique(diagnostics, seenKeys, {
            severity: "error",
            from: pos.from,
            to: pos.to,
            line: pos.line,
            col: pos.col,
            message: `YAML構文エラー: ${syntaxErr.message || String(syntaxErr)}`,
            instancePath: "",
            source: "syntax",
          });
        }
      }
      if (docItem && Array.isArray(docItem.warnings)) {
        for (const syntaxWarn of docItem.warnings) {
          const rawPos = syntaxWarn && Array.isArray(syntaxWarn.pos) ? syntaxWarn.pos : [0, 1];
          const pos = normalizeRange(rawPos, yamlText, lineCounter);
          pushDiagnosticUnique(diagnostics, seenKeys, {
            severity: "warning",
            from: pos.from,
            to: pos.to,
            line: pos.line,
            col: pos.col,
            message: `YAML警告: ${syntaxWarn.message || String(syntaxWarn)}`,
            instancePath: "",
            source: "syntax",
          });
        }
      }
    }

    const doc = docs[0];
    // doc.errors 確認後にのみ toJS() を呼ぶ
    if (diagnostics.some((d) => d.severity === "error")) {
      return finalize(diagnostics, null);
    }

    let parsed;
    try {
      parsed = doc.toJS({ maxAliasCount: MAX_ALIAS_COUNT });
    } catch (toJsError) {
      const rawPos = toJsError && Array.isArray(toJsError.pos) ? toJsError.pos : [0, 1];
      const pos = normalizeRange(rawPos, yamlText, lineCounter);
      pushDiagnosticUnique(diagnostics, seenKeys, {
        severity: "error",
        from: pos.from,
        to: pos.to,
        line: pos.line,
        col: pos.col,
        message: `YAML構文エラー: ${toJsError && toJsError.message ? toJsError.message : String(toJsError)}`,
        instancePath: "",
        source: "syntax",
      });
      return finalize(diagnostics, null);
    }

    // JSON Schema validation via standalone Ajv validator
    const schemaResult = validation.validateSchema(parsed);
    if (!schemaResult.valid && Array.isArray(schemaResult.errors)) {
      const schemaDiagnostics = mapAjvErrorsToDiagnostics(
        schemaResult.errors,
        parsed,
        doc,
        yamlText,
        lineCounter,
        yamlApi
      );
      for (const diag of schemaDiagnostics) {
        pushDiagnosticUnique(diagnostics, seenKeys, diag);
      }
    }

    // Semantic validation & config resolution (collects ALL errors and warnings)
    const domSelectorValidator = hasDomSelectorCheck ? document.createDocumentFragment() : null;
    const resolvedPages = [];

    if (isPlainObject(parsed) && Array.isArray(parsed.pages)) {
      parsed.pages.forEach((rawPage, pageIndex) => {
        if (!isPlainObject(rawPage)) {
          return;
        }
        const pageNo = pageIndex + 1;
        const hasValidPageName = typeof rawPage.name === "string" && rawPage.name.trim() !== "";
        const pageName = hasValidPageName ? rawPage.name.trim() : "";
        const pageLabel = hasValidPageName ? `ページ "${pageName}"` : `ページ #${pageNo}`;

        const hasValidUrlPattern =
          typeof rawPage.url_pattern === "string" && rawPage.url_pattern.trim() !== "";
        const urlPattern = hasValidUrlPattern ? rawPage.url_pattern.trim() : "";

        let urlPatternType = DEFAULT_URL_PATTERN_TYPE;
        if (
          rawPage.url_pattern_type !== undefined &&
          rawPage.url_pattern_type !== null &&
          typeof rawPage.url_pattern_type === "string" &&
          VALID_URL_PATTERN_TYPES.has(rawPage.url_pattern_type)
        ) {
          urlPatternType = rawPage.url_pattern_type;
        }

        let urlRegex = null;
        if (hasValidUrlPattern) {
          try {
            urlRegex = compileUrlPattern(urlPattern, urlPatternType, pageLabel);
          } catch (regexError) {
            const ptr = buildJsonPointer(["pages", pageIndex, "url_pattern"]);
            const pos = resolveRangeForPointer(doc, ptr, yamlText, lineCounter, yamlApi, {
              mode: "value",
            });
            pushDiagnosticUnique(diagnostics, seenKeys, {
              severity: "error",
              from: pos.from,
              to: pos.to,
              line: pos.line,
              col: pos.col,
              message: regexError.message,
              instancePath: ptr,
              source: "semantic",
            });
          }
        }

        const startNumber =
          typeof rawPage.startNumber === "number" &&
          Number.isSafeInteger(rawPage.startNumber) &&
          rawPage.startNumber >= 0
            ? rawPage.startNumber
            : DEFAULT_START_NUMBER;
        const numberingMode =
          typeof rawPage.numberingMode === "string" &&
          VALID_NUMBERING_MODES.has(rawPage.numberingMode)
            ? rawPage.numberingMode
            : DEFAULT_NUMBERING_MODE;
        const rounded = typeof rawPage.rounded === "boolean" ? rawPage.rounded : DEFAULT_ROUNDED;
        const fontSize =
          typeof rawPage.fontSize === "number" &&
          Number.isSafeInteger(rawPage.fontSize) &&
          rawPage.fontSize >= 1
            ? rawPage.fontSize
            : DEFAULT_FONT_SIZE;

        if (!Array.isArray(rawPage.rulesets)) {
          return;
        }

        const seenRulesetNames = new Set();
        const resolvedRulesets = [];

        rawPage.rulesets.forEach((rawRuleset, rsIndex) => {
          if (!isPlainObject(rawRuleset)) {
            return;
          }
          const rulesetNo = rsIndex + 1;
          const hasValidRsName =
            typeof rawRuleset.name === "string" && rawRuleset.name.trim() !== "";
          const rulesetName = hasValidRsName ? rawRuleset.name.trim() : "";
          const rulesetLabel = hasValidRsName
            ? `${pageLabel} > ルールセット "${rulesetName}"`
            : `${pageLabel} > ルールセット #${rulesetNo}`;

          if (hasValidRsName) {
            if (seenRulesetNames.has(rulesetName)) {
              const ptr = buildJsonPointer(["pages", pageIndex, "rulesets", rsIndex, "name"]);
              const pos = resolveRangeForPointer(doc, ptr, yamlText, lineCounter, yamlApi, {
                mode: "value",
              });
              pushDiagnosticUnique(diagnostics, seenKeys, {
                severity: "error",
                from: pos.from,
                to: pos.to,
                line: pos.line,
                col: pos.col,
                message: `${pageLabel}: ルールセット名 "${rulesetName}" が重複しています。`,
                instancePath: ptr,
                source: "semantic",
              });
            } else {
              seenRulesetNames.add(rulesetName);
            }
          }

          const rsStartNumber =
            rawRuleset.startNumber === undefined || rawRuleset.startNumber === null
              ? startNumber
              : typeof rawRuleset.startNumber === "number" &&
                  Number.isSafeInteger(rawRuleset.startNumber) &&
                  rawRuleset.startNumber >= 0
                ? rawRuleset.startNumber
                : startNumber;
          const rsNumberingMode =
            rawRuleset.numberingMode === undefined || rawRuleset.numberingMode === null
              ? numberingMode
              : typeof rawRuleset.numberingMode === "string" &&
                  VALID_NUMBERING_MODES.has(rawRuleset.numberingMode)
                ? rawRuleset.numberingMode
                : numberingMode;
          const rsRounded =
            rawRuleset.rounded === undefined || rawRuleset.rounded === null
              ? rounded
              : typeof rawRuleset.rounded === "boolean"
                ? rawRuleset.rounded
                : rounded;
          const rsFontSize =
            rawRuleset.fontSize === undefined || rawRuleset.fontSize === null
              ? fontSize
              : typeof rawRuleset.fontSize === "number" &&
                  Number.isSafeInteger(rawRuleset.fontSize) &&
                  rawRuleset.fontSize >= 1
                ? rawRuleset.fontSize
                : fontSize;

          if (!Array.isArray(rawRuleset.rules)) {
            return;
          }

          const validRules = [];
          const rulesetWarnings = [];

          rawRuleset.rules.forEach((rawRule, ruleIndex) => {
            const ruleLabel = `${rulesetLabel} > ルール #${ruleIndex + 1}`;
            const ruleBaseSegments = ["pages", pageIndex, "rulesets", rsIndex, "rules", ruleIndex];
            const rulePointer = buildJsonPointer(ruleBaseSegments);

            if (!isPlainObject(rawRule)) {
              const msg = `${ruleLabel}: オブジェクトではないためスキップしました。`;
              rulesetWarnings.push(msg);
              const pos = resolveRangeForPointer(doc, rulePointer, yamlText, lineCounter, yamlApi, {
                mode: "value",
              });
              pushDiagnosticUnique(diagnostics, seenKeys, {
                severity: "warning",
                from: pos.from,
                to: pos.to,
                line: pos.line,
                col: pos.col,
                message: msg,
                instancePath: rulePointer,
                source: "semantic",
              });
              return;
            }

            const prefix =
              typeof rawRule.prefix === "string" ? rawRule.prefix : DEFAULT_PREFIX;
            const suffix =
              typeof rawRule.suffix === "string" ? rawRule.suffix : DEFAULT_SUFFIX;
            const text =
              typeof rawRule.text === "string" && rawRule.text !== ""
                ? rawRule.text
                : DEFAULT_TEXT;

            const selectorPointer = buildJsonPointer([...ruleBaseSegments, "selector"]);
            if (typeof rawRule.selector !== "string" || !rawRule.selector.trim()) {
              const msg = `${ruleLabel}: 'selector' が未指定または空のためスキップしました。`;
              rulesetWarnings.push(msg);
              const hasSelectorKey = Object.prototype.hasOwnProperty.call(rawRule, "selector");
              const pos = resolveRangeForPointer(
                doc,
                hasSelectorKey ? selectorPointer : rulePointer,
                yamlText,
                lineCounter,
                yamlApi,
                { mode: hasSelectorKey ? "pair" : "parent" }
              );
              pushDiagnosticUnique(diagnostics, seenKeys, {
                severity: "warning",
                from: pos.from,
                to: pos.to,
                line: pos.line,
                col: pos.col,
                message: msg,
                instancePath: hasSelectorKey ? selectorPointer : rulePointer,
                source: "semantic",
              });
              return;
            }

            const selector = rawRule.selector.trim();
            const sharedSelectorResult = validation.validateCssSelector(selector);
            if (!sharedSelectorResult.valid) {
              const msg = `${ruleLabel}: 不正なCSSセレクタ "${selector}" をスキップしました (${sharedSelectorResult.error})。`;
              rulesetWarnings.push(msg);
              const pos = resolveRangeForPointer(
                doc,
                selectorPointer,
                yamlText,
                lineCounter,
                yamlApi,
                { mode: "value" }
              );
              pushDiagnosticUnique(diagnostics, seenKeys, {
                severity: "warning",
                from: pos.from,
                to: pos.to,
                line: pos.line,
                col: pos.col,
                message: msg,
                instancePath: selectorPointer,
                source: "semantic",
              });
              return;
            }

            // sidepanel DOM compatibility check: never alters valid rule count / save parity with worker
            if (domSelectorValidator && typeof domSelectorValidator.querySelector === "function") {
              try {
                domSelectorValidator.querySelector(selector);
              } catch (domError) {
                const compatMsg = `${ruleLabel}: 互換性警告 - ブラウザの querySelector がセレクタ "${selector}" を拒否しました (${domError.message})。`;
                rulesetWarnings.push(compatMsg);
                const pos = resolveRangeForPointer(
                  doc,
                  selectorPointer,
                  yamlText,
                  lineCounter,
                  yamlApi,
                  { mode: "value" }
                );
                pushDiagnosticUnique(diagnostics, seenKeys, {
                  severity: "warning",
                  from: pos.from,
                  to: pos.to,
                  line: pos.line,
                  col: pos.col,
                  message: compatMsg,
                  instancePath: selectorPointer,
                  source: "compat",
                });
              }
            }

            let color = DEFAULT_COLOR;
            if (rawRule.color !== undefined && rawRule.color !== null) {
              const colorPointer = buildJsonPointer([...ruleBaseSegments, "color"]);
              if (typeof rawRule.color !== "string") {
                const msg = `${ruleLabel}: 不正な色 ${formatInvalidValue(rawRule.color)} のためデフォルト色 (${DEFAULT_COLOR}) を使用します。`;
                rulesetWarnings.push(msg);
                const pos = resolveRangeForPointer(
                  doc,
                  colorPointer,
                  yamlText,
                  lineCounter,
                  yamlApi,
                  { mode: "value" }
                );
                pushDiagnosticUnique(diagnostics, seenKeys, {
                  severity: "warning",
                  from: pos.from,
                  to: pos.to,
                  line: pos.line,
                  col: pos.col,
                  message: msg,
                  instancePath: colorPointer,
                  source: "semantic",
                });
              } else {
                const candidateColor = rawRule.color.trim();
                if (candidateColor !== "") {
                  if (isValidCssColor(candidateColor)) {
                    color = candidateColor;
                  } else {
                    const msg = `${ruleLabel}: 不正な色 "${candidateColor}" のためデフォルト色 (${DEFAULT_COLOR}) を使用します。`;
                    rulesetWarnings.push(msg);
                    const pos = resolveRangeForPointer(
                      doc,
                      colorPointer,
                      yamlText,
                      lineCounter,
                      yamlApi,
                      { mode: "value" }
                    );
                    pushDiagnosticUnique(diagnostics, seenKeys, {
                      severity: "warning",
                      from: pos.from,
                      to: pos.to,
                      line: pos.line,
                      col: pos.col,
                      message: msg,
                      instancePath: colorPointer,
                      source: "semantic",
                    });
                  }
                }
              }
            }

            let padding = DEFAULT_PADDING;
            if (rawRule.padding !== undefined && rawRule.padding !== null) {
              if (
                typeof rawRule.padding === "number" &&
                Number.isFinite(rawRule.padding) &&
                rawRule.padding >= 0
              ) {
                padding = rawRule.padding;
              } else {
                const paddingPointer = buildJsonPointer([...ruleBaseSegments, "padding"]);
                const msg = `${ruleLabel}: 不正な padding ${formatInvalidValue(rawRule.padding)} のためデフォルト値 (${DEFAULT_PADDING}) を使用します。`;
                rulesetWarnings.push(msg);
                const pos = resolveRangeForPointer(
                  doc,
                  paddingPointer,
                  yamlText,
                  lineCounter,
                  yamlApi,
                  { mode: "value" }
                );
                pushDiagnosticUnique(diagnostics, seenKeys, {
                  severity: "warning",
                  from: pos.from,
                  to: pos.to,
                  line: pos.line,
                  col: pos.col,
                  message: msg,
                  instancePath: paddingPointer,
                  source: "semantic",
                });
              }
            }

            validRules.push({ selector, color, padding, prefix, suffix, text });
          });

          if (validRules.length === 0) {
            const detail = rulesetWarnings.length > 0 ? `\n${rulesetWarnings.join("\n")}` : "";
            const rulesPtr = buildJsonPointer(["pages", pageIndex, "rulesets", rsIndex, "rules"]);
            const pos = resolveRangeForPointer(doc, rulesPtr, yamlText, lineCounter, yamlApi, {
              mode: "value",
            });
            pushDiagnosticUnique(diagnostics, seenKeys, {
              severity: "error",
              from: pos.from,
              to: pos.to,
              line: pos.line,
              col: pos.col,
              message: `${rulesetLabel}: 有効なルールがありません。${detail}`,
              instancePath: rulesPtr,
              source: "semantic",
            });
          }

          resolvedRulesets.push({
            name: rulesetName,
            startNumber: rsStartNumber,
            numberingMode: rsNumberingMode,
            rounded: rsRounded,
            fontSize: rsFontSize,
            rules: validRules,
            warnings: rulesetWarnings,
          });
        });

        resolvedPages.push({
          name: pageName,
          urlPattern,
          urlPatternType,
          urlRegex,
          startNumber,
          numberingMode,
          rounded,
          fontSize,
          rulesets: resolvedRulesets,
        });
      });
    }

    return finalize(diagnostics, {
      version: SUPPORTED_VERSION,
      pages: resolvedPages,
    });
  };

  const parseAndValidateConfig = (yamlText) => {
    const diagnosis = diagnoseConfig(yamlText);
    if (!diagnosis.ok) {
      const firstError = diagnosis.errors[0];
      throw new Error(firstError ? firstError.message : "YAMLの検証に失敗しました。");
    }
    return diagnosis.config;
  };

  const parseLegacyRules = (rawRules, rulesetLabel, validateCssSelector) => {
    if (!Array.isArray(rawRules)) {
      throw new Error(`${rulesetLabel}: 'rules' は配列で指定してください。`);
    }

    const rules = [];
    const warnings = [];

    rawRules.forEach((rawRule, index) => {
      const ruleLabel = `${rulesetLabel} > ルール #${index + 1}`;
      if (!isPlainObject(rawRule)) {
        warnings.push(`${ruleLabel}: オブジェクトではないためスキップしました。`);
        return;
      }

      let prefix = DEFAULT_PREFIX;
      if (rawRule.prefix !== undefined && rawRule.prefix !== null) {
        if (typeof rawRule.prefix !== "string") {
          throw new Error(`${ruleLabel}: 'prefix' は文字列で指定してください。`);
        }
        prefix = rawRule.prefix;
      }

      let suffix = DEFAULT_SUFFIX;
      if (rawRule.suffix !== undefined && rawRule.suffix !== null) {
        if (typeof rawRule.suffix !== "string") {
          throw new Error(`${ruleLabel}: 'suffix' は文字列で指定してください。`);
        }
        suffix = rawRule.suffix;
      }

      let text = DEFAULT_TEXT;
      if (rawRule.text !== undefined && rawRule.text !== null) {
        if (typeof rawRule.text !== "string") {
          throw new Error(`${ruleLabel}: 'text' は文字列で指定してください。`);
        }
        if (rawRule.text !== "") {
          text = rawRule.text;
        }
      }

      if (typeof rawRule.selector !== "string" || !rawRule.selector.trim()) {
        warnings.push(`${ruleLabel}: 'selector' が未指定または空のためスキップしました。`);
        return;
      }

      const selector = rawRule.selector.trim();
      const selectorCheck = validateCssSelector(selector);
      if (!selectorCheck.valid) {
        warnings.push(
          `${ruleLabel}: 不正なCSSセレクタ "${selector}" をスキップしました (${selectorCheck.error})。`
        );
        return;
      }

      let color = DEFAULT_COLOR;
      if (rawRule.color !== undefined && rawRule.color !== null) {
        if (typeof rawRule.color !== "string") {
          warnings.push(
            `${ruleLabel}: 不正な色 ${formatInvalidValue(rawRule.color)} のためデフォルト色 (${DEFAULT_COLOR}) を使用します。`
          );
        } else {
          const candidateColor = rawRule.color.trim();
          if (candidateColor !== "") {
            if (isValidCssColor(candidateColor)) {
              color = candidateColor;
            } else {
              warnings.push(
                `${ruleLabel}: 不正な色 "${candidateColor}" のためデフォルト色 (${DEFAULT_COLOR}) を使用します。`
              );
            }
          }
        }
      }

      let padding = DEFAULT_PADDING;
      if (rawRule.padding !== undefined && rawRule.padding !== null) {
        if (
          typeof rawRule.padding === "number" &&
          Number.isFinite(rawRule.padding) &&
          rawRule.padding >= 0
        ) {
          padding = rawRule.padding;
        } else {
          warnings.push(
            `${ruleLabel}: 不正な padding ${formatInvalidValue(rawRule.padding)} のためデフォルト値 (${DEFAULT_PADDING}) を使用します。`
          );
        }
      }

      rules.push({ selector, color, padding, prefix, suffix, text });
    });

    if (rules.length === 0) {
      const detail = warnings.length > 0 ? `\n${warnings.join("\n")}` : "";
      throw new Error(`${rulesetLabel}: 有効なルールがありません。${detail}`);
    }

    return { rules, warnings };
  };

  const normalizeUrlKey = (url) => {
    if (typeof url !== "string" || !url) {
      return null;
    }
    const normalized = url.split("#")[0];
    return normalized || null;
  };

  const getUrlMatchCandidates = (url) => {
    if (url.includes("?") || url.endsWith("//")) {
      return [url];
    }
    const alternateUrl = url.endsWith("/") ? url.slice(0, -1) : `${url}/`;
    return [url, alternateUrl];
  };

  const findMatchingPage = (pages, url) => {
    if (!Array.isArray(pages)) {
      return null;
    }
    const targetUrl = normalizeUrlKey(url);
    if (!targetUrl) {
      return null;
    }
    const targetUrls = getUrlMatchCandidates(targetUrl);
    for (const page of pages) {
      if (page && page.urlRegex instanceof RegExp && targetUrls.some(candidate => page.urlRegex.test(candidate))) {
        return page;
      }
    }
    return null;
  };

  const resolveSelectedRuleset = (page, savedRulesetName) => {
    if (!page || !Array.isArray(page.rulesets) || page.rulesets.length === 0) {
      return null;
    }
    if (typeof savedRulesetName === "string" && savedRulesetName) {
      const matched = page.rulesets.find((rs) => rs.name === savedRulesetName);
      if (matched) {
        return matched;
      }
    }
    return page.rulesets[0];
  };

  const extractLegacyEntries = (storageItems) => {
    if (!isPlainObject(storageItems)) {
      return [];
    }
    const urlEntries = [];
    let defaultEntry = null;
    for (const key of Object.keys(storageItems)) {
      const value = storageItems[key];
      if (typeof value !== "string" || !value.trim()) {
        continue;
      }
      if (key === LEGACY_STORAGE_KEY) {
        defaultEntry = { key, url: null, yaml: value };
      } else if (key.startsWith(LEGACY_STORAGE_PREFIX)) {
        const url = key.slice(LEGACY_STORAGE_PREFIX.length);
        if (url) {
          urlEntries.push({ key, url, yaml: value });
        }
      }
    }
    urlEntries.sort((a, b) => a.key.localeCompare(b.key));
    if (defaultEntry) {
      urlEntries.push(defaultEntry);
    }
    return urlEntries;
  };

  const buildLegacyExportPayload = (legacyEntries) => ({
    format: "webpage-annotator-legacy-backup",
    version: 1,
    exportedAt: new Date().toISOString(),
    entries: Array.isArray(legacyEntries)
      ? legacyEntries.map((entry) => ({
          key: entry.key,
          url: entry.url,
          yaml: entry.yaml,
        }))
      : [],
  });

  const parseSingleYamlObject = (yamlText, yamlApi) => {
    const docs = yamlApi.parseAllDocuments(yamlText, {
      prettyErrors: true,
      version: "1.2",
      merge: true,
      customTags: ["timestamp"],
      uniqueKeys: true,
    });
    if (docs.length > 1) {
      throw new Error("複数のYAMLドキュメントは指定できません。");
    }
    const doc = docs[0];
    if (!doc) {
      throw new Error("YAMLが空です。");
    }
    if (Array.isArray(doc.errors) && doc.errors.length > 0) {
      throw new Error(`YAML構文エラー: ${doc.errors[0].message}`);
    }
    return doc.toJS({ maxAliasCount: MAX_ALIAS_COUNT });
  };

  const migrateLegacyConfigs = (legacyEntries, options = {}) => {
    const validation = requireValidationBundle();
    const yamlApi = validation.yaml;

    if (!Array.isArray(legacyEntries) || legacyEntries.length === 0) {
      throw new Error("移行対象の旧設定が見つかりませんでした。");
    }

    const pages = [];
    const warnings = [];
    const failedEntries = [];
    const migratedKeys = [];
    const usedPageNames = new Set();

    let existingRoot = null;
    let existingPages = [];
    if (options && typeof options.existingYaml === "string") {
      try {
        parseAndValidateConfig(options.existingYaml);
      } catch (existingError) {
        const detail =
          existingError && existingError.message ? existingError.message : String(existingError);
        throw new Error(
          `現在のYAML設定にエラーがあるため、未移行の旧設定を再移行できません。先に現在のYAMLエラーを修正してください。\n詳細: ${detail}`
        );
      }
      const loadedExisting = parseSingleYamlObject(options.existingYaml, yamlApi);
      if (isPlainObject(loadedExisting) && Array.isArray(loadedExisting.pages)) {
        existingRoot = loadedExisting;
        existingPages = loadedExisting.pages.slice();
        for (const page of existingPages) {
          if (isPlainObject(page) && typeof page.name === "string" && page.name.trim()) {
            usedPageNames.add(page.name.trim());
          }
        }
      }
    }

    const makeUniquePageName = (baseName) => {
      let candidate = baseName;
      let counter = 2;
      while (usedPageNames.has(candidate)) {
        candidate = `${baseName} (${counter})`;
        counter += 1;
      }
      usedPageNames.add(candidate);
      return candidate;
    };

    for (const entry of legacyEntries) {
      const entryLabel = entry && entry.url ? `旧設定 (${entry.url})` : "旧設定 (共通)";
      try {
        if (!entry || typeof entry.yaml !== "string" || !entry.yaml.trim()) {
          throw new Error("YAMLが空です。");
        }
        let parsed;
        try {
          parsed = parseSingleYamlObject(entry.yaml, yamlApi);
        } catch (parseError) {
          throw new Error(
            parseError && parseError.message ? parseError.message : String(parseError)
          );
        }
        if (!isPlainObject(parsed)) {
          throw new Error("ルートがオブジェクトではありません。");
        }

        const startNumber = resolveStartNumber(parsed.startNumber, DEFAULT_START_NUMBER, entryLabel);
        const numberingMode = resolveNumberingMode(
          parsed.numberingMode,
          DEFAULT_NUMBERING_MODE,
          entryLabel
        );
        const rounded = resolveRounded(parsed.rounded, DEFAULT_ROUNDED, entryLabel);
        const { rules, warnings: ruleWarnings } = parseLegacyRules(
          parsed.rules,
          entryLabel,
          validation.validateCssSelector
        );

        for (const w of ruleWarnings) {
          warnings.push(w);
        }

        const serializedRules = rules.map((rule) => {
          const obj = {
            selector: rule.selector,
            color: rule.color,
            padding: rule.padding,
          };
          if (rule.prefix !== DEFAULT_PREFIX) {
            obj.prefix = rule.prefix;
          }
          if (rule.suffix !== DEFAULT_SUFFIX) {
            obj.suffix = rule.suffix;
          }
          if (rule.text !== DEFAULT_TEXT) {
            obj.text = rule.text;
          }
          return obj;
        });

        const pageName = makeUniquePageName(
          entry.url ? `移行: ${entry.url}` : "移行された共通設定"
        );
        const normalizedEntryUrl = entry.url ? normalizeUrlKey(entry.url) || entry.url : null;
        const urlPattern = normalizedEntryUrl ? escapeRegExp(normalizedEntryUrl) : ".*";

        pages.push({
          name: pageName,
          url_pattern_type: URL_PATTERN_TYPE_REGEX,
          url_pattern: urlPattern,
          startNumber,
          numberingMode,
          rounded,
          rulesets: [
            {
              name: "移行されたルールセット",
              rules: serializedRules,
            },
          ],
        });
        if (typeof entry.key === "string" && entry.key) {
          migratedKeys.push(entry.key);
        }
      } catch (error) {
        const reason = error && error.message ? error.message : String(error);
        failedEntries.push({
          key: entry ? entry.key : "",
          url: entry ? entry.url : null,
          yaml: entry && typeof entry.yaml === "string" ? entry.yaml : "",
          reason,
        });
        warnings.push(`${entryLabel}: 自動移行をスキップしました (${reason})`);
      }
    }

    if (pages.length === 0) {
      const detail = failedEntries.map((item) => `- ${item.key}: ${item.reason}`).join("\n");
      throw new Error(
        `旧設定を自動移行できませんでした。先に「旧設定をエクスポート」してバックアップを保存してください。\n${detail}`
      );
    }

    const urlSpecificNewPages = pages.filter(
      (page) => !isCatchAllPattern(page.url_pattern, page.url_pattern_type)
    );
    const commonNewPages = pages.filter((page) =>
      isCatchAllPattern(page.url_pattern, page.url_pattern_type)
    );

    let finalPages = [...urlSpecificNewPages, ...commonNewPages];
    if (existingPages.length > 0) {
      const catchAllIndex = existingPages.findIndex(
        (page) => isPlainObject(page) && isCatchAllPattern(page.url_pattern, page.url_pattern_type)
      );
      if (catchAllIndex >= 0) {
        let targetCatchAllPage = existingPages[catchAllIndex];
        if (commonNewPages.length > 0) {
          const existingRulesets = Array.isArray(targetCatchAllPage.rulesets)
            ? targetCatchAllPage.rulesets.slice()
            : [];
          const usedRulesetNames = new Set(
            existingRulesets
              .map((rs) =>
                isPlainObject(rs) && typeof rs.name === "string" ? rs.name.trim() : ""
              )
              .filter(Boolean)
          );
          const makeUniqueRulesetName = (baseName) => {
            let candidate = baseName;
            let counter = 2;
            while (usedRulesetNames.has(candidate)) {
              candidate = `${baseName} (${counter})`;
              counter += 1;
            }
            usedRulesetNames.add(candidate);
            return candidate;
          };
          const mergedRulesets = [...existingRulesets];
          for (const commonPage of commonNewPages) {
            const sourceRulesets = Array.isArray(commonPage.rulesets) ? commonPage.rulesets : [];
            for (const sourceRs of sourceRulesets) {
              const rawName =
                isPlainObject(sourceRs) && typeof sourceRs.name === "string" && sourceRs.name.trim()
                  ? sourceRs.name.trim()
                  : "移行された共通ルールセット";
              const baseName =
                rawName === "移行されたルールセット" ? "移行された共通ルールセット" : rawName;
              mergedRulesets.push({
                name: makeUniqueRulesetName(baseName),
                startNumber: commonPage.startNumber,
                numberingMode: commonPage.numberingMode,
                rounded: commonPage.rounded,
                rules: sourceRs.rules,
              });
            }
          }
          targetCatchAllPage = {
            ...targetCatchAllPage,
            rulesets: mergedRulesets,
          };
        }
        finalPages = [
          ...existingPages.slice(0, catchAllIndex),
          ...urlSpecificNewPages,
          targetCatchAllPage,
          ...existingPages.slice(catchAllIndex + 1),
        ];
      } else {
        finalPages = [...existingPages, ...urlSpecificNewPages, ...commonNewPages];
      }
    }

    const dumpRoot = existingRoot
      ? {
          ...existingRoot,
          version: SUPPORTED_VERSION,
          pages: finalPages,
        }
      : {
          version: SUPPORTED_VERSION,
          pages: finalPages,
        };

    const yamlText = yamlApi
      .stringify(dumpRoot, {
        aliasDuplicateObjects: false,
        lineWidth: 0,
      })
      .trimEnd();

    // 生成されたYAMLが新スキーマで確実に検証通過することを確認
    parseAndValidateConfig(yamlText);

    return {
      yamlText,
      migratedCount: pages.length,
      migratedKeys,
      warnings,
      failedEntries,
    };
  };

  const exportedConfig = {
    SUPPORTED_VERSION,
    LEGACY_STORAGE_KEY,
    LEGACY_STORAGE_PREFIX,
    DEFAULT_COLOR,
    DEFAULT_PADDING,
    DEFAULT_START_NUMBER,
    DEFAULT_PREFIX,
    DEFAULT_SUFFIX,
    DEFAULT_TEXT,
    NUMBERING_MODE_GLOBAL,
    NUMBERING_MODE_PER_RULE,
    DEFAULT_NUMBERING_MODE,
    DEFAULT_ROUNDED,
    DEFAULT_FONT_SIZE,
    URL_PATTERN_TYPE_WILDCARD,
    URL_PATTERN_TYPE_REGEX,
    DEFAULT_URL_PATTERN_TYPE,
    DEFAULT_YAML,
    isCatchAllPattern,
    diagnoseConfig,
    parseAndValidateConfig,
    normalizeUrlKey,
    findMatchingPage,
    resolveSelectedRuleset,
    extractLegacyEntries,
    buildLegacyExportPayload,
    migrateLegacyConfigs,
  };

  if (typeof window !== "undefined") {
    window.__webpageAnnotatorConfig = exportedConfig;
  }
  if (typeof globalThis !== "undefined") {
    globalThis.__webpageAnnotatorConfig = exportedConfig;
  }
})();
