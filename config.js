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

  const getJsYaml = () => {
    if (typeof window !== "undefined" && window && window.jsyaml) {
      return window.jsyaml;
    }
    if (typeof globalThis !== "undefined" && globalThis && globalThis.jsyaml) {
      return globalThis.jsyaml;
    }
    if (typeof self !== "undefined" && self && self.jsyaml) {
      return self.jsyaml;
    }
    return undefined;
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

  const parseRules = (rawRules, rulesetLabel, selectorValidator) => {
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
      if (selectorValidator && typeof selectorValidator.querySelector === "function") {
        try {
          selectorValidator.querySelector(selector);
        } catch (selectorError) {
          warnings.push(
            `${ruleLabel}: 不正なCSSセレクタ "${selector}" をスキップしました (${selectorError.message})。`
          );
          return;
        }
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

  const parseAndValidateConfig = (yamlText) => {
    const jsyamlLib = getJsYaml();
    if (typeof jsyamlLib === "undefined" || typeof jsyamlLib.load !== "function") {
      throw new Error("js-yaml ライブラリの読み込みに失敗しました。");
    }

    if (typeof yamlText !== "string" || !yamlText.trim()) {
      throw new Error("YAMLを入力してください。");
    }

    let parsed;
    try {
      parsed = jsyamlLib.load(yamlText);
    } catch (error) {
      throw new Error(`YAML構文エラー: ${error.message}`);
    }

    if (!isPlainObject(parsed)) {
      throw new Error("YAMLのルートは 'version' と 'pages' キーを持つオブジェクトである必要があります。");
    }

    if (parsed.version !== SUPPORTED_VERSION && parsed.version !== 1) {
      throw new Error(`'version' には "${SUPPORTED_VERSION}" を指定してください。`);
    }

    if (!Array.isArray(parsed.pages)) {
      throw new Error("'pages' は配列で指定してください。");
    }

    if (parsed.pages.length === 0) {
      throw new Error("'pages' には 1 件以上のページ定義を指定してください。");
    }

    const selectorValidator =
      typeof document !== "undefined" && typeof document.createDocumentFragment === "function"
        ? document.createDocumentFragment()
        : null;
    const pages = parsed.pages.map((rawPage, pageIndex) => {
      const pageNo = pageIndex + 1;
      if (!isPlainObject(rawPage)) {
        throw new Error(`ページ #${pageNo}: オブジェクトで指定してください。`);
      }

      if (typeof rawPage.name !== "string" || !rawPage.name.trim()) {
        throw new Error(`ページ #${pageNo}: 'name' は空でない文字列で指定してください。`);
      }
      const pageName = rawPage.name.trim();
      const pageLabel = `ページ "${pageName}"`;

      if (typeof rawPage.url_pattern !== "string" || !rawPage.url_pattern.trim()) {
        throw new Error(`${pageLabel}: 'url_pattern' は空でない文字列で指定してください。`);
      }
      const urlPattern = rawPage.url_pattern.trim();
      const urlPatternType = resolveUrlPatternType(rawPage.url_pattern_type, pageLabel);
      const urlRegex = compileUrlPattern(urlPattern, urlPatternType, pageLabel);

      const startNumber = resolveStartNumber(rawPage.startNumber, DEFAULT_START_NUMBER, pageLabel);
      const numberingMode = resolveNumberingMode(
        rawPage.numberingMode,
        DEFAULT_NUMBERING_MODE,
        pageLabel
      );
      const rounded = resolveRounded(rawPage.rounded, DEFAULT_ROUNDED, pageLabel);
      const fontSize = resolveFontSize(rawPage.fontSize, DEFAULT_FONT_SIZE, pageLabel);

      if (!Array.isArray(rawPage.rulesets)) {
        throw new Error(`${pageLabel}: 'rulesets' は配列で指定してください。`);
      }
      if (rawPage.rulesets.length === 0) {
        throw new Error(`${pageLabel}: 'rulesets' には 1 件以上のルールセットを指定してください。`);
      }

      const seenRulesetNames = new Set();
      const rulesets = rawPage.rulesets.map((rawRuleset, rsIndex) => {
        const rulesetNo = rsIndex + 1;
        const fallbackLabel = `${pageLabel} > ルールセット #${rulesetNo}`;
        if (!isPlainObject(rawRuleset)) {
          throw new Error(`${fallbackLabel}: オブジェクトで指定してください。`);
        }

        if (typeof rawRuleset.name !== "string" || !rawRuleset.name.trim()) {
          throw new Error(`${fallbackLabel}: 'name' は空でない文字列で指定してください。`);
        }
        const rulesetName = rawRuleset.name.trim();
        if (seenRulesetNames.has(rulesetName)) {
          throw new Error(`${pageLabel}: ルールセット名 "${rulesetName}" が重複しています。`);
        }
        seenRulesetNames.add(rulesetName);

        const rulesetLabel = `${pageLabel} > ルールセット "${rulesetName}"`;
        const rsStartNumber = resolveStartNumber(rawRuleset.startNumber, startNumber, rulesetLabel);
        const rsNumberingMode = resolveNumberingMode(
          rawRuleset.numberingMode,
          numberingMode,
          rulesetLabel
        );
        const rsRounded = resolveRounded(rawRuleset.rounded, rounded, rulesetLabel);
        const rsFontSize = resolveFontSize(rawRuleset.fontSize, fontSize, rulesetLabel);
        const { rules, warnings } = parseRules(rawRuleset.rules, rulesetLabel, selectorValidator);

        return {
          name: rulesetName,
          startNumber: rsStartNumber,
          numberingMode: rsNumberingMode,
          rounded: rsRounded,
          fontSize: rsFontSize,
          rules,
          warnings,
        };
      });

      return {
        name: pageName,
        urlPattern,
        urlPatternType,
        urlRegex,
        startNumber,
        numberingMode,
        rounded,
        fontSize,
        rulesets,
      };
    });

    return {
      version: SUPPORTED_VERSION,
      pages,
    };
  };

  const normalizeUrlKey = (url) => {
    if (typeof url !== "string" || !url) {
      return null;
    }
    const normalized = url.split("#")[0];
    return normalized || null;
  };

  const findMatchingPage = (pages, url) => {
    if (!Array.isArray(pages)) {
      return null;
    }
    const targetUrl = normalizeUrlKey(url);
    if (!targetUrl) {
      return null;
    }
    for (const page of pages) {
      if (page && page.urlRegex instanceof RegExp && page.urlRegex.test(targetUrl)) {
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

  const migrateLegacyConfigs = (legacyEntries, options = {}) => {
    const jsyamlLib = getJsYaml();
    if (
      typeof jsyamlLib === "undefined" ||
      typeof jsyamlLib.load !== "function" ||
      typeof jsyamlLib.dump !== "function"
    ) {
      throw new Error("js-yaml ライブラリの読み込みに失敗しました。");
    }

    if (!Array.isArray(legacyEntries) || legacyEntries.length === 0) {
      throw new Error("移行対象の旧設定が見つかりませんでした。");
    }

    const selectorValidator =
      typeof document !== "undefined" && typeof document.createDocumentFragment === "function"
        ? document.createDocumentFragment()
        : null;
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
      const loadedExisting = jsyamlLib.load(options.existingYaml);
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
          parsed = jsyamlLib.load(entry.yaml);
        } catch (parseError) {
          throw new Error(`YAML構文エラー: ${parseError.message}`);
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
        const { rules, warnings: ruleWarnings } = parseRules(
          parsed.rules,
          entryLabel,
          selectorValidator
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

    const yamlText = jsyamlLib
      .dump(dumpRoot, {
        noRefs: true,
        lineWidth: -1,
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
