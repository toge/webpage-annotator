"use strict";

(() => {
  const PLACEHOLDER_LOADING = "読込中...";
  const PLACEHOLDER_LOAD_ERROR = "読込エラー";
  const PLACEHOLDER_MIGRATION = "移行確認待ち";
  const PLACEHOLDER_UNMATCHED = "一致するページなし";
  const PLACEHOLDER_YAML_ERROR = "YAMLエラー";
  const PLACEHOLDER_EMPTY_RULESET = "—";

  const STORAGE_STATE_LOADING = "loading";
  const STORAGE_STATE_ERROR = "error";
  const STORAGE_STATE_READY = "ready";

  const createSidepanelState = ({ initialGeneration = "initial" } = {}) => {
    let getEditorValueFn = () => "";

    const state = {
      storageState: STORAGE_STATE_LOADING,
      editorLoadFailed: false,
      editorLoadErrorMessage: "",
      validationLoadFailed: false,
      validationLoadErrorMessage: "",
      isEditorReadOnly: true,
      isMigrationPending: false,
      legacyMigrationHandled: false,
      legacyUnmigratedKeys: [],
      legacyEntries: [],
      hasExternalYamlConflict: false,
      latestRemoteState: null,

      currentConfig: null,
      currentYamlError: null,
      currentDiagnostics: [],
      currentTabId: null,
      currentTabUrl: null,
      currentTabStatus: null,
      currentTabDocumentId: null,
      currentMatchedPage: null,
      currentSelectedRuleset: null,
      selectedRulesetsMap: {},
      knownYamlRevision: 0,
      knownStorageGeneration: initialGeneration,
      lastSyncedYaml: "",
      currentErrorKind: null,
      lastExportedLegacyJson: null,

      isBusy: false,
      activeOperationToken: null,
      nextOperationToken: 0,

      restoreSyncVersion: 0,
      externalStorageChangeSeq: 0,
    };

    const setGetEditorValue = (fn) => {
      if (typeof fn === "function") {
        getEditorValueFn = fn;
      }
    };

    const getUnmigratedLegacyEntries = () => {
      if (state.legacyMigrationHandled || state.legacyUnmigratedKeys.length === 0) {
        return [];
      }
      const keySet = new Set(state.legacyUnmigratedKeys);
      return state.legacyEntries.filter((entry) => entry && keySet.has(entry.key));
    };

    const hasUnmigratedLegacyEntries = () => getUnmigratedLegacyEntries().length > 0;

    const getBannerLegacyEntries = () =>
      state.isMigrationPending ? state.legacyEntries : getUnmigratedLegacyEntries();

    const isBundleLoadFailed = () => state.editorLoadFailed || state.validationLoadFailed;

    const isEditingAllowed = () =>
      !isBundleLoadFailed() &&
      state.storageState === STORAGE_STATE_READY &&
      !state.isMigrationPending;

    const hasDiagnosticErrors = () =>
      Boolean(state.currentYamlError) ||
      state.currentDiagnostics.some((d) => d.severity === "error");

    const canAutoSave = () =>
      isEditingAllowed() &&
      !state.isBusy &&
      !state.hasExternalYamlConflict &&
      !hasDiagnosticErrors();

    const canApply = () =>
      isEditingAllowed() &&
      !state.isBusy &&
      !state.hasExternalYamlConflict &&
      !hasDiagnosticErrors();

    const isCurrentYamlValidForOverwrite = () => {
      if (isBundleLoadFailed() || state.isMigrationPending) {
        return false;
      }
      const value = getEditorValueFn();
      if (typeof value !== "string" || !value.trim()) {
        return false;
      }
      if (hasDiagnosticErrors() || !state.currentConfig) {
        return false;
      }
      return true;
    };

    const beginOperation = (syncControlStates) => {
      if (state.activeOperationToken !== null) {
        return null;
      }
      const token = ++state.nextOperationToken;
      state.activeOperationToken = token;
      state.isBusy = true;
      if (typeof syncControlStates === "function") {
        syncControlStates();
      }
      return token;
    };

    const endOperation = (token, syncControlStates) => {
      if (state.activeOperationToken !== token) {
        return;
      }
      state.activeOperationToken = null;
      state.isBusy = false;
      if (typeof syncControlStates === "function") {
        syncControlStates();
      }
    };

    const getStateSnapshot = () => ({
      storageState: state.storageState,
      editorLoadFailed: state.editorLoadFailed,
      validationLoadFailed: state.validationLoadFailed,
      isEditorReadOnly: state.isEditorReadOnly,
      isMigrationPending: state.isMigrationPending,
      legacyMigrationHandled: state.legacyMigrationHandled,
      legacyUnmigratedKeys: [...state.legacyUnmigratedKeys],
      hasExternalYamlConflict: state.hasExternalYamlConflict,
      hasDiagnosticErrors: hasDiagnosticErrors(),
      knownYamlRevision: state.knownYamlRevision,
      knownStorageGeneration: state.knownStorageGeneration,
      currentTabId: state.currentTabId,
      currentTabUrl: state.currentTabUrl,
      isBusy: state.isBusy,
    });

    return {
      state,
      setGetEditorValue,
      getUnmigratedLegacyEntries,
      hasUnmigratedLegacyEntries,
      getBannerLegacyEntries,
      isBundleLoadFailed,
      isEditingAllowed,
      hasDiagnosticErrors,
      canAutoSave,
      canApply,
      isCurrentYamlValidForOverwrite,
      beginOperation,
      endOperation,
      getStateSnapshot,
    };
  };

  const exported = {
    PLACEHOLDER_LOADING,
    PLACEHOLDER_LOAD_ERROR,
    PLACEHOLDER_MIGRATION,
    PLACEHOLDER_UNMATCHED,
    PLACEHOLDER_YAML_ERROR,
    PLACEHOLDER_EMPTY_RULESET,
    STORAGE_STATE_LOADING,
    STORAGE_STATE_ERROR,
    STORAGE_STATE_READY,
    createSidepanelState,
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
    scope.__webpageAnnotatorSidepanelState = exported;
  }
})();
