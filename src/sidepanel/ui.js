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

  const stateModule = resolveGlobal("__webpageAnnotatorSidepanelState");
  if (!stateModule) {
    throw new Error("src/sidepanel/state.js の読み込みに失敗しました。");
  }

  const {
    PLACEHOLDER_LOADING,
    PLACEHOLDER_LOAD_ERROR,
    PLACEHOLDER_MIGRATION,
    PLACEHOLDER_UNMATCHED,
    PLACEHOLDER_YAML_ERROR,
    PLACEHOLDER_EMPTY_RULESET,
    STORAGE_STATE_LOADING,
    STORAGE_STATE_ERROR,
    STORAGE_STATE_READY,
  } = stateModule;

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

  const createSidepanelUi = ({ doc, win, stateStore, configApi, onApplyShortcut }) => {
    const { state } = stateStore;
    const { normalizeUrlKey, findMatchingPage, resolveSelectedRuleset } = configApi;

    const elements = {
      currentPageNameEl: doc.getElementById("current-page-name"),
      currentRulesetNameEl: doc.getElementById("current-ruleset-name"),
      rulesetSelect: doc.getElementById("ruleset-select"),
      editorLabelEl: doc.getElementById("yaml-editor-label"),
      editorContainer: doc.getElementById("yaml-editor") || doc.getElementById("yaml-input"),
      diagnosticsSummaryEl: doc.getElementById("diagnostics-summary"),
      applyBtn: doc.getElementById("apply-btn"),
      clearBtn: doc.getElementById("clear-btn"),
      statusBox: doc.getElementById("status-message"),
      warningBox: doc.getElementById("warning-message"),
      errorBox: doc.getElementById("error-message"),

      storageRecoveryBanner: doc.getElementById("storage-recovery-banner"),
      storageRecoveryMessage: doc.getElementById("storage-recovery-message"),
      retryLoadBtn: doc.getElementById("retry-load-btn"),
      resetDefaultBtn: doc.getElementById("reset-default-btn"),
      resetConfirmArea: doc.getElementById("reset-confirm-area"),
      confirmResetBtn: doc.getElementById("confirm-reset-btn"),
      cancelResetBtn: doc.getElementById("cancel-reset-btn"),

      legacyMigrationBanner: doc.getElementById("legacy-migration-banner"),
      legacyMigrationMessage: doc.getElementById("legacy-migration-message"),
      migrateLegacyBtn: doc.getElementById("migrate-legacy-btn"),
      exportLegacyBtn: doc.getElementById("export-legacy-btn"),
      dismissLegacyBtn: doc.getElementById("dismiss-legacy-btn"),

      conflictBanner: doc.getElementById("conflict-banner"),
      conflictMessage: doc.getElementById("conflict-message"),
      reloadLatestBtn: doc.getElementById("reload-latest-btn"),
      overwriteYamlBtn: doc.getElementById("overwrite-yaml-btn"),
    };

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
      setBoxMessage(elements.statusBox, text, "success");
    };

    const showWarning = (text) => {
      setBoxMessage(elements.warningBox, text, "warning");
    };

    const showError = (text, kind = "general") => {
      state.currentErrorKind = text ? kind : null;
      setBoxMessage(elements.errorBox, text, "error");
    };

    const clearError = (expectedKind = null) => {
      if (expectedKind !== null && state.currentErrorKind !== expectedKind) {
        return;
      }
      state.currentErrorKind = null;
      setBoxMessage(elements.errorBox, "", "");
    };

    const clearStatusAndWarning = () => {
      setBoxMessage(elements.statusBox, "", "");
      setBoxMessage(elements.warningBox, "", "");
    };

    const clearMessages = () => {
      clearStatusAndWarning();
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

    const setResetConfirmVisible = (visible) => {
      setElementVisible(elements.resetConfirmArea, visible, "confirm-area");
    };

    let editor = null;
    const editorApi = win ? win.__webpageAnnotatorEditor : null;
    if (
      !elements.editorContainer ||
      !editorApi ||
      typeof editorApi.createYamlEditorAdapter !== "function"
    ) {
      state.editorLoadFailed = true;
      state.editorLoadErrorMessage =
        "YAMLエディタモジュールの読み込みに失敗しました。拡張機能を再読み込みしてください。";
      editor = createReadOnlyFallbackAdapter(elements.editorContainer);
    } else {
      try {
        editor = editorApi.createYamlEditorAdapter({
          container: elements.editorContainer,
          initialValue: "",
          readOnly: true,
          onApplyShortcut: () => {
            if (!stateStore.canApply()) {
              return;
            }
            if (typeof onApplyShortcut === "function") {
              onApplyShortcut();
            }
          },
        });
      } catch (error) {
        console.error("[Webpage Annotator] Failed to initialize YAML editor:", error);
        state.editorLoadFailed = true;
        const detail = error && error.message ? error.message : String(error);
        state.editorLoadErrorMessage = `YAMLエディタの初期化に失敗しました。拡張機能を再読み込みしてください。\n詳細: ${detail}`;
        editor = createReadOnlyFallbackAdapter(elements.editorContainer);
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

    stateStore.setGetEditorValue(getEditorValue);

    const renderDiagnosticsSummary = (diagnostics) => {
      const summaryEl = elements.diagnosticsSummaryEl;
      if (!summaryEl) {
        return;
      }
      const list = Array.isArray(diagnostics) ? diagnostics : [];
      while (summaryEl.firstChild) {
        summaryEl.removeChild(summaryEl.firstChild);
      }
      if (list.length === 0) {
        summaryEl.textContent = "";
        summaryEl.className = "diagnostics-summary";
        if (summaryEl.dataset) {
          summaryEl.dataset.errorCount = "0";
          summaryEl.dataset.warningCount = "0";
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

      const headerEl = doc.createElement("div");
      headerEl.className = "diagnostics-summary-header";
      headerEl.textContent = headerText;

      const listEl = doc.createElement("ul");
      listEl.className = "diagnostics-list";
      for (const diag of list) {
        const severityLabel = diag.severity === "warning" ? "警告" : "エラー";
        const lineNum = Number.isFinite(diag.line) ? diag.line : 1;
        const colNum = Number.isFinite(diag.col) ? diag.col : 1;
        const itemText = `行 ${lineNum}:${colNum} [${severityLabel}] ${diag.message}`;

        const itemEl = doc.createElement("li");
        itemEl.className = `diagnostics-item ${diag.severity === "warning" ? "warning" : "error"}`;
        itemEl.textContent = itemText;
        listEl.appendChild(itemEl);
      }

      summaryEl.appendChild(headerEl);
      summaryEl.appendChild(listEl);
      if (summaryEl.dataset) {
        summaryEl.dataset.errorCount = String(errorCount);
        summaryEl.dataset.warningCount = String(warningCount);
      }
      summaryEl.className = `diagnostics-summary visible ${
        errorCount > 0 ? "has-error" : "warning-only"
      }`;
    };

    const syncControlStates = () => {
      const editable = stateStore.isEditingAllowed();
      const bundleFailed = stateStore.isBundleLoadFailed();
      const applyAllowed = stateStore.canApply();
      state.isEditorReadOnly = !editable || state.isBusy;
      editor.setReadOnly(state.isEditorReadOnly);
      elements.applyBtn.disabled = !applyAllowed;
      elements.clearBtn.disabled = !editable || state.isBusy;
      elements.rulesetSelect.disabled =
        !applyAllowed || !state.currentMatchedPage || !state.currentSelectedRuleset;

      setButtonDisabled(elements.retryLoadBtn, bundleFailed || state.isBusy);
      setButtonDisabled(elements.resetDefaultBtn, bundleFailed || state.isBusy);
      setButtonDisabled(elements.confirmResetBtn, bundleFailed || state.isBusy);
      setButtonDisabled(elements.cancelResetBtn, bundleFailed || state.isBusy);
      setButtonDisabled(
        elements.migrateLegacyBtn,
        bundleFailed || state.isBusy || state.hasExternalYamlConflict
      );
      setButtonDisabled(elements.exportLegacyBtn, bundleFailed || state.isBusy);
      setButtonDisabled(elements.dismissLegacyBtn, bundleFailed || state.isBusy);
      setButtonDisabled(elements.reloadLatestBtn, bundleFailed || state.isBusy);
      setButtonDisabled(
        elements.overwriteYamlBtn,
        bundleFailed ||
          state.isBusy ||
          !state.hasExternalYamlConflict ||
          !stateStore.isCurrentYamlValidForOverwrite()
      );
    };

    const updateStorageRecoveryBanner = (errorText = "") => {
      const visible = state.storageState === STORAGE_STATE_ERROR;
      if (elements.storageRecoveryMessage) {
        elements.storageRecoveryMessage.textContent = visible
          ? `保存済み設定の読み込みに失敗したため、既存設定の誤上書きを防ぐ目的で操作を無効化しています。\n詳細: ${errorText}`
          : "";
      }
      setElementVisible(elements.storageRecoveryBanner, visible, "banner error");
      if (!visible) {
        setResetConfirmVisible(false);
      }
    };

    const updateLegacyMigrationBanner = () => {
      const partialRemainingEntries = !state.isMigrationPending
        ? stateStore.getUnmigratedLegacyEntries()
        : [];
      const showInitial =
        state.storageState === STORAGE_STATE_READY &&
        state.isMigrationPending &&
        state.legacyEntries.length > 0;
      const showPartial =
        state.storageState === STORAGE_STATE_READY &&
        !state.isMigrationPending &&
        partialRemainingEntries.length > 0;
      const visible = showInitial || showPartial;

      if (elements.legacyMigrationMessage) {
        if (showInitial) {
          elements.legacyMigrationMessage.textContent = `旧バージョンの設定（${state.legacyEntries.length} 件）が見つかりました。新形式へ自動移行するか、先にバックアップをエクスポートしてください。`;
        } else if (showPartial) {
          const keySummary = partialRemainingEntries
            .map((entry) => (entry.url ? entry.url : entry.key))
            .join(", ");
          elements.legacyMigrationMessage.textContent = `未移行の旧設定が ${partialRemainingEntries.length} 件残っています（${keySummary}）。再試行するか、バックアップをエクスポートして手動で反映してください。`;
        } else {
          elements.legacyMigrationMessage.textContent = "";
        }
      }
      if (elements.migrateLegacyBtn) {
        elements.migrateLegacyBtn.textContent = showPartial
          ? "未移行分を再移行"
          : "新形式へ自動移行";
      }
      if (elements.exportLegacyBtn) {
        elements.exportLegacyBtn.textContent = showPartial
          ? "未移行の旧設定をエクスポート"
          : "旧設定をエクスポート";
      }
      if (elements.dismissLegacyBtn) {
        elements.dismissLegacyBtn.textContent = showPartial
          ? "未移行の通知を閉じる"
          : "移行せず既定値で開始";
      }
      setElementVisible(elements.legacyMigrationBanner, visible, "banner warning");
    };

    const getConflictActionPrompt = () => {
      if (state.isMigrationPending) {
        return "「最新設定を読み込む」を選択して最新状態を読み込んでください。";
      }
      if (!stateStore.isCurrentYamlValidForOverwrite()) {
        return "YAMLを修正してから「現在の内容で上書き保存」するか、「最新設定を読み込む」を選択してください。";
      }
      return "「最新設定を読み込む」または「現在の内容で上書き保存」を選択してください。";
    };

    const getConflictInterruptMessage = (actionLabel = "上書き") =>
      state.isMigrationPending
        ? `別ウィンドウで移行またはYAML設定の更新が行われたため、${actionLabel}を中断しました。${getConflictActionPrompt()}`
        : `別ウィンドウでYAML設定が更新されたため、${actionLabel}を中断しました。${getConflictActionPrompt()}`;

    const updateConflictBanner = () => {
      const visible = state.storageState === STORAGE_STATE_READY && state.hasExternalYamlConflict;
      if (elements.conflictMessage) {
        if (!visible) {
          elements.conflictMessage.textContent = "";
        } else if (state.isMigrationPending) {
          elements.conflictMessage.textContent =
            "別ウィンドウで移行またはYAML設定の更新が行われたため、移行処理を中断しました。空の設定による上書きを防ぐため上書き保存は無効化されています。「最新設定を読み込む」を選択して最新状態を読み込んでください。";
        } else if (!stateStore.isCurrentYamlValidForOverwrite()) {
          elements.conflictMessage.textContent =
            "別ウィンドウでYAML設定が更新されました。現在のYAMLが空または不正なため上書き保存は無効化されています。YAMLを修正して上書き保存するか、「最新設定を読み込む」を選択してください。";
        } else {
          elements.conflictMessage.textContent =
            "別ウィンドウでYAML設定が更新されました。意図しない上書きを防ぐため自動保存を停止しています。「最新設定を読み込む」または「現在の内容で上書き保存」を選択してください。";
        }
      }
      setElementVisible(elements.conflictBanner, visible, "banner warning");
    };

    const clearSelectOptions = () => {
      while (elements.rulesetSelect.firstChild) {
        elements.rulesetSelect.removeChild(elements.rulesetSelect.firstChild);
      }
    };

    const setPlaceholderSelect = (label) => {
      clearSelectOptions();
      const option = doc.createElement("option");
      option.value = "";
      option.textContent = label;
      elements.rulesetSelect.appendChild(option);
      elements.rulesetSelect.value = "";
    };

    const updateSelectionUi = () => {
      if (state.storageState === STORAGE_STATE_LOADING) {
        state.currentMatchedPage = null;
        state.currentSelectedRuleset = null;
        elements.currentPageNameEl.textContent = PLACEHOLDER_LOADING;
        elements.currentRulesetNameEl.textContent = PLACEHOLDER_EMPTY_RULESET;
        setPlaceholderSelect(PLACEHOLDER_LOADING);
        syncControlStates();
        return;
      }

      if (state.storageState === STORAGE_STATE_ERROR) {
        state.currentMatchedPage = null;
        state.currentSelectedRuleset = null;
        elements.currentPageNameEl.textContent = PLACEHOLDER_LOAD_ERROR;
        elements.currentRulesetNameEl.textContent = PLACEHOLDER_EMPTY_RULESET;
        setPlaceholderSelect(PLACEHOLDER_LOAD_ERROR);
        syncControlStates();
        return;
      }

      if (state.isMigrationPending) {
        state.currentMatchedPage = null;
        state.currentSelectedRuleset = null;
        elements.currentPageNameEl.textContent = PLACEHOLDER_MIGRATION;
        elements.currentRulesetNameEl.textContent = PLACEHOLDER_EMPTY_RULESET;
        setPlaceholderSelect(PLACEHOLDER_MIGRATION);
        syncControlStates();
        return;
      }

      if (state.currentYamlError) {
        state.currentMatchedPage = null;
        state.currentSelectedRuleset = null;
        elements.currentPageNameEl.textContent = PLACEHOLDER_YAML_ERROR;
        elements.currentRulesetNameEl.textContent = PLACEHOLDER_EMPTY_RULESET;
        setPlaceholderSelect(PLACEHOLDER_YAML_ERROR);
        syncControlStates();
        return;
      }

      const matchedPage =
        state.currentConfig && state.currentTabUrl
          ? findMatchingPage(state.currentConfig.pages, state.currentTabUrl)
          : null;

      if (!matchedPage) {
        state.currentMatchedPage = null;
        state.currentSelectedRuleset = null;
        elements.currentPageNameEl.textContent = PLACEHOLDER_UNMATCHED;
        elements.currentRulesetNameEl.textContent = PLACEHOLDER_EMPTY_RULESET;
        setPlaceholderSelect(PLACEHOLDER_UNMATCHED);
        syncControlStates();
        return;
      }

      const urlKey = normalizeUrlKey(state.currentTabUrl);
      const savedName = urlKey ? state.selectedRulesetsMap[urlKey] : null;
      const selectedRuleset = resolveSelectedRuleset(matchedPage, savedName);

      state.currentMatchedPage = matchedPage;
      state.currentSelectedRuleset = selectedRuleset;
      elements.currentPageNameEl.textContent = matchedPage.name;
      elements.currentRulesetNameEl.textContent = selectedRuleset
        ? selectedRuleset.name
        : PLACEHOLDER_EMPTY_RULESET;

      clearSelectOptions();
      for (const rs of matchedPage.rulesets) {
        const option = doc.createElement("option");
        option.value = rs.name;
        option.textContent = rs.name;
        elements.rulesetSelect.appendChild(option);
      }
      elements.rulesetSelect.value = selectedRuleset ? selectedRuleset.name : "";
      syncControlStates();
    };

    return {
      elements,
      editor,
      getEditorValue,
      setEditorValueExternal,
      setEditorDiagnosticsSafe,
      setBoxMessage,
      showStatus,
      showWarning,
      showError,
      clearError,
      clearStatusAndWarning,
      clearMessages,
      setElementVisible,
      setButtonDisabled,
      setResetConfirmVisible,
      renderDiagnosticsSummary,
      syncControlStates,
      updateStorageRecoveryBanner,
      updateLegacyMigrationBanner,
      getConflictActionPrompt,
      getConflictInterruptMessage,
      updateConflictBanner,
      updateSelectionUi,
    };
  };

  const exported = {
    applyContainerReadOnlyFallback,
    createReadOnlyFallbackAdapter,
    createSidepanelUi,
  };

  if (scope) {
    scope.__webpageAnnotatorSidepanelUi = exported;
  }
})();
