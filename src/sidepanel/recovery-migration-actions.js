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
  const { STORAGE_STATE_ERROR, STORAGE_STATE_READY } = stateModule;

  const createRecoveryMigrationActions = ({
    doc,
    storageApi,
    configApi,
    stateStore,
    ui,
    brokerClient,
    storageSync,
    tabController,
    syncConfigFromText,
  }) => {
    const { normalizeRevision, normalizeGeneration } = storageApi;
    const { DEFAULT_YAML, buildLegacyExportPayload, migrateLegacyConfigs } = configApi;
    const { state } = stateStore;
    const {
      createStorageError,
      formatBrokerStorageError,
      enqueueStorageOp,
      markSelfMutationSuperseded,
      sendTrackedMutation,
      fetchLatestStorageStateAndApply,
    } = brokerClient;

    const handleRetryLoad = async () => {
      const opToken = stateStore.beginOperation(ui.syncControlStates);
      if (opToken === null) {
        return;
      }
      ui.clearMessages();
      try {
        await storageSync.restoreInitialState();
      } finally {
        stateStore.endOperation(opToken, ui.syncControlStates);
      }
    };

    const handleShowResetConfirm = () => {
      if (state.storageState !== STORAGE_STATE_ERROR || state.isBusy) {
        return;
      }
      ui.setResetConfirmVisible(true);
    };

    const handleCancelResetConfirm = () => {
      ui.setResetConfirmVisible(false);
    };

    const handleConfirmResetDefault = async () => {
      if (state.storageState !== STORAGE_STATE_ERROR) {
        return;
      }
      const opToken = stateStore.beginOperation(ui.syncControlStates);
      if (opToken === null) {
        return;
      }
      ui.clearMessages();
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
              onLoaded: (loaded) => {
                latestState = loaded;
                storageSync.applyLoadedState(loaded);
              },
            });
          } catch (fetchError) {
            if (resetMutationId) {
              markSelfMutationSuperseded(resetMutationId);
            }
            state.storageState = STORAGE_STATE_ERROR;
            state.currentConfig = null;
            state.currentYamlError = null;
            ui.setEditorValueExternal("");
            const detail =
              fetchError && fetchError.userMessage
                ? fetchError.userMessage
                : fetchError && fetchError.message
                  ? fetchError.message
                  : String(fetchError);
            ui.updateStorageRecoveryBanner(detail);
            ui.updateSelectionUi();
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
        const tabVersion = tabController.bumpTabSyncVersion();
        const tab = await tabController.getActiveTab().catch(() => null);
        tabController.commitTabContext(tab, tabVersion);
        if (resetResult && resetResult.wasSuperseded) {
          ui.showStatus("既定値で初期化した後、別ウィンドウで更新された最新設定を同期しました。");
        } else {
          ui.showStatus("既定値で初期化しました。");
        }
      } catch (error) {
        const message =
          error && error.userMessage
            ? error.userMessage
            : "既定値での初期化に失敗しました。";
        ui.showError(message, "storage");
      } finally {
        stateStore.endOperation(opToken, ui.syncControlStates);
      }
    };

    const handleExportLegacy = () => {
      const targetEntries = stateStore.getBannerLegacyEntries();
      if (state.storageState !== STORAGE_STATE_READY || targetEntries.length === 0 || state.isBusy) {
        return;
      }
      const payload = buildLegacyExportPayload(targetEntries);
      const jsonText = JSON.stringify(payload, null, 2);
      state.lastExportedLegacyJson = jsonText;

      if (
        typeof Blob === "function" &&
        typeof URL !== "undefined" &&
        typeof URL.createObjectURL === "function" &&
        doc &&
        typeof doc.createElement === "function"
      ) {
        try {
          const blob = new Blob([jsonText], { type: "application/json" });
          const objectUrl = URL.createObjectURL(blob);
          const anchor = doc.createElement("a");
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

      const label = state.isMigrationPending ? "旧設定" : "未移行の旧設定";
      ui.showStatus(`${label}（${targetEntries.length} 件）を JSON 形式でエクスポートしました。`);
    };

    const handleMigrateLegacy = async () => {
      const isPartialRetry = !state.isMigrationPending && stateStore.hasUnmigratedLegacyEntries();
      if (
        state.storageState !== STORAGE_STATE_READY ||
        (!state.isMigrationPending && !isPartialRetry)
      ) {
        return;
      }
      if (state.hasExternalYamlConflict) {
        ui.showError(
          "別ウィンドウとの設定競合が未解決のため移行を中断しました。「最新設定を読み込む」または「現在の内容で上書き保存」を選択してください。",
          "conflict"
        );
        return;
      }
      const opToken = stateStore.beginOperation(ui.syncControlStates);
      if (opToken === null) {
        return;
      }
      ui.clearMessages();
      try {
        const targetEntries = isPartialRetry
          ? stateStore.getUnmigratedLegacyEntries()
          : state.legacyEntries;
        if (isPartialRetry) {
          storageSync.cancelPendingYamlTimer();
        }
        const migrated = migrateLegacyConfigs(
          targetEntries,
          isPartialRetry ? { existingYaml: ui.getEditorValue() } : undefined
        );
        const failedKeys = Array.isArray(migrated.failedEntries)
          ? migrated.failedEntries
              .map((item) => (item && typeof item.key === "string" ? item.key : ""))
              .filter(Boolean)
          : [];
        const hasRemainingFailures = failedKeys.length > 0;

        await storageSync.saveYamlImmediate(migrated.yamlText, {
          markLegacyHandled: !hasRemainingFailures,
          legacyUnmigratedKeys: failedKeys,
        });
        ui.setEditorValueExternal(migrated.yamlText);
        syncConfigFromText(migrated.yamlText, { showParseError: true });
        if (hasRemainingFailures) {
          ui.showStatus(
            `旧設定から ${migrated.migratedCount} 件のページ設定を新形式へ移行しました（未移行 ${failedKeys.length} 件が残っています）。`
          );
        } else {
          ui.showStatus(
            `旧設定から ${migrated.migratedCount} 件のページ設定を新形式へ移行しました。`
          );
        }
        if (migrated.warnings.length > 0) {
          ui.showWarning(migrated.warnings.join("\n"));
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
        ui.showError(message, kind);
      } finally {
        stateStore.endOperation(opToken, ui.syncControlStates);
      }
    };

    const handleDismissLegacy = async () => {
      const isPartialDismiss =
        !state.isMigrationPending && stateStore.hasUnmigratedLegacyEntries();
      if (
        state.storageState !== STORAGE_STATE_READY ||
        (!state.isMigrationPending && !isPartialDismiss)
      ) {
        return;
      }
      const opToken = stateStore.beginOperation(ui.syncControlStates);
      if (opToken === null) {
        return;
      }
      ui.clearMessages();
      try {
        if (isPartialDismiss) {
          await storageSync.flushPendingYamlSave();
        }
        const result = await enqueueStorageOp(async () => {
          let dismissMutationId = null;
          const response = await sendTrackedMutation((mutationId) => {
            dismissMutationId = mutationId;
            return {
              type: "STORAGE_DISMISS_LEGACY",
              defaultYaml: DEFAULT_YAML,
              expectedGeneration: state.knownStorageGeneration,
              expectedRevision: state.knownYamlRevision,
              mutationId,
            };
          });
          const isConflict = Boolean(
            response && response.code === "REVISION_CONFLICT" && response.state
          );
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
            onLoaded: (loaded) => {
              latestState = loaded;
              storageSync.applyLoadedState(loaded);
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
          ui.showStatus("別ウィンドウで更新された最新設定を同期しました。");
          return;
        }
        if (isPartialDismiss) {
          ui.showStatus("未移行の旧設定通知を閉じました（旧設定データは保持されています）。");
        } else {
          ui.showStatus("移行をスキップし、既定値で開始しました（旧設定データは保持されています）。");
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
        ui.showError(message, kind);
      } finally {
        stateStore.endOperation(opToken, ui.syncControlStates);
      }
    };

    const handleReloadLatest = async () => {
      if (state.storageState !== STORAGE_STATE_READY || !state.hasExternalYamlConflict) {
        return;
      }
      const opToken = stateStore.beginOperation(ui.syncControlStates);
      if (opToken === null) {
        return;
      }
      ui.clearMessages();
      try {
        await enqueueStorageOp(() =>
          fetchLatestStorageStateAndApply({
            loadErrorMessage: "最新設定の読み込みに失敗しました。",
            onLoaded: (loaded) => {
              storageSync.applyLoadedState(loaded);
            },
          })
        );
        ui.showStatus("別ウィンドウで更新された最新設定を読み込みました。");
      } catch (error) {
        const message =
          error && error.userMessage
            ? error.userMessage
            : error && error.message
              ? error.message
              : "最新設定の読み込みに失敗しました。";
        ui.showError(message, "storage");
      } finally {
        stateStore.endOperation(opToken, ui.syncControlStates);
      }
    };

    const handleOverwriteYaml = async () => {
      if (state.storageState !== STORAGE_STATE_READY || !state.hasExternalYamlConflict) {
        return;
      }
      if (state.isMigrationPending) {
        ui.syncControlStates();
        ui.showError(
          "旧設定の移行確認中は空の内容で上書き保存できません。「最新設定を読み込む」を選択して最新状態を読み込んでください。",
          "conflict"
        );
        return;
      }
      const opToken = stateStore.beginOperation(ui.syncControlStates);
      if (opToken === null) {
        return;
      }
      ui.clearStatusAndWarning();
      ui.clearError();
      try {
        storageSync.cancelPendingYamlTimer();
        const yamlText = ui.getEditorValue();
        const parsedConfig = syncConfigFromText(yamlText, { showParseError: true });
        if (!parsedConfig) {
          ui.updateConflictBanner();
          return;
        }
        await storageSync.forceOverwriteYamlImmediate(yamlText);
        ui.showStatus("現在の内容で上書き保存しました。");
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
        ui.showError(message, kind);
      } finally {
        stateStore.endOperation(opToken, ui.syncControlStates);
      }
    };

    return {
      handleRetryLoad,
      handleShowResetConfirm,
      handleCancelResetConfirm,
      handleConfirmResetDefault,
      handleExportLegacy,
      handleMigrateLegacy,
      handleDismissLegacy,
      handleReloadLatest,
      handleOverwriteYaml,
    };
  };

  const exported = {
    createRecoveryMigrationActions,
  };

  if (scope) {
    scope.__webpageAnnotatorRecoveryMigrationActions = exported;
  }
})();
