"use strict";

(() => {
  const createTabAbortError = (userMessage, code = "TAB_NAVIGATED") => {
    const err = new Error(userMessage);
    err.isTabAbortError = true;
    err.code = code;
    err.userMessage = userMessage;
    return err;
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

  const createTabController = ({
    chromeApi,
    storageApi,
    stateStore,
    ui,
    flushPendingStorageForTabSync,
  }) => {
    const { isPlainObject } = storageApi;
    const { state } = stateStore;

    let tabSyncVersion = 0;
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

    const getTabSyncVersion = () => tabSyncVersion;
    const bumpTabSyncVersion = () => ++tabSyncVersion;
    const getTabNavEventSeq = () => tabNavEventSeq;

    const resolveMainFrameContext = async (tabId, { allowScriptProbe = false } = {}) => {
      if (tabId === undefined || tabId === null) {
        return null;
      }
      if (chromeApi.webNavigation && typeof chromeApi.webNavigation.getFrame === "function") {
        try {
          const frame = await chromeApi.webNavigation.getFrame({ tabId, frameId: 0 });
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
        !(chromeApi.webNavigation && typeof chromeApi.webNavigation.getFrame === "function") &&
        chromeApi.scripting &&
        typeof chromeApi.scripting.executeScript === "function"
      ) {
        try {
          const results = await chromeApi.scripting.executeScript({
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
            const url =
              probeResult && typeof probeResult.url === "string" ? probeResult.url : null;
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
      const tabs = await chromeApi.tabs.query({ active: true, lastFocusedWindow: true });
      if (tabs.length > 0 && tabs[0].id !== undefined) {
        tab = tabs[0];
      } else {
        const fallbackTabs = await chromeApi.tabs.query({ active: true, currentWindow: true });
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
      const resolvedDocumentToken =
        mainFrame && mainFrame.documentToken ? mainFrame.documentToken : null;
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
      if (
        tabId === undefined ||
        tabId === null ||
        typeof expectedUrl !== "string" ||
        !expectedUrl
      ) {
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
      if (chromeApi.tabs && typeof chromeApi.tabs.get === "function") {
        freshTab = await chromeApi.tabs.get(tabId).catch(() => null);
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
          chromeApi.webNavigation && typeof chromeApi.webNavigation.getFrame === "function"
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
      state.currentTabId = nextTabId;
      state.currentTabUrl = nextTabUrl;
      state.currentTabStatus = nextTabStatus;
      state.currentTabDocumentId = nextTabDocumentId;
      if (nextTabId !== null && nextTabDocumentId) {
        const prev = latestKnownTabUrlById.get(nextTabId);
        if (prev) {
          prev.documentId = nextTabDocumentId;
        }
      }
      ui.updateSelectionUi();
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

    const handleActiveTabChange = async () => {
      const version = ++tabSyncVersion;
      const waitedBeforeQuery =
        typeof flushPendingStorageForTabSync === "function"
          ? await flushPendingStorageForTabSync()
          : false;
      if (version !== tabSyncVersion) {
        return;
      }
      const tab = await getActiveTab().catch(() => null);
      if (version !== tabSyncVersion) {
        return;
      }
      let waitedAfterQuery = false;
      if (typeof flushPendingStorageForTabSync === "function") {
        const needsAfterFlush = await flushPendingStorageForTabSync({ onlyIfPending: true });
        if (needsAfterFlush) {
          waitedAfterQuery = true;
          if (version !== tabSyncVersion) {
            return;
          }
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
        nextTabId === state.currentTabId &&
        nextTabUrl === state.currentTabUrl &&
        nextTabStatus === state.currentTabStatus &&
        nextTabDocumentId === state.currentTabDocumentId
      ) {
        return;
      }
      state.currentTabId = nextTabId;
      state.currentTabUrl = nextTabUrl;
      state.currentTabStatus = nextTabStatus;
      state.currentTabDocumentId = nextTabDocumentId;
      if (nextTabId !== null && nextTabDocumentId) {
        const prev = latestKnownTabUrlById.get(nextTabId);
        if (prev) {
          prev.documentId = nextTabDocumentId;
        }
      }
      ui.updateSelectionUi();
    };

    const sendMessageToTab = async (tabId, message, { beforeSend, documentId = null } = {}) => {
      const hasPinnedDocumentId = typeof documentId === "string" && documentId.length > 0;
      const sendWithOptionalDocumentId = (targetDocumentId) => {
        if (typeof targetDocumentId === "string" && targetDocumentId) {
          return chromeApi.tabs.sendMessage(tabId, message, { documentId: targetDocumentId });
        }
        return chromeApi.tabs.sendMessage(tabId, message);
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
          injectionResults = await chromeApi.scripting.executeScript({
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
        return await sendWithOptionalDocumentId(
          hasPinnedDocumentId ? documentId : injectedDocumentId
        );
      }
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
        ui.showError((response && response.error) || "描画処理で不明なエラーが発生しました。", "tab");
        return;
      }

      const responseWarnings = Array.isArray(response.warnings) ? response.warnings : [];
      const allWarnings = [...ruleset.warnings, ...responseWarnings];
      ui.showStatus(
        `${ruleset.name} を適用しました（${response.count} 件の要素にオーバーレイを描画）。`
      );
      ui.showWarning(allWarnings.length > 0 ? allWarnings.join("\n") : "");
    };

    const registerListeners = () => {
      if (chromeApi.tabs && chromeApi.tabs.onActivated) {
        chromeApi.tabs.onActivated.addListener(handleActiveTabChange);
      }
      if (chromeApi.tabs && chromeApi.tabs.onUpdated) {
        chromeApi.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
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
              : tabId === state.currentTabId
                ? state.currentTabDocumentId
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
            if (tabId === state.currentTabId) {
              state.currentTabDocumentId = nextTrackedDocId;
            }
            if (hasUrlChange) {
              handleActiveTabChange();
            }
          } else if (tabDocId) {
            if (prevTracked) {
              prevTracked.documentId = tabDocId;
            }
            if (tabId === state.currentTabId) {
              state.currentTabDocumentId = tabDocId;
            }
          }
          if (tabId === state.currentTabId && typeof changeInfo.status === "string") {
            state.currentTabStatus = changeInfo.status;
          }
        });
      }
      if (chromeApi.webNavigation && chromeApi.webNavigation.onCommitted) {
        chromeApi.webNavigation.onCommitted.addListener((details) => {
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
            typeof details.documentId === "string" && details.documentId
              ? details.documentId
              : null;
          const prevTracked = latestKnownTabUrlById.get(details.tabId);
          const prevDocId =
            prevTracked && typeof prevTracked.documentId === "string"
              ? prevTracked.documentId
              : null;
          if (!nextDocId || nextDocId !== prevDocId) {
            bumpTabNavGeneration(details.tabId, nextUrl, nextDocId);
          } else if (prevTracked && nextUrl) {
            prevTracked.url = nextUrl;
          }
          if (details.tabId === state.currentTabId) {
            state.currentTabDocumentId = nextDocId;
          }
        });
      }
      if (chromeApi.tabs && chromeApi.tabs.onRemoved) {
        chromeApi.tabs.onRemoved.addListener((tabId) => {
          tabNavGenerationById.delete(tabId);
          latestKnownTabUrlById.delete(tabId);
        });
      }
      if (chromeApi.windows && chromeApi.windows.onFocusChanged) {
        chromeApi.windows.onFocusChanged.addListener(() => {
          handleActiveTabChange();
        });
      }
    };

    return {
      createTabAbortError,
      formatTabError,
      getTabNavGeneration,
      bumpTabNavGeneration,
      getTabSyncVersion,
      bumpTabSyncVersion,
      getTabNavEventSeq,
      resolveMainFrameContext,
      getActiveTab,
      verifyTabUrlUnchanged,
      commitTabContext,
      getTabAbortReasonDuringQuery,
      handleActiveTabChange,
      sendMessageToTab,
      applyRulesetToTab,
      registerListeners,
    };
  };

  const exported = {
    createTabAbortError,
    formatTabError,
    createTabController,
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
    scope.__webpageAnnotatorTabController = exported;
  }
})();
