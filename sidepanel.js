"use strict";

(() => {
  const storageApi = window.__webpageAnnotatorStorage;
  if (!storageApi) {
    throw new Error("storage-utils.js の読み込みに失敗しました。");
  }
  const configApi = window.__webpageAnnotatorConfig;
  if (!configApi) {
    throw new Error("config.js の読み込みに失敗しました。");
  }
  const stateModule = window.__webpageAnnotatorSidepanelState;
  if (!stateModule) {
    throw new Error("src/sidepanel/state.js の読み込みに失敗しました。");
  }
  const uiModule = window.__webpageAnnotatorSidepanelUi;
  if (!uiModule) {
    throw new Error("src/sidepanel/ui.js の読み込みに失敗しました。");
  }
  const brokerClientModule = window.__webpageAnnotatorStorageBrokerClient;
  if (!brokerClientModule) {
    throw new Error("src/sidepanel/storage-broker-client.js の読み込みに失敗しました。");
  }
  const tabControllerModule = window.__webpageAnnotatorTabController;
  if (!tabControllerModule) {
    throw new Error("src/sidepanel/tab-controller.js の読み込みに失敗しました。");
  }
  const storageSyncModule = window.__webpageAnnotatorStorageSync;
  if (!storageSyncModule) {
    throw new Error("src/sidepanel/storage-sync.js の読み込みに失敗しました。");
  }
  const recoveryMigrationActionsModule = window.__webpageAnnotatorRecoveryMigrationActions;
  if (!recoveryMigrationActionsModule) {
    throw new Error("src/sidepanel/recovery-migration-actions.js の読み込みに失敗しました。");
  }

  const {
    YAML_STORAGE_KEY,
    SELECTED_RULESETS_STORAGE_KEY,
    YAML_REVISION_STORAGE_KEY,
    STORAGE_GENERATION_KEY,
    YAML_MUTATION_ID_STORAGE_KEY,
    LEGACY_MIGRATION_HANDLED_KEY,
    LEGACY_UNMIGRATED_KEYS_KEY,
    INITIAL_GENERATION,
    normalizeRevision,
    normalizeGeneration,
  } = storageApi;

  const {
    DEFAULT_YAML,
    diagnoseConfig,
    parseAndValidateConfig,
    normalizeUrlKey,
    findMatchingPage,
    resolveSelectedRuleset,
  } = configApi;

  const stateStore = stateModule.createSidepanelState({
    initialGeneration: INITIAL_GENERATION,
  });
  const { state } = stateStore;

  const validationApi =
    typeof window !== "undefined" ? window.__webpageAnnotatorValidation : null;
  if (
    !validationApi ||
    !validationApi.yaml ||
    typeof validationApi.validateSchema !== "function" ||
    typeof validationApi.validateCssSelector !== "function" ||
    typeof diagnoseConfig !== "function"
  ) {
    state.validationLoadFailed = true;
    state.validationLoadErrorMessage =
      "YAML検証モジュールの読み込みに失敗しました。拡張機能を再読み込みしてください。";
  }

  let handleApplyRef = null;
  const ui = uiModule.createSidepanelUi({
    doc: document,
    win: window,
    stateStore,
    configApi,
    onApplyShortcut: () => {
      if (typeof handleApplyRef === "function") {
        handleApplyRef();
      }
    },
  });

  const syncConfigFromText = (yamlText, { showParseError = false } = {}) => {
    try {
      const diagnosis = diagnoseConfig(yamlText);
      state.currentDiagnostics = Array.isArray(diagnosis.diagnostics) ? diagnosis.diagnostics : [];
      ui.setEditorDiagnosticsSafe(state.currentDiagnostics);
      ui.renderDiagnosticsSummary(state.currentDiagnostics);

      if (diagnosis.ok) {
        state.currentConfig = diagnosis.config;
        state.currentYamlError = null;
        ui.clearError("yaml");
        ui.updateSelectionUi();
        return state.currentConfig;
      }

      state.currentConfig = null;
      state.currentYamlError =
        diagnosis.errors[0] && diagnosis.errors[0].message
          ? diagnosis.errors[0].message
          : "YAMLの検証に失敗しました。";
      ui.updateSelectionUi();
      if (showParseError) {
        ui.showError(state.currentYamlError, "yaml");
      }
      return null;
    } catch (error) {
      state.currentConfig = null;
      state.currentYamlError = error && error.message ? error.message : String(error);
      state.currentDiagnostics = [
        {
          severity: "error",
          from: 0,
          to: typeof yamlText === "string" && yamlText.length > 0 ? 1 : 0,
          line: 1,
          col: 1,
          message: state.currentYamlError,
          instancePath: "",
          source: "syntax",
        },
      ];
      ui.setEditorDiagnosticsSafe(state.currentDiagnostics);
      ui.renderDiagnosticsSummary(state.currentDiagnostics);
      ui.updateSelectionUi();
      if (showParseError) {
        ui.showError(state.currentYamlError, "yaml");
      }
      return null;
    }
  };

  const brokerClient = brokerClientModule.createStorageBrokerClient({
    chromeApi: chrome,
    storageApi,
    configApi,
    getExternalStorageChangeSeq: () => state.externalStorageChangeSeq,
  });

  let storageSync = null;
  const tabController = tabControllerModule.createTabController({
    chromeApi: chrome,
    storageApi,
    stateStore,
    ui,
    flushPendingStorageForTabSync: (options) =>
      storageSync ? storageSync.flushPendingStorageForTabSync(options) : Promise.resolve(false),
  });

  storageSync = storageSyncModule.createStorageSync({
    win: window,
    storageApi,
    configApi,
    stateStore,
    ui,
    brokerClient,
    syncConfigFromText,
    tabController,
  });

  const recoveryActions = recoveryMigrationActionsModule.createRecoveryMigrationActions({
    doc: document,
    storageApi,
    configApi,
    stateStore,
    ui,
    brokerClient,
    storageSync,
    tabController,
    syncConfigFromText,
  });

  const captureActiveTabSnapshot = () => {
    const startTabId = state.currentTabId;
    const startTabUrl = state.currentTabUrl;
    const startTabNavGen =
      startTabId !== null ? tabController.getTabNavGeneration(startTabId) : null;
    const startTabStatus = state.currentTabStatus;
    const startTabDocumentId = state.currentTabDocumentId;
    const tabVersion = tabController.bumpTabSyncVersion();
    const navSeqAtStart = tabController.getTabNavEventSeq();
    const tabResultPromise = tabController.getActiveTab({ allowScriptProbe: true }).then(
      (tab) => ({ tab, versionAtResolve: tabController.getTabSyncVersion() }),
      (error) => ({ error, versionAtResolve: tabController.getTabSyncVersion() })
    );
    return {
      startTabId,
      startTabUrl,
      startTabNavGen,
      startTabStatus,
      startTabDocumentId,
      tabVersion,
      navSeqAtStart,
      tabResultPromise,
    };
  };

  const resolveCapturedTab = async (captured, actionLabel) => {
    const tabResult = await captured.tabResultPromise;
    if (tabResult.error) {
      throw tabResult.error;
    }
    const tab = tabResult.tab;
    if (!tab) {
      ui.showError("アクティブなタブが見つかりませんでした。", "tab");
      return null;
    }

    const tabAbortReason = tabController.getTabAbortReasonDuringQuery({
      startTabId: captured.startTabId,
      startTabUrl: captured.startTabUrl,
      startTabNavGen: captured.startTabNavGen,
      startTabStatus: captured.startTabStatus,
      startTabDocumentId: captured.startTabDocumentId,
      navSeqAtStart: captured.navSeqAtStart,
      tabVersion: captured.tabVersion,
      versionAtResolve: tabResult.versionAtResolve,
      tab,
    });
    if (tabAbortReason) {
      throw tabController.createTabAbortError(
        tabAbortReason === "TAB_NAVIGATED"
          ? `対象タブのページが再読み込みまたは遷移したため、${actionLabel}をキャンセルしました。`
          : `アクティブなタブが切り替わったため、${actionLabel}をキャンセルしました。`,
        tabAbortReason
      );
    }

    const expectedNavGen =
      captured.startTabId !== null
        ? captured.startTabNavGen
        : tabController.getTabNavGeneration(tab.id);
    const expectedTabStatus =
      typeof tab.status === "string" ? tab.status : captured.startTabStatus;
    const expectedDocumentId =
      typeof tab.documentId === "string" && tab.documentId
        ? tab.documentId
        : captured.startTabDocumentId;
    const expectedDocumentToken =
      typeof tab.documentToken === "string" && tab.documentToken ? tab.documentToken : null;

    tabController.commitTabContext(tab, captured.tabVersion);
    return {
      tab,
      expectedNavGen,
      expectedTabStatus,
      expectedDocumentId,
      expectedDocumentToken,
    };
  };

  const showActionError = async (error) => {
    if (error && error.isTabAbortError) {
      await tabController.handleActiveTabChange();
      ui.showError(error.userMessage, "tab");
    } else if (error && error.isStorageError) {
      const kind =
        error.code === "INVALID_YAML"
          ? "yaml"
          : error.code === "REVISION_CONFLICT" || error.code === "STALE_UPDATE_RESPONSE"
            ? "conflict"
            : "storage";
      ui.showError(error.userMessage, kind);
    } else {
      ui.showError(tabController.formatTabError(error), "tab");
    }
  };

  const createBeforeApplySend = ({
    tabId,
    targetUrl,
    expectedNavGen,
    expectedTabStatus,
    expectedDocumentId,
    expectedDocumentToken,
    yamlContext,
    urlKey,
    expectedSelectedRuleset,
    isLocalStale,
    actionLabel,
  }) => async ({ isBeforeInject = false } = {}) => {
    const tabStillOnTarget = await tabController.verifyTabUrlUnchanged(
      tabId,
      targetUrl,
      expectedNavGen,
      {
        expectedStatus: expectedTabStatus,
        expectedDocumentId,
        expectedDocumentToken,
        allowScriptProbe: true,
      }
    );
    if (!tabStillOnTarget) {
      throw tabController.createTabAbortError(
        "対象タブのページが再読み込みまたは遷移したため、適用をキャンセルしました。"
      );
    }
    if (isBeforeInject) {
      return;
    }
    await storageSync.verifyBrokerYamlStateBeforeSend({
      ...yamlContext,
      expectedUrlKey: urlKey,
      expectedSelectedRuleset,
      isLocalStale,
      actionLabel,
    });
    const tabStillOnTargetAfterBroker = await tabController.verifyTabUrlUnchanged(
      tabId,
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
      throw tabController.createTabAbortError(
        "対象タブのページが再読み込みまたは遷移したため、適用をキャンセルしました。"
      );
    }
  };

  const handleApply = async () => {
    if (!stateStore.isEditingAllowed()) {
      return;
    }
    const opToken = stateStore.beginOperation(ui.syncControlStates);
    if (opToken === null) {
      return;
    }

    ui.clearStatusAndWarning();

    if (state.hasExternalYamlConflict) {
      ui.showError(
        "別ウィンドウとの設定競合が未解決のため適用を中断しました。「最新設定を読み込む」または「現在の内容で上書き保存」を選択してください。",
        "conflict"
      );
      stateStore.endOperation(opToken, ui.syncControlStates);
      return;
    }

    ui.clearError();
    const yamlText = ui.getEditorValue();
    const parsedConfig = syncConfigFromText(yamlText, { showParseError: true });
    if (!parsedConfig) {
      storageSync.cancelPendingYamlTimer();
      stateStore.endOperation(opToken, ui.syncControlStates);
      return;
    }
    try {
      const capturedTab = captureActiveTabSnapshot();

      storageSync.cancelPendingYamlTimer();
      const savedState = await storageSync.saveYamlImmediate(yamlText);

      const savedGeneration = normalizeGeneration(savedState.storageGeneration);
      const savedRevision = normalizeRevision(savedState.yamlRevision);
      const yamlContext = {
        expectedGeneration: savedGeneration,
        expectedRevision: savedRevision,
        expectedYaml: yamlText,
        allowUnsavedDefault: false,
      };
      const isYamlContextStale = () =>
        state.hasExternalYamlConflict ||
        state.isMigrationPending ||
        state.knownStorageGeneration !== savedGeneration ||
        state.knownYamlRevision !== savedRevision ||
        ui.getEditorValue() !== yamlText;

      if (isYamlContextStale()) {
        ui.showError(
          "適用中にYAML設定が変更されたため、適用を中断しました。内容を確認のうえ再度実行してください。",
          "conflict"
        );
        return;
      }

      const resolvedTab = await resolveCapturedTab(capturedTab, "適用");
      if (!resolvedTab) {
        return;
      }
      const {
        tab,
        expectedNavGen,
        expectedTabStatus,
        expectedDocumentId,
        expectedDocumentToken,
      } = resolvedTab;

      if (isYamlContextStale()) {
        ui.showError(
          "適用中にYAML設定が変更されたため、適用を中断しました。内容を確認のうえ再度実行してください。",
          "conflict"
        );
        return;
      }

      const targetUrl = typeof tab.url === "string" ? tab.url : null;
      const matchedPage = findMatchingPage(parsedConfig.pages, targetUrl);
      if (!matchedPage) {
        ui.showError("現在のURLに一致するページ定義がありません。", "tab");
        return;
      }

      const urlKey = normalizeUrlKey(targetUrl);
      const savedName = urlKey ? state.selectedRulesetsMap[urlKey] : null;
      const expectedSelectedRuleset =
        typeof savedName === "string" && savedName ? savedName : null;
      const ruleset = resolveSelectedRuleset(matchedPage, savedName);
      if (!ruleset) {
        ui.showError("適用できるルールセットがありません。", "tab");
        return;
      }

      const isApplyContextStale = () => {
        if (isYamlContextStale()) {
          return true;
        }
        if (urlKey) {
          const currentSelected =
            typeof state.selectedRulesetsMap[urlKey] === "string" &&
            state.selectedRulesetsMap[urlKey]
              ? state.selectedRulesetsMap[urlKey]
              : null;
          if (currentSelected !== expectedSelectedRuleset) {
            return true;
          }
        }
        return false;
      };

      const beforeApplySend = createBeforeApplySend({
        tabId: tab.id,
        targetUrl,
        expectedNavGen,
        expectedTabStatus,
        expectedDocumentId,
        expectedDocumentToken,
        yamlContext,
        urlKey,
        expectedSelectedRuleset,
        isLocalStale: isApplyContextStale,
        actionLabel: "適用",
      });

      await tabController.applyRulesetToTab(tab.id, ruleset, targetUrl, {
        beforeSend: beforeApplySend,
        documentId: expectedDocumentId,
        documentToken: expectedDocumentToken,
      });
    } catch (error) {
      await showActionError(error);
    } finally {
      stateStore.endOperation(opToken, ui.syncControlStates);
    }
  };

  const handleRulesetChange = async () => {
    if (!stateStore.isEditingAllowed()) {
      return;
    }
    const requestedName = ui.elements.rulesetSelect.value;
    const opToken = stateStore.beginOperation(ui.syncControlStates);
    if (opToken === null) {
      return;
    }

    ui.clearStatusAndWarning();

    if (state.hasExternalYamlConflict) {
      ui.updateSelectionUi();
      ui.showError(
        "別ウィンドウとの設定競合が未解決のため切り替えを中断しました。「最新設定を読み込む」または「現在の内容で上書き保存」を選択してください。",
        "conflict"
      );
      stateStore.endOperation(opToken, ui.syncControlStates);
      return;
    }

    ui.clearError();
    const yamlText = ui.getEditorValue();
    const parsedConfig = syncConfigFromText(yamlText, { showParseError: true });
    if (!parsedConfig) {
      storageSync.cancelPendingYamlTimer();
      stateStore.endOperation(opToken, ui.syncControlStates);
      return;
    }
    try {
      const capturedTab = captureActiveTabSnapshot();

      const flushedState = await storageSync.flushPendingYamlSave();

      const expectedGeneration = flushedState
        ? normalizeGeneration(flushedState.storageGeneration)
        : state.knownStorageGeneration;
      const expectedRevision = flushedState
        ? normalizeRevision(flushedState.yamlRevision)
        : state.knownYamlRevision;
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
        state.hasExternalYamlConflict ||
        state.isMigrationPending ||
        state.knownStorageGeneration !== expectedGeneration ||
        state.knownYamlRevision !== expectedRevision ||
        ui.getEditorValue() !== yamlText;

      if (isYamlContextStale()) {
        ui.updateSelectionUi();
        ui.showError(
          "切り替え中にYAML設定が変更されたため、切り替えを中断しました。内容を確認のうえ再度実行してください。",
          "conflict"
        );
        return;
      }

      const resolvedTab = await resolveCapturedTab(capturedTab, "切り替え");
      if (!resolvedTab) {
        return;
      }
      const {
        tab,
        expectedNavGen,
        expectedTabStatus,
        expectedDocumentId,
        expectedDocumentToken,
      } = resolvedTab;

      if (isYamlContextStale()) {
        ui.updateSelectionUi();
        ui.showError(
          "切り替え中にYAML設定が変更されたため、切り替えを中断しました。内容を確認のうえ再度実行してください。",
          "conflict"
        );
        return;
      }

      const targetUrl = typeof tab.url === "string" ? tab.url : null;
      const matchedPage = findMatchingPage(parsedConfig.pages, targetUrl);
      if (!matchedPage) {
        ui.updateSelectionUi();
        ui.showError("現在のURLに一致するページ定義がありません。", "tab");
        return;
      }

      const exactRuleset = matchedPage.rulesets.find((rs) => rs.name === requestedName);
      if (!exactRuleset) {
        ui.updateSelectionUi();
        ui.showError(
          "アクティブなタブが変更されたか、選択したルールセットが現在のページ定義に存在しません。",
          "tab"
        );
        return;
      }

      const stillOnTargetBeforeSave = await tabController.verifyTabUrlUnchanged(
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
        await tabController.handleActiveTabChange();
        ui.showError(
          "対象タブのページが再読み込みまたは遷移したため、切り替えをキャンセルしました。",
          "tab"
        );
        return;
      }

      if (isYamlContextStale()) {
        ui.updateSelectionUi();
        ui.showError(
          "切り替え中にYAML設定が変更されたため、切り替えを中断しました。内容を確認のうえ再度実行してください。",
          "conflict"
        );
        return;
      }

      const urlKey = normalizeUrlKey(targetUrl);
      if (urlKey) {
        await storageSync.saveSelectedRulesetImmediate(urlKey, exactRuleset.name, yamlContext);
      }

      const isRulesetContextStale = () => {
        if (isYamlContextStale()) {
          return true;
        }
        if (urlKey) {
          const currentSelected =
            typeof state.selectedRulesetsMap[urlKey] === "string" &&
            state.selectedRulesetsMap[urlKey]
              ? state.selectedRulesetsMap[urlKey]
              : null;
          if (currentSelected !== exactRuleset.name) {
            return true;
          }
        }
        return false;
      };

      const beforeRulesetSend = createBeforeApplySend({
        tabId: tab.id,
        targetUrl,
        expectedNavGen,
        expectedTabStatus,
        expectedDocumentId,
        expectedDocumentToken,
        yamlContext,
        urlKey,
        expectedSelectedRuleset: exactRuleset.name,
        isLocalStale: isRulesetContextStale,
        actionLabel: "切り替え",
      });

      if (capturedTab.tabVersion === tabController.getTabSyncVersion()) {
        ui.updateSelectionUi();
      }
      await tabController.applyRulesetToTab(tab.id, exactRuleset, targetUrl, {
        beforeSend: beforeRulesetSend,
        documentId: expectedDocumentId,
        documentToken: expectedDocumentToken,
      });
    } catch (error) {
      ui.updateSelectionUi();
      await showActionError(error);
    } finally {
      stateStore.endOperation(opToken, ui.syncControlStates);
    }
  };

  const handleClear = async () => {
    if (!stateStore.isEditingAllowed()) {
      return;
    }
    const opToken = stateStore.beginOperation(ui.syncControlStates);
    if (opToken === null) {
      return;
    }

    ui.clearMessages();
    try {
      const startTabId = state.currentTabId;
      const startTabUrl = state.currentTabUrl;
      const startTabNavGen =
        startTabId !== null ? tabController.getTabNavGeneration(startTabId) : null;
      const startTabStatus = state.currentTabStatus;
      const startTabDocumentId = state.currentTabDocumentId;
      const tabVersion = tabController.bumpTabSyncVersion();
      const navSeqAtStart = tabController.getTabNavEventSeq();
      const tab = await tabController.getActiveTab({ allowScriptProbe: true });
      const versionAtResolve = tabController.getTabSyncVersion();
      if (!tab) {
        ui.showError("アクティブなタブが見つかりませんでした。", "tab");
        return;
      }
      const tabAbortReason = tabController.getTabAbortReasonDuringQuery({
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
        await tabController.handleActiveTabChange();
        ui.showError(
          tabAbortReason === "TAB_NAVIGATED"
            ? "対象タブのページが再読み込みまたは遷移したため、クリアをキャンセルしました。"
            : "アクティブなタブが切り替わったため、クリアをキャンセルしました。",
          "tab"
        );
        return;
      }
      const expectedNavGen =
        startTabId !== null ? startTabNavGen : tabController.getTabNavGeneration(tab.id);
      const expectedTabStatus = typeof tab.status === "string" ? tab.status : startTabStatus;
      const expectedDocumentId =
        typeof tab.documentId === "string" && tab.documentId
          ? tab.documentId
          : startTabDocumentId;
      const expectedDocumentToken =
        typeof tab.documentToken === "string" && tab.documentToken ? tab.documentToken : null;
      const targetUrl = typeof tab.url === "string" && tab.url ? tab.url : null;
      tabController.commitTabContext(tab, tabVersion);

      const beforeClearSend = async () => {
        if (targetUrl) {
          const stillOnTarget = await tabController.verifyTabUrlUnchanged(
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
          if (!stillOnTarget) {
            throw tabController.createTabAbortError(
              "対象タブのページが再読み込みまたは遷移したため、クリアをキャンセルしました。"
            );
          }
        } else if (tabController.getTabNavGeneration(tab.id) !== expectedNavGen) {
          throw tabController.createTabAbortError(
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

      const response = await tabController.sendMessageToTab(tab.id, clearMessage, {
        beforeSend: beforeClearSend,
        documentId: expectedDocumentId,
      });

      if (!response || !response.ok) {
        if (response && (response.code === "URL_CHANGED" || response.code === "DOCUMENT_CHANGED")) {
          await tabController.handleActiveTabChange();
        }
        ui.showError((response && response.error) || "クリア処理で不明なエラーが発生しました。", "tab");
        return;
      }

      ui.showStatus("オーバーレイをクリアしました。");
    } catch (error) {
      if (error && error.isTabAbortError) {
        await tabController.handleActiveTabChange();
        ui.showError(error.userMessage, "tab");
      } else {
        ui.showError(tabController.formatTabError(error), "tab");
      }
    } finally {
      stateStore.endOperation(opToken, ui.syncControlStates);
    }
  };

  handleApplyRef = handleApply;

  ui.editor.subscribe((value) => {
    storageSync.scheduleSaveAndSync(value);
  });

  if (ui.elements.editorLabelEl) {
    ui.elements.editorLabelEl.addEventListener("click", () => {
      if (stateStore.isEditingAllowed() && !state.isBusy) {
        ui.editor.focus();
      }
    });
  }

  ui.elements.rulesetSelect.addEventListener("change", handleRulesetChange);
  ui.elements.applyBtn.addEventListener("click", handleApply);
  ui.elements.clearBtn.addEventListener("click", handleClear);

  if (ui.elements.retryLoadBtn) {
    ui.elements.retryLoadBtn.addEventListener("click", recoveryActions.handleRetryLoad);
  }
  if (ui.elements.resetDefaultBtn) {
    ui.elements.resetDefaultBtn.addEventListener("click", recoveryActions.handleShowResetConfirm);
  }
  if (ui.elements.confirmResetBtn) {
    ui.elements.confirmResetBtn.addEventListener("click", recoveryActions.handleConfirmResetDefault);
  }
  if (ui.elements.cancelResetBtn) {
    ui.elements.cancelResetBtn.addEventListener("click", recoveryActions.handleCancelResetConfirm);
  }
  if (ui.elements.migrateLegacyBtn) {
    ui.elements.migrateLegacyBtn.addEventListener("click", recoveryActions.handleMigrateLegacy);
  }
  if (ui.elements.exportLegacyBtn) {
    ui.elements.exportLegacyBtn.addEventListener("click", recoveryActions.handleExportLegacy);
  }
  if (ui.elements.dismissLegacyBtn) {
    ui.elements.dismissLegacyBtn.addEventListener("click", recoveryActions.handleDismissLegacy);
  }
  if (ui.elements.reloadLatestBtn) {
    ui.elements.reloadLatestBtn.addEventListener("click", recoveryActions.handleReloadLatest);
  }
  if (ui.elements.overwriteYamlBtn) {
    ui.elements.overwriteYamlBtn.addEventListener("click", recoveryActions.handleOverwriteYaml);
  }

  tabController.registerListeners();
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener(storageSync.handleStorageChanged);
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
      executeLocalStorageFallback: brokerClient.executeLocalStorageFallback,
      getLastExportedLegacyJson: () => state.lastExportedLegacyJson,
      getEditorAdapter: () => ui.editor,
      getDiagnostics: () => state.currentDiagnostics.slice(),
      canAutoSave: stateStore.canAutoSave,
      canApply: stateStore.canApply,
      isEditingAllowed: stateStore.isEditingAllowed,
      getStateSnapshot: stateStore.getStateSnapshot,
    };
  }

  if (state.editorLoadFailed || state.validationLoadFailed) {
    ui.syncControlStates();
    ui.showError(
      state.editorLoadFailed ? state.editorLoadErrorMessage : state.validationLoadErrorMessage,
      "editor"
    );
  } else {
    storageSync.restoreInitialState();
  }
})();
