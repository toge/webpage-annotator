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
  const urlMatchingApi = resolveGlobal("__webpageAnnotatorUrlMatching");
  const diagnosticsApi = resolveGlobal("__webpageAnnotatorConfigDiagnostics");
  if (!storageApi || !urlMatchingApi || !diagnosticsApi) {
    throw new Error("legacy-migration.js の依存モジュールの読み込みに失敗しました。");
  }

  const { isPlainObject } = storageApi;
  const { URL_PATTERN_TYPE_REGEX, isCatchAllPattern, escapeRegExp, normalizeUrlKey } =
    urlMatchingApi;
  const {
    SUPPORTED_VERSION,
    DEFAULT_COLOR,
    DEFAULT_PADDING,
    DEFAULT_START_NUMBER,
    DEFAULT_PREFIX,
    DEFAULT_SUFFIX,
    DEFAULT_TEXT,
    DEFAULT_NUMBERING_MODE,
    DEFAULT_ROUNDED,
    MAX_ALIAS_COUNT,
    requireValidationBundle,
    formatInvalidValue,
    getCssColorValidity,
    resolveStartNumber,
    resolveNumberingMode,
    resolveRounded,
    parseAndValidateConfig,
  } = diagnosticsApi;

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
            const colorValidity = getCssColorValidity(candidateColor);
            if (colorValidity !== false) {
              // null = 判定不能（非DOM/CSS.supports環境）。警告せず値を保持する。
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

  const exported = {
    parseLegacyRules,
    parseSingleYamlObject,
    buildLegacyExportPayload,
    migrateLegacyConfigs,
  };

  if (scope) {
    scope.__webpageAnnotatorLegacyMigration = exported;
  }
})();
