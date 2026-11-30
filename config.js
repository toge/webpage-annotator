"use strict";

(() => {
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

  const DEFAULT_YAML = [
    'version: "1.0"',
    "pages:",
    '  - name: "サンプルページ"',
    '    url_pattern: ".*"',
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

  const isPlainObject = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value);

  const isValidCssColor = (color) => {
    if (typeof CSS !== "undefined" && typeof CSS.supports === "function") {
      return CSS.supports("color", color);
    }
    const probe = document.createElement("span");
    probe.style.color = "";
    probe.style.color = color;
    return probe.style.color !== "";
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

      if (typeof rawRule.selector !== "string" || !rawRule.selector.trim()) {
        warnings.push(`${ruleLabel}: 'selector' が未指定または空のためスキップしました。`);
        return;
      }

      const selector = rawRule.selector.trim();
      try {
        selectorValidator.querySelector(selector);
      } catch (selectorError) {
        warnings.push(
          `${ruleLabel}: 不正なCSSセレクタ "${selector}" をスキップしました (${selectorError.message})。`
        );
        return;
      }

      let color = DEFAULT_COLOR;
      if (rawRule.color !== undefined && rawRule.color !== null && String(rawRule.color).trim() !== "") {
        const candidateColor = String(rawRule.color).trim();
        if (isValidCssColor(candidateColor)) {
          color = candidateColor;
        } else {
          warnings.push(
            `${ruleLabel}: 不正な色 "${candidateColor}" のためデフォルト色 (${DEFAULT_COLOR}) を使用します。`
          );
        }
      }

      let padding = DEFAULT_PADDING;
      if (rawRule.padding !== undefined && rawRule.padding !== null && rawRule.padding !== "") {
        const candidatePadding = Number(rawRule.padding);
        if (Number.isFinite(candidatePadding) && candidatePadding >= 0) {
          padding = candidatePadding;
        } else {
          warnings.push(
            `${ruleLabel}: 不正な padding "${rawRule.padding}" のためデフォルト値 (${DEFAULT_PADDING}) を使用します。`
          );
        }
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

      rules.push({ selector, color, padding, prefix, suffix, text });
    });

    if (rules.length === 0) {
      const detail = warnings.length > 0 ? `\n${warnings.join("\n")}` : "";
      throw new Error(`${rulesetLabel}: 有効なルールがありません。${detail}`);
    }

    return { rules, warnings };
  };

  const parseAndValidateConfig = (yamlText) => {
    if (typeof window.jsyaml === "undefined" || typeof window.jsyaml.load !== "function") {
      throw new Error("js-yaml ライブラリの読み込みに失敗しました。");
    }

    if (typeof yamlText !== "string" || !yamlText.trim()) {
      throw new Error("YAMLを入力してください。");
    }

    let parsed;
    try {
      parsed = window.jsyaml.load(yamlText);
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

    const selectorValidator = document.createDocumentFragment();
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
      let urlRegex;
      try {
        urlRegex = new RegExp(urlPattern);
      } catch (regexError) {
        throw new Error(`${pageLabel}: 'url_pattern' の正規表現が不正です (${regexError.message})。`);
      }

      const startNumber = resolveStartNumber(rawPage.startNumber, DEFAULT_START_NUMBER, pageLabel);
      const numberingMode = resolveNumberingMode(
        rawPage.numberingMode,
        DEFAULT_NUMBERING_MODE,
        pageLabel
      );
      const rounded = resolveRounded(rawPage.rounded, DEFAULT_ROUNDED, pageLabel);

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
        const { rules, warnings } = parseRules(rawRuleset.rules, rulesetLabel, selectorValidator);

        return {
          name: rulesetName,
          startNumber: rsStartNumber,
          numberingMode: rsNumberingMode,
          rounded: rsRounded,
          rules,
          warnings,
        };
      });

      return {
        name: pageName,
        urlPattern,
        urlRegex,
        startNumber,
        numberingMode,
        rounded,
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
    if (!Array.isArray(pages) || typeof url !== "string" || !url) {
      return null;
    }
    for (const page of pages) {
      if (page && page.urlRegex instanceof RegExp && page.urlRegex.test(url)) {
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

  if (typeof window !== "undefined") {
    window.__webpageAnnotatorConfig = {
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
      DEFAULT_ROUNDED,
      DEFAULT_YAML,
      parseAndValidateConfig,
      normalizeUrlKey,
      findMatchingPage,
      resolveSelectedRuleset,
    };
  }
})();
