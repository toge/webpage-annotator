"use strict";

(() => {
  if (typeof importScripts === "function") {
    try {
      if (
        typeof globalThis === "undefined" ||
        typeof globalThis.__webpageAnnotatorValidation === "undefined"
      ) {
        importScripts("lib/validation.bundle.js");
      }
      if (
        typeof globalThis === "undefined" ||
        typeof globalThis.__webpageAnnotatorConfig === "undefined"
      ) {
        importScripts("config.js");
      }
    } catch (error) {
      console.error("[Webpage Annotator] Failed to import validation scripts:", error);
    }
  }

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

  let generationSeq = 0;

  const isPlainObject = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value);

  const normalizeRevision = (value) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

  const normalizeGeneration = (value) =>
    typeof value === "string" && value.length > 0 ? value : INITIAL_GENERATION;

  const createGenerationId = () => {
    generationSeq += 1;
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `gen-${Date.now()}-${generationSeq}-${crypto.randomUUID()}`;
    }
    return `gen-${Date.now()}-${generationSeq}-${Math.random().toString(36).slice(2, 10)}`;
  };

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

  const readStorageState = async () => {
    const all = await chrome.storage.local.get(null);
    const items = isPlainObject(all) ? all : {};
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

  const validateExpectedCas = (message) => {
    const validRevision =
      typeof message.expectedRevision === "number" &&
      Number.isSafeInteger(message.expectedRevision) &&
      message.expectedRevision >= 0;
    const validGeneration =
      typeof message.expectedGeneration === "string" && message.expectedGeneration.length > 0;
    return validRevision && validGeneration;
  };

  const isCasMatched = (current, message) =>
    current.storageGeneration === message.expectedGeneration &&
    current.yamlRevision === message.expectedRevision;

  const isExpectedYamlMatched = (current, message) => {
    if (typeof message.expectedYaml !== "string") {
      return true;
    }
    if (typeof current.annotationsYaml === "string") {
      return current.annotationsYaml === message.expectedYaml;
    }
    if (
      message.allowUnsavedDefault === true &&
      current.annotationsYaml === null &&
      !(current.legacyEntries.length > 0 && !current.legacyMigrationHandled)
    ) {
      const configApi =
        typeof globalThis !== "undefined" ? globalThis.__webpageAnnotatorConfig : null;
      if (configApi && typeof configApi.DEFAULT_YAML === "string") {
        return message.expectedYaml === configApi.DEFAULT_YAML;
      }
      return false;
    }
    return false;
  };

  const validateYamlPayload = (yamlText, { isForceOverwrite = false } = {}) => {
    if (typeof yamlText !== "string") {
      return { ok: false, code: "INVALID_ARGUMENT", error: "YAML文字列が指定されていません。" };
    }
    if (!yamlText.trim()) {
      return {
        ok: false,
        code: "INVALID_YAML",
        error: isForceOverwrite
          ? "空のYAMLでは上書き保存できません。"
          : "空のYAMLでは保存できません。",
      };
    }

    const configApi =
      typeof globalThis !== "undefined" ? globalThis.__webpageAnnotatorConfig : null;
    const validationApi =
      typeof globalThis !== "undefined" ? globalThis.__webpageAnnotatorValidation : null;
    if (
      !configApi ||
      (typeof configApi.diagnoseConfig !== "function" &&
        typeof configApi.parseAndValidateConfig !== "function") ||
      !validationApi ||
      !validationApi.yaml ||
      typeof validationApi.validateSchema !== "function" ||
      typeof validationApi.validateCssSelector !== "function"
    ) {
      return {
        ok: false,
        code: "STORAGE_ERROR",
        error: "YAML検証モジュールが利用できないため、保存を中止しました。",
      };
    }

    try {
      if (typeof configApi.diagnoseConfig === "function") {
        const diagnosis = configApi.diagnoseConfig(yamlText);
        if (!diagnosis || !diagnosis.ok) {
          const firstErr =
            diagnosis && Array.isArray(diagnosis.errors) && diagnosis.errors[0]
              ? diagnosis.errors[0].message
              : "YAMLの検証に失敗しました。";
          return {
            ok: false,
            code: "INVALID_YAML",
            error: firstErr,
          };
        }
        return { ok: true };
      }
      configApi.parseAndValidateConfig(yamlText);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        code: "INVALID_YAML",
        error: error && error.message ? error.message : String(error),
      };
    }
  };

  let mutationChain = Promise.resolve();

  const runSerialized = (task) => {
    const execution = mutationChain.then(task);
    mutationChain = execution.catch(() => {});
    return execution;
  };

  const handleStorageMessage = async (message) => {
    if (!isPlainObject(message) || typeof message.type !== "string") {
      return null;
    }

    switch (message.type) {
      case "STORAGE_GET_STATE": {
        const state = await runSerialized(() => readStorageState());
        return { ok: true, state };
      }

      case "STORAGE_UPDATE_YAML": {
        if (typeof message.yaml !== "string") {
          return { ok: false, code: "INVALID_ARGUMENT", error: "YAML文字列が指定されていません。" };
        }
        const validation = validateYamlPayload(message.yaml, { isForceOverwrite: false });
        if (!validation.ok) {
          return validation;
        }
        if (!validateExpectedCas(message)) {
          return {
            ok: false,
            code: "INVALID_ARGUMENT",
            error: "通常更新には expectedGeneration と expectedRevision の指定が必須です。",
          };
        }
        return await runSerialized(async () => {
          const current = await readStorageState();
          if (!isCasMatched(current, message)) {
            return {
              ok: false,
              code: "REVISION_CONFLICT",
              error: "別ウィンドウでYAML設定が更新されたため、上書きを中断しました。",
              state: current,
            };
          }

          const markLegacyHandled = message.markLegacyHandled === true;
          const hasExplicitUnmigratedKeys = Array.isArray(message.legacyUnmigratedKeys);
          const nextUnmigratedKeys = markLegacyHandled
            ? []
            : hasExplicitUnmigratedKeys
              ? sanitizeLegacyUnmigratedKeys(message.legacyUnmigratedKeys, current.legacyEntries)
              : current.legacyUnmigratedKeys;
          const needsLegacyFlagUpdate = markLegacyHandled && !current.legacyMigrationHandled;
          const needsUnmigratedKeysUpdate =
            (markLegacyHandled || hasExplicitUnmigratedKeys) &&
            !areStringArraysEqual(current.legacyUnmigratedKeys, nextUnmigratedKeys);
          if (
            current.annotationsYaml === message.yaml &&
            !needsLegacyFlagUpdate &&
            !needsUnmigratedKeysUpdate
          ) {
            return {
              ok: true,
              noop: true,
              state: current,
            };
          }

          const nextRevision = current.yamlRevision + 1;
          const patch = {
            [YAML_STORAGE_KEY]: message.yaml,
            [YAML_REVISION_STORAGE_KEY]: nextRevision,
            [STORAGE_GENERATION_KEY]: current.storageGeneration,
          };
          if (typeof message.mutationId === "string" && message.mutationId) {
            patch[YAML_MUTATION_ID_STORAGE_KEY] = message.mutationId;
          }
          if (markLegacyHandled) {
            patch[LEGACY_MIGRATION_HANDLED_KEY] = true;
            patch[LEGACY_UNMIGRATED_KEYS_KEY] = [];
          } else if (hasExplicitUnmigratedKeys) {
            patch[LEGACY_UNMIGRATED_KEYS_KEY] = nextUnmigratedKeys;
          }
          await chrome.storage.local.set(patch);

          return {
            ok: true,
            noop: false,
            state: {
              ...current,
              annotationsYaml: message.yaml,
              yamlRevision: nextRevision,
              yamlMutationId:
                typeof message.mutationId === "string" && message.mutationId
                  ? message.mutationId
                  : current.yamlMutationId,
              legacyMigrationHandled: markLegacyHandled ? true : current.legacyMigrationHandled,
              legacyUnmigratedKeys: nextUnmigratedKeys,
            },
          };
        });
      }

      case "STORAGE_FORCE_OVERWRITE_YAML": {
        const validation = validateYamlPayload(message.yaml, { isForceOverwrite: true });
        if (!validation.ok) {
          return validation;
        }
        return await runSerialized(async () => {
          const current = await readStorageState();
          const markLegacyHandled = message.markLegacyHandled === true;
          const needsLegacyFlagUpdate = markLegacyHandled && !current.legacyMigrationHandled;
          const nextUnmigratedKeys = markLegacyHandled ? [] : current.legacyUnmigratedKeys;
          const needsUnmigratedKeysUpdate =
            markLegacyHandled && current.legacyUnmigratedKeys.length > 0;

          if (
            current.annotationsYaml === message.yaml &&
            !needsLegacyFlagUpdate &&
            !needsUnmigratedKeysUpdate
          ) {
            return {
              ok: true,
              noop: true,
              state: current,
            };
          }

          const nextRevision = current.yamlRevision + 1;
          const patch = {
            [YAML_STORAGE_KEY]: message.yaml,
            [YAML_REVISION_STORAGE_KEY]: nextRevision,
            [STORAGE_GENERATION_KEY]: current.storageGeneration,
          };
          if (typeof message.mutationId === "string" && message.mutationId) {
            patch[YAML_MUTATION_ID_STORAGE_KEY] = message.mutationId;
          }
          if (markLegacyHandled) {
            patch[LEGACY_MIGRATION_HANDLED_KEY] = true;
            patch[LEGACY_UNMIGRATED_KEYS_KEY] = [];
          }
          await chrome.storage.local.set(patch);

          return {
            ok: true,
            noop: false,
            state: {
              ...current,
              annotationsYaml: message.yaml,
              yamlRevision: nextRevision,
              yamlMutationId:
                typeof message.mutationId === "string" && message.mutationId
                  ? message.mutationId
                  : current.yamlMutationId,
              legacyMigrationHandled: markLegacyHandled ? true : current.legacyMigrationHandled,
              legacyUnmigratedKeys: nextUnmigratedKeys,
            },
          };
        });
      }

      case "STORAGE_SET_SELECTED_RULESET": {
        if (
          typeof message.urlKey !== "string" ||
          !message.urlKey ||
          typeof message.rulesetName !== "string" ||
          !message.rulesetName
        ) {
          return {
            ok: false,
            code: "INVALID_ARGUMENT",
            error: "URLキーまたはルールセット名が不正です。",
          };
        }
        const hasCasConstraint =
          message.expectedGeneration !== undefined || message.expectedRevision !== undefined;
        if (hasCasConstraint && !validateExpectedCas(message)) {
          return {
            ok: false,
            code: "INVALID_ARGUMENT",
            error: "expectedGeneration と expectedRevision の指定が不正です。",
          };
        }
        return await runSerialized(async () => {
          const current = await readStorageState();
          if (
            (hasCasConstraint && !isCasMatched(current, message)) ||
            !isExpectedYamlMatched(current, message)
          ) {
            return {
              ok: false,
              code: "REVISION_CONFLICT",
              error: "別ウィンドウでYAML設定が更新されたため、選択状態の保存を中断しました。",
              state: current,
            };
          }
          if (current.selectedRulesets[message.urlKey] === message.rulesetName) {
            return {
              ok: true,
              noop: true,
              state: current,
            };
          }
          const merged = {
            ...current.selectedRulesets,
            [message.urlKey]: message.rulesetName,
          };
          await chrome.storage.local.set({
            [SELECTED_RULESETS_STORAGE_KEY]: merged,
          });
          return {
            ok: true,
            noop: false,
            state: {
              ...current,
              selectedRulesets: merged,
            },
          };
        });
      }

      case "STORAGE_RESET_DEFAULT": {
        if (typeof message.yaml !== "string") {
          return { ok: false, code: "INVALID_ARGUMENT", error: "初期化用YAMLが指定されていません。" };
        }
        const validation = validateYamlPayload(message.yaml, { isForceOverwrite: false });
        if (!validation.ok) {
          return validation;
        }
        return await runSerialized(async () => {
          let legacyEntries = [];
          try {
            const current = await readStorageState();
            legacyEntries = current.legacyEntries;
          } catch (_readError) {
            legacyEntries = [];
          }
          const nextGeneration = createGenerationId();
          const nextRevision = 1;
          const patch = {
            [YAML_STORAGE_KEY]: message.yaml,
            [SELECTED_RULESETS_STORAGE_KEY]: {},
            [YAML_REVISION_STORAGE_KEY]: nextRevision,
            [STORAGE_GENERATION_KEY]: nextGeneration,
          };
          if (typeof message.mutationId === "string" && message.mutationId) {
            patch[YAML_MUTATION_ID_STORAGE_KEY] = message.mutationId;
          }
          if (message.markLegacyHandled === true) {
            patch[LEGACY_MIGRATION_HANDLED_KEY] = true;
            patch[LEGACY_UNMIGRATED_KEYS_KEY] = [];
          }
          await chrome.storage.local.set(patch);
          return {
            ok: true,
            state: {
              annotationsYaml: message.yaml,
              selectedRulesets: {},
              yamlRevision: nextRevision,
              storageGeneration: nextGeneration,
              yamlMutationId:
                typeof message.mutationId === "string" && message.mutationId
                  ? message.mutationId
                  : null,
              legacyMigrationHandled: message.markLegacyHandled === true,
              legacyUnmigratedKeys: [],
              legacyEntries,
            },
          };
        });
      }

      case "STORAGE_DISMISS_LEGACY": {
        if (typeof message.defaultYaml !== "string") {
          return {
            ok: false,
            code: "INVALID_ARGUMENT",
            error: "移行スキップ用の既定YAMLが指定されていません。",
          };
        }
        const defaultYamlValidation = validateYamlPayload(message.defaultYaml, {
          isForceOverwrite: false,
        });
        if (!defaultYamlValidation.ok) {
          return defaultYamlValidation;
        }
        if (!validateExpectedCas(message)) {
          return {
            ok: false,
            code: "INVALID_ARGUMENT",
            error: "移行スキップには expectedGeneration と expectedRevision の指定が必須です。",
          };
        }
        return await runSerialized(async () => {
          const current = await readStorageState();
          if (!isCasMatched(current, message)) {
            return {
              ok: false,
              code: "REVISION_CONFLICT",
              error: "別ウィンドウで移行または設定更新が行われたため、操作を中断しました。",
              state: current,
            };
          }
          if (
            current.annotationsYaml !== null &&
            current.legacyMigrationHandled &&
            current.legacyUnmigratedKeys.length === 0
          ) {
            return {
              ok: true,
              noop: true,
              state: current,
            };
          }

          const nextYaml =
            current.annotationsYaml !== null ? current.annotationsYaml : message.defaultYaml;
          if (nextYaml !== message.defaultYaml) {
            const nextYamlValidation = validateYamlPayload(nextYaml, { isForceOverwrite: false });
            if (!nextYamlValidation.ok) {
              return nextYamlValidation;
            }
          }
          const nextRevision = current.yamlRevision + 1;
          const patch = {
            [YAML_STORAGE_KEY]: nextYaml,
            [YAML_REVISION_STORAGE_KEY]: nextRevision,
            [STORAGE_GENERATION_KEY]: current.storageGeneration,
            [LEGACY_MIGRATION_HANDLED_KEY]: true,
            [LEGACY_UNMIGRATED_KEYS_KEY]: [],
          };
          if (typeof message.mutationId === "string" && message.mutationId) {
            patch[YAML_MUTATION_ID_STORAGE_KEY] = message.mutationId;
          }
          await chrome.storage.local.set(patch);
          return {
            ok: true,
            noop: false,
            state: {
              ...current,
              annotationsYaml: nextYaml,
              yamlRevision: nextRevision,
              yamlMutationId:
                typeof message.mutationId === "string" && message.mutationId
                  ? message.mutationId
                  : current.yamlMutationId,
              legacyMigrationHandled: true,
              legacyUnmigratedKeys: [],
            },
          };
        });
      }

      default:
        return null;
    }
  };

  const configureSidePanelBehavior = async () => {
    if (!chrome.sidePanel || typeof chrome.sidePanel.setPanelBehavior !== "function") {
      return;
    }
    try {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    } catch (error) {
      console.error("[Webpage Annotator] Failed to set side panel behavior:", error);
    }
  };

  if (chrome.runtime && chrome.runtime.onInstalled) {
    chrome.runtime.onInstalled.addListener(() => {
      configureSidePanelBehavior();
    });
  }

  if (chrome.runtime && chrome.runtime.onStartup) {
    chrome.runtime.onStartup.addListener(() => {
      configureSidePanelBehavior();
    });
  }

  if (chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!isPlainObject(message) || typeof message.type !== "string") {
        return false;
      }
      if (!message.type.startsWith("STORAGE_")) {
        return false;
      }

      (async () => {
        try {
          const result = await handleStorageMessage(message);
          sendResponse(result || { ok: false, code: "UNKNOWN_MESSAGE", error: "未知のメッセージです。" });
        } catch (error) {
          const errorMessage = error && error.message ? error.message : String(error);
          console.error("[Webpage Annotator] Background storage error:", error);
          sendResponse({
            ok: false,
            code: "STORAGE_ERROR",
            error: errorMessage,
          });
        }
      })();

      return true;
    });
  }

  configureSidePanelBehavior();

  if (typeof globalThis !== "undefined") {
    globalThis.__webpageAnnotatorBackground = {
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
      handleStorageMessage,
      readStorageState,
    };
  }
})();
