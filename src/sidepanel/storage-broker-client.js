"use strict";

(() => {
  const MAX_RECENT_SELF_MUTATIONS = 50;
  const MAX_STORAGE_STATE_FETCH_ATTEMPTS = 10;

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

  const createStorageBrokerClient = ({
    chromeApi,
    storageApi,
    configApi,
    getExternalStorageChangeSeq,
    panelInstanceId = `panel-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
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
      normalizeStorageState,
    } = storageApi;
    const { DEFAULT_YAML, parseAndValidateConfig } = configApi;

    let storageOpChain = Promise.resolve();
    let inFlightStorageOps = 0;
    let mutationSeq = 0;
    const pendingMutations = new Map();
    const recentSelfMutations = new Map();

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

    // バックグラウンド未接続環境（テスト等）向けの同一仕様フォールバック
    const executeLocalStorageFallback = async (message) => {
      const readAll = async () => {
        const raw = await chromeApi.storage.local.get(null);
        return normalizeStorageState(raw);
      };

      const hasValidCas = (msg) =>
        typeof msg.expectedRevision === "number" &&
        Number.isSafeInteger(msg.expectedRevision) &&
        msg.expectedRevision >= 0 &&
        typeof msg.expectedGeneration === "string" &&
        msg.expectedGeneration.length > 0;

      const validateFallbackYaml = (yamlText, { isForceOverwrite = false } = {}) => {
        if (typeof yamlText !== "string") {
          return {
            ok: false,
            code: "INVALID_ARGUMENT",
            error: "YAML文字列が指定されていません。",
          };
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

      // 通常の保存/移行系は CAS・世代管理・リビジョン採番が必要なため、
      // バックグラウンドブローカー不在のフォールバックでは fail-closed にする
      // （read/validation のみローカル実行）。これにより sidepanel/background の
      // 永続化仕様の二重実装ドリフトを防ぐ。
      switch (message.type) {
        case "STORAGE_GET_STATE": {
          const state = await readAll();
          return { ok: true, state };
        }
        case "STORAGE_UPDATE_YAML": {
          if (typeof message.yaml !== "string") {
            return {
              ok: false,
              code: "INVALID_ARGUMENT",
              error: "YAML文字列が指定されていません。",
            };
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
            return {
              ok: false,
              code: "INVALID_ARGUMENT",
              error: "初期化用YAMLが指定されていません。",
            };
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
          return { ...BROKER_UNAVAILABLE_RESPONSE };
        }
        default:
          return { ok: false, code: "UNKNOWN_MESSAGE", error: "未知のストレージ操作です。" };
      }
    };

    const sendStorageRequest = async (message) => {
      if (chromeApi.runtime && typeof chromeApi.runtime.sendMessage === "function") {
        const response = await chromeApi.runtime.sendMessage(message);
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

    const waitForStorageOpChain = async () => {
      await storageOpChain;
    };

    const waitUntilStorageOpChainDrains = async () => {
      let waited = false;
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

    const getInFlightStorageOps = () => inFlightStorageOps;

    const sendTrackedMutation = async (
      buildRequest,
      { createsNewGeneration = false, allowGenerationSync = false } = {}
    ) => {
      const mutationId = createMutationId();
      const meta = {
        seqAtSend: getExternalStorageChangeSeq(),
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
      { knownStorageGeneration, knownYamlRevision, hasExternalYamlConflict, latestRemoteState },
      { allowGenerationChange = false, expectNoConflict = true } = {}
    ) => {
      if (!nextState) {
        return false;
      }
      if (getExternalStorageChangeSeq() !== seqBeforeMutation) {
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

    const fetchLatestStorageStateAndApply = async ({
      onLoaded,
      isStale = () => false,
      loadErrorMessage = "ストレージ状態の読み込みに失敗しました。",
    }) => {
      for (let attempt = 0; attempt < MAX_STORAGE_STATE_FETCH_ATTEMPTS; attempt += 1) {
        const seqBeforeFetch = getExternalStorageChangeSeq();
        const response = await sendStorageRequest({ type: "STORAGE_GET_STATE" });
        if (isStale()) {
          return null;
        }
        if (!response || !response.ok || !response.state) {
          throw createStorageError((response && response.error) || loadErrorMessage);
        }
        // 読込開始〜完了の間に外部変更イベントを受信した場合は、
        // 古いスナップショットで編集可能にせず最新状態を再読込する
        if (getExternalStorageChangeSeq() === seqBeforeFetch) {
          onLoaded(response.state);
          return response;
        }
      }
      throw createStorageError(
        "別ウィンドウでの連続更新により最新設定の読み込みを確定できませんでした。再読み込みしてください。"
      );
    };

    return {
      createStorageError,
      formatBrokerStorageError,
      executeLocalStorageFallback,
      sendStorageRequest,
      enqueueStorageOp,
      waitForStorageOpChain,
      waitUntilStorageOpChainDrains,
      getInFlightStorageOps,
      createMutationId,
      rememberRecentSelfMutation,
      getSelfMutationMeta,
      isSelfMutation,
      consumeSelfMutation,
      markSelfMutationSuperseded,
      sendTrackedMutation,
      isRelevantStorageChange,
      areSelectedRulesetMapsEqual,
      isYamlMutationResponseFresh,
      isStateMigrationPending,
      isBrokerSelectedRulesetMatching,
      isBrokerYamlStateMatching,
      fetchLatestStorageStateAndApply,
    };
  };

  const exported = {
    createStorageError,
    formatBrokerStorageError,
    createStorageBrokerClient,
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
    scope.__webpageAnnotatorStorageBrokerClient = exported;
  }
})();
