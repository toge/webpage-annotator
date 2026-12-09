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
  const MAX_RECENT_SELF_MUTATIONS = 50;
  const MAX_STORAGE_STATE_FETCH_ATTEMPTS = 10;

  const panelInstanceId = `panel-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  const PLACEHOLDER_LOADING = "読込中...";
  const PLACEHOLDER_LOAD_ERROR = "読込エラー";
  const PLACEHOLDER_MIGRATION = "移行確認待ち";
  const PLACEHOLDER_UNMATCHED = "一致するページなし";
  const PLACEHOLDER_YAML_ERROR = "YAMLエラー";
  const PLACEHOLDER_EMPTY_RULESET = "—";

  const STORAGE_STATE_LOADING = "loading";
  const STORAGE_STATE_ERROR = "error";
  const STORAGE_STATE_READY = "ready";

  const configApi = window.__webpageAnnotatorConfig;
  if (!configApi) {
    throw new Error("config.js の読み込みに失敗しました。");
  }

  const {
    DEFAULT_YAML,
    diagnoseConfig,
    parseAndValidateConfig,
    normalizeUrlKey,
    findMatchingPage,
    resolveSelectedRuleset,
    extractLegacyEntries,
    buildLegacyExportPayload,
    migrateLegacyConfigs,
  } = configApi;

  const currentPageNameEl = document.getElementById("current-page-name");
  const currentRulesetNameEl = document.getElementById("current-ruleset-name");
  const rulesetSelect = document.getElementById("ruleset-select");
  const editorLabelEl = document.getElementById("yaml-editor-label");
  const editorContainer =
    document.getElementById("yaml-editor") || document.getElementById("yaml-input");
  const diagnosticsSummaryEl = document.getElementById("diagnostics-summary");
  const applyBtn = document.getElementById("apply-btn");
  const clearBtn = document.getElementById("clear-btn");
  const statusBox = document.getElementById("status-message");
  const warningBox = document.getElementById("warning-message");
  const errorBox = document.getElementById("error-message");

  const storageRecoveryBanner = document.getElementById("storage-recovery-banner");
  const storageRecoveryMessage = document.getElementById("storage-recovery-message");
  const retryLoadBtn = document.getElementById("retry-load-btn");
  const resetDefaultBtn = document.getElementById("reset-default-btn");
  const resetConfirmArea = document.getElementById("reset-confirm-area");
  const confirmResetBtn = document.getElementById("confirm-reset-btn");
  const cancelResetBtn = document.getElementById("cancel-reset-btn");

  const legacyMigrationBanner = document.getElementById("legacy-migration-banner");
  const legacyMigrationMessage = document.getElementById("legacy-migration-message");
  const migrateLegacyBtn = document.getElementById("migrate-legacy-btn");
  const exportLegacyBtn = document.getElementById("export-legacy-btn");
  const dismissLegacyBtn = document.getElementById("dismiss-legacy-btn");

  const conflictBanner = document.getElementById("conflict-banner");
  const conflictMessage = document.getElementById("conflict-message");
  const reloadLatestBtn = document.getElementById("reload-latest-btn");
  const overwriteYamlBtn = document.getElementById("overwrite-yaml-btn");

  let storageState = STORAGE_STATE_LOADING;
  let editorLoadFailed = false;
  let editorLoadErrorMessage = "";
  let validationLoadFailed = false;
  let validationLoadErrorMessage = "";
  let isEditorReadOnly = true;
  let isMigrationPending = false;
  let legacyMigrationHandled = false;
  let legacyUnmigratedKeys = [];
  let legacyEntries = [];
  let hasExternalYamlConflict = false;
  let latestRemoteState = null;

  let currentConfig = null;
  let currentYamlError = null;
  let currentDiagnostics = [];
  let currentTabId = null;
  let currentTabUrl = null;
  let currentTabStatus = null;
  let currentTabDocumentId = null;
  let currentMatchedPage = null;
  let currentSelectedRuleset = null;
  let selectedRulesetsMap = {};
  let knownYamlRevision = 0;
  let knownStorageGeneration = INITIAL_GENERATION;
  let lastSyncedYaml = "";
  let currentErrorKind = null;
  let lastExportedLegacyJson = null;

  let isBusy = false;
  let activeOperationToken = null;
  let nextOperationToken = 0;

  let saveTimerId = null;
  let pendingYamlSave = null;
  let storageOpChain = Promise.resolve();
  let inFlightStorageOps = 0;
  let tabSyncVersion = 0;
  let restoreSyncVersion = 0;
  let externalStorageChangeSeq = 0;

  let mutationSeq = 0;
  const pendingMutations = new Map();
  const recentSelfMutations = new Map();

  let tabNavEventSeq = 0;
  const tabNavGenerationById = new Map();
  const latestKnownTabUrlById = new Map();

  const getTabNavGeneration = (tabId) => {
    if (tabId === undefined || tabId === null) {
      return 0;
    }
    return tabNavGenerationById.get(tabId) || 0;
  };

  const bumpTabNavGeneration = (tabId, url = null, documentId = undefined) => {
    if (tabId === undefined || tabId === null) {
      return 0;
    }
    const nextGen = getTabNavGeneration(tabId) + 1;
    tabNavGenerationById.set(tabId, nextGen);
    tabNavEventSeq += 1;
    const prev = latestKnownTabUrlById.get(tabId);
    const nextDocumentId =
      documentId !== undefined
        ? typeof documentId === "string" && documentId
          ? documentId
          : null
        : prev
          ? prev.documentId || null
          : null;
    latestKnownTabUrlById.set(tabId, {
      url: typeof url === "string" ? url : prev ? prev.url : null,
      seq: tabNavEventSeq,
      generation: nextGen,
      documentId: nextDocumentId,
    });
    return nextGen;
  };

  const isPlainObject = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value);

  const normalizeRevision = (value) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

  const normalizeGeneration = (value) =>
    typeof value === "string" && value.length > 0 ? value : INITIAL_GENERATION;

  const createMutationId = () => {
    mutationSeq += 1;
    return `mut-${panelInstanceId}-${mutationSeq}`;
  };

  const rememberRecentSelfMutation = (mutationId, meta) => {
    if (!mutationId) {
      return;
    }
    recentSelfMutations.set(mutationId, meta);
    while (recentSelfMutations.size > MAX_RECENT_SELF_MUTATIONS) {
      const oldest = recentSelfMutations.keys().next().value;
      recentSelfMutations.delete(oldest);
    }
  };

  const getSelfMutationMeta = (mutationId) => {
    if (!mutationId) {
      return null;
    }
    if (pendingMutations.has(mutationId)) {
      return pendingMutations.get(mutationId);
    }
    if (recentSelfMutations.has(mutationId)) {
      return recentSelfMutations.get(mutationId);
    }
    return null;
  };

  const isSelfMutation = (mutationId) => getSelfMutationMeta(mutationId) !== null;

  const isRelevantStorageChange = (changes) =>
    Object.keys(changes).some(
      (key) =>
        key === YAML_STORAGE_KEY ||
        key === SELECTED_RULESETS_STORAGE_KEY ||
        key === YAML_REVISION_STORAGE_KEY ||
        key === STORAGE_GENERATION_KEY ||
        key === YAML_MUTATION_ID_STORAGE_KEY ||
        key === LEGACY_MIGRATION_HANDLED_KEY ||
        key === LEGACY_UNMIGRATED_KEYS_KEY ||
        key === LEGACY_STORAGE_KEY ||
        key.startsWith(LEGACY_STORAGE_PREFIX)
    );

  const consumeSelfMutation = (mutationId) => {
    if (!mutationId) {
      return null;
    }
    if (pendingMutations.has(mutationId)) {
      return pendingMutations.get(mutationId);
    }
    if (recentSelfMutations.has(mutationId)) {
      const meta = recentSelfMutations.get(mutationId);
      recentSelfMutations.delete(mutationId);
      return meta;
    }
    return null;
  };

  const markSelfMutationSuperseded = (mutationId) => {
    const meta = getSelfMutationMeta(mutationId);
    if (meta) {
      meta.superseded = true;
    }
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

  const areSelectedRulesetMapsEqual = (a, b) => {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) {
      return false;
    }
    for (const key of keysA) {
      if (a[key] !== b[key]) {
        return false;
      }
    }
    return true;
  };

  const sanitizeLegacyUnmigratedKeys = (raw, entries) => {
    if (!Array.isArray(raw) || raw.length === 0) {
      return [];
    }
    const validKeys = new Set(Array.isArray(entries) ? entries.map((entry) => entry.key) : []);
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

  const getUnmigratedLegacyEntries = () => {
    if (legacyMigrationHandled || legacyUnmigratedKeys.length === 0) {
      return [];
    }
    const keySet = new Set(legacyUnmigratedKeys);
    return legacyEntries.filter((entry) => entry && keySet.has(entry.key));
  };

  const hasUnmigratedLegacyEntries = () => getUnmigratedLegacyEntries().length > 0;

  const getBannerLegacyEntries = () =>
    isMigrationPending ? legacyEntries : getUnmigratedLegacyEntries();

  const setBoxMessage = (box, text, type) => {
    if (!box) {
      return;
    }
    if (!text) {
      box.textContent = "";
      box.className = "message-box";
      return;
    }
    box.textContent = text;
    box.className = `message-box visible ${type}`;
  };

  const showStatus = (text) => {
    setBoxMessage(statusBox, text, "success");
  };

  const showWarning = (text) => {
    setBoxMessage(warningBox, text, "warning");
  };

  const showError = (text, kind = "general") => {
    currentErrorKind = text ? kind : null;
    setBoxMessage(errorBox, text, "error");
  };

  const clearError = (expectedKind = null) => {
    if (expectedKind !== null && currentErrorKind !== expectedKind) {
      return;
    }
    currentErrorKind = null;
    setBoxMessage(errorBox, "", "");
  };

  const clearMessages = () => {
    setBoxMessage(statusBox, "", "");
    setBoxMessage(warningBox, "", "");
    clearError();
  };

  const setElementVisible = (el, visible, baseClass) => {
    if (!el) {
      return;
    }
    el.className = visible ? `${baseClass} visible` : baseClass;
  };

  const setButtonDisabled = (btn, disabled) => {
    if (btn) {
      btn.disabled = disabled;
    }
  };

  const applyContainerReadOnlyFallback = (container, readOnly) => {
    if (!container) {
      return;
    }
    const flag = Boolean(readOnly);
    if ("disabled" in container) {
      container.disabled = flag;
    }
    if (typeof container.setAttribute === "function") {
      container.setAttribute("aria-readonly", flag ? "true" : "false");
      container.setAttribute("data-readonly", flag ? "true" : "false");
    }
    if (container.dataset) {
      container.dataset.readonly = flag ? "true" : "false";
    }
    if (container.classList && typeof container.classList.toggle === "function") {
      container.classList.toggle("is-readonly", flag);
    } else if (typeof container.className === "string") {
      const classes = container.className.split(/\s+/).filter(Boolean);
      const hasClass = classes.includes("is-readonly");
      if (flag && !hasClass) {
        classes.push("is-readonly");
      } else if (!flag && hasClass) {
        classes.splice(classes.indexOf("is-readonly"), 1);
      }
      container.className = classes.join(" ");
    }
  };

  const createReadOnlyFallbackAdapter = (container) => {
    applyContainerReadOnlyFallback(container, true);
    let diagnostics = [];
    return {
      getValue: () => "",
      setValue: () => {},
      setReadOnly: () => {
        applyContainerReadOnlyFallback(container, true);
      },
      setDiagnostics: (nextDiagnostics = []) => {
        diagnostics = Array.isArray(nextDiagnostics) ? nextDiagnostics.slice() : [];
      },
      getDiagnostics: () => diagnostics.slice(),
      subscribe: () => () => {},
      focus: () => {},
      destroy: () => {},
    };
  };

  const validationApi =
    typeof window !== "undefined" ? window.__webpageAnnotatorValidation : null;
  if (
    !validationApi ||
    !validationApi.yaml ||
    typeof validationApi.validateSchema !== "function" ||
    typeof validationApi.validateCssSelector !== "function" ||
    typeof diagnoseConfig !== "function"
  ) {
    validationLoadFailed = true;
    validationLoadErrorMessage =
      "YAML検証モジュールの読み込みに失敗しました。拡張機能を再読み込みしてください。";
  }

  let handleApplyRef = null;
  let editor = null;
  const editorApi = window.__webpageAnnotatorEditor;
  if (
    !editorContainer ||
    !editorApi ||
    typeof editorApi.createYamlEditorAdapter !== "function"
  ) {
    editorLoadFailed = true;
    editorLoadErrorMessage =
      "YAMLエディタモジュールの読み込みに失敗しました。拡張機能を再読み込みしてください。";
    editor = createReadOnlyFallbackAdapter(editorContainer);
  } else {
    try {
      editor = editorApi.createYamlEditorAdapter({
        container: editorContainer,
        initialValue: "",
        readOnly: true,
        onApplyShortcut: () => {
          if (!canApply()) {
            return;
          }
          if (typeof handleApplyRef === "function") {
            handleApplyRef();
          }
        },
      });
    } catch (error) {
      console.error("[Webpage Annotator] Failed to initialize YAML editor:", error);
      editorLoadFailed = true;
      const detail = error && error.message ? error.message : String(error);
      editorLoadErrorMessage = `YAMLエディタの初期化に失敗しました。拡張機能を再読み込みしてください。\n詳細: ${detail}`;
      editor = createReadOnlyFallbackAdapter(editorContainer);
    }
  }

  const getEditorValue = () => {
    const value = editor.getValue();
    return typeof value === "string" ? value : "";
  };

  const setEditorValueExternal = (value) => {
    editor.setValue(value, { emit: false });
  };

  const setEditorDiagnosticsSafe = (diagnostics) => {
    if (editor && typeof editor.setDiagnostics === "function") {
      editor.setDiagnostics(diagnostics);
    }
  };

  const renderDiagnosticsSummary = (diagnostics) => {
    if (!diagnosticsSummaryEl) {
      return;
    }
    const list = Array.isArray(diagnostics) ? diagnostics : [];
    while (diagnosticsSummaryEl.firstChild) {
      diagnosticsSummaryEl.removeChild(diagnosticsSummaryEl.firstChild);
    }
    if (list.length === 0) {
      diagnosticsSummaryEl.textContent = "";
      diagnosticsSummaryEl.className = "diagnostics-summary";
      if (diagnosticsSummaryEl.dataset) {
        diagnosticsSummaryEl.dataset.errorCount = "0";
        diagnosticsSummaryEl.dataset.warningCount = "0";
      }
      return;
    }

    const errorCount = list.filter((d) => d.severity === "error").length;
    const warningCount = list.filter((d) => d.severity === "warning").length;
    const countParts = [];
    if (errorCount > 0) {
      countParts.push(`エラー ${errorCount} 件`);
    }
    if (warningCount > 0) {
      countParts.push(`警告 ${warningCount} 件`);
    }
    const headerText = `診断結果: ${countParts.join(" / ")}`;

    const headerEl = document.createElement("div");
    headerEl.className = "diagnostics-summary-header";
    headerEl.textContent = headerText;

    const listEl = document.createElement("ul");
    listEl.className = "diagnostics-list";
    for (const diag of list) {
      const severityLabel = diag.severity === "warning" ? "警告" : "エラー";
      const lineNum = Number.isFinite(diag.line) ? diag.line : 1;
      const colNum = Number.isFinite(diag.col) ? diag.col : 1;
      const itemText = `行 ${lineNum}:${colNum} [${severityLabel}] ${diag.message}`;

      const itemEl = document.createElement("li");
      itemEl.className = `diagnostics-item ${diag.severity === "warning" ? "warning" : "error"}`;
      itemEl.textContent = itemText;
      listEl.appendChild(itemEl);
    }

    diagnosticsSummaryEl.appendChild(headerEl);
    diagnosticsSummaryEl.appendChild(listEl);
    if (diagnosticsSummaryEl.dataset) {
      diagnosticsSummaryEl.dataset.errorCount = String(errorCount);
      diagnosticsSummaryEl.dataset.warningCount = String(warningCount);
    }
    diagnosticsSummaryEl.className = `diagnostics-summary visible ${
      errorCount > 0 ? "has-error" : "warning-only"
    }`;
  };

  const isBundleLoadFailed = () => editorLoadFailed || validationLoadFailed;

  const isEditingAllowed = () =>
    !isBundleLoadFailed() && storageState === STORAGE_STATE_READY && !isMigrationPending;

  const hasDiagnosticErrors = () =>
    Boolean(currentYamlError) || currentDiagnostics.some((d) => d.severity === "error");

  const canAutoSave = () =>
    isEditingAllowed() && !isBusy && !hasExternalYamlConflict && !hasDiagnosticErrors();

  const canApply = () =>
    isEditingAllowed() && !isBusy && !hasExternalYamlConflict && !hasDiagnosticErrors();

  const isCurrentYamlValidForOverwrite = () => {
    if (isBundleLoadFailed() || isMigrationPending) {
      return false;
    }
    const value = getEditorValue();
    if (typeof value !== "string" || !value.trim()) {
      return false;
    }
    if (hasDiagnosticErrors() || !currentConfig) {
      return false;
    }
    return true;
  };

  const syncControlStates = () => {
    const editable = isEditingAllowed();
    const bundleFailed = isBundleLoadFailed();
    const applyAllowed = canApply();
    isEditorReadOnly = !editable || isBusy;
    editor.setReadOnly(isEditorReadOnly);
    applyBtn.disabled = !applyAllowed;
    clearBtn.disabled = !editable || isBusy;
    rulesetSelect.disabled =
      !applyAllowed || !currentMatchedPage || !currentSelectedRuleset;

    setButtonDisabled(retryLoadBtn, bundleFailed || isBusy);
    setButtonDisabled(resetDefaultBtn, bundleFailed || isBusy);
    setButtonDisabled(confirmResetBtn, bundleFailed || isBusy);
    setButtonDisabled(cancelResetBtn, bundleFailed || isBusy);
    setButtonDisabled(migrateLegacyBtn, bundleFailed || isBusy || hasExternalYamlConflict);
    setButtonDisabled(exportLegacyBtn, bundleFailed || isBusy);
    setButtonDisabled(dismissLegacyBtn, bundleFailed || isBusy);
    setButtonDisabled(reloadLatestBtn, bundleFailed || isBusy);
    setButtonDisabled(
      overwriteYamlBtn,
      bundleFailed || isBusy || !hasExternalYamlConflict || !isCurrentYamlValidForOverwrite()
    );
  };

  const beginOperation = () => {
    if (activeOperationToken !== null) {
      return null;
    }
    const token = ++nextOperationToken;
    activeOperationToken = token;
    isBusy = true;
    syncControlStates();
    return token;
  };

  const endOperation = (token) => {
    if (activeOperationToken !== token) {
      return;
    }
    activeOperationToken = null;
    isBusy = false;
    syncControlStates();
  };

  const updateStorageRecoveryBanner = (errorText = "") => {
    const visible = storageState === STORAGE_STATE_ERROR;
    if (storageRecoveryMessage) {
      storageRecoveryMessage.textContent = visible
        ? `保存済み設定の読み込みに失敗したため、既存設定の誤上書きを防ぐ目的で操作を無効化しています。\n詳細: ${errorText}`
        : "";
    }
    setElementVisible(storageRecoveryBanner, visible, "banner error");
    if (!visible) {
      setElementVisible(resetConfirmArea, false, "confirm-area");
    }
  };

  const updateLegacyMigrationBanner = () => {
    const partialRemainingEntries = !isMigrationPending ? getUnmigratedLegacyEntries() : [];
    const showInitial =
      storageState === STORAGE_STATE_READY && isMigrationPending && legacyEntries.length > 0;
    const showPartial =
      storageState === STORAGE_STATE_READY &&
      !isMigrationPending &&
      partialRemainingEntries.length > 0;
    const visible = showInitial || showPartial;

    if (legacyMigrationMessage) {
      if (showInitial) {
        legacyMigrationMessage.textContent = `旧バージョンの設定（${legacyEntries.length} 件）が見つかりました。新形式へ自動移行するか、先にバックアップをエクスポートしてください。`;
      } else if (showPartial) {
        const keySummary = partialRemainingEntries
          .map((entry) => (entry.url ? entry.url : entry.key))
          .join(", ");
        legacyMigrationMessage.textContent = `未移行の旧設定が ${partialRemainingEntries.length} 件残っています（${keySummary}）。再試行するか、バックアップをエクスポートして手動で反映してください。`;
      } else {
        legacyMigrationMessage.textContent = "";
      }
    }
    if (migrateLegacyBtn) {
      migrateLegacyBtn.textContent = showPartial ? "未移行分を再移行" : "新形式へ自動移行";
    }
    if (exportLegacyBtn) {
      exportLegacyBtn.textContent = showPartial
        ? "未移行の旧設定をエクスポート"
        : "旧設定をエクスポート";
    }
    if (dismissLegacyBtn) {
      dismissLegacyBtn.textContent = showPartial
        ? "未移行の通知を閉じる"
        : "移行せず既定値で開始";
    }
    setElementVisible(legacyMigrationBanner, visible, "banner warning");
  };

  const getConflictActionPrompt = () => {
    if (isMigrationPending) {
      return "「最新設定を読み込む」を選択して最新状態を読み込んでください。";
    }
    if (!isCurrentYamlValidForOverwrite()) {
      return "YAMLを修正してから「現在の内容で上書き保存」するか、「最新設定を読み込む」を選択してください。";
    }
    return "「最新設定を読み込む」または「現在の内容で上書き保存」を選択してください。";
  };

  const getConflictInterruptMessage = (actionLabel = "上書き") =>
    isMigrationPending
      ? `別ウィンドウで移行またはYAML設定の更新が行われたため、${actionLabel}を中断しました。${getConflictActionPrompt()}`
      : `別ウィンドウでYAML設定が更新されたため、${actionLabel}を中断しました。${getConflictActionPrompt()}`;

  const updateConflictBanner = () => {
    const visible = storageState === STORAGE_STATE_READY && hasExternalYamlConflict;
    if (conflictMessage) {
      if (!visible) {
        conflictMessage.textContent = "";
      } else if (isMigrationPending) {
        conflictMessage.textContent =
          "別ウィンドウで移行またはYAML設定の更新が行われたため、移行処理を中断しました。空の設定による上書きを防ぐため上書き保存は無効化されています。「最新設定を読み込む」を選択して最新状態を読み込んでください。";
      } else if (!isCurrentYamlValidForOverwrite()) {
        conflictMessage.textContent =
          "別ウィンドウでYAML設定が更新されました。現在のYAMLが空または不正なため上書き保存は無効化されています。YAMLを修正して上書き保存するか、「最新設定を読み込む」を選択してください。";
      } else {
        conflictMessage.textContent =
          "別ウィンドウでYAML設定が更新されました。意図しない上書きを防ぐため自動保存を停止しています。「最新設定を読み込む」または「現在の内容で上書き保存」を選択してください。";
      }
    }
    setElementVisible(conflictBanner, visible, "banner warning");
  };

  const clearSelectOptions = () => {
    while (rulesetSelect.firstChild) {
      rulesetSelect.removeChild(rulesetSelect.firstChild);
    }
  };

  const setPlaceholderSelect = (label) => {
    clearSelectOptions();
    const option = document.createElement("option");
    option.value = "";
    option.textContent = label;
    rulesetSelect.appendChild(option);
    rulesetSelect.value = "";
  };

  const updateSelectionUi = () => {
    if (storageState === STORAGE_STATE_LOADING) {
      currentMatchedPage = null;
      currentSelectedRuleset = null;
      currentPageNameEl.textContent = PLACEHOLDER_LOADING;
      currentRulesetNameEl.textContent = PLACEHOLDER_EMPTY_RULESET;
      setPlaceholderSelect(PLACEHOLDER_LOADING);
      syncControlStates();
      return;
    }

    if (storageState === STORAGE_STATE_ERROR) {
      currentMatchedPage = null;
      currentSelectedRuleset = null;
      currentPageNameEl.textContent = PLACEHOLDER_LOAD_ERROR;
      currentRulesetNameEl.textContent = PLACEHOLDER_EMPTY_RULESET;
      setPlaceholderSelect(PLACEHOLDER_LOAD_ERROR);
      syncControlStates();
      return;
    }

    if (isMigrationPending) {
      currentMatchedPage = null;
      currentSelectedRuleset = null;
      currentPageNameEl.textContent = PLACEHOLDER_MIGRATION;
      currentRulesetNameEl.textContent = PLACEHOLDER_EMPTY_RULESET;
      setPlaceholderSelect(PLACEHOLDER_MIGRATION);
      syncControlStates();
      return;
    }

    if (currentYamlError) {
      currentMatchedPage = null;
      currentSelectedRuleset = null;
      currentPageNameEl.textContent = PLACEHOLDER_YAML_ERROR;
      currentRulesetNameEl.textContent = PLACEHOLDER_EMPTY_RULESET;
      setPlaceholderSelect(PLACEHOLDER_YAML_ERROR);
      syncControlStates();
      return;
    }

    const matchedPage =
      currentConfig && currentTabUrl ? findMatchingPage(currentConfig.pages, currentTabUrl) : null;

    if (!matchedPage) {
      currentMatchedPage = null;
      currentSelectedRuleset = null;
      currentPageNameEl.textContent = PLACEHOLDER_UNMATCHED;
      currentRulesetNameEl.textContent = PLACEHOLDER_EMPTY_RULESET;
      setPlaceholderSelect(PLACEHOLDER_UNMATCHED);
      syncControlStates();
      return;
    }

    const urlKey = normalizeUrlKey(currentTabUrl);
    const savedName = urlKey ? selectedRulesetsMap[urlKey] : null;
    const selectedRuleset = resolveSelectedRuleset(matchedPage, savedName);

    currentMatchedPage = matchedPage;
    currentSelectedRuleset = selectedRuleset;
    currentPageNameEl.textContent = matchedPage.name;
    currentRulesetNameEl.textContent = selectedRuleset
      ? selectedRuleset.name
      : PLACEHOLDER_EMPTY_RULESET;

    clearSelectOptions();
    for (const rs of matchedPage.rulesets) {
      const option = document.createElement("option");
      option.value = rs.name;
      option.textContent = rs.name;
      rulesetSelect.appendChild(option);
    }
    rulesetSelect.value = selectedRuleset ? selectedRuleset.name : "";
    syncControlStates();
  };

  const syncConfigFromText = (yamlText, { showParseError = false } = {}) => {
    try {
      const diagnosis = diagnoseConfig(yamlText);
      currentDiagnostics = Array.isArray(diagnosis.diagnostics) ? diagnosis.diagnostics : [];
      setEditorDiagnosticsSafe(currentDiagnostics);
      renderDiagnosticsSummary(currentDiagnostics);

      if (diagnosis.ok) {
        currentConfig = diagnosis.config;
        currentYamlError = null;
        clearError("yaml");
        updateSelectionUi();
        return currentConfig;
      }

      currentConfig = null;
      currentYamlError =
        diagnosis.errors[0] && diagnosis.errors[0].message
          ? diagnosis.errors[0].message
          : "YAMLの検証に失敗しました。";
      updateSelectionUi();
      if (showParseError) {
        showError(currentYamlError, "yaml");
      }
      return null;
    } catch (error) {
      currentConfig = null;
      currentYamlError = error && error.message ? error.message : String(error);
      currentDiagnostics = [
        {
          severity: "error",
          from: 0,
          to: typeof yamlText === "string" && yamlText.length > 0 ? 1 : 0,
          line: 1,
          col: 1,
          message: currentYamlError,
          instancePath: "",
          source: "syntax",
        },
      ];
      setEditorDiagnosticsSafe(currentDiagnostics);
      renderDiagnosticsSummary(currentDiagnostics);
      updateSelectionUi();
      if (showParseError) {
        showError(currentYamlError, "yaml");
      }
      return null;
    }
  };

  const createStorageError = (userMessage, code = "STORAGE_ERROR", extra = {}) => {
    const err = new Error(userMessage);
    err.isStorageError = true;
    err.code = code;
    err.userMessage = userMessage;
    Object.assign(err, extra);
    return err;
  };

  const formatBrokerStorageError = (fallbackMessage, detailMessage) => {
    if (typeof detailMessage === "string" && detailMessage.trim()) {
      return `${fallbackMessage}\n詳細: ${detailMessage.trim()}`;
    }
    return fallbackMessage;
  };

  const createTabAbortError = (userMessage, code = "TAB_NAVIGATED") => {
    const err = new Error(userMessage);
    err.isTabAbortError = true;
    err.code = code;
    err.userMessage = userMessage;
    return err;
  };

  // バックグラウンド未接続環境（テスト等）向けの同一仕様フォールバック
  const executeLocalStorageFallback = async (message) => {
    const readAll = async () => {
      const raw = await chrome.storage.local.get(null);
      const items = isPlainObject(raw) ? raw : {};
      const entries = extractLegacyEntries(items);
      const handled = items[LEGACY_MIGRATION_HANDLED_KEY] === true;
      const unmigratedKeys = handled
        ? []
        : sanitizeLegacyUnmigratedKeys(items[LEGACY_UNMIGRATED_KEYS_KEY], entries);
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
        legacyMigrationHandled: handled,
        legacyUnmigratedKeys: unmigratedKeys,
        legacyEntries: entries,
      };
    };

    const hasValidCas = (msg) =>
      typeof msg.expectedRevision === "number" &&
      Number.isSafeInteger(msg.expectedRevision) &&
      msg.expectedRevision >= 0 &&
      typeof msg.expectedGeneration === "string" &&
      msg.expectedGeneration.length > 0;

    const validateFallbackYaml = (yamlText, { isForceOverwrite = false } = {}) => {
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
      if (typeof parseAndValidateConfig !== "function") {
        return {
          ok: false,
          code: "STORAGE_ERROR",
          error: "YAML検証モジュールが利用できないため、保存を中止しました。",
        };
      }
      try {
        parseAndValidateConfig(yamlText);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          code: "INVALID_YAML",
          error: error && error.message ? error.message : String(error),
        };
      }
    };

    const BROKER_UNAVAILABLE_RESPONSE = {
      ok: false,
      code: "STORAGE_ERROR",
      error:
        "ストレージブローカーが利用できないため、複数ウィンドウ間の競合を防ぐ目的で保存を中止しました。拡張機能を再読み込みして再試行してください。",
    };

    switch (message.type) {
      case "STORAGE_GET_STATE": {
        const state = await readAll();
        return { ok: true, state };
      }
      case "STORAGE_UPDATE_YAML": {
        if (typeof message.yaml !== "string") {
          return { ok: false, code: "INVALID_ARGUMENT", error: "YAML文字列が指定されていません。" };
        }
        const validation = validateFallbackYaml(message.yaml, { isForceOverwrite: false });
        if (!validation.ok) {
          return validation;
        }
        if (!hasValidCas(message)) {
          return {
            ok: false,
            code: "INVALID_ARGUMENT",
            error: "通常更新には expectedGeneration と expectedRevision の指定が必須です。",
          };
        }
        // コンテキスト間ロックがない環境でのCAS競合・後勝ち消失を防ぐため fail-closed とする
        return { ...BROKER_UNAVAILABLE_RESPONSE };
      }
      case "STORAGE_FORCE_OVERWRITE_YAML": {
        const validation = validateFallbackYaml(message.yaml, { isForceOverwrite: true });
        if (!validation.ok) {
          return validation;
        }
        return { ...BROKER_UNAVAILABLE_RESPONSE };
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
        if (hasCasConstraint && !hasValidCas(message)) {
          return {
            ok: false,
            code: "INVALID_ARGUMENT",
            error: "expectedGeneration と expectedRevision の指定が不正です。",
          };
        }
        return { ...BROKER_UNAVAILABLE_RESPONSE };
      }
      case "STORAGE_RESET_DEFAULT": {
        if (typeof message.yaml !== "string") {
          return { ok: false, code: "INVALID_ARGUMENT", error: "初期化用YAMLが指定されていません。" };
        }
        const validation = validateFallbackYaml(message.yaml, { isForceOverwrite: false });
        if (!validation.ok) {
          return validation;
        }
        return { ...BROKER_UNAVAILABLE_RESPONSE };
      }
      case "STORAGE_DISMISS_LEGACY": {
        if (typeof message.defaultYaml !== "string") {
          return {
            ok: false,
            code: "INVALID_ARGUMENT",
            error: "移行スキップ用の既定YAMLが指定されていません。",
          };
        }
        const defaultYamlValidation = validateFallbackYaml(message.defaultYaml, {
          isForceOverwrite: false,
        });
        if (!defaultYamlValidation.ok) {
          return defaultYamlValidation;
        }
        if (!hasValidCas(message)) {
          return {
            ok: false,
            code: "INVALID_ARGUMENT",
            error: "移行スキップには expectedGeneration と expectedRevision の指定が必須です。",
          };
        }
        // コンテキスト間ロックがない環境でのCAS競合・後勝ち消失を防ぐため fail-closed とする
        return { ...BROKER_UNAVAILABLE_RESPONSE };
      }
      default:
        return { ok: false, code: "UNKNOWN_MESSAGE", error: "未知のストレージ操作です。" };
    }
  };

  const sendStorageRequest = async (message) => {
    if (chrome.runtime && typeof chrome.runtime.sendMessage === "function") {
      const response = await chrome.runtime.sendMessage(message);
      if (isPlainObject(response) && typeof response.ok === "boolean") {
        return response;
      }
    }
    return executeLocalStorageFallback(message);
  };

  const enqueueStorageOp = (task) => {
    inFlightStorageOps += 1;
    const execution = storageOpChain.then(async () => {
      try {
        return await task();
      } finally {
        inFlightStorageOps -= 1;
      }
    });
    storageOpChain = execution.catch(() => {});
    return execution;
  };

  const enterConflictState = (remoteState) => {
    cancelPendingYamlTimer();
    hasExternalYamlConflict = true;
    latestRemoteState = remoteState || null;
    if (remoteState && isPlainObject(remoteState.selectedRulesets)) {
      selectedRulesetsMap = sanitizeSelectedRulesets(remoteState.selectedRulesets);
    }
    if (!isMigrationPending) {
      syncConfigFromText(getEditorValue(), { showParseError: false });
    } else {
      updateSelectionUi();
    }
    updateConflictBanner();
    showError(getConflictInterruptMessage("上書き"), "conflict");
  };

  const sendTrackedMutation = async (
    buildRequest,
    { createsNewGeneration = false, allowGenerationSync = false } = {}
  ) => {
    const mutationId = createMutationId();
    const meta = {
      seqAtSend: externalStorageChangeSeq,
      createsNewGeneration,
      allowGenerationSync,
      superseded: false,
    };
    pendingMutations.set(mutationId, meta);
    let succeeded = false;
    try {
      const response = await sendStorageRequest(buildRequest(mutationId));
      succeeded = Boolean(response && response.ok && !response.noop);
      return response;
    } finally {
      pendingMutations.delete(mutationId);
      if (succeeded) {
        rememberRecentSelfMutation(mutationId, meta);
      }
    }
  };

  const isYamlMutationResponseFresh = (
    nextState,
    seqBeforeMutation,
    { allowGenerationChange = false, expectNoConflict = true } = {}
  ) => {
    if (!nextState) {
      return false;
    }
    if (externalStorageChangeSeq !== seqBeforeMutation) {
      return false;
    }
    if (expectNoConflict && hasExternalYamlConflict) {
      return false;
    }
    const nextGen = normalizeGeneration(nextState.storageGeneration);
    const nextRev = normalizeRevision(nextState.yamlRevision);
    if (!allowGenerationChange && nextGen !== knownStorageGeneration) {
      return false;
    }
    if (nextGen === knownStorageGeneration && nextRev < knownYamlRevision) {
      return false;
    }
    if (latestRemoteState) {
      const remoteGen = normalizeGeneration(latestRemoteState.storageGeneration);
      const remoteRev = normalizeRevision(latestRemoteState.yamlRevision);
      if (nextGen === remoteGen && nextRev < remoteRev) {
        return false;
      }
    }
    return true;
  };

  const isStateMigrationPending = (state) => {
    if (!state) {
      return false;
    }
    const hasStoredYaml = typeof state.annotationsYaml === "string";
    const entries = Array.isArray(state.legacyEntries) ? state.legacyEntries : [];
    return !hasStoredYaml && !state.legacyMigrationHandled && entries.length > 0;
  };

  const isBrokerSelectedRulesetMatching = (
    state,
    { expectedUrlKey = null, expectedSelectedRuleset = null } = {}
  ) => {
    if (typeof expectedUrlKey !== "string" || !expectedUrlKey) {
      return true;
    }
    if (!state) {
      return false;
    }
    const stateSelectedMap = sanitizeSelectedRulesets(state.selectedRulesets);
    const actualSelected =
      typeof stateSelectedMap[expectedUrlKey] === "string" && stateSelectedMap[expectedUrlKey]
        ? stateSelectedMap[expectedUrlKey]
        : null;
    const expectedSelected =
      typeof expectedSelectedRuleset === "string" && expectedSelectedRuleset
        ? expectedSelectedRuleset
        : null;
    return actualSelected === expectedSelected;
  };

  const isBrokerYamlStateMatching = (
    state,
    {
      expectedGeneration,
      expectedRevision,
      expectedYaml,
      allowUnsavedDefault = false,
      expectedUrlKey = null,
      expectedSelectedRuleset = null,
    }
  ) => {
    if (!state) {
      return false;
    }
    if (isStateMigrationPending(state)) {
      return false;
    }
    const stateGen = normalizeGeneration(state.storageGeneration);
    const stateRev = normalizeRevision(state.yamlRevision);
    if (stateGen !== expectedGeneration || stateRev !== expectedRevision) {
      return false;
    }
    let yamlMatched = false;
    if (typeof state.annotationsYaml === "string") {
      yamlMatched = state.annotationsYaml === expectedYaml;
    } else if (allowUnsavedDefault && state.annotationsYaml === null) {
      yamlMatched = expectedYaml === DEFAULT_YAML;
    }
    if (!yamlMatched) {
      return false;
    }
    return isBrokerSelectedRulesetMatching(state, {
      expectedUrlKey,
      expectedSelectedRuleset,
    });
  };

  const applyOrConflictFromBrokerState = (
    latestState,
    { submittedYaml, actionLabel = "保存", staleMessage = null }
  ) => {
    const latestYaml =
      typeof latestState.annotationsYaml === "string" ? latestState.annotationsYaml : DEFAULT_YAML;
    const currentEditorValue = getEditorValue();
    const hasLocalUnsavedEdit =
      !isMigrationPending &&
      (hasExternalYamlConflict ||
        pendingYamlSave !== null ||
        (currentEditorValue !== submittedYaml && currentEditorValue !== latestYaml));

    if (hasLocalUnsavedEdit && currentEditorValue !== latestYaml) {
      enterConflictState(latestState);
      throw createStorageError(getConflictInterruptMessage(actionLabel), "REVISION_CONFLICT", {
        latestState,
      });
    }

    applyLoadedState(latestState);
    throw createStorageError(
      staleMessage ||
        `別ウィンドウでYAML設定が更新されたため、最新設定を読み込んで${actionLabel}を中断しました。内容を確認のうえ再度実行してください。`,
      "STALE_UPDATE_RESPONSE",
      { latestState }
    );
  };

  const verifyYamlMutationAgainstBroker = async ({
    submittedYaml,
    nextState,
    seqBeforeMutation,
    allowGenerationChange = false,
    expectNoConflict = true,
    markLegacyHandled = false,
    wasConflictAtStart = false,
    mutationId = null,
  }) => {
    const nextGen = normalizeGeneration(nextState.storageGeneration);
    const nextRev = normalizeRevision(nextState.yamlRevision);
    const locallyFresh = isYamlMutationResponseFresh(nextState, seqBeforeMutation, {
      allowGenerationChange,
      expectNoConflict,
    });

    let latestState = null;
    await fetchLatestStorageStateAndApply({
      loadErrorMessage: "最新設定の確認に失敗しました。",
      onLoaded: (state) => {
        latestState = state;
      },
    });

    const latestGen = normalizeGeneration(latestState.storageGeneration);
    const latestRev = normalizeRevision(latestState.yamlRevision);
    const isYamlSuperseded =
      latestGen !== nextGen ||
      latestRev !== nextRev ||
      latestState.annotationsYaml !== submittedYaml;

    if (!isYamlSuperseded && (!hasExternalYamlConflict || wasConflictAtStart)) {
      const nextSelectedMap = sanitizeSelectedRulesets(latestState.selectedRulesets);
      const selectionMapChanged = !areSelectedRulesetMapsEqual(
        selectedRulesetsMap,
        nextSelectedMap
      );
      knownStorageGeneration = latestGen;
      knownYamlRevision = latestRev;
      lastSyncedYaml = submittedYaml;
      selectedRulesetsMap = nextSelectedMap;
      legacyEntries = Array.isArray(latestState.legacyEntries)
        ? latestState.legacyEntries
        : legacyEntries;
      legacyMigrationHandled = latestState.legacyMigrationHandled === true;
      legacyUnmigratedKeys = legacyMigrationHandled
        ? []
        : sanitizeLegacyUnmigratedKeys(latestState.legacyUnmigratedKeys, legacyEntries);
      hasExternalYamlConflict = false;
      latestRemoteState = null;
      if (markLegacyHandled || typeof latestState.annotationsYaml === "string") {
        isMigrationPending = false;
      }
      updateLegacyMigrationBanner();
      updateConflictBanner();
      clearError("storage");
      clearError("conflict");
      if (!locallyFresh || selectionMapChanged) {
        updateSelectionUi();
      }
      return latestState;
    }

    if (mutationId) {
      markSelfMutationSuperseded(mutationId);
    }

    applyOrConflictFromBrokerState(latestState, {
      submittedYaml,
      actionLabel: "保存",
      staleMessage:
        "別ウィンドウでYAML設定が更新されたため、最新設定を読み込んで処理を中断しました。内容を確認のうえ再度実行してください。",
    });
  };

  const verifyBrokerYamlStateBeforeSend = async ({
    expectedGeneration,
    expectedRevision,
    expectedYaml,
    allowUnsavedDefault = false,
    expectedUrlKey = null,
    expectedSelectedRuleset = null,
    isLocalStale,
    actionLabel = "適用",
  }) => {
    if (typeof isLocalStale === "function" && isLocalStale()) {
      throw createStorageError(
        `${actionLabel}中に設定が変更されたため、${actionLabel}を中断しました。内容を確認のうえ再度実行してください。`,
        hasExternalYamlConflict ? "REVISION_CONFLICT" : "STALE_UPDATE_RESPONSE"
      );
    }

    let latestState = null;
    await enqueueStorageOp(() =>
      fetchLatestStorageStateAndApply({
        loadErrorMessage: "送信前の最新設定の確認に失敗しました。",
        onLoaded: (state) => {
          latestState = state;
        },
      })
    );

    const yamlMatches = isBrokerYamlStateMatching(latestState, {
      expectedGeneration,
      expectedRevision,
      expectedYaml,
      allowUnsavedDefault,
    });
    const selectedRulesetMatches = isBrokerSelectedRulesetMatching(latestState, {
      expectedUrlKey,
      expectedSelectedRuleset,
    });

    if (!yamlMatches || !selectedRulesetMatches) {
      applyOrConflictFromBrokerState(latestState, {
        submittedYaml: expectedYaml,
        actionLabel,
        staleMessage:
          yamlMatches && !selectedRulesetMatches
            ? `別ウィンドウで選択中のルールセットが変更されたため、最新状態を読み込んで${actionLabel}を中断しました。内容を確認のうえ再度実行してください。`
            : null,
      });
    }

    selectedRulesetsMap = sanitizeSelectedRulesets(latestState.selectedRulesets);

    if (typeof isLocalStale === "function" && isLocalStale()) {
      throw createStorageError(
        `${actionLabel}中に設定が変更されたため、${actionLabel}を中断しました。内容を確認のうえ再度実行してください。`,
        hasExternalYamlConflict ? "REVISION_CONFLICT" : "STALE_UPDATE_RESPONSE"
      );
    }

    return latestState;
  };

  const saveYamlImmediate = (
    value,
    { markLegacyHandled = false, legacyUnmigratedKeys: nextUnmigratedKeys = null } = {}
  ) =>
    enqueueStorageOp(async () => {
      if (storageState !== STORAGE_STATE_READY) {
        throw createStorageError(
          "設定の読み込みが完了していないため保存できません。",
          "STORAGE_NOT_READY"
        );
      }
      try {
        parseAndValidateConfig(value);
      } catch (error) {
        const detail = error && error.message ? error.message : String(error);
        throw createStorageError(detail, "INVALID_YAML", { cause: error });
      }
      if (hasExternalYamlConflict) {
        throw createStorageError(getConflictInterruptMessage("保存"), "REVISION_CONFLICT", {
          latestState: latestRemoteState,
        });
      }

      const seqBeforeSave = externalStorageChangeSeq;
      let sentMutationId = null;
      let response;
      try {
        response = await sendTrackedMutation((mutationId) => {
          sentMutationId = mutationId;
          const request = {
            type: "STORAGE_UPDATE_YAML",
            yaml: value,
            expectedGeneration: knownStorageGeneration,
            expectedRevision: knownYamlRevision,
            markLegacyHandled,
            mutationId,
          };
          if (Array.isArray(nextUnmigratedKeys)) {
            request.legacyUnmigratedKeys = nextUnmigratedKeys;
          }
          return request;
        });
      } catch (error) {
        console.error("[Webpage Annotator] Failed to save YAML:", error);
        throw createStorageError(
          "YAML設定を保存できませんでした。ストレージの空き容量や拡張機能の状態を確認してください。",
          "STORAGE_ERROR",
          { cause: error }
        );
      }

      if (!response.ok) {
        if (response.code === "INVALID_YAML") {
          throw createStorageError(
            response.error || "不正なYAML設定では保存できません。",
            "INVALID_YAML"
          );
        }
        if (response.code === "REVISION_CONFLICT") {
          const conflictState = response.state;
          const isConflictResponseStale =
            externalStorageChangeSeq !== seqBeforeSave ||
            (conflictState &&
              normalizeGeneration(conflictState.storageGeneration) === knownStorageGeneration &&
              normalizeRevision(conflictState.yamlRevision) < knownYamlRevision) ||
            (conflictState &&
              latestRemoteState &&
              normalizeGeneration(conflictState.storageGeneration) ===
                normalizeGeneration(latestRemoteState.storageGeneration) &&
              normalizeRevision(conflictState.yamlRevision) <
                normalizeRevision(latestRemoteState.yamlRevision));

          if (isConflictResponseStale) {
            let latestState = latestRemoteState || conflictState || null;
            try {
              await fetchLatestStorageStateAndApply({
                loadErrorMessage: "最新設定の読み込みに失敗しました。",
                onLoaded: (state) => {
                  latestState = state;
                },
              });
            } catch (_fetchError) {
              // 取得失敗時は既存状態を維持して巻き戻しを防ぐ
            }
            if (hasExternalYamlConflict) {
              if (latestState) {
                enterConflictState(latestState);
              }
              throw createStorageError(getConflictInterruptMessage("保存"), "REVISION_CONFLICT", {
                latestState,
              });
            }
            if (latestState) {
              const latestYaml =
                typeof latestState.annotationsYaml === "string"
                  ? latestState.annotationsYaml
                  : DEFAULT_YAML;
              const hasLocalEdit =
                !isMigrationPending &&
                (pendingYamlSave !== null || getEditorValue() !== latestYaml);
              if (hasLocalEdit) {
                enterConflictState(latestState);
                throw createStorageError(
                  getConflictInterruptMessage("保存"),
                  "REVISION_CONFLICT",
                  { latestState }
                );
              }
              applyLoadedState(latestState);
            }
            throw createStorageError(
              "別ウィンドウでYAML設定が更新されたため、最新設定を読み込んで処理を中断しました。内容を確認のうえ再度実行してください。",
              "STALE_UPDATE_RESPONSE",
              { latestState }
            );
          }

          enterConflictState(conflictState);
          throw createStorageError(getConflictInterruptMessage("上書き"), "REVISION_CONFLICT", {
            latestState: conflictState,
          });
        }
        console.error("[Webpage Annotator] Failed to save YAML:", response.error);
        throw createStorageError(
          formatBrokerStorageError(
            "YAML設定を保存できませんでした。ストレージの空き容量や拡張機能の状態を確認してください。",
            response.error
          ),
          response.code || "STORAGE_ERROR"
        );
      }

      const nextState = response.state;
      return await verifyYamlMutationAgainstBroker({
        submittedYaml: value,
        nextState,
        seqBeforeMutation: seqBeforeSave,
        allowGenerationChange: false,
        expectNoConflict: true,
        markLegacyHandled,
        wasConflictAtStart: false,
        mutationId: sentMutationId,
      });
    });

  const forceOverwriteYamlImmediate = (value) =>
    enqueueStorageOp(async () => {
      if (storageState !== STORAGE_STATE_READY) {
        throw createStorageError(
          "設定の読み込みが完了していないため上書き保存できません。",
          "STORAGE_NOT_READY"
        );
      }
      if (isMigrationPending) {
        throw createStorageError(
          "旧設定の移行確認中は空の内容で上書き保存できません。「最新設定を読み込む」を選択して最新状態を読み込んでください。",
          "MIGRATION_PENDING"
        );
      }
      if (typeof value !== "string" || !value.trim()) {
        throw createStorageError("空のYAMLでは上書き保存できません。", "INVALID_YAML");
      }
      try {
        parseAndValidateConfig(value);
      } catch (error) {
        const detail = error && error.message ? error.message : String(error);
        throw createStorageError(detail, "INVALID_YAML", { cause: error });
      }

      const seqBeforeOverwrite = externalStorageChangeSeq;
      let sentMutationId = null;
      let response;
      try {
        response = await sendTrackedMutation(
          (mutationId) => {
            sentMutationId = mutationId;
            return {
              type: "STORAGE_FORCE_OVERWRITE_YAML",
              yaml: value,
              mutationId,
            };
          },
          { allowGenerationSync: true }
        );
      } catch (error) {
        console.error("[Webpage Annotator] Failed to force overwrite YAML:", error);
        throw createStorageError(
          "YAML設定を上書き保存できませんでした。ストレージの空き容量や拡張機能の状態を確認してください。",
          "STORAGE_ERROR",
          { cause: error }
        );
      }

      if (!response.ok || !response.state) {
        if (response && response.code === "INVALID_YAML") {
          throw createStorageError(
            response.error || "不正なYAMLでは上書き保存できません。",
            "INVALID_YAML"
          );
        }
        console.error("[Webpage Annotator] Failed to force overwrite YAML:", response && response.error);
        throw createStorageError(
          formatBrokerStorageError(
            "YAML設定を上書き保存できませんでした。ストレージの空き容量や拡張機能の状態を確認してください。",
            response && response.error
          ),
          (response && response.code) || "STORAGE_ERROR"
        );
      }

      const nextState = response.state;
      return await verifyYamlMutationAgainstBroker({
        submittedYaml: value,
        nextState,
        seqBeforeMutation: seqBeforeOverwrite,
        allowGenerationChange: true,
        expectNoConflict: false,
        markLegacyHandled: false,
        wasConflictAtStart: true,
        mutationId: sentMutationId,
      });
    });

  const saveSelectedRulesetImmediate = (urlKey, rulesetName, yamlContext = null) =>
    enqueueStorageOp(async () => {
      if (storageState !== STORAGE_STATE_READY || isMigrationPending) {
        throw createStorageError(
          "設定の読み込みが完了していないため選択状態を保存できません。",
          "STORAGE_NOT_READY"
        );
      }

      const request = {
        type: "STORAGE_SET_SELECTED_RULESET",
        urlKey,
        rulesetName,
      };
      if (yamlContext) {
        request.expectedGeneration = yamlContext.expectedGeneration;
        request.expectedRevision = yamlContext.expectedRevision;
        request.expectedYaml = yamlContext.expectedYaml;
        request.allowUnsavedDefault = Boolean(yamlContext.allowUnsavedDefault);
      }

      let response;
      try {
        response = await sendStorageRequest(request);
      } catch (error) {
        console.error("[Webpage Annotator] Failed to save selected rulesets:", error);
        throw createStorageError(
          "ルールセットの選択状態を保存できませんでした。ストレージの空き容量や拡張機能の状態を確認してください。",
          "STORAGE_ERROR",
          { cause: error }
        );
      }

      if (!response.ok) {
        if (response.code === "REVISION_CONFLICT") {
          let latestState = response.state || null;
          try {
            await fetchLatestStorageStateAndApply({
              loadErrorMessage: "最新設定の読み込みに失敗しました。",
              onLoaded: (state) => {
                latestState = state;
              },
            });
          } catch (_fetchError) {
            // 取得失敗時は応答に含まれた競合状態をフォールバック使用
          }
          if (latestState) {
            applyOrConflictFromBrokerState(latestState, {
              submittedYaml: yamlContext ? yamlContext.expectedYaml : lastSyncedYaml,
              actionLabel: "切り替え",
            });
          }
          throw createStorageError(getConflictInterruptMessage("切り替え"), "REVISION_CONFLICT");
        }
        console.error("[Webpage Annotator] Failed to save selected rulesets:", response.error);
        throw createStorageError(
          formatBrokerStorageError(
            "ルールセットの選択状態を保存できませんでした。ストレージの空き容量や拡張機能の状態を確認してください。",
            response.error
          ),
          response.code || "STORAGE_ERROR"
        );
      }

      let latestState = null;
      await fetchLatestStorageStateAndApply({
        loadErrorMessage: "最新の選択状態の読み込みに失敗しました。",
        onLoaded: (state) => {
          latestState = state;
          selectedRulesetsMap = sanitizeSelectedRulesets(state.selectedRulesets);
        },
      });

      const yamlMatches = !yamlContext || isBrokerYamlStateMatching(latestState, yamlContext);
      const selectedRulesetMatches = isBrokerSelectedRulesetMatching(latestState, {
        expectedUrlKey: urlKey,
        expectedSelectedRuleset: rulesetName,
      });

      if (!yamlMatches || !selectedRulesetMatches) {
        applyOrConflictFromBrokerState(latestState, {
          submittedYaml: yamlContext ? yamlContext.expectedYaml : lastSyncedYaml,
          actionLabel: "切り替え",
          staleMessage:
            yamlMatches && !selectedRulesetMatches
              ? "別ウィンドウで選択中のルールセットが変更されたため、最新状態を読み込んで切り替えを中断しました。内容を確認のうえ再度実行してください。"
              : null,
        });
      }

      updateSelectionUi();
      clearError("storage");
      return latestState;
    });

  const cancelPendingYamlTimer = () => {
    if (saveTimerId !== null) {
      window.clearTimeout(saveTimerId);
      saveTimerId = null;
    }
    pendingYamlSave = null;
  };

  const flushPendingYamlSave = async () => {
    if (pendingYamlSave === null) {
      await storageOpChain;
      return null;
    }
    const value = pendingYamlSave;
    cancelPendingYamlTimer();
    const parsedConfig = syncConfigFromText(value, { showParseError: true });
    if (!parsedConfig) {
      return null;
    }
    return await saveYamlImmediate(value);
  };

  const scheduleSaveAndSync = (value) => {
    if (!isEditingAllowed()) {
      return;
    }
    if (hasExternalYamlConflict) {
      syncConfigFromText(value, { showParseError: false });
      updateConflictBanner();
      return;
    }
    if (saveTimerId !== null) {
      window.clearTimeout(saveTimerId);
    }
    pendingYamlSave = value;
    saveTimerId = window.setTimeout(() => {
      saveTimerId = null;
      pendingYamlSave = null;
      const parsedConfig = syncConfigFromText(value, { showParseError: true });
      if (!parsedConfig) {
        return;
      }
      saveYamlImmediate(value).catch((error) => {
        const isConflict =
          error &&
          (error.code === "REVISION_CONFLICT" || error.code === "STALE_UPDATE_RESPONSE");
        const message =
          error && error.userMessage
            ? error.userMessage
            : "YAML設定を保存できませんでした。ストレージの空き容量や拡張機能の状態を確認してください。";
        const kind =
          error && error.code === "INVALID_YAML"
            ? "yaml"
            : isConflict
              ? "conflict"
              : "storage";
        showError(message, kind);
      });
    }, 200);
  };

  const resolveMainFrameContext = async (tabId, { allowScriptProbe = false } = {}) => {
    if (tabId === undefined || tabId === null) {
      return null;
    }
    if (chrome.webNavigation && typeof chrome.webNavigation.getFrame === "function") {
      try {
        const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
        if (frame && typeof frame.documentId === "string" && frame.documentId) {
          return {
            documentId: frame.documentId,
            url: typeof frame.url === "string" ? frame.url : null,
            documentToken: null,
          };
        }
      } catch (_err) {
        // 保護されたページや閉じられたタブでは取得できないことがある
      }
    }
    if (
      allowScriptProbe &&
      !(chrome.webNavigation && typeof chrome.webNavigation.getFrame === "function") &&
      chrome.scripting &&
      typeof chrome.scripting.executeScript === "function"
    ) {
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId, frameIds: [0] },
          func: () => {
            if (typeof window === "undefined") {
              return null;
            }
            if (
              typeof window.__webpageAnnotatorDocumentToken !== "string" ||
              !window.__webpageAnnotatorDocumentToken
            ) {
              window.__webpageAnnotatorDocumentToken = `doc-token-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            }
            return {
              url: window.location ? window.location.href : null,
              documentToken: window.__webpageAnnotatorDocumentToken,
            };
          },
        });
        const mainFrame =
          Array.isArray(results) && results.length > 0
            ? results.find((item) => item && item.frameId === 0) || results[0]
            : null;
        if (mainFrame) {
          const documentId =
            typeof mainFrame.documentId === "string" && mainFrame.documentId
              ? mainFrame.documentId
              : null;
          const probeResult = isPlainObject(mainFrame.result) ? mainFrame.result : null;
          const url = probeResult && typeof probeResult.url === "string" ? probeResult.url : null;
          const documentToken =
            probeResult &&
            typeof probeResult.documentToken === "string" &&
            probeResult.documentToken
              ? probeResult.documentToken
              : null;
          if (documentId || documentToken) {
            return { documentId, url, documentToken };
          }
        }
      } catch (_err) {
        // 保護されたページ・未許可ページ・モック環境では無視
      }
    }
    return null;
  };

  const getActiveTab = async ({ allowScriptProbe = false } = {}) => {
    let tab = null;
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tabs.length > 0 && tabs[0].id !== undefined) {
      tab = tabs[0];
    } else {
      const fallbackTabs = await chrome.tabs.query({ active: true, currentWindow: true });
      if (fallbackTabs.length > 0 && fallbackTabs[0].id !== undefined) {
        tab = fallbackTabs[0];
      }
    }
    if (!tab) {
      return null;
    }
    const mainFrame = await resolveMainFrameContext(tab.id, { allowScriptProbe });
    const resolvedDocumentId =
      (mainFrame && mainFrame.documentId) ||
      (typeof tab.documentId === "string" && tab.documentId ? tab.documentId : null);
    const resolvedDocumentToken = mainFrame && mainFrame.documentToken ? mainFrame.documentToken : null;
    if (!resolvedDocumentId && !resolvedDocumentToken) {
      return tab;
    }
    const enriched = { ...tab };
    if (resolvedDocumentId) {
      enriched.documentId = resolvedDocumentId;
    }
    if (resolvedDocumentToken) {
      enriched.documentToken = resolvedDocumentToken;
    }
    return enriched;
  };

  const verifyTabUrlUnchanged = async (
    tabId,
    expectedUrl,
    expectedNavGen,
    {
      expectedStatus = null,
      expectedDocumentId = null,
      expectedDocumentToken = null,
      allowScriptProbe = false,
    } = {}
  ) => {
    if (tabId === undefined || tabId === null || typeof expectedUrl !== "string" || !expectedUrl) {
      return false;
    }
    if (typeof expectedNavGen === "number" && getTabNavGeneration(tabId) !== expectedNavGen) {
      return false;
    }
    const isTabSnapshotValid = (tabSnapshot) => {
      if (!tabSnapshot || typeof tabSnapshot.url !== "string" || tabSnapshot.url !== expectedUrl) {
        return false;
      }
      if (expectedStatus === "complete" && tabSnapshot.status === "loading") {
        return false;
      }
      if (
        typeof expectedDocumentId === "string" &&
        expectedDocumentId &&
        typeof tabSnapshot.documentId === "string" &&
        tabSnapshot.documentId &&
        tabSnapshot.documentId !== expectedDocumentId
      ) {
        return false;
      }
      return true;
    };
    let freshTab = null;
    if (chrome.tabs && typeof chrome.tabs.get === "function") {
      freshTab = await chrome.tabs.get(tabId).catch(() => null);
      if (!isTabSnapshotValid(freshTab)) {
        return false;
      }
    } else {
      const activeTab = await getActiveTab().catch(() => null);
      freshTab = activeTab && activeTab.id === tabId ? activeTab : null;
      if (freshTab && !isTabSnapshotValid(freshTab)) {
        return false;
      }
    }
    const needsMainFrameVerify =
      (typeof expectedDocumentId === "string" && expectedDocumentId.length > 0) ||
      (typeof expectedDocumentToken === "string" && expectedDocumentToken.length > 0);
    if (needsMainFrameVerify) {
      const hasWebNavGetFrame = Boolean(
        chrome.webNavigation && typeof chrome.webNavigation.getFrame === "function"
      );
      const mainFrame = await resolveMainFrameContext(tabId, { allowScriptProbe });
      if (mainFrame && typeof mainFrame.url === "string" && mainFrame.url !== expectedUrl) {
        return false;
      }
      if (typeof expectedDocumentId === "string" && expectedDocumentId) {
        const actualDocId =
          (mainFrame && mainFrame.documentId) ||
          (freshTab && typeof freshTab.documentId === "string" && freshTab.documentId
            ? freshTab.documentId
            : null);
        if (hasWebNavGetFrame && !actualDocId) {
          return false;
        }
        if (actualDocId && actualDocId !== expectedDocumentId) {
          return false;
        }
      }
      if (
        typeof expectedDocumentToken === "string" &&
        expectedDocumentToken &&
        mainFrame &&
        mainFrame.documentToken &&
        mainFrame.documentToken !== expectedDocumentToken
      ) {
        return false;
      }
    }
    if (typeof expectedNavGen === "number" && getTabNavGeneration(tabId) !== expectedNavGen) {
      return false;
    }
    return true;
  };

  const commitTabContext = (tab, version) => {
    if (version !== tabSyncVersion) {
      return false;
    }
    const nextTabId = tab && tab.id !== undefined ? tab.id : null;
    const nextTabUrl = tab && typeof tab.url === "string" ? tab.url : null;
    const nextTabStatus = tab && typeof tab.status === "string" ? tab.status : null;
    const nextTabDocumentId =
      tab && typeof tab.documentId === "string" && tab.documentId ? tab.documentId : null;
    currentTabId = nextTabId;
    currentTabUrl = nextTabUrl;
    currentTabStatus = nextTabStatus;
    currentTabDocumentId = nextTabDocumentId;
    if (nextTabId !== null && nextTabDocumentId) {
      const prev = latestKnownTabUrlById.get(nextTabId);
      if (prev) {
        prev.documentId = nextTabDocumentId;
      }
    }
    updateSelectionUi();
    return true;
  };

  const getTabAbortReasonDuringQuery = ({
    startTabId,
    startTabUrl,
    startTabNavGen,
    startTabStatus,
    startTabDocumentId,
    navSeqAtStart,
    tabVersion,
    versionAtResolve,
    tab,
  }) => {
    if (!tab || tab.id === undefined || tab.id === null) {
      return "TAB_CHANGED";
    }
    if (startTabId !== null) {
      if (tab.id !== startTabId) {
        return "TAB_CHANGED";
      }
      if (typeof startTabNavGen === "number" && getTabNavGeneration(tab.id) !== startTabNavGen) {
        return "TAB_NAVIGATED";
      }
      if (
        versionAtResolve !== tabVersion &&
        typeof startTabUrl === "string" &&
        typeof tab.url === "string" &&
        tab.url !== startTabUrl
      ) {
        return "TAB_NAVIGATED";
      }
      if (startTabStatus === "complete" && tab.status === "loading") {
        return "TAB_NAVIGATED";
      }
      if (
        typeof startTabDocumentId === "string" &&
        startTabDocumentId &&
        typeof tab.documentId === "string" &&
        tab.documentId &&
        tab.documentId !== startTabDocumentId
      ) {
        return "TAB_NAVIGATED";
      }
      return null;
    }
    if (versionAtResolve !== tabVersion) {
      return "TAB_CHANGED";
    }
    if (typeof navSeqAtStart === "number") {
      const tracked = latestKnownTabUrlById.get(tab.id);
      if (tracked && tracked.seq > navSeqAtStart) {
        return "TAB_NAVIGATED";
      }
    }
    return null;
  };

  const flushPendingStorageForTabSync = async () => {
    let waited = inFlightStorageOps > 0;
    if (isEditingAllowed() && !hasExternalYamlConflict && pendingYamlSave !== null) {
      const value = pendingYamlSave;
      cancelPendingYamlTimer();
      const parsedConfig = syncConfigFromText(value, { showParseError: true });
      if (parsedConfig) {
        waited = true;
        try {
          await saveYamlImmediate(value);
        } catch (error) {
          const isConflict =
            error &&
            (error.code === "REVISION_CONFLICT" || error.code === "STALE_UPDATE_RESPONSE");
          const message =
            error && error.userMessage
              ? error.userMessage
              : "YAML設定を保存できませんでした。ストレージの空き容量や拡張機能の状態を確認してください。";
          const kind =
            error && error.code === "INVALID_YAML"
              ? "yaml"
              : isConflict
                ? "conflict"
                : "storage";
          showError(message, kind);
        }
      }
    }
    while (true) {
      const chainBeforeWait = storageOpChain;
      await chainBeforeWait;
      if (storageOpChain === chainBeforeWait) {
        break;
      }
      waited = true;
    }
    return waited;
  };

  const handleActiveTabChange = async () => {
    const version = ++tabSyncVersion;
    const waitedBeforeQuery = await flushPendingStorageForTabSync();
    if (version !== tabSyncVersion) {
      return;
    }
    const tab = await getActiveTab().catch(() => null);
    if (version !== tabSyncVersion) {
      return;
    }
    let waitedAfterQuery = false;
    if (
      inFlightStorageOps > 0 ||
      (isEditingAllowed() && !hasExternalYamlConflict && pendingYamlSave !== null)
    ) {
      waitedAfterQuery = await flushPendingStorageForTabSync();
      if (version !== tabSyncVersion) {
        return;
      }
    }
    const nextTabId = tab && tab.id !== undefined ? tab.id : null;
    const nextTabUrl = tab && typeof tab.url === "string" ? tab.url : null;
    const nextTabStatus = tab && typeof tab.status === "string" ? tab.status : null;
    const nextTabDocumentId =
      tab && typeof tab.documentId === "string" && tab.documentId ? tab.documentId : null;
    if (
      !waitedBeforeQuery &&
      !waitedAfterQuery &&
      nextTabId === currentTabId &&
      nextTabUrl === currentTabUrl &&
      nextTabStatus === currentTabStatus &&
      nextTabDocumentId === currentTabDocumentId
    ) {
      return;
    }
    currentTabId = nextTabId;
    currentTabUrl = nextTabUrl;
    currentTabStatus = nextTabStatus;
    currentTabDocumentId = nextTabDocumentId;
    if (nextTabId !== null && nextTabDocumentId) {
      const prev = latestKnownTabUrlById.get(nextTabId);
      if (prev) {
        prev.documentId = nextTabDocumentId;
      }
    }
    updateSelectionUi();
  };

  const applyLoadedState = (state) => {
    selectedRulesetsMap = sanitizeSelectedRulesets(state.selectedRulesets);
    knownYamlRevision = normalizeRevision(state.yamlRevision);
    knownStorageGeneration = normalizeGeneration(state.storageGeneration);
    legacyEntries = Array.isArray(state.legacyEntries) ? state.legacyEntries : [];
    legacyMigrationHandled = state.legacyMigrationHandled === true;
    legacyUnmigratedKeys = legacyMigrationHandled
      ? []
      : sanitizeLegacyUnmigratedKeys(state.legacyUnmigratedKeys, legacyEntries);
    hasExternalYamlConflict = false;
    latestRemoteState = null;

    const hasStoredYaml = typeof state.annotationsYaml === "string";
    const needsMigrationConfirm =
      !hasStoredYaml && !legacyMigrationHandled && legacyEntries.length > 0;

    storageState = STORAGE_STATE_READY;
    isMigrationPending = needsMigrationConfirm;

    updateStorageRecoveryBanner();
    updateConflictBanner();
    updateLegacyMigrationBanner();

    if (needsMigrationConfirm) {
      lastSyncedYaml = "";
      setEditorValueExternal("");
      currentConfig = null;
      currentYamlError = null;
      updateSelectionUi();
      return;
    }

    const yamlText = hasStoredYaml ? state.annotationsYaml : DEFAULT_YAML;
    lastSyncedYaml = yamlText;
    setEditorValueExternal(yamlText);
    syncConfigFromText(yamlText, { showParseError: true });
  };

  const fetchLatestStorageStateAndApply = async ({
    onLoaded,
    isStale = () => false,
    loadErrorMessage = "ストレージ状態の読み込みに失敗しました。",
  }) => {
    for (let attempt = 0; attempt < MAX_STORAGE_STATE_FETCH_ATTEMPTS; attempt += 1) {
      const seqBeforeFetch = externalStorageChangeSeq;
      const response = await sendStorageRequest({ type: "STORAGE_GET_STATE" });
      if (isStale()) {
        return null;
      }
      if (!response || !response.ok || !response.state) {
        throw createStorageError((response && response.error) || loadErrorMessage);
      }
      // 読込開始〜完了の間に外部変更イベントを受信した場合は、
      // 古いスナップショットで編集可能にせず最新状態を再読込する
      if (externalStorageChangeSeq === seqBeforeFetch) {
        onLoaded(response.state);
        return response;
      }
    }
    throw createStorageError(
      "別ウィンドウでの連続更新により最新設定の読み込みを確定できませんでした。再読み込みしてください。"
    );
  };

  const restoreInitialState = async () => {
    const restoreVersion = ++restoreSyncVersion;
    cancelPendingYamlTimer();
    storageState = STORAGE_STATE_LOADING;
    isMigrationPending = false;
    hasExternalYamlConflict = false;
    latestRemoteState = null;
    updateStorageRecoveryBanner();
    updateLegacyMigrationBanner();
    updateConflictBanner();
    updateSelectionUi();

    const tabVersion = ++tabSyncVersion;
    const tabPromise = getActiveTab().catch((error) => {
      console.error("[Webpage Annotator] Failed to query active tab:", error);
      return null;
    });

    try {
      const loadedResponse = await enqueueStorageOp(() =>
        fetchLatestStorageStateAndApply({
          isStale: () => restoreVersion !== restoreSyncVersion,
          loadErrorMessage: "ストレージ状態の読み込みに失敗しました。",
          onLoaded: (state) => {
            clearError("storage");
            applyLoadedState(state);
          },
        })
      );
      if (!loadedResponse || restoreVersion !== restoreSyncVersion) {
        return;
      }
    } catch (error) {
      if (restoreVersion !== restoreSyncVersion) {
        return;
      }
      console.error("[Webpage Annotator] Failed to restore state:", error);
      const detail = error && error.message ? error.message : String(error);
      storageState = STORAGE_STATE_ERROR;
      currentConfig = null;
      currentYamlError = null;
      setEditorValueExternal("");
      updateStorageRecoveryBanner(detail);
      updateSelectionUi();
      showError(
        `保存済み設定を読み込めませんでした。再読み込みするか、確認のうえ既定値で初期化してください。\n詳細: ${detail}`,
        "storage"
      );
      return;
    }

    const tab = await tabPromise;
    if (restoreVersion !== restoreSyncVersion) {
      return;
    }
    commitTabContext(tab, tabVersion);
  };

  const sendMessageToTab = async (tabId, message, { beforeSend, documentId = null } = {}) => {
    const hasPinnedDocumentId = typeof documentId === "string" && documentId.length > 0;
    const sendWithOptionalDocumentId = (targetDocumentId) => {
      if (typeof targetDocumentId === "string" && targetDocumentId) {
        return chrome.tabs.sendMessage(tabId, message, { documentId: targetDocumentId });
      }
      return chrome.tabs.sendMessage(tabId, message);
    };

    if (typeof beforeSend === "function") {
      await beforeSend({
        isRetryAfterInject: false,
        isBeforeInject: false,
        injectedDocumentId: null,
      });
    }
    try {
      return await sendWithOptionalDocumentId(documentId);
    } catch (_initialError) {
      if (typeof beforeSend === "function") {
        await beforeSend({
          isRetryAfterInject: false,
          isBeforeInject: true,
          injectedDocumentId: null,
        });
      }
      const injectTarget = hasPinnedDocumentId
        ? { tabId, documentIds: [documentId] }
        : { tabId, frameIds: [0] };
      let injectionResults;
      try {
        injectionResults = await chrome.scripting.executeScript({
          target: injectTarget,
          files: ["content.js"],
        });
      } catch (injectError) {
        const errMsg =
          injectError && injectError.message ? injectError.message : String(injectError);
        if (
          hasPinnedDocumentId &&
          (errMsg.includes("document") ||
            errMsg.includes("Document") ||
            errMsg.includes("No frame"))
        ) {
          throw createTabAbortError(
            "対象タブのページが再読み込みまたは遷移したため、処理をキャンセルしました。"
          );
        }
        throw injectError;
      }
      const mainResult =
        Array.isArray(injectionResults) && injectionResults.length > 0
          ? injectionResults.find((item) => item && item.frameId === 0) || injectionResults[0]
          : null;
      const injectedDocumentId =
        mainResult && typeof mainResult.documentId === "string" && mainResult.documentId
          ? mainResult.documentId
          : null;
      if (hasPinnedDocumentId && injectedDocumentId && injectedDocumentId !== documentId) {
        throw createTabAbortError(
          "対象タブのページが再読み込みまたは遷移したため、処理をキャンセルしました。"
        );
      }
      if (typeof beforeSend === "function") {
        await beforeSend({
          isRetryAfterInject: true,
          isBeforeInject: false,
          injectedDocumentId,
        });
      }
      return await sendWithOptionalDocumentId(hasPinnedDocumentId ? documentId : injectedDocumentId);
    }
  };

  const formatTabError = (error) => {
    const message = error && error.message ? error.message : String(error);
    if (
      message.includes("Cannot access") ||
      message.includes("ExtensionsSettings") ||
      message.includes("chrome://") ||
      message.includes("Receiving end does not exist")
    ) {
      return (
        "対象タブに描画できませんでした。chrome:// や Chrome ウェブストア等の保護されたページではないこと" +
        "（ローカルの file:// ページの場合は拡張機能の詳細画面で「ファイルの URL へのアクセスを許可する」が有効であること）を確認してください。\n" +
        `詳細: ${message}`
      );
    }
    return `実行エラー: ${message}`;
  };

  const applyRulesetToTab = async (
    tabId,
    ruleset,
    expectedUrl,
    { beforeSend, documentId = null, documentToken = null } = {}
  ) => {
    const message = {
      type: "APPLY_ANNOTATIONS",
      expectedUrl,
      rules: ruleset.rules,
      startNumber: ruleset.startNumber,
      numberingMode: ruleset.numberingMode,
      rounded: ruleset.rounded,
      fontSize: ruleset.fontSize,
    };
    if (typeof documentToken === "string" && documentToken) {
      message.expectedDocumentToken = documentToken;
    }
    const response = await sendMessageToTab(tabId, message, { beforeSend, documentId });

    if (!response || !response.ok) {
      if (response && (response.code === "URL_CHANGED" || response.code === "DOCUMENT_CHANGED")) {
        await handleActiveTabChange();
      }
      showError((response && response.error) || "描画処理で不明なエラーが発生しました。", "tab");
      return;
    }

    const responseWarnings = Array.isArray(response.warnings) ? response.warnings : [];
    const allWarnings = [...ruleset.warnings, ...responseWarnings];
    showStatus(`${ruleset.name} を適用しました（${response.count} 件の要素にオーバーレイを描画）。`);
    showWarning(allWarnings.length > 0 ? allWarnings.join("\n") : "");
  };

  const handleApply = async () => {
    if (!isEditingAllowed()) {
      return;
    }
    const opToken = beginOperation();
    if (opToken === null) {
      return;
    }

    setBoxMessage(statusBox, "", "");
    setBoxMessage(warningBox, "", "");

    if (hasExternalYamlConflict) {
      showError(
        "別ウィンドウとの設定競合が未解決のため適用を中断しました。「最新設定を読み込む」または「現在の内容で上書き保存」を選択してください。",
        "conflict"
      );
      endOperation(opToken);
      return;
    }

    clearError();
    const yamlText = getEditorValue();
    const parsedConfig = syncConfigFromText(yamlText, { showParseError: true });
    if (!parsedConfig) {
      cancelPendingYamlTimer();
      endOperation(opToken);
      return;
    }
    try {
      const startTabId = currentTabId;
      const startTabUrl = currentTabUrl;
      const startTabNavGen = startTabId !== null ? getTabNavGeneration(startTabId) : null;
      const startTabStatus = currentTabStatus;
      const startTabDocumentId = currentTabDocumentId;
      const tabVersion = ++tabSyncVersion;
      const navSeqAtStart = tabNavEventSeq;
      const tabResultPromise = getActiveTab({ allowScriptProbe: true }).then(
        (tab) => ({ tab, versionAtResolve: tabSyncVersion }),
        (error) => ({ error, versionAtResolve: tabSyncVersion })
      );

      cancelPendingYamlTimer();
      const savedState = await saveYamlImmediate(yamlText);

      const savedGeneration = normalizeGeneration(savedState.storageGeneration);
      const savedRevision = normalizeRevision(savedState.yamlRevision);
      const yamlContext = {
        expectedGeneration: savedGeneration,
        expectedRevision: savedRevision,
        expectedYaml: yamlText,
        allowUnsavedDefault: false,
      };
      const isYamlContextStale = () =>
        hasExternalYamlConflict ||
        isMigrationPending ||
        knownStorageGeneration !== savedGeneration ||
        knownYamlRevision !== savedRevision ||
        getEditorValue() !== yamlText;

      if (isYamlContextStale()) {
        showError(
          "適用中にYAML設定が変更されたため、適用を中断しました。内容を確認のうえ再度実行してください。",
          "conflict"
        );
        return;
      }

      const tabResult = await tabResultPromise;
      if (tabResult.error) {
        throw tabResult.error;
      }
      const tab = tabResult.tab;
      if (!tab) {
        showError("アクティブなタブが見つかりませんでした。", "tab");
        return;
      }

      const tabAbortReason = getTabAbortReasonDuringQuery({
        startTabId,
        startTabUrl,
        startTabNavGen,
        startTabStatus,
        startTabDocumentId,
        navSeqAtStart,
        tabVersion,
        versionAtResolve: tabResult.versionAtResolve,
        tab,
      });
      if (tabAbortReason) {
        throw createTabAbortError(
          tabAbortReason === "TAB_NAVIGATED"
            ? "対象タブのページが再読み込みまたは遷移したため、適用をキャンセルしました。"
            : "アクティブなタブが切り替わったため、適用をキャンセルしました。",
          tabAbortReason
        );
      }

      const expectedNavGen =
        startTabId !== null ? startTabNavGen : getTabNavGeneration(tab.id);
      const expectedTabStatus =
        typeof tab.status === "string" ? tab.status : startTabStatus;
      const expectedDocumentId =
        typeof tab.documentId === "string" && tab.documentId
          ? tab.documentId
          : startTabDocumentId;
      const expectedDocumentToken =
        typeof tab.documentToken === "string" && tab.documentToken ? tab.documentToken : null;

      commitTabContext(tab, tabVersion);

      if (isYamlContextStale()) {
        showError(
          "適用中にYAML設定が変更されたため、適用を中断しました。内容を確認のうえ再度実行してください。",
          "conflict"
        );
        return;
      }

      const targetUrl = typeof tab.url === "string" ? tab.url : null;
      const matchedPage = findMatchingPage(parsedConfig.pages, targetUrl);
      if (!matchedPage) {
        showError("現在のURLに一致するページ定義がありません。", "tab");
        return;
      }

      const urlKey = normalizeUrlKey(targetUrl);
      const savedName = urlKey ? selectedRulesetsMap[urlKey] : null;
      const expectedSelectedRuleset =
        typeof savedName === "string" && savedName ? savedName : null;
      const ruleset = resolveSelectedRuleset(matchedPage, savedName);
      if (!ruleset) {
        showError("適用できるルールセットがありません。", "tab");
        return;
      }

      const isApplyContextStale = () => {
        if (isYamlContextStale()) {
          return true;
        }
        if (urlKey) {
          const currentSelected =
            typeof selectedRulesetsMap[urlKey] === "string" && selectedRulesetsMap[urlKey]
              ? selectedRulesetsMap[urlKey]
              : null;
          if (currentSelected !== expectedSelectedRuleset) {
            return true;
          }
        }
        return false;
      };

      const beforeApplySend = async ({ isBeforeInject = false } = {}) => {
        const tabStillOnTarget = await verifyTabUrlUnchanged(tab.id, targetUrl, expectedNavGen, {
          expectedStatus: expectedTabStatus,
          expectedDocumentId,
          expectedDocumentToken,
          allowScriptProbe: true,
        });
        if (!tabStillOnTarget) {
          throw createTabAbortError(
            "対象タブのページが再読み込みまたは遷移したため、適用をキャンセルしました。"
          );
        }
        if (isBeforeInject) {
          return;
        }
        await verifyBrokerYamlStateBeforeSend({
          ...yamlContext,
          expectedUrlKey: urlKey,
          expectedSelectedRuleset,
          isLocalStale: isApplyContextStale,
          actionLabel: "適用",
        });
        const tabStillOnTargetAfterBroker = await verifyTabUrlUnchanged(
          tab.id,
          targetUrl,
          expectedNavGen,
          {
            expectedStatus: expectedTabStatus,
            expectedDocumentId,
            expectedDocumentToken,
            allowScriptProbe: true,
          }
        );
        if (!tabStillOnTargetAfterBroker) {
          throw createTabAbortError(
            "対象タブのページが再読み込みまたは遷移したため、適用をキャンセルしました。"
          );
        }
      };

      await applyRulesetToTab(tab.id, ruleset, targetUrl, {
        beforeSend: beforeApplySend,
        documentId: expectedDocumentId,
        documentToken: expectedDocumentToken,
      });
    } catch (error) {
      if (error && error.isTabAbortError) {
        await handleActiveTabChange();
        showError(error.userMessage, "tab");
      } else if (error && error.isStorageError) {
        const kind =
          error.code === "INVALID_YAML"
            ? "yaml"
            : error.code === "REVISION_CONFLICT" || error.code === "STALE_UPDATE_RESPONSE"
              ? "conflict"
              : "storage";
        showError(error.userMessage, kind);
      } else {
        showError(formatTabError(error), "tab");
      }
    } finally {
      endOperation(opToken);
    }
  };

  const handleRulesetChange = async () => {
    if (!isEditingAllowed()) {
      return;
    }
    const requestedName = rulesetSelect.value;
    const opToken = beginOperation();
    if (opToken === null) {
      return;
    }

    setBoxMessage(statusBox, "", "");
    setBoxMessage(warningBox, "", "");

    if (hasExternalYamlConflict) {
      updateSelectionUi();
      showError(
        "別ウィンドウとの設定競合が未解決のため切り替えを中断しました。「最新設定を読み込む」または「現在の内容で上書き保存」を選択してください。",
        "conflict"
      );
      endOperation(opToken);
      return;
    }

    clearError();
    const yamlText = getEditorValue();
    const parsedConfig = syncConfigFromText(yamlText, { showParseError: true });
    if (!parsedConfig) {
      cancelPendingYamlTimer();
      endOperation(opToken);
      return;
    }
    try {
      const startTabId = currentTabId;
      const startTabUrl = currentTabUrl;
      const startTabNavGen = startTabId !== null ? getTabNavGeneration(startTabId) : null;
      const startTabStatus = currentTabStatus;
      const startTabDocumentId = currentTabDocumentId;
      const tabVersion = ++tabSyncVersion;
      const navSeqAtStart = tabNavEventSeq;
      const tabResultPromise = getActiveTab({ allowScriptProbe: true }).then(
        (tab) => ({ tab, versionAtResolve: tabSyncVersion }),
        (error) => ({ error, versionAtResolve: tabSyncVersion })
      );

      const flushedState = await flushPendingYamlSave();

      const expectedGeneration = flushedState
        ? normalizeGeneration(flushedState.storageGeneration)
        : knownStorageGeneration;
      const expectedRevision = flushedState
        ? normalizeRevision(flushedState.yamlRevision)
        : knownYamlRevision;
      const yamlContext = {
        expectedGeneration,
        expectedRevision,
        expectedYaml: yamlText,
        allowUnsavedDefault:
          flushedState === null &&
          expectedRevision === 0 &&
          expectedGeneration === INITIAL_GENERATION &&
          yamlText === DEFAULT_YAML,
      };
      const isYamlContextStale = () =>
        hasExternalYamlConflict ||
        isMigrationPending ||
        knownStorageGeneration !== expectedGeneration ||
        knownYamlRevision !== expectedRevision ||
        getEditorValue() !== yamlText;

      if (isYamlContextStale()) {
        updateSelectionUi();
        showError(
          "切り替え中にYAML設定が変更されたため、切り替えを中断しました。内容を確認のうえ再度実行してください。",
          "conflict"
        );
        return;
      }

      const tabResult = await tabResultPromise;
      if (tabResult.error) {
        throw tabResult.error;
      }
      const tab = tabResult.tab;
      if (!tab) {
        showError("アクティブなタブが見つかりませんでした。", "tab");
        return;
      }

      const tabAbortReason = getTabAbortReasonDuringQuery({
        startTabId,
        startTabUrl,
        startTabNavGen,
        startTabStatus,
        startTabDocumentId,
        navSeqAtStart,
        tabVersion,
        versionAtResolve: tabResult.versionAtResolve,
        tab,
      });
      if (tabAbortReason) {
        throw createTabAbortError(
          tabAbortReason === "TAB_NAVIGATED"
            ? "対象タブのページが再読み込みまたは遷移したため、切り替えをキャンセルしました。"
            : "アクティブなタブが切り替わったため、切り替えをキャンセルしました。",
          tabAbortReason
        );
      }

      const expectedNavGen =
        startTabId !== null ? startTabNavGen : getTabNavGeneration(tab.id);
      const expectedTabStatus =
        typeof tab.status === "string" ? tab.status : startTabStatus;
      const expectedDocumentId =
        typeof tab.documentId === "string" && tab.documentId
          ? tab.documentId
          : startTabDocumentId;
      const expectedDocumentToken =
        typeof tab.documentToken === "string" && tab.documentToken ? tab.documentToken : null;

      commitTabContext(tab, tabVersion);

      if (isYamlContextStale()) {
        updateSelectionUi();
        showError(
          "切り替え中にYAML設定が変更されたため、切り替えを中断しました。内容を確認のうえ再度実行してください。",
          "conflict"
        );
        return;
      }

      const targetUrl = typeof tab.url === "string" ? tab.url : null;
      const matchedPage = findMatchingPage(parsedConfig.pages, targetUrl);
      if (!matchedPage) {
        updateSelectionUi();
        showError("現在のURLに一致するページ定義がありません。", "tab");
        return;
      }

      const exactRuleset = matchedPage.rulesets.find((rs) => rs.name === requestedName);
      if (!exactRuleset) {
        updateSelectionUi();
        showError(
          "アクティブなタブが変更されたか、選択したルールセットが現在のページ定義に存在しません。",
          "tab"
        );
        return;
      }

      const stillOnTargetBeforeSave = await verifyTabUrlUnchanged(
        tab.id,
        targetUrl,
        expectedNavGen,
        {
          expectedStatus: expectedTabStatus,
          expectedDocumentId,
          expectedDocumentToken,
          allowScriptProbe: true,
        }
      );
      if (!stillOnTargetBeforeSave) {
        await handleActiveTabChange();
        showError(
          "対象タブのページが再読み込みまたは遷移したため、切り替えをキャンセルしました。",
          "tab"
        );
        return;
      }

      if (isYamlContextStale()) {
        updateSelectionUi();
        showError(
          "切り替え中にYAML設定が変更されたため、切り替えを中断しました。内容を確認のうえ再度実行してください。",
          "conflict"
        );
        return;
      }

      const urlKey = normalizeUrlKey(targetUrl);
      if (urlKey) {
        await saveSelectedRulesetImmediate(urlKey, exactRuleset.name, yamlContext);
      }

      const isRulesetContextStale = () => {
        if (isYamlContextStale()) {
          return true;
        }
        if (urlKey) {
          const currentSelected =
            typeof selectedRulesetsMap[urlKey] === "string" && selectedRulesetsMap[urlKey]
              ? selectedRulesetsMap[urlKey]
              : null;
          if (currentSelected !== exactRuleset.name) {
            return true;
          }
        }
        return false;
      };

      const beforeRulesetSend = async ({ isBeforeInject = false } = {}) => {
        const stillOnTargetBeforeSend = await verifyTabUrlUnchanged(
          tab.id,
          targetUrl,
          expectedNavGen,
          {
            expectedStatus: expectedTabStatus,
            expectedDocumentId,
            expectedDocumentToken,
            allowScriptProbe: true,
          }
        );
        if (!stillOnTargetBeforeSend) {
          throw createTabAbortError(
            "対象タブのページが再読み込みまたは遷移したため、適用をキャンセルしました。"
          );
        }
        if (isBeforeInject) {
          return;
        }
        await verifyBrokerYamlStateBeforeSend({
          ...yamlContext,
          expectedUrlKey: urlKey,
          expectedSelectedRuleset: exactRuleset.name,
          isLocalStale: isRulesetContextStale,
          actionLabel: "切り替え",
        });
        const stillOnTargetAfterBroker = await verifyTabUrlUnchanged(
          tab.id,
          targetUrl,
          expectedNavGen,
          {
            expectedStatus: expectedTabStatus,
            expectedDocumentId,
            expectedDocumentToken,
            allowScriptProbe: true,
          }
        );
        if (!stillOnTargetAfterBroker) {
          throw createTabAbortError(
            "対象タブのページが再読み込みまたは遷移したため、適用をキャンセルしました。"
          );
        }
      };

      if (tabVersion === tabSyncVersion) {
        updateSelectionUi();
      }
      await applyRulesetToTab(tab.id, exactRuleset, targetUrl, {
        beforeSend: beforeRulesetSend,
        documentId: expectedDocumentId,
        documentToken: expectedDocumentToken,
      });
    } catch (error) {
      updateSelectionUi();
      if (error && error.isTabAbortError) {
        await handleActiveTabChange();
        showError(error.userMessage, "tab");
      } else if (error && error.isStorageError) {
        const kind =
          error.code === "INVALID_YAML"
            ? "yaml"
            : error.code === "REVISION_CONFLICT" || error.code === "STALE_UPDATE_RESPONSE"
              ? "conflict"
              : "storage";
        showError(error.userMessage, kind);
      } else {
        showError(formatTabError(error), "tab");
      }
    } finally {
      endOperation(opToken);
    }
  };

  const handleClear = async () => {
    if (!isEditingAllowed()) {
      return;
    }
    const opToken = beginOperation();
    if (opToken === null) {
      return;
    }

    clearMessages();
    try {
      const startTabId = currentTabId;
      const startTabUrl = currentTabUrl;
      const startTabNavGen = startTabId !== null ? getTabNavGeneration(startTabId) : null;
      const startTabStatus = currentTabStatus;
      const startTabDocumentId = currentTabDocumentId;
      const tabVersion = ++tabSyncVersion;
      const navSeqAtStart = tabNavEventSeq;
      const tab = await getActiveTab({ allowScriptProbe: true });
      const versionAtResolve = tabSyncVersion;
      if (!tab) {
        showError("アクティブなタブが見つかりませんでした。", "tab");
        return;
      }
      const tabAbortReason = getTabAbortReasonDuringQuery({
        startTabId,
        startTabUrl,
        startTabNavGen,
        startTabStatus,
        startTabDocumentId,
        navSeqAtStart,
        tabVersion,
        versionAtResolve,
        tab,
      });
      if (tabAbortReason) {
        await handleActiveTabChange();
        showError(
          tabAbortReason === "TAB_NAVIGATED"
            ? "対象タブのページが再読み込みまたは遷移したため、クリアをキャンセルしました。"
            : "アクティブなタブが切り替わったため、クリアをキャンセルしました。",
          "tab"
        );
        return;
      }
      const expectedNavGen =
        startTabId !== null ? startTabNavGen : getTabNavGeneration(tab.id);
      const expectedTabStatus =
        typeof tab.status === "string" ? tab.status : startTabStatus;
      const expectedDocumentId =
        typeof tab.documentId === "string" && tab.documentId
          ? tab.documentId
          : startTabDocumentId;
      const expectedDocumentToken =
        typeof tab.documentToken === "string" && tab.documentToken ? tab.documentToken : null;
      const targetUrl = typeof tab.url === "string" && tab.url ? tab.url : null;
      commitTabContext(tab, tabVersion);

      const beforeClearSend = async () => {
        if (targetUrl) {
          const stillOnTarget = await verifyTabUrlUnchanged(tab.id, targetUrl, expectedNavGen, {
            expectedStatus: expectedTabStatus,
            expectedDocumentId,
            expectedDocumentToken,
            allowScriptProbe: true,
          });
          if (!stillOnTarget) {
            throw createTabAbortError(
              "対象タブのページが再読み込みまたは遷移したため、クリアをキャンセルしました。"
            );
          }
        } else if (getTabNavGeneration(tab.id) !== expectedNavGen) {
          throw createTabAbortError(
            "対象タブのページが再読み込みまたは遷移したため、クリアをキャンセルしました。"
          );
        }
      };

      const clearMessage = {
        type: "CLEAR_ANNOTATIONS",
      };
      if (targetUrl) {
        clearMessage.expectedUrl = targetUrl;
      }
      if (expectedDocumentToken) {
        clearMessage.expectedDocumentToken = expectedDocumentToken;
      }

      const response = await sendMessageToTab(tab.id, clearMessage, {
        beforeSend: beforeClearSend,
        documentId: expectedDocumentId,
      });

      if (!response || !response.ok) {
        if (response && (response.code === "URL_CHANGED" || response.code === "DOCUMENT_CHANGED")) {
          await handleActiveTabChange();
        }
        showError((response && response.error) || "クリア処理で不明なエラーが発生しました。", "tab");
        return;
      }

      showStatus("オーバーレイをクリアしました。");
    } catch (error) {
      if (error && error.isTabAbortError) {
        await handleActiveTabChange();
        showError(error.userMessage, "tab");
      } else {
        showError(formatTabError(error), "tab");
      }
    } finally {
      endOperation(opToken);
    }
  };

  const handleRetryLoad = async () => {
    const opToken = beginOperation();
    if (opToken === null) {
      return;
    }
    clearMessages();
    try {
      await restoreInitialState();
    } finally {
      endOperation(opToken);
    }
  };

  const handleShowResetConfirm = () => {
    if (storageState !== STORAGE_STATE_ERROR || isBusy) {
      return;
    }
    setElementVisible(resetConfirmArea, true, "confirm-area");
  };

  const handleCancelResetConfirm = () => {
    setElementVisible(resetConfirmArea, false, "confirm-area");
  };

  const handleConfirmResetDefault = async () => {
    if (storageState !== STORAGE_STATE_ERROR) {
      return;
    }
    const opToken = beginOperation();
    if (opToken === null) {
      return;
    }
    clearMessages();
    try {
      const resetResult = await enqueueStorageOp(async () => {
        let resetMutationId = null;
        const response = await sendTrackedMutation(
          (mutationId) => {
            resetMutationId = mutationId;
            return {
              type: "STORAGE_RESET_DEFAULT",
              yaml: DEFAULT_YAML,
              markLegacyHandled: true,
              mutationId,
            };
          },
          { createsNewGeneration: true, allowGenerationSync: true }
        );
        if (!response || !response.ok || !response.state) {
          throw createStorageError(
            formatBrokerStorageError(
              "既定値での初期化を保存できませんでした。ストレージの状態を確認してください。",
              response && response.error
            ),
            (response && response.code) || "STORAGE_ERROR"
          );
        }
        let latestState = null;
        try {
          await fetchLatestStorageStateAndApply({
            loadErrorMessage:
              "既定値での初期化を保存しましたが、最新設定の再読み込みに失敗しました。「再読み込み」を押して再試行してください。",
            onLoaded: (state) => {
              latestState = state;
              applyLoadedState(state);
            },
          });
        } catch (fetchError) {
          if (resetMutationId) {
            markSelfMutationSuperseded(resetMutationId);
          }
          storageState = STORAGE_STATE_ERROR;
          currentConfig = null;
          currentYamlError = null;
          setEditorValueExternal("");
          const detail =
            fetchError && fetchError.userMessage
              ? fetchError.userMessage
              : fetchError && fetchError.message
                ? fetchError.message
                : String(fetchError);
          updateStorageRecoveryBanner(detail);
          updateSelectionUi();
          throw createStorageError(
            `初期化後の最新設定の確認に失敗したため、安全のため編集を無効のまま維持しています。「再読み込み」で再試行してください。\n詳細: ${detail}`,
            "STORAGE_ERROR",
            { cause: fetchError }
          );
        }
        const responseGen = normalizeGeneration(response.state.storageGeneration);
        const responseRev = normalizeRevision(response.state.yamlRevision);
        const latestGen = normalizeGeneration(latestState.storageGeneration);
        const latestRev = normalizeRevision(latestState.yamlRevision);
        const wasSuperseded =
          latestGen !== responseGen ||
          latestRev !== responseRev ||
          latestState.annotationsYaml !== response.state.annotationsYaml;
        if (wasSuperseded && resetMutationId) {
          markSelfMutationSuperseded(resetMutationId);
        }
        return { wasSuperseded };
      });
      const tabVersion = ++tabSyncVersion;
      const tab = await getActiveTab().catch(() => null);
      commitTabContext(tab, tabVersion);
      if (resetResult && resetResult.wasSuperseded) {
        showStatus("既定値で初期化した後、別ウィンドウで更新された最新設定を同期しました。");
      } else {
        showStatus("既定値で初期化しました。");
      }
    } catch (error) {
      const message =
        error && error.userMessage
          ? error.userMessage
          : "既定値での初期化に失敗しました。";
      showError(message, "storage");
    } finally {
      endOperation(opToken);
    }
  };

  const handleExportLegacy = () => {
    const targetEntries = getBannerLegacyEntries();
    if (storageState !== STORAGE_STATE_READY || targetEntries.length === 0 || isBusy) {
      return;
    }
    const payload = buildLegacyExportPayload(targetEntries);
    const jsonText = JSON.stringify(payload, null, 2);
    lastExportedLegacyJson = jsonText;

    if (
      typeof Blob === "function" &&
      typeof URL !== "undefined" &&
      typeof URL.createObjectURL === "function" &&
      document &&
      typeof document.createElement === "function"
    ) {
      try {
        const blob = new Blob([jsonText], { type: "application/json" });
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = objectUrl;
        anchor.download = "webpage-annotator-legacy-backup.json";
        if (typeof anchor.click === "function") {
          anchor.click();
        }
        if (typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(objectUrl);
        }
      } catch (error) {
        console.error("[Webpage Annotator] Failed to trigger legacy export download:", error);
      }
    }

    const label = isMigrationPending ? "旧設定" : "未移行の旧設定";
    showStatus(`${label}（${targetEntries.length} 件）を JSON 形式でエクスポートしました。`);
  };

  const handleMigrateLegacy = async () => {
    const isPartialRetry = !isMigrationPending && hasUnmigratedLegacyEntries();
    if (storageState !== STORAGE_STATE_READY || (!isMigrationPending && !isPartialRetry)) {
      return;
    }
    if (hasExternalYamlConflict) {
      showError(
        "別ウィンドウとの設定競合が未解決のため移行を中断しました。「最新設定を読み込む」または「現在の内容で上書き保存」を選択してください。",
        "conflict"
      );
      return;
    }
    const opToken = beginOperation();
    if (opToken === null) {
      return;
    }
    clearMessages();
    try {
      const targetEntries = isPartialRetry ? getUnmigratedLegacyEntries() : legacyEntries;
      if (isPartialRetry) {
        cancelPendingYamlTimer();
      }
      const migrated = migrateLegacyConfigs(
        targetEntries,
        isPartialRetry ? { existingYaml: getEditorValue() } : undefined
      );
      const failedKeys = Array.isArray(migrated.failedEntries)
        ? migrated.failedEntries
            .map((item) => (item && typeof item.key === "string" ? item.key : ""))
            .filter(Boolean)
        : [];
      const hasRemainingFailures = failedKeys.length > 0;

      await saveYamlImmediate(migrated.yamlText, {
        markLegacyHandled: !hasRemainingFailures,
        legacyUnmigratedKeys: failedKeys,
      });
      setEditorValueExternal(migrated.yamlText);
      syncConfigFromText(migrated.yamlText, { showParseError: true });
      if (hasRemainingFailures) {
        showStatus(
          `旧設定から ${migrated.migratedCount} 件のページ設定を新形式へ移行しました（未移行 ${failedKeys.length} 件が残っています）。`
        );
      } else {
        showStatus(
          `旧設定から ${migrated.migratedCount} 件のページ設定を新形式へ移行しました。`
        );
      }
      if (migrated.warnings.length > 0) {
        showWarning(migrated.warnings.join("\n"));
      }
    } catch (error) {
      const message =
        error && error.userMessage
          ? error.userMessage
          : error && error.message
            ? error.message
            : String(error);
      const kind =
        error &&
        (error.code === "REVISION_CONFLICT" || error.code === "STALE_UPDATE_RESPONSE")
          ? "conflict"
          : "migration";
      showError(message, kind);
    } finally {
      endOperation(opToken);
    }
  };

  const handleDismissLegacy = async () => {
    const isPartialDismiss = !isMigrationPending && hasUnmigratedLegacyEntries();
    if (storageState !== STORAGE_STATE_READY || (!isMigrationPending && !isPartialDismiss)) {
      return;
    }
    const opToken = beginOperation();
    if (opToken === null) {
      return;
    }
    clearMessages();
    try {
      if (isPartialDismiss) {
        await flushPendingYamlSave();
      }
      const result = await enqueueStorageOp(async () => {
        let dismissMutationId = null;
        const response = await sendTrackedMutation((mutationId) => {
          dismissMutationId = mutationId;
          return {
            type: "STORAGE_DISMISS_LEGACY",
            defaultYaml: DEFAULT_YAML,
            expectedGeneration: knownStorageGeneration,
            expectedRevision: knownYamlRevision,
            mutationId,
          };
        });
        const isConflict = Boolean(response && response.code === "REVISION_CONFLICT" && response.state);
        if (!response || (!response.ok && !isConflict) || !response.state) {
          throw createStorageError(
            formatBrokerStorageError(
              "移行スキップ状態を保存できませんでした。",
              response && response.error
            ),
            (response && response.code) || "STORAGE_ERROR"
          );
        }
        let latestState = null;
        await fetchLatestStorageStateAndApply({
          loadErrorMessage: "最新設定の読み込みに失敗しました。",
          onLoaded: (state) => {
            latestState = state;
            applyLoadedState(state);
          },
        });
        const responseGen = normalizeGeneration(response.state.storageGeneration);
        const responseRev = normalizeRevision(response.state.yamlRevision);
        const latestGen = normalizeGeneration(latestState.storageGeneration);
        const latestRev = normalizeRevision(latestState.yamlRevision);
        const wasSuperseded =
          latestGen !== responseGen ||
          latestRev !== responseRev ||
          latestState.annotationsYaml !== response.state.annotationsYaml;
        if (wasSuperseded && dismissMutationId) {
          markSelfMutationSuperseded(dismissMutationId);
        }
        return { isConflict, wasSuperseded };
      });
      if (result.isConflict || result.wasSuperseded) {
        showStatus("別ウィンドウで更新された最新設定を同期しました。");
        return;
      }
      if (isPartialDismiss) {
        showStatus("未移行の旧設定通知を閉じました（旧設定データは保持されています）。");
      } else {
        showStatus("移行をスキップし、既定値で開始しました（旧設定データは保持されています）。");
      }
    } catch (error) {
      const message =
        error && error.userMessage
          ? error.userMessage
          : "移行スキップ状態の保存に失敗しました。";
      const kind =
        error &&
        (error.code === "REVISION_CONFLICT" || error.code === "STALE_UPDATE_RESPONSE")
          ? "conflict"
          : "storage";
      showError(message, kind);
    } finally {
      endOperation(opToken);
    }
  };

  const handleReloadLatest = async () => {
    if (storageState !== STORAGE_STATE_READY || !hasExternalYamlConflict) {
      return;
    }
    const opToken = beginOperation();
    if (opToken === null) {
      return;
    }
    clearMessages();
    try {
      await enqueueStorageOp(() =>
        fetchLatestStorageStateAndApply({
          loadErrorMessage: "最新設定の読み込みに失敗しました。",
          onLoaded: (state) => {
            applyLoadedState(state);
          },
        })
      );
      showStatus("別ウィンドウで更新された最新設定を読み込みました。");
    } catch (error) {
      const message =
        error && error.userMessage
          ? error.userMessage
          : error && error.message
            ? error.message
            : "最新設定の読み込みに失敗しました。";
      showError(message, "storage");
    } finally {
      endOperation(opToken);
    }
  };

  const handleOverwriteYaml = async () => {
    if (storageState !== STORAGE_STATE_READY || !hasExternalYamlConflict) {
      return;
    }
    if (isMigrationPending) {
      syncControlStates();
      showError(
        "旧設定の移行確認中は空の内容で上書き保存できません。「最新設定を読み込む」を選択して最新状態を読み込んでください。",
        "conflict"
      );
      return;
    }
    const opToken = beginOperation();
    if (opToken === null) {
      return;
    }
    setBoxMessage(statusBox, "", "");
    setBoxMessage(warningBox, "", "");
    clearError();
    try {
      cancelPendingYamlTimer();
      const yamlText = getEditorValue();
      const parsedConfig = syncConfigFromText(yamlText, { showParseError: true });
      if (!parsedConfig) {
        updateConflictBanner();
        return;
      }
      await forceOverwriteYamlImmediate(yamlText);
      showStatus("現在の内容で上書き保存しました。");
    } catch (error) {
      const message =
        error && error.userMessage ? error.userMessage : "上書き保存に失敗しました。";
      const kind =
        error && error.code === "INVALID_YAML"
          ? "yaml"
          : error &&
              (error.code === "REVISION_CONFLICT" ||
                error.code === "STALE_UPDATE_RESPONSE" ||
                error.code === "MIGRATION_PENDING")
            ? "conflict"
            : "storage";
      showError(message, kind);
    } finally {
      endOperation(opToken);
    }
  };

  const handleStorageChanged = (changes, areaName) => {
    try {
      if (areaName !== "local" || !isPlainObject(changes)) {
        return;
      }

      const mutationIdChange = Object.prototype.hasOwnProperty.call(
        changes,
        YAML_MUTATION_ID_STORAGE_KEY
      )
        ? changes[YAML_MUTATION_ID_STORAGE_KEY]
        : null;
      const incomingMutationId =
        mutationIdChange && typeof mutationIdChange.newValue === "string"
          ? mutationIdChange.newValue
          : null;
      const selfMutationMeta = getSelfMutationMeta(incomingMutationId);

      if (isRelevantStorageChange(changes) && !selfMutationMeta) {
        externalStorageChangeSeq += 1;
      }

      if (storageState !== STORAGE_STATE_READY) {
        return;
      }

      let selectionChanged = false;
      if (Object.prototype.hasOwnProperty.call(changes, SELECTED_RULESETS_STORAGE_KEY)) {
        const nextMap = changes[SELECTED_RULESETS_STORAGE_KEY].newValue;
        selectedRulesetsMap = sanitizeSelectedRulesets(nextMap);
        if (latestRemoteState) {
          latestRemoteState = {
            ...latestRemoteState,
            selectedRulesets: selectedRulesetsMap,
          };
        }
        selectionChanged = true;
      }

      const yamlChange = Object.prototype.hasOwnProperty.call(changes, YAML_STORAGE_KEY)
        ? changes[YAML_STORAGE_KEY]
        : null;
      const revChange = Object.prototype.hasOwnProperty.call(changes, YAML_REVISION_STORAGE_KEY)
        ? changes[YAML_REVISION_STORAGE_KEY]
        : null;
      const genChange = Object.prototype.hasOwnProperty.call(changes, STORAGE_GENERATION_KEY)
        ? changes[STORAGE_GENERATION_KEY]
        : null;
      let legacyEntriesChanged = false;
      for (const key of Object.keys(changes)) {
        if (key === LEGACY_STORAGE_KEY || key.startsWith(LEGACY_STORAGE_PREFIX)) {
          const newVal = changes[key].newValue;
          const nextMap = new Map(legacyEntries.map((entry) => [entry.key, entry]));
          if (typeof newVal === "string" && newVal.trim()) {
            const url =
              key === LEGACY_STORAGE_KEY ? null : key.slice(LEGACY_STORAGE_PREFIX.length) || null;
            if (key === LEGACY_STORAGE_KEY || url) {
              nextMap.set(key, { key, url, yaml: newVal });
            }
          } else {
            nextMap.delete(key);
          }
          const urlEntries = [];
          let defaultEntry = null;
          for (const entry of nextMap.values()) {
            if (entry.key === LEGACY_STORAGE_KEY) {
              defaultEntry = entry;
            } else {
              urlEntries.push(entry);
            }
          }
          urlEntries.sort((a, b) => a.key.localeCompare(b.key));
          if (defaultEntry) {
            urlEntries.push(defaultEntry);
          }
          legacyEntries = urlEntries;
          legacyEntriesChanged = true;
        }
      }

      const legacyHandledChange = Object.prototype.hasOwnProperty.call(
        changes,
        LEGACY_MIGRATION_HANDLED_KEY
      )
        ? changes[LEGACY_MIGRATION_HANDLED_KEY]
        : null;
      const legacyUnmigratedKeysChange = Object.prototype.hasOwnProperty.call(
        changes,
        LEGACY_UNMIGRATED_KEYS_KEY
      )
        ? changes[LEGACY_UNMIGRATED_KEYS_KEY]
        : null;

      const wasMigrationPending = isMigrationPending;
      let legacyBannerDirty = legacyEntriesChanged;
      if (!selfMutationMeta && legacyHandledChange) {
        legacyMigrationHandled = legacyHandledChange.newValue === true;
        if (legacyMigrationHandled) {
          legacyUnmigratedKeys = [];
          if (isMigrationPending) {
            isMigrationPending = false;
            selectionChanged = true;
          }
        }
        legacyBannerDirty = true;
      }
      if (!selfMutationMeta && legacyUnmigratedKeysChange && !legacyMigrationHandled) {
        legacyUnmigratedKeys = sanitizeLegacyUnmigratedKeys(
          legacyUnmigratedKeysChange.newValue,
          legacyEntries
        );
        legacyBannerDirty = true;
      } else if (legacyEntriesChanged && !legacyMigrationHandled) {
        legacyUnmigratedKeys = sanitizeLegacyUnmigratedKeys(legacyUnmigratedKeys, legacyEntries);
      }
      if (legacyBannerDirty) {
        updateLegacyMigrationBanner();
      }

      if (yamlChange || revChange || genChange) {
        const incomingYaml =
          yamlChange && typeof yamlChange.newValue === "string"
            ? yamlChange.newValue
            : lastSyncedYaml;
        const incomingRevision =
          revChange && typeof revChange.newValue === "number"
            ? normalizeRevision(revChange.newValue)
            : knownYamlRevision;
        const incomingGeneration =
          genChange && typeof genChange.newValue === "string"
            ? normalizeGeneration(genChange.newValue)
            : knownStorageGeneration;

        const consumedSelfMeta = consumeSelfMutation(incomingMutationId);
        if (consumedSelfMeta) {
          if (consumedSelfMeta.superseded) {
            if (selectionChanged) {
              updateSelectionUi();
            }
            return;
          }
          const hasNewerExternalChange = externalStorageChangeSeq !== consumedSelfMeta.seqAtSend;
          const isSameGeneration = incomingGeneration === knownStorageGeneration;
          const isStaleGeneration =
            !isSameGeneration &&
            !consumedSelfMeta.createsNewGeneration &&
            !consumedSelfMeta.allowGenerationSync;
          const isOlderRevisionInSameGen =
            isSameGeneration && incomingRevision < knownYamlRevision;

          if (!hasNewerExternalChange && !isStaleGeneration && !isOlderRevisionInSameGen) {
            knownStorageGeneration = incomingGeneration;
            knownYamlRevision = incomingRevision;
            if (incomingYaml === getEditorValue()) {
              lastSyncedYaml = incomingYaml;
            }
          }
          if (selectionChanged) {
            updateSelectionUi();
          }
          return;
        }

        const isGenerationChanged = incomingGeneration !== knownStorageGeneration;
        if (!isGenerationChanged && incomingRevision < knownYamlRevision) {
          if (selectionChanged) {
            updateSelectionUi();
          }
          return;
        }
        if (hasExternalYamlConflict && latestRemoteState) {
          const latestRemoteGen = normalizeGeneration(latestRemoteState.storageGeneration);
          const latestRemoteRev = normalizeRevision(latestRemoteState.yamlRevision);
          if (incomingGeneration === latestRemoteGen && incomingRevision < latestRemoteRev) {
            if (selectionChanged) {
              updateSelectionUi();
            }
            return;
          }
        }

        const isNewerRevision = incomingRevision > knownYamlRevision;
        const isDifferentYaml =
          yamlChange && typeof yamlChange.newValue === "string" && incomingYaml !== lastSyncedYaml;

        if (isGenerationChanged || isNewerRevision || isDifferentYaml) {
          if (wasMigrationPending && yamlChange && typeof yamlChange.newValue === "string") {
            isMigrationPending = false;
            updateLegacyMigrationBanner();
            knownStorageGeneration = incomingGeneration;
            knownYamlRevision = incomingRevision;
            lastSyncedYaml = incomingYaml;
            setEditorValueExternal(incomingYaml);
            hasExternalYamlConflict = false;
            latestRemoteState = null;
            updateConflictBanner();
            clearError("conflict");
            syncConfigFromText(incomingYaml, { showParseError: true });
            return;
          }

          const currentEditorValue = getEditorValue();
          const hasLocalEdits = currentEditorValue !== lastSyncedYaml || pendingYamlSave !== null;
          if (!hasLocalEdits) {
            knownStorageGeneration = incomingGeneration;
            knownYamlRevision = incomingRevision;
            lastSyncedYaml = incomingYaml;
            setEditorValueExternal(incomingYaml);
            hasExternalYamlConflict = false;
            latestRemoteState = null;
            updateConflictBanner();
            clearError("conflict");
            syncConfigFromText(incomingYaml, { showParseError: true });
            return;
          }

          if (incomingYaml === currentEditorValue && !isGenerationChanged) {
            knownStorageGeneration = incomingGeneration;
            knownYamlRevision = incomingRevision;
            lastSyncedYaml = incomingYaml;
            hasExternalYamlConflict = false;
            latestRemoteState = null;
            updateConflictBanner();
            clearError("conflict");
            selectionChanged = true;
          } else {
            enterConflictState({
              annotationsYaml: incomingYaml,
              yamlRevision: incomingRevision,
              storageGeneration: incomingGeneration,
              selectedRulesets: selectedRulesetsMap,
            });
            return;
          }
        }
      } else if (wasMigrationPending && !isMigrationPending && !getEditorValue()) {
        // 防御的フォールバック: 万が一 legacyMigrationHandled のみ届いた場合でも空のまま編集可能にしない
        lastSyncedYaml = DEFAULT_YAML;
        setEditorValueExternal(DEFAULT_YAML);
        syncConfigFromText(DEFAULT_YAML, { showParseError: true });
        return;
      }

      if (selectionChanged) {
        updateSelectionUi();
      }
    } catch (error) {
      console.error("[Webpage Annotator] Error handling storage change:", error);
    }
  };

  handleApplyRef = handleApply;

  editor.subscribe((value) => {
    scheduleSaveAndSync(value);
  });

  if (editorLabelEl) {
    editorLabelEl.addEventListener("click", () => {
      if (isEditingAllowed() && !isBusy) {
        editor.focus();
      }
    });
  }

  rulesetSelect.addEventListener("change", handleRulesetChange);
  applyBtn.addEventListener("click", handleApply);
  clearBtn.addEventListener("click", handleClear);

  if (retryLoadBtn) {
    retryLoadBtn.addEventListener("click", handleRetryLoad);
  }
  if (resetDefaultBtn) {
    resetDefaultBtn.addEventListener("click", handleShowResetConfirm);
  }
  if (confirmResetBtn) {
    confirmResetBtn.addEventListener("click", handleConfirmResetDefault);
  }
  if (cancelResetBtn) {
    cancelResetBtn.addEventListener("click", handleCancelResetConfirm);
  }
  if (migrateLegacyBtn) {
    migrateLegacyBtn.addEventListener("click", handleMigrateLegacy);
  }
  if (exportLegacyBtn) {
    exportLegacyBtn.addEventListener("click", handleExportLegacy);
  }
  if (dismissLegacyBtn) {
    dismissLegacyBtn.addEventListener("click", handleDismissLegacy);
  }
  if (reloadLatestBtn) {
    reloadLatestBtn.addEventListener("click", handleReloadLatest);
  }
  if (overwriteYamlBtn) {
    overwriteYamlBtn.addEventListener("click", handleOverwriteYaml);
  }

  if (chrome.tabs && chrome.tabs.onActivated) {
    chrome.tabs.onActivated.addListener(handleActiveTabChange);
  }
  if (chrome.tabs && chrome.tabs.onUpdated) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      if (!changeInfo) {
        return;
      }
      const hasUrlChange = typeof changeInfo.url === "string";
      const isLoadingStart = changeInfo.status === "loading";
      const tabDocId =
        tab && typeof tab.documentId === "string" && tab.documentId ? tab.documentId : null;
      const prevTracked = latestKnownTabUrlById.get(tabId);
      const prevDocId =
        prevTracked && typeof prevTracked.documentId === "string"
          ? prevTracked.documentId
          : tabId === currentTabId
            ? currentTabDocumentId
            : null;
      const hasDocIdChange = Boolean(tabDocId && prevDocId && tabDocId !== prevDocId);

      if (hasUrlChange || isLoadingStart || hasDocIdChange) {
        const nextUrl = hasUrlChange
          ? changeInfo.url
          : tab && typeof tab.url === "string"
            ? tab.url
            : null;
        const nextTrackedDocId = tabDocId && tabDocId !== prevDocId ? tabDocId : null;
        bumpTabNavGeneration(tabId, nextUrl, nextTrackedDocId);
        if (tabId === currentTabId) {
          currentTabDocumentId = nextTrackedDocId;
        }
        if (hasUrlChange) {
          handleActiveTabChange();
        }
      } else if (tabDocId) {
        if (prevTracked) {
          prevTracked.documentId = tabDocId;
        }
        if (tabId === currentTabId) {
          currentTabDocumentId = tabDocId;
        }
      }
      if (tabId === currentTabId && typeof changeInfo.status === "string") {
        currentTabStatus = changeInfo.status;
      }
    });
  }
  if (chrome.webNavigation && chrome.webNavigation.onCommitted) {
    chrome.webNavigation.onCommitted.addListener((details) => {
      if (
        !details ||
        details.frameId !== 0 ||
        details.tabId === undefined ||
        details.tabId === null
      ) {
        return;
      }
      const nextUrl = typeof details.url === "string" ? details.url : null;
      const nextDocId =
        typeof details.documentId === "string" && details.documentId ? details.documentId : null;
      const prevTracked = latestKnownTabUrlById.get(details.tabId);
      const prevDocId =
        prevTracked && typeof prevTracked.documentId === "string" ? prevTracked.documentId : null;
      if (!nextDocId || nextDocId !== prevDocId) {
        bumpTabNavGeneration(details.tabId, nextUrl, nextDocId);
      } else if (prevTracked && nextUrl) {
        prevTracked.url = nextUrl;
      }
      if (details.tabId === currentTabId) {
        currentTabDocumentId = nextDocId;
      }
    });
  }
  if (chrome.tabs && chrome.tabs.onRemoved) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      tabNavGenerationById.delete(tabId);
      latestKnownTabUrlById.delete(tabId);
    });
  }
  if (chrome.windows && chrome.windows.onFocusChanged) {
    chrome.windows.onFocusChanged.addListener(() => {
      handleActiveTabChange();
    });
  }
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener(handleStorageChanged);
  }

  if (typeof window !== "undefined") {
    window.__webpageAnnotatorSidepanel = {
      YAML_STORAGE_KEY,
      SELECTED_RULESETS_STORAGE_KEY,
      YAML_REVISION_STORAGE_KEY,
      STORAGE_GENERATION_KEY,
      YAML_MUTATION_ID_STORAGE_KEY,
      LEGACY_MIGRATION_HANDLED_KEY,
      LEGACY_UNMIGRATED_KEYS_KEY,
      parseAndValidateConfig,
      normalizeUrlKey,
      findMatchingPage,
      resolveSelectedRuleset,
      executeLocalStorageFallback,
      getLastExportedLegacyJson: () => lastExportedLegacyJson,
      getEditorAdapter: () => editor,
      getDiagnostics: () => currentDiagnostics.slice(),
      canAutoSave,
      canApply,
      isEditingAllowed,
      getStateSnapshot: () => ({
        storageState,
        editorLoadFailed,
        validationLoadFailed,
        isEditorReadOnly,
        isMigrationPending,
        legacyMigrationHandled,
        legacyUnmigratedKeys: [...legacyUnmigratedKeys],
        hasExternalYamlConflict,
        hasDiagnosticErrors: hasDiagnosticErrors(),
        knownYamlRevision,
        knownStorageGeneration,
        currentTabId,
        currentTabUrl,
        isBusy,
      }),
    };
  }

  if (editorLoadFailed || validationLoadFailed) {
    syncControlStates();
    showError(editorLoadFailed ? editorLoadErrorMessage : validationLoadErrorMessage, "editor");
  } else {
    restoreInitialState();
  }
})();
