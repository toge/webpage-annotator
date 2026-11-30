"use strict";

(() => {
  const YAML_STORAGE_KEY = "annotationsYaml";
  const SELECTED_RULESETS_STORAGE_KEY = "selectedRulesets";
  const PLACEHOLDER_UNMATCHED = "一致するページなし";
  const PLACEHOLDER_YAML_ERROR = "YAMLエラー";
  const PLACEHOLDER_EMPTY_RULESET = "—";

  const configApi = window.__webpageAnnotatorConfig;
  if (!configApi) {
    throw new Error("config.js の読み込みに失敗しました。");
  }

  const {
    DEFAULT_YAML,
    parseAndValidateConfig,
    normalizeUrlKey,
    findMatchingPage,
    resolveSelectedRuleset,
  } = configApi;

  const currentPageNameEl = document.getElementById("current-page-name");
  const currentRulesetNameEl = document.getElementById("current-ruleset-name");
  const rulesetSelect = document.getElementById("ruleset-select");
  const yamlInput = document.getElementById("yaml-input");
  const applyBtn = document.getElementById("apply-btn");
  const clearBtn = document.getElementById("clear-btn");
  const statusBox = document.getElementById("status-message");
  const errorBox = document.getElementById("error-message");

  let currentConfig = null;
  let currentYamlError = null;
  let currentTabUrl = null;
  let currentMatchedPage = null;
  let currentSelectedRuleset = null;
  let selectedRulesetsMap = {};
  let showingYamlParseError = false;
  let isBusy = false;

  let saveTimerId = null;
  let pendingYamlSave = null;
  let saveChain = Promise.resolve();
  let syncSeq = 0;

  const setBoxMessage = (box, text, type) => {
    if (!text) {
      box.textContent = "";
      box.className = "message-box";
      return;
    }
    box.textContent = text;
    box.className = `message-box visible ${type}`;
  };

  const clearMessages = () => {
    showingYamlParseError = false;
    setBoxMessage(statusBox, "", "");
    setBoxMessage(errorBox, "", "");
  };

  const showStatus = (text) => {
    setBoxMessage(statusBox, text, "success");
  };

  const showError = (text) => {
    setBoxMessage(errorBox, text, "error");
  };

  const showWarning = (text) => {
    setBoxMessage(errorBox, text, "warning");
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
    rulesetSelect.disabled = true;
  };

  const updateSelectionUi = () => {
    if (currentYamlError) {
      currentMatchedPage = null;
      currentSelectedRuleset = null;
      currentPageNameEl.textContent = PLACEHOLDER_YAML_ERROR;
      currentRulesetNameEl.textContent = PLACEHOLDER_EMPTY_RULESET;
      setPlaceholderSelect(PLACEHOLDER_YAML_ERROR);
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
    rulesetSelect.disabled = isBusy || !selectedRuleset;
  };

  const syncConfigFromText = (yamlText, { showParseError = false } = {}) => {
    try {
      currentConfig = parseAndValidateConfig(yamlText);
      currentYamlError = null;
      if (showingYamlParseError) {
        showingYamlParseError = false;
        setBoxMessage(errorBox, "", "");
      }
      updateSelectionUi();
      return currentConfig;
    } catch (error) {
      currentConfig = null;
      currentYamlError = error && error.message ? error.message : String(error);
      updateSelectionUi();
      if (showParseError) {
        showingYamlParseError = true;
        showError(currentYamlError);
      }
      return null;
    }
  };

  const enqueueStorageSet = (items, errorLogLabel, userErrorMessage) => {
    saveChain = saveChain.then(async () => {
      try {
        await chrome.storage.local.set(items);
      } catch (error) {
        console.error(`[Webpage Annotator] ${errorLogLabel}:`, error);
        showingYamlParseError = false;
        showError(userErrorMessage);
      }
    });
    return saveChain;
  };

  const saveYamlImmediate = (value) =>
    enqueueStorageSet(
      { [YAML_STORAGE_KEY]: value },
      "Failed to save YAML",
      "YAML設定を保存できませんでした。ストレージの空き容量や拡張機能の状態を確認してください。"
    );

  const saveSelectedRulesetsImmediate = (map) =>
    enqueueStorageSet(
      { [SELECTED_RULESETS_STORAGE_KEY]: { ...map } },
      "Failed to save selected rulesets",
      "ルールセットの選択状態を保存できませんでした。ストレージの空き容量や拡張機能の状態を確認してください。"
    );

  const cancelPendingYamlTimer = () => {
    if (saveTimerId !== null) {
      window.clearTimeout(saveTimerId);
      saveTimerId = null;
    }
    pendingYamlSave = null;
  };

  const flushPendingYamlSave = () => {
    if (pendingYamlSave === null) {
      return saveChain;
    }
    const value = pendingYamlSave;
    cancelPendingYamlTimer();
    return saveYamlImmediate(value);
  };

  const scheduleSaveAndSync = (value) => {
    if (saveTimerId !== null) {
      window.clearTimeout(saveTimerId);
    }
    pendingYamlSave = value;
    saveTimerId = window.setTimeout(() => {
      saveTimerId = null;
      pendingYamlSave = null;
      saveYamlImmediate(value);
      syncConfigFromText(value, { showParseError: true });
    }, 200);
  };

  const getActiveTab = async () => {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tabs.length > 0 && tabs[0].id !== undefined) {
      return tabs[0];
    }
    const fallbackTabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (fallbackTabs.length > 0 && fallbackTabs[0].id !== undefined) {
      return fallbackTabs[0];
    }
    return null;
  };

  const handleActiveTabChange = async () => {
    const seq = ++syncSeq;
    const tab = await getActiveTab().catch(() => null);
    if (seq !== syncSeq) {
      return;
    }
    const nextUrl = tab && typeof tab.url === "string" ? tab.url : null;
    if (nextUrl === currentTabUrl) {
      return;
    }
    currentTabUrl = nextUrl;
    updateSelectionUi();
  };

  const restoreInitialState = async () => {
    const seq = ++syncSeq;
    let yamlText = DEFAULT_YAML;
    let storedMap = {};
    try {
      const stored = await chrome.storage.local.get([
        YAML_STORAGE_KEY,
        SELECTED_RULESETS_STORAGE_KEY,
      ]);
      if (typeof stored[YAML_STORAGE_KEY] === "string") {
        yamlText = stored[YAML_STORAGE_KEY];
      }
      const rawMap = stored[SELECTED_RULESETS_STORAGE_KEY];
      if (rawMap && typeof rawMap === "object" && !Array.isArray(rawMap)) {
        storedMap = { ...rawMap };
      }
    } catch (error) {
      console.error("[Webpage Annotator] Failed to restore state:", error);
    }

    selectedRulesetsMap = storedMap;
    yamlInput.value = yamlText;
    syncConfigFromText(yamlText, { showParseError: true });

    const tab = await getActiveTab().catch((error) => {
      console.error("[Webpage Annotator] Failed to query active tab:", error);
      return null;
    });
    if (seq !== syncSeq) {
      return;
    }
    currentTabUrl = tab && typeof tab.url === "string" ? tab.url : null;
    updateSelectionUi();
  };

  const sendMessageToTab = async (tabId, message) => {
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (_initialError) {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["content.js"],
      });
      return await chrome.tabs.sendMessage(tabId, message);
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

  const setBusy = (busy) => {
    isBusy = busy;
    applyBtn.disabled = busy;
    clearBtn.disabled = busy;
    rulesetSelect.disabled = busy || !currentMatchedPage || Boolean(currentYamlError);
  };

  const applyRulesetToTab = async (tabId, ruleset) => {
    const response = await sendMessageToTab(tabId, {
      type: "APPLY_ANNOTATIONS",
      rules: ruleset.rules,
      startNumber: ruleset.startNumber,
      numberingMode: ruleset.numberingMode,
      rounded: ruleset.rounded,
    });

    if (!response || !response.ok) {
      showError((response && response.error) || "描画処理で不明なエラーが発生しました。");
      return;
    }

    const allWarnings = [...ruleset.warnings, ...(response.warnings || [])];
    showStatus(`${ruleset.name} を適用しました（${response.count} 件の要素にオーバーレイを描画）。`);
    if (allWarnings.length > 0) {
      showWarning(allWarnings.join("\n"));
    }
  };

  const handleApply = async () => {
    clearMessages();
    setBusy(true);
    const yamlText = yamlInput.value;
    try {
      const tabResultPromise = getActiveTab().then(
        (tab) => ({ tab }),
        (error) => ({ error })
      );

      cancelPendingYamlTimer();
      await saveYamlImmediate(yamlText);

      const parsedConfig = syncConfigFromText(yamlText, { showParseError: true });
      if (!parsedConfig) {
        return;
      }

      const tabResult = await tabResultPromise;
      if (tabResult.error) {
        throw tabResult.error;
      }
      const tab = tabResult.tab;
      if (!tab) {
        showError("アクティブなタブが見つかりませんでした。");
        return;
      }

      const targetUrl = typeof tab.url === "string" ? tab.url : null;
      if (currentTabUrl === null) {
        currentTabUrl = targetUrl;
      }
      updateSelectionUi();

      const matchedPage = findMatchingPage(parsedConfig.pages, targetUrl);
      if (!matchedPage) {
        showError("現在のURLに一致するページ定義がありません。");
        return;
      }

      const urlKey = normalizeUrlKey(targetUrl);
      const savedName = urlKey ? selectedRulesetsMap[urlKey] : null;
      const ruleset = resolveSelectedRuleset(matchedPage, savedName);
      if (!ruleset) {
        showError("適用できるルールセットがありません。");
        return;
      }

      await applyRulesetToTab(tab.id, ruleset);
    } catch (error) {
      showError(formatTabError(error));
    } finally {
      setBusy(false);
    }
  };

  const handleRulesetChange = async () => {
    const requestedName = rulesetSelect.value;
    clearMessages();
    setBusy(true);
    const yamlText = yamlInput.value;
    try {
      const tabResultPromise = getActiveTab().then(
        (tab) => ({ tab }),
        (error) => ({ error })
      );

      await flushPendingYamlSave();

      const parsedConfig = syncConfigFromText(yamlText, { showParseError: true });
      if (!parsedConfig) {
        return;
      }

      const tabResult = await tabResultPromise;
      if (tabResult.error) {
        throw tabResult.error;
      }
      const tab = tabResult.tab;
      if (!tab) {
        showError("アクティブなタブが見つかりませんでした。");
        return;
      }

      const targetUrl = typeof tab.url === "string" ? tab.url : null;
      if (currentTabUrl === null) {
        currentTabUrl = targetUrl;
      }

      const matchedPage = findMatchingPage(parsedConfig.pages, targetUrl);
      if (!matchedPage) {
        updateSelectionUi();
        showError("現在のURLに一致するページ定義がありません。");
        return;
      }

      const ruleset = resolveSelectedRuleset(matchedPage, requestedName);
      if (!ruleset) {
        updateSelectionUi();
        showError("適用できるルールセットがありません。");
        return;
      }

      const urlKey = normalizeUrlKey(targetUrl);
      if (urlKey) {
        selectedRulesetsMap = {
          ...selectedRulesetsMap,
          [urlKey]: ruleset.name,
        };
        await saveSelectedRulesetsImmediate(selectedRulesetsMap);
      }

      updateSelectionUi();
      await applyRulesetToTab(tab.id, ruleset);
    } catch (error) {
      showError(formatTabError(error));
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    clearMessages();
    setBusy(true);
    try {
      const tab = await getActiveTab();
      if (!tab) {
        showError("アクティブなタブが見つかりませんでした。");
        return;
      }

      const response = await sendMessageToTab(tab.id, {
        type: "CLEAR_ANNOTATIONS",
      });

      if (!response || !response.ok) {
        showError((response && response.error) || "クリア処理で不明なエラーが発生しました。");
        return;
      }

      showStatus("オーバーレイをクリアしました。");
    } catch (error) {
      showError(formatTabError(error));
    } finally {
      setBusy(false);
    }
  };

  yamlInput.addEventListener("input", () => {
    scheduleSaveAndSync(yamlInput.value);
  });

  yamlInput.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      handleApply();
    }
  });

  rulesetSelect.addEventListener("change", handleRulesetChange);
  applyBtn.addEventListener("click", handleApply);
  clearBtn.addEventListener("click", handleClear);

  if (chrome.tabs.onActivated) {
    chrome.tabs.onActivated.addListener(handleActiveTabChange);
  }
  if (chrome.tabs.onUpdated) {
    chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
      if (changeInfo.url) {
        handleActiveTabChange();
      }
    });
  }

  if (typeof window !== "undefined") {
    window.__webpageAnnotatorSidepanel = {
      YAML_STORAGE_KEY,
      SELECTED_RULESETS_STORAGE_KEY,
      parseAndValidateConfig,
      normalizeUrlKey,
      findMatchingPage,
      resolveSelectedRuleset,
    };
  }

  restoreInitialState();
})();
