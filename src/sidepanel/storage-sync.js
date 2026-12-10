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
  const { STORAGE_STATE_LOADING, STORAGE_STATE_ERROR, STORAGE_STATE_READY } = stateModule;

  const createStorageSync = ({
    win,
    storageApi,
    configApi,
    stateStore,
    ui,
    brokerClient,
    syncConfigFromText,
    tabController,
  }) => {
    const {
      YAML_STORAGE_KEY,
      SELECTED_RULESETS_STORAGE_KEY,
      YAML_REVISION_STORAGE_KEY,
      STORAGE_GENERATION_KEY,
      YAML_MUTATION_ID_STORAGE_KEY,
      LEGACY_MIGRATION_HANDLED_KEY,
      LEGACY_UNMIGRATED_KEYS_KEY,
      LEGACY_STORAGE_KEY,
      LEGACY_STORAGE_PREFIX,
      isPlainObject,
      normalizeRevision,
      normalizeGeneration,
      sanitizeSelectedRulesets,
      sanitizeLegacyUnmigratedKeys,
    } = storageApi;
    const { DEFAULT_YAML, parseAndValidateConfig } = configApi;
    const { state } = stateStore;
    const {
      createStorageError,
      formatBrokerStorageError,
      sendStorageRequest,
      enqueueStorageOp,
      waitForStorageOpChain,
      waitUntilStorageOpChainDrains,
      getInFlightStorageOps,
      getSelfMutationMeta,
      consumeSelfMutation,
      markSelfMutationSuperseded,
      sendTrackedMutation,
      isRelevantStorageChange,
      areSelectedRulesetMapsEqual,
      isYamlMutationResponseFresh,
      isBrokerSelectedRulesetMatching,
      isBrokerYamlStateMatching,
      fetchLatestStorageStateAndApply,
    } = brokerClient;

    let saveTimerId = null;
    let pendingYamlSave = null;

    const cancelPendingYamlTimer = () => {
      if (saveTimerId !== null) {
        win.clearTimeout(saveTimerId);
        saveTimerId = null;
      }
      pendingYamlSave = null;
    };

    const enterConflictState = (remoteState) => {
      cancelPendingYamlTimer();
      state.hasExternalYamlConflict = true;
      state.latestRemoteState = remoteState || null;
      if (remoteState && isPlainObject(remoteState.selectedRulesets)) {
        state.selectedRulesetsMap = sanitizeSelectedRulesets(remoteState.selectedRulesets);
      }
      if (!state.isMigrationPending) {
        syncConfigFromText(ui.getEditorValue(), { showParseError: false });
      } else {
        ui.updateSelectionUi();
      }
      ui.updateConflictBanner();
      ui.showError(ui.getConflictInterruptMessage("上書き"), "conflict");
    };

    const applyLoadedState = (loaded) => {
      state.selectedRulesetsMap = sanitizeSelectedRulesets(loaded.selectedRulesets);
      state.knownYamlRevision = normalizeRevision(loaded.yamlRevision);
      state.knownStorageGeneration = normalizeGeneration(loaded.storageGeneration);
      state.legacyEntries = Array.isArray(loaded.legacyEntries) ? loaded.legacyEntries : [];
      state.legacyMigrationHandled = loaded.legacyMigrationHandled === true;
      state.legacyUnmigratedKeys = state.legacyMigrationHandled
        ? []
        : sanitizeLegacyUnmigratedKeys(loaded.legacyUnmigratedKeys, state.legacyEntries);
      state.hasExternalYamlConflict = false;
      state.latestRemoteState = null;

      const hasStoredYaml = typeof loaded.annotationsYaml === "string";
      const needsMigrationConfirm =
        !hasStoredYaml && !state.legacyMigrationHandled && state.legacyEntries.length > 0;

      state.storageState = STORAGE_STATE_READY;
      state.isMigrationPending = needsMigrationConfirm;

      ui.updateStorageRecoveryBanner();
      ui.updateConflictBanner();
      ui.updateLegacyMigrationBanner();

      if (needsMigrationConfirm) {
        state.lastSyncedYaml = "";
        ui.setEditorValueExternal("");
        state.currentConfig = null;
        state.currentYamlError = null;
        ui.updateSelectionUi();
        return;
      }

      const yamlText = hasStoredYaml ? loaded.annotationsYaml : DEFAULT_YAML;
      state.lastSyncedYaml = yamlText;
      ui.setEditorValueExternal(yamlText);
      syncConfigFromText(yamlText, { showParseError: true });
    };

    const applyOrConflictFromBrokerState = (
      latestState,
      { submittedYaml, actionLabel = "保存", staleMessage = null }
    ) => {
      const latestYaml =
        typeof latestState.annotationsYaml === "string"
          ? latestState.annotationsYaml
          : DEFAULT_YAML;
      const currentEditorValue = ui.getEditorValue();
      const hasLocalUnsavedEdit =
        !state.isMigrationPending &&
        (state.hasExternalYamlConflict ||
          pendingYamlSave !== null ||
          (currentEditorValue !== submittedYaml && currentEditorValue !== latestYaml));

      if (hasLocalUnsavedEdit && currentEditorValue !== latestYaml) {
        enterConflictState(latestState);
        throw createStorageError(ui.getConflictInterruptMessage(actionLabel), "REVISION_CONFLICT", {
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
      const locallyFresh = isYamlMutationResponseFresh(
        nextState,
        seqBeforeMutation,
        {
          knownStorageGeneration: state.knownStorageGeneration,
          knownYamlRevision: state.knownYamlRevision,
          hasExternalYamlConflict: state.hasExternalYamlConflict,
          latestRemoteState: state.latestRemoteState,
        },
        { allowGenerationChange, expectNoConflict }
      );

      let latestState = null;
      await fetchLatestStorageStateAndApply({
        loadErrorMessage: "最新設定の確認に失敗しました。",
        onLoaded: (loaded) => {
          latestState = loaded;
        },
      });

      const latestGen = normalizeGeneration(latestState.storageGeneration);
      const latestRev = normalizeRevision(latestState.yamlRevision);
      const isYamlSuperseded =
        latestGen !== nextGen ||
        latestRev !== nextRev ||
        latestState.annotationsYaml !== submittedYaml;

      if (!isYamlSuperseded && (!state.hasExternalYamlConflict || wasConflictAtStart)) {
        const nextSelectedMap = sanitizeSelectedRulesets(latestState.selectedRulesets);
        const selectionMapChanged = !areSelectedRulesetMapsEqual(
          state.selectedRulesetsMap,
          nextSelectedMap
        );
        state.knownStorageGeneration = latestGen;
        state.knownYamlRevision = latestRev;
        state.lastSyncedYaml = submittedYaml;
        state.selectedRulesetsMap = nextSelectedMap;
        state.legacyEntries = Array.isArray(latestState.legacyEntries)
          ? latestState.legacyEntries
          : state.legacyEntries;
        state.legacyMigrationHandled = latestState.legacyMigrationHandled === true;
        state.legacyUnmigratedKeys = state.legacyMigrationHandled
          ? []
          : sanitizeLegacyUnmigratedKeys(latestState.legacyUnmigratedKeys, state.legacyEntries);
        state.hasExternalYamlConflict = false;
        state.latestRemoteState = null;
        if (markLegacyHandled || typeof latestState.annotationsYaml === "string") {
          state.isMigrationPending = false;
        }
        ui.updateLegacyMigrationBanner();
        ui.updateConflictBanner();
        ui.clearError("storage");
        ui.clearError("conflict");
        if (!locallyFresh || selectionMapChanged) {
          ui.updateSelectionUi();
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
          state.hasExternalYamlConflict ? "REVISION_CONFLICT" : "STALE_UPDATE_RESPONSE"
        );
      }

      let latestState = null;
      await enqueueStorageOp(() =>
        fetchLatestStorageStateAndApply({
          loadErrorMessage: "送信前の最新設定の確認に失敗しました。",
          onLoaded: (loaded) => {
            latestState = loaded;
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

      state.selectedRulesetsMap = sanitizeSelectedRulesets(latestState.selectedRulesets);

      if (typeof isLocalStale === "function" && isLocalStale()) {
        throw createStorageError(
          `${actionLabel}中に設定が変更されたため、${actionLabel}を中断しました。内容を確認のうえ再度実行してください。`,
          state.hasExternalYamlConflict ? "REVISION_CONFLICT" : "STALE_UPDATE_RESPONSE"
        );
      }

      return latestState;
    };

    const saveYamlImmediate = (
      value,
      { markLegacyHandled = false, legacyUnmigratedKeys: nextUnmigratedKeys = null } = {}
    ) =>
      enqueueStorageOp(async () => {
        if (state.storageState !== STORAGE_STATE_READY) {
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
        if (state.hasExternalYamlConflict) {
          throw createStorageError(ui.getConflictInterruptMessage("保存"), "REVISION_CONFLICT", {
            latestState: state.latestRemoteState,
          });
        }

        const seqBeforeSave = state.externalStorageChangeSeq;
        let sentMutationId = null;
        let response;
        try {
          response = await sendTrackedMutation((mutationId) => {
            sentMutationId = mutationId;
            const request = {
              type: "STORAGE_UPDATE_YAML",
              yaml: value,
              expectedGeneration: state.knownStorageGeneration,
              expectedRevision: state.knownYamlRevision,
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
              state.externalStorageChangeSeq !== seqBeforeSave ||
              (conflictState &&
                normalizeGeneration(conflictState.storageGeneration) ===
                  state.knownStorageGeneration &&
                normalizeRevision(conflictState.yamlRevision) < state.knownYamlRevision) ||
              (conflictState &&
                state.latestRemoteState &&
                normalizeGeneration(conflictState.storageGeneration) ===
                  normalizeGeneration(state.latestRemoteState.storageGeneration) &&
                normalizeRevision(conflictState.yamlRevision) <
                  normalizeRevision(state.latestRemoteState.yamlRevision));

            if (isConflictResponseStale) {
              let latestState = state.latestRemoteState || conflictState || null;
              try {
                await fetchLatestStorageStateAndApply({
                  loadErrorMessage: "最新設定の読み込みに失敗しました。",
                  onLoaded: (loaded) => {
                    latestState = loaded;
                  },
                });
              } catch (_fetchError) {
                // 取得失敗時は既存状態を維持して巻き戻しを防ぐ
              }
              if (state.hasExternalYamlConflict) {
                if (latestState) {
                  enterConflictState(latestState);
                }
                throw createStorageError(
                  ui.getConflictInterruptMessage("保存"),
                  "REVISION_CONFLICT",
                  { latestState }
                );
              }
              if (latestState) {
                const latestYaml =
                  typeof latestState.annotationsYaml === "string"
                    ? latestState.annotationsYaml
                    : DEFAULT_YAML;
                const hasLocalEdit =
                  !state.isMigrationPending &&
                  (pendingYamlSave !== null || ui.getEditorValue() !== latestYaml);
                if (hasLocalEdit) {
                  enterConflictState(latestState);
                  throw createStorageError(
                    ui.getConflictInterruptMessage("保存"),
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
            throw createStorageError(
              ui.getConflictInterruptMessage("上書き"),
              "REVISION_CONFLICT",
              { latestState: conflictState }
            );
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
        if (state.storageState !== STORAGE_STATE_READY) {
          throw createStorageError(
            "設定の読み込みが完了していないため上書き保存できません。",
            "STORAGE_NOT_READY"
          );
        }
        if (state.isMigrationPending) {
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

        const seqBeforeOverwrite = state.externalStorageChangeSeq;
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
          console.error(
            "[Webpage Annotator] Failed to force overwrite YAML:",
            response && response.error
          );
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
        if (state.storageState !== STORAGE_STATE_READY || state.isMigrationPending) {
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
                onLoaded: (loaded) => {
                  latestState = loaded;
                },
              });
            } catch (_fetchError) {
              // 取得失敗時は応答に含まれた競合状態をフォールバック使用
            }
            if (latestState) {
              applyOrConflictFromBrokerState(latestState, {
                submittedYaml: yamlContext ? yamlContext.expectedYaml : state.lastSyncedYaml,
                actionLabel: "切り替え",
              });
            }
            throw createStorageError(ui.getConflictInterruptMessage("切り替え"), "REVISION_CONFLICT");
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
          onLoaded: (loaded) => {
            latestState = loaded;
            state.selectedRulesetsMap = sanitizeSelectedRulesets(loaded.selectedRulesets);
          },
        });

        const yamlMatches = !yamlContext || isBrokerYamlStateMatching(latestState, yamlContext);
        const selectedRulesetMatches = isBrokerSelectedRulesetMatching(latestState, {
          expectedUrlKey: urlKey,
          expectedSelectedRuleset: rulesetName,
        });

        if (!yamlMatches || !selectedRulesetMatches) {
          applyOrConflictFromBrokerState(latestState, {
            submittedYaml: yamlContext ? yamlContext.expectedYaml : state.lastSyncedYaml,
            actionLabel: "切り替え",
            staleMessage:
              yamlMatches && !selectedRulesetMatches
                ? "別ウィンドウで選択中のルールセットが変更されたため、最新状態を読み込んで切り替えを中断しました。内容を確認のうえ再度実行してください。"
                : null,
          });
        }

        ui.updateSelectionUi();
        ui.clearError("storage");
        return latestState;
      });

    const flushPendingYamlSave = async () => {
      if (pendingYamlSave === null) {
        await waitForStorageOpChain();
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
      if (!stateStore.isEditingAllowed()) {
        return;
      }
      if (state.hasExternalYamlConflict) {
        syncConfigFromText(value, { showParseError: false });
        ui.updateConflictBanner();
        return;
      }
      if (saveTimerId !== null) {
        win.clearTimeout(saveTimerId);
      }
      pendingYamlSave = value;
      saveTimerId = win.setTimeout(() => {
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
          ui.showError(message, kind);
        });
      }, 200);
    };

    const flushPendingStorageForTabSync = async ({ onlyIfPending = false } = {}) => {
      const hasPendingSave =
        stateStore.isEditingAllowed() && !state.hasExternalYamlConflict && pendingYamlSave !== null;
      const hasInFlight = getInFlightStorageOps() > 0;
      if (onlyIfPending && !hasInFlight && !hasPendingSave) {
        return false;
      }
      let waited = hasInFlight;
      if (hasPendingSave) {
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
            ui.showError(message, kind);
          }
        }
      }
      const drained = await waitUntilStorageOpChainDrains();
      return waited || drained;
    };

    const restoreInitialState = async () => {
      const restoreVersion = ++state.restoreSyncVersion;
      cancelPendingYamlTimer();
      state.storageState = STORAGE_STATE_LOADING;
      state.isMigrationPending = false;
      state.hasExternalYamlConflict = false;
      state.latestRemoteState = null;
      ui.updateStorageRecoveryBanner();
      ui.updateLegacyMigrationBanner();
      ui.updateConflictBanner();
      ui.updateSelectionUi();

      const tabVersion = tabController.bumpTabSyncVersion();
      const tabPromise = tabController.getActiveTab().catch((error) => {
        console.error("[Webpage Annotator] Failed to query active tab:", error);
        return null;
      });

      try {
        const loadedResponse = await enqueueStorageOp(() =>
          fetchLatestStorageStateAndApply({
            isStale: () => restoreVersion !== state.restoreSyncVersion,
            loadErrorMessage: "ストレージ状態の読み込みに失敗しました。",
            onLoaded: (loaded) => {
              ui.clearError("storage");
              applyLoadedState(loaded);
            },
          })
        );
        if (!loadedResponse || restoreVersion !== state.restoreSyncVersion) {
          return;
        }
      } catch (error) {
        if (restoreVersion !== state.restoreSyncVersion) {
          return;
        }
        console.error("[Webpage Annotator] Failed to restore state:", error);
        const detail = error && error.message ? error.message : String(error);
        state.storageState = STORAGE_STATE_ERROR;
        state.currentConfig = null;
        state.currentYamlError = null;
        ui.setEditorValueExternal("");
        ui.updateStorageRecoveryBanner(detail);
        ui.updateSelectionUi();
        ui.showError(
          `保存済み設定を読み込めませんでした。再読み込みするか、確認のうえ既定値で初期化してください。\n詳細: ${detail}`,
          "storage"
        );
        return;
      }

      const tab = await tabPromise;
      if (restoreVersion !== state.restoreSyncVersion) {
        return;
      }
      tabController.commitTabContext(tab, tabVersion);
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
          state.externalStorageChangeSeq += 1;
        }

        if (state.storageState !== STORAGE_STATE_READY) {
          return;
        }

        let selectionChanged = false;
        if (Object.prototype.hasOwnProperty.call(changes, SELECTED_RULESETS_STORAGE_KEY)) {
          const nextMap = changes[SELECTED_RULESETS_STORAGE_KEY].newValue;
          state.selectedRulesetsMap = sanitizeSelectedRulesets(nextMap);
          if (state.latestRemoteState) {
            state.latestRemoteState = {
              ...state.latestRemoteState,
              selectedRulesets: state.selectedRulesetsMap,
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
            const nextMap = new Map(state.legacyEntries.map((entry) => [entry.key, entry]));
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
            state.legacyEntries = urlEntries;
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

        const wasMigrationPending = state.isMigrationPending;
        let legacyBannerDirty = legacyEntriesChanged;
        if (!selfMutationMeta && legacyHandledChange) {
          state.legacyMigrationHandled = legacyHandledChange.newValue === true;
          if (state.legacyMigrationHandled) {
            state.legacyUnmigratedKeys = [];
            if (state.isMigrationPending) {
              state.isMigrationPending = false;
              selectionChanged = true;
            }
          }
          legacyBannerDirty = true;
        }
        if (!selfMutationMeta && legacyUnmigratedKeysChange && !state.legacyMigrationHandled) {
          state.legacyUnmigratedKeys = sanitizeLegacyUnmigratedKeys(
            legacyUnmigratedKeysChange.newValue,
            state.legacyEntries
          );
          legacyBannerDirty = true;
        } else if (legacyEntriesChanged && !state.legacyMigrationHandled) {
          state.legacyUnmigratedKeys = sanitizeLegacyUnmigratedKeys(
            state.legacyUnmigratedKeys,
            state.legacyEntries
          );
        }
        if (legacyBannerDirty) {
          ui.updateLegacyMigrationBanner();
        }

        if (yamlChange || revChange || genChange) {
          const incomingYaml =
            yamlChange && typeof yamlChange.newValue === "string"
              ? yamlChange.newValue
              : state.lastSyncedYaml;
          const incomingRevision =
            revChange && typeof revChange.newValue === "number"
              ? normalizeRevision(revChange.newValue)
              : state.knownYamlRevision;
          const incomingGeneration =
            genChange && typeof genChange.newValue === "string"
              ? normalizeGeneration(genChange.newValue)
              : state.knownStorageGeneration;

          const consumedSelfMeta = consumeSelfMutation(incomingMutationId);
          if (consumedSelfMeta) {
            if (consumedSelfMeta.superseded) {
              if (selectionChanged) {
                ui.updateSelectionUi();
              }
              return;
            }
            const hasNewerExternalChange =
              state.externalStorageChangeSeq !== consumedSelfMeta.seqAtSend;
            const isSameGeneration = incomingGeneration === state.knownStorageGeneration;
            const isStaleGeneration =
              !isSameGeneration &&
              !consumedSelfMeta.createsNewGeneration &&
              !consumedSelfMeta.allowGenerationSync;
            const isOlderRevisionInSameGen =
              isSameGeneration && incomingRevision < state.knownYamlRevision;

            if (!hasNewerExternalChange && !isStaleGeneration && !isOlderRevisionInSameGen) {
              state.knownStorageGeneration = incomingGeneration;
              state.knownYamlRevision = incomingRevision;
              if (incomingYaml === ui.getEditorValue()) {
                state.lastSyncedYaml = incomingYaml;
              }
            }
            if (selectionChanged) {
              ui.updateSelectionUi();
            }
            return;
          }

          const isGenerationChanged = incomingGeneration !== state.knownStorageGeneration;
          if (!isGenerationChanged && incomingRevision < state.knownYamlRevision) {
            if (selectionChanged) {
              ui.updateSelectionUi();
            }
            return;
          }
          if (state.hasExternalYamlConflict && state.latestRemoteState) {
            const latestRemoteGen = normalizeGeneration(state.latestRemoteState.storageGeneration);
            const latestRemoteRev = normalizeRevision(state.latestRemoteState.yamlRevision);
            if (incomingGeneration === latestRemoteGen && incomingRevision < latestRemoteRev) {
              if (selectionChanged) {
                ui.updateSelectionUi();
              }
              return;
            }
          }

          const isNewerRevision = incomingRevision > state.knownYamlRevision;
          const isDifferentYaml =
            yamlChange &&
            typeof yamlChange.newValue === "string" &&
            incomingYaml !== state.lastSyncedYaml;

          if (isGenerationChanged || isNewerRevision || isDifferentYaml) {
            if (wasMigrationPending && yamlChange && typeof yamlChange.newValue === "string") {
              state.isMigrationPending = false;
              ui.updateLegacyMigrationBanner();
              state.knownStorageGeneration = incomingGeneration;
              state.knownYamlRevision = incomingRevision;
              state.lastSyncedYaml = incomingYaml;
              ui.setEditorValueExternal(incomingYaml);
              state.hasExternalYamlConflict = false;
              state.latestRemoteState = null;
              ui.updateConflictBanner();
              ui.clearError("conflict");
              syncConfigFromText(incomingYaml, { showParseError: true });
              return;
            }

            const currentEditorValue = ui.getEditorValue();
            const hasLocalEdits =
              currentEditorValue !== state.lastSyncedYaml || pendingYamlSave !== null;
            if (!hasLocalEdits) {
              state.knownStorageGeneration = incomingGeneration;
              state.knownYamlRevision = incomingRevision;
              state.lastSyncedYaml = incomingYaml;
              ui.setEditorValueExternal(incomingYaml);
              state.hasExternalYamlConflict = false;
              state.latestRemoteState = null;
              ui.updateConflictBanner();
              ui.clearError("conflict");
              syncConfigFromText(incomingYaml, { showParseError: true });
              return;
            }

            if (incomingYaml === currentEditorValue && !isGenerationChanged) {
              state.knownStorageGeneration = incomingGeneration;
              state.knownYamlRevision = incomingRevision;
              state.lastSyncedYaml = incomingYaml;
              state.hasExternalYamlConflict = false;
              state.latestRemoteState = null;
              ui.updateConflictBanner();
              ui.clearError("conflict");
              selectionChanged = true;
            } else {
              enterConflictState({
                annotationsYaml: incomingYaml,
                yamlRevision: incomingRevision,
                storageGeneration: incomingGeneration,
                selectedRulesets: state.selectedRulesetsMap,
              });
              return;
            }
          }
        } else if (wasMigrationPending && !state.isMigrationPending && !ui.getEditorValue()) {
          // 防御的フォールバック: 万が一 legacyMigrationHandled のみ届いた場合でも空のまま編集可能にしない
          state.lastSyncedYaml = DEFAULT_YAML;
          ui.setEditorValueExternal(DEFAULT_YAML);
          syncConfigFromText(DEFAULT_YAML, { showParseError: true });
          return;
        }

        if (selectionChanged) {
          ui.updateSelectionUi();
        }
      } catch (error) {
        console.error("[Webpage Annotator] Error handling storage change:", error);
      }
    };

    return {
      cancelPendingYamlTimer,
      enterConflictState,
      applyLoadedState,
      verifyBrokerYamlStateBeforeSend,
      saveYamlImmediate,
      forceOverwriteYamlImmediate,
      saveSelectedRulesetImmediate,
      flushPendingYamlSave,
      scheduleSaveAndSync,
      flushPendingStorageForTabSync,
      restoreInitialState,
      handleStorageChanged,
    };
  };

  const exported = {
    createStorageSync,
  };

  if (scope) {
    scope.__webpageAnnotatorStorageSync = exported;
  }
})();
