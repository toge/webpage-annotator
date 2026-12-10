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
  const schemaDiagnosticsApi = resolveGlobal("__webpageAnnotatorSchemaDiagnostics");
  if (!storageApi || !yamlAstApi || !urlMatchingApi || !schemaDiagnosticsApi) {
    throw new Error("diagnostics.js の依存モジュールの読み込みに失敗しました。");
  }

  const { isPlainObject } = storageApi;
  const { buildJsonPointer, normalizeRange, resolveRangeForPointer } = yamlAstApi;
  const { DEFAULT_URL_PATTERN_TYPE, VALID_URL_PATTERN_TYPES, compileUrlPattern } = urlMatchingApi;
  const { mapAjvErrorsToDiagnostics } = schemaDiagnosticsApi;

  const SUPPORTED_VERSION = "1.0";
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

  const getValidationBundle = () => resolveGlobal("__webpageAnnotatorValidation");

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

  const getCssColorValidity = (color) => {
    if (typeof CSS !== "undefined" && CSS !== null && typeof CSS.supports === "function") {
      return CSS.supports("color", color);
    }
    if (
      typeof document !== "undefined" &&
      document !== null &&
      typeof document.createElement === "function"
    ) {
      const probe = document.createElement("span");
      probe.style.color = "";
      probe.style.color = color;
      return probe.style.color !== "";
    }
    // 検証手段がない環境（DOM/CSS.supports 非対応）では判定不能として受理する
    return null;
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

  const diagnoseConfig = (yamlText) => {
    const validation = requireValidationBundle();
    const yamlApi = validation.yaml;

    const hasDomSelectorCheck =
      typeof document !== "undefined" &&
      document !== null &&
      typeof document.createDocumentFragment === "function";
    const hasCssSupports =
      typeof CSS !== "undefined" && CSS !== null && typeof CSS.supports === "function";
    const hasDomColorProbe =
      !hasCssSupports &&
      typeof document !== "undefined" &&
      document !== null &&
      typeof document.createElement === "function";
    const colorCheckMode = hasCssSupports ? "css" : hasDomColorProbe ? "dom" : "none";
    const cacheKey = `${hasDomSelectorCheck ? "1" : "0"}:${colorCheckMode}:${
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
        yamlApi,
        { supportedVersion: SUPPORTED_VERSION }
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

            const prefix = typeof rawRule.prefix === "string" ? rawRule.prefix : DEFAULT_PREFIX;
            const suffix = typeof rawRule.suffix === "string" ? rawRule.suffix : DEFAULT_SUFFIX;
            const text =
              typeof rawRule.text === "string" && rawRule.text !== "" ? rawRule.text : DEFAULT_TEXT;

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
                  const colorValidity = getCssColorValidity(candidateColor);
                  if (colorValidity !== false) {
                    // null = 判定不能（非DOM/CSS.supports環境）。警告せず値を保持する。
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

  const exported = {
    SUPPORTED_VERSION,
    DEFAULT_COLOR,
    DEFAULT_PADDING,
    DEFAULT_START_NUMBER,
    DEFAULT_PREFIX,
    DEFAULT_SUFFIX,
    DEFAULT_TEXT,
    NUMBERING_MODE_GLOBAL,
    NUMBERING_MODE_PER_RULE,
    DEFAULT_NUMBERING_MODE,
    VALID_NUMBERING_MODES,
    DEFAULT_ROUNDED,
    DEFAULT_FONT_SIZE,
    MAX_ALIAS_COUNT,
    MAX_DIAGNOSIS_CACHE_ENTRIES,
    DEFAULT_YAML,
    getValidationBundle,
    requireValidationBundle,
    formatInvalidValue,
    getCssColorValidity,
    resolveStartNumber,
    resolveNumberingMode,
    resolveRounded,
    resolveFontSize,
    diagnoseConfig,
    parseAndValidateConfig,
  };

  if (scope) {
    scope.__webpageAnnotatorConfigDiagnostics = exported;
  }
})();
