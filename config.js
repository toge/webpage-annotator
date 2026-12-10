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

  const storageBundle = resolveGlobal("__webpageAnnotatorStorage");
  if (!storageBundle || typeof storageBundle.extractLegacyEntries !== "function") {
    throw new Error("storage-utils.js の読み込みに失敗しました。");
  }

  const urlMatchingApi = resolveGlobal("__webpageAnnotatorUrlMatching");
  if (!urlMatchingApi) {
    throw new Error("src/config/url-matching.js の読み込みに失敗しました。");
  }

  const diagnosticsApi = resolveGlobal("__webpageAnnotatorConfigDiagnostics");
  if (!diagnosticsApi) {
    throw new Error("src/config/diagnostics.js の読み込みに失敗しました。");
  }

  const legacyMigrationApi = resolveGlobal("__webpageAnnotatorLegacyMigration");
  if (!legacyMigrationApi) {
    throw new Error("src/config/legacy-migration.js の読み込みに失敗しました。");
  }

  const exportedConfig = {
    SUPPORTED_VERSION: diagnosticsApi.SUPPORTED_VERSION,
    LEGACY_STORAGE_KEY: storageBundle.LEGACY_STORAGE_KEY,
    LEGACY_STORAGE_PREFIX: storageBundle.LEGACY_STORAGE_PREFIX,
    DEFAULT_COLOR: diagnosticsApi.DEFAULT_COLOR,
    DEFAULT_PADDING: diagnosticsApi.DEFAULT_PADDING,
    DEFAULT_START_NUMBER: diagnosticsApi.DEFAULT_START_NUMBER,
    DEFAULT_PREFIX: diagnosticsApi.DEFAULT_PREFIX,
    DEFAULT_SUFFIX: diagnosticsApi.DEFAULT_SUFFIX,
    DEFAULT_TEXT: diagnosticsApi.DEFAULT_TEXT,
    NUMBERING_MODE_GLOBAL: diagnosticsApi.NUMBERING_MODE_GLOBAL,
    NUMBERING_MODE_PER_RULE: diagnosticsApi.NUMBERING_MODE_PER_RULE,
    DEFAULT_NUMBERING_MODE: diagnosticsApi.DEFAULT_NUMBERING_MODE,
    DEFAULT_ROUNDED: diagnosticsApi.DEFAULT_ROUNDED,
    DEFAULT_FONT_SIZE: diagnosticsApi.DEFAULT_FONT_SIZE,
    URL_PATTERN_TYPE_WILDCARD: urlMatchingApi.URL_PATTERN_TYPE_WILDCARD,
    URL_PATTERN_TYPE_REGEX: urlMatchingApi.URL_PATTERN_TYPE_REGEX,
    DEFAULT_URL_PATTERN_TYPE: urlMatchingApi.DEFAULT_URL_PATTERN_TYPE,
    DEFAULT_YAML: diagnosticsApi.DEFAULT_YAML,
    isCatchAllPattern: urlMatchingApi.isCatchAllPattern,
    diagnoseConfig: diagnosticsApi.diagnoseConfig,
    parseAndValidateConfig: diagnosticsApi.parseAndValidateConfig,
    normalizeUrlKey: urlMatchingApi.normalizeUrlKey,
    findMatchingPage: urlMatchingApi.findMatchingPage,
    resolveSelectedRuleset: urlMatchingApi.resolveSelectedRuleset,
    extractLegacyEntries: storageBundle.extractLegacyEntries,
    buildLegacyExportPayload: legacyMigrationApi.buildLegacyExportPayload,
    migrateLegacyConfigs: legacyMigrationApi.migrateLegacyConfigs,
  };

  if (scope) {
    scope.__webpageAnnotatorConfig = exportedConfig;
  }
})();
