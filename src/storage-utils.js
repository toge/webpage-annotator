"use strict";

(() => {
  const YAML_STORAGE_KEY = "annotationsYaml";
  const SELECTED_RULESETS_STORAGE_KEY = "selectedRulesets";
  const YAML_REVISION_STORAGE_KEY = "yamlRevision";
  const STORAGE_GENERATION_KEY = "storageGeneration";
  const YAML_MUTATION_ID_STORAGE_KEY = "yamlMutationId";
  const LEGACY_MIGRATION_HANDLED_KEY = "legacyMigrationHandled";
  const LEGACY_UNMIGRATED_KEYS_KEY = "legacyUnmigratedKeys";
  const LEGACY_STORAGE_KEY = "yamlConfig";
  const LEGACY_STORAGE_PREFIX = "yamlConfig:";
  const INITIAL_GENERATION = "initial";

  const isPlainObject = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value);

  const normalizeRevision = (value) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

  const normalizeGeneration = (value) =>
    typeof value === "string" && value.length > 0 ? value : INITIAL_GENERATION;

  const sanitizeSelectedRulesets = (raw) => {
    if (!isPlainObject(raw)) {
      return {};
    }
    const result = {};
    for (const [key, value] of Object.entries(raw)) {
      if (typeof key === "string" && key && typeof value === "string" && value) {
        result[key] = value;
      }
    }
    return result;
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

  const sanitizeLegacyUnmigratedKeys = (raw, legacyEntries) => {
    if (!Array.isArray(raw) || raw.length === 0) {
      return [];
    }
    const validKeys = new Set(
      Array.isArray(legacyEntries) ? legacyEntries.map((entry) => entry.key) : []
    );
    const result = [];
    const seen = new Set();
    for (const key of raw) {
      if (typeof key === "string" && validKeys.has(key) && !seen.has(key)) {
        seen.add(key);
        result.push(key);
      }
    }
    return result;
  };

  const areStringArraysEqual = (a, b) => {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) {
        return false;
      }
    }
    return true;
  };

  const normalizeStorageState = (rawItems) => {
    const items = isPlainObject(rawItems) ? rawItems : {};
    const legacyEntries = extractLegacyEntries(items);
    const legacyMigrationHandled = items[LEGACY_MIGRATION_HANDLED_KEY] === true;
    const legacyUnmigratedKeys = legacyMigrationHandled
      ? []
      : sanitizeLegacyUnmigratedKeys(items[LEGACY_UNMIGRATED_KEYS_KEY], legacyEntries);
    return {
      annotationsYaml:
        typeof items[YAML_STORAGE_KEY] === "string" ? items[YAML_STORAGE_KEY] : null,
      selectedRulesets: sanitizeSelectedRulesets(items[SELECTED_RULESETS_STORAGE_KEY]),
      yamlRevision: normalizeRevision(items[YAML_REVISION_STORAGE_KEY]),
      storageGeneration: normalizeGeneration(items[STORAGE_GENERATION_KEY]),
      yamlMutationId:
        typeof items[YAML_MUTATION_ID_STORAGE_KEY] === "string"
          ? items[YAML_MUTATION_ID_STORAGE_KEY]
          : null,
      legacyMigrationHandled,
      legacyUnmigratedKeys,
      legacyEntries,
    };
  };

  const exported = {
    YAML_STORAGE_KEY,
    SELECTED_RULESETS_STORAGE_KEY,
    YAML_REVISION_STORAGE_KEY,
    STORAGE_GENERATION_KEY,
    YAML_MUTATION_ID_STORAGE_KEY,
    LEGACY_MIGRATION_HANDLED_KEY,
    LEGACY_UNMIGRATED_KEYS_KEY,
    LEGACY_STORAGE_KEY,
    LEGACY_STORAGE_PREFIX,
    INITIAL_GENERATION,
    isPlainObject,
    normalizeRevision,
    normalizeGeneration,
    sanitizeSelectedRulesets,
    extractLegacyEntries,
    sanitizeLegacyUnmigratedKeys,
    areStringArraysEqual,
    normalizeStorageState,
  };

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
  if (scope) {
    scope.__webpageAnnotatorStorage = exported;
  }
})();
