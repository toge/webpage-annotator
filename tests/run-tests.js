"use strict";

const GLib = imports.gi.GLib;

const PROJECT_ROOT = GLib.get_current_dir();

const readTextFile = (relativePath) => {
  const fullPath = GLib.build_filenamev([PROJECT_ROOT, relativePath]);
  const [ok, bytes] = GLib.file_get_contents(fullPath);
  if (!ok) {
    throw new Error(`ファイルの読み込みに失敗しました: ${fullPath}`);
  }
  return new TextDecoder("utf-8").decode(bytes);
};

const assertEqual = (actual, expected, message) => {
  if (actual !== expected) {
    throw new Error(`${message}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`);
  }
};

const assertDeepEqual = (actual, expected, message) => {
  const actualJson = JSON.stringify(actual);
  const expectedJson = JSON.stringify(expected);
  if (actualJson !== expectedJson) {
    throw new Error(`${message}\n  expected: ${expectedJson}\n  actual:   ${actualJson}`);
  }
};

const assertThrows = (fn, expectedSubstring, message) => {
  let threw = false;
  try {
    fn();
  } catch (error) {
    threw = true;
    const errorMessage = error && error.message ? error.message : String(error);
    if (expectedSubstring && !errorMessage.includes(expectedSubstring)) {
      throw new Error(
        `${message}\n  expected error to include: ${JSON.stringify(expectedSubstring)}\n  actual error: ${JSON.stringify(errorMessage)}`
      );
    }
  }
  if (!threw) {
    throw new Error(`${message}\n  expected function to throw, but it did not`);
  }
};

class MockElement {
  constructor(tagName, options = {}) {
    this.tagName = String(tagName).toUpperCase();
    this.id = options.id || "";
    this.attributes = new Map();
    this.style = {};
    this.dataset = {};
    this.children = [];
    this.parentNode = null;
    this.textContent = "";
    this.value = "";
    this.className = "";
    this.disabled = false;
    this._listeners = new Map();
    this._rect = options.rect || { left: 20, top: 40, width: 100, height: 24 };
    this._computedDisplay = options.display || "block";
    this._isConnected = Boolean(options.connected);
    this._selectors = new Set(options.selectors || []);
  }

  get isConnected() {
    if (this._isConnected) {
      return true;
    }
    return this.parentNode ? this.parentNode.isConnected : false;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === "id") {
      this.id = String(value);
    }
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  get firstChild() {
    return this.children.length > 0 ? this.children[0] : null;
  }

  get options() {
    return this.children.filter((child) => child.tagName === "OPTION");
  }

  appendChild(child) {
    if (child instanceof MockDocumentFragment) {
      for (const fragChild of child.children) {
        fragChild.parentNode = this;
        this.children.push(fragChild);
      }
      child.children = [];
      return child;
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove() {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) {
        this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    }
    this._isConnected = false;
  }

  closest(selector) {
    if (selector === '[data-webpage-annotator-overlay="true"]') {
      let current = this;
      while (current) {
        if (current.getAttribute && current.getAttribute("data-webpage-annotator-overlay") === "true") {
          return current;
        }
        current = current.parentNode;
      }
    }
    return null;
  }

  getBoundingClientRect() {
    return this._rect;
  }

  addEventListener(type, listener) {
    if (!this._listeners.has(type)) {
      this._listeners.set(type, []);
    }
    this._listeners.get(type).push(listener);
  }

  removeEventListener(type, listener) {
    const handlers = this._listeners.get(type);
    if (!handlers) {
      return;
    }
    const idx = handlers.indexOf(listener);
    if (idx >= 0) {
      handlers.splice(idx, 1);
    }
  }

  focus() {
    this._focused = true;
  }

  dispatchEvent(type, event = {}) {
    const handlers = [...(this._listeners.get(type) || [])];
    for (const handler of handlers) {
      handler(event);
    }
  }

  querySelectorAllByAttr(attrName) {
    const results = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child.getAttribute && child.getAttribute(attrName) !== null) {
          results.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return results;
  }
}

class MockDocumentFragment {
  constructor() {
    this.children = [];
  }

  appendChild(child) {
    child.parentNode = null;
    this.children.push(child);
    return child;
  }

  querySelector(selector) {
    if (!selector || selector.includes("[invalid") || selector.includes(">>>")) {
      throw new Error(`Invalid selector: ${selector}`);
    }
    return null;
  }
}

const loadJsYaml = () => {
  const source = readTextFile("lib/js-yaml.min.js");
  const sandboxWindow = {};
  const fn = new Function("window", "self", "globalThis", `${source}\nreturn window.jsyaml;`);
  const jsyaml = fn(sandboxWindow, sandboxWindow, sandboxWindow);
  if (!jsyaml || typeof jsyaml.load !== "function") {
    throw new Error("js-yaml のロードに失敗しました");
  }
  return jsyaml;
};

let cachedValidationBundle = null;
const loadValidationBundle = () => {
  if (cachedValidationBundle) {
    return cachedValidationBundle;
  }
  const source = readTextFile("lib/validation.bundle.js");
  const sandboxGlobal = {};
  const fn = new Function("globalThis", "window", "self", `${source}\nreturn globalThis.__webpageAnnotatorValidation;`);
  const bundle = fn(sandboxGlobal, undefined, sandboxGlobal);
  if (!bundle || !bundle.yaml || typeof bundle.validateSchema !== "function") {
    throw new Error("validation.bundle.js のロードに失敗しました");
  }
  cachedValidationBundle = bundle;
  return bundle;
};

const CONFIG_MODULE_PATHS = [
  "src/config/yaml-ast.js",
  "src/config/url-matching.js",
  "src/config/schema-diagnostics.js",
  "src/config/diagnostics.js",
  "src/config/legacy-migration.js",
];

const SIDEPANEL_MODULE_PATHS = [
  "src/sidepanel/state.js",
  "src/sidepanel/ui.js",
  "src/sidepanel/storage-broker-client.js",
  "src/sidepanel/tab-controller.js",
  "src/sidepanel/storage-sync.js",
  "src/sidepanel/recovery-migration-actions.js",
];

const loadConfigModulesIntoWindow = (mockWindow, mockDocument, mockCSS) => {
  for (const relPath of CONFIG_MODULE_PATHS) {
    const modSource = readTextFile(relPath);
    const modFn = new Function("window", "document", "CSS", modSource);
    modFn(mockWindow, mockDocument, mockCSS);
  }
};

const loadSidepanelModulesIntoWindow = (mockWindow, mockDocument, mockCSS, mockChrome) => {
  for (const relPath of SIDEPANEL_MODULE_PATHS) {
    const modSource = readTextFile(relPath);
    const modFn = new Function("window", "document", "CSS", "chrome", modSource);
    modFn(mockWindow, mockDocument, mockCSS, mockChrome);
  }
};

const createConfigEnv = (jsyaml, options = {}) => {
  const mockWindow = { jsyaml };
  if (options.disableValidationBundle !== true) {
    mockWindow.__webpageAnnotatorValidation = options.validationBundle || loadValidationBundle();
  }
  const mockDocument =
    options.document !== undefined
      ? options.document
      : {
          createDocumentFragment: () => new MockDocumentFragment(),
          createElement: (tag) => new MockElement(tag),
        };
  const mockCSS =
    options.CSS !== undefined
      ? options.CSS
      : {
          supports: (_prop, value) => /^#[0-9a-fA-F]{3,6}$/.test(value) || value === "red" || value === "blue",
        };

  if (options.disableStorageUtils !== true) {
    const storageSource = readTextFile("src/storage-utils.js");
    const storageFn = new Function("window", "document", storageSource);
    storageFn(mockWindow, mockDocument);
    loadConfigModulesIntoWindow(mockWindow, mockDocument, mockCSS);
  }

  const source = readTextFile("config.js");
  const fn = new Function("window", "document", "CSS", source);
  fn(mockWindow, mockDocument, mockCSS);

  return {
    window: mockWindow,
    config: mockWindow.__webpageAnnotatorConfig,
  };
};

const createSharedStorageHub = (options = {}) => {
  const storageData = { ...(options.storageData || {}) };
  const storageSets = options.storageSets || [];
  let storageGetError = options.storageGetError || null;
  let storageSetError = options.storageSetError || null;
  const storageGetGate = options.storageGetGate;
  const storageSetGate = options.storageSetGate;

  const createEvent = () => {
    const listeners = [];
    return {
      addListener: (listener) => listeners.push(listener),
      fire: (...args) => {
        for (const listener of [...listeners]) {
          listener(...args);
        }
      },
    };
  };

  const onChanged = createEvent();
  const runtimeOnMessage = createEvent();
  let suppressOnChanged = false;
  const deferredOnChangedEvents = [];

  const storageLocal = {
    get: async (keys) => {
      const getErr = typeof storageGetError === "function" ? storageGetError(keys) : storageGetError;
      if (getErr) {
        throw new Error(getErr);
      }
      if (storageGetGate) {
        await storageGetGate(keys);
      }
      if (keys === null || keys === undefined) {
        return { ...storageData };
      }
      const keyList = Array.isArray(keys) ? keys : [keys];
      const result = {};
      for (const key of keyList) {
        if (Object.prototype.hasOwnProperty.call(storageData, key)) {
          result[key] = storageData[key];
        }
      }
      return result;
    },
    set: async (items) => {
      const setErr = typeof storageSetError === "function" ? storageSetError(items) : storageSetError;
      if (setErr) {
        throw new Error(setErr);
      }
      if (storageSetGate) {
        await storageSetGate(items);
      }
      const changes = {};
      for (const [key, value] of Object.entries(items)) {
        const oldValue = Object.prototype.hasOwnProperty.call(storageData, key)
          ? storageData[key]
          : undefined;
        storageData[key] = value;
        changes[key] = { oldValue, newValue: value };
      }
      storageSets.push(items);
      if (suppressOnChanged) {
        deferredOnChangedEvents.push([changes, "local"]);
      } else {
        onChanged.fire(changes, "local");
      }
    },
  };

  const bgChrome = {
    storage: {
      local: storageLocal,
      onChanged,
    },
    sidePanel: {
      setPanelBehavior: async () => {},
    },
    runtime: {
      onInstalled: createEvent(),
      onStartup: createEvent(),
      onMessage: runtimeOnMessage,
    },
  };

  const bgGlobal = {};
  const bgSource = readTextFile("background.js");
  if (options.disableImportScripts === true) {
    // importScripts自体が使えない環境を再現する。共有ストレージユーティリティは
    // テスト側で事前ロード済みにして渡せる（disableStorageUtils で欠落も再現可能）。
    if (options.disableStorageUtils !== true) {
      const storageSource = readTextFile("src/storage-utils.js");
      const storageFn = new Function("globalThis", "self", storageSource);
      storageFn(bgGlobal, bgGlobal);
    }
    const bgFn = new Function("chrome", "globalThis", bgSource);
    bgFn(bgChrome, bgGlobal);
  } else {
    const bgImportScripts = (...paths) => {
      for (const relPath of paths) {
        const normalized = String(relPath).replace(/^\.\//, "");
        if (normalized === "lib/js-yaml.min.js") {
          bgGlobal.jsyaml = options.jsyaml || jsyaml;
        } else if (normalized === "lib/validation.bundle.js") {
          if (options.disableValidationBundle !== true) {
            bgGlobal.__webpageAnnotatorValidation =
              options.validationBundle || loadValidationBundle();
          }
        } else {
          const scriptSource = readTextFile(normalized);
          const scriptFn = new Function("globalThis", "self", scriptSource);
          scriptFn(bgGlobal, bgGlobal);
        }
      }
    };
    const bgFn = new Function("chrome", "globalThis", "importScripts", bgSource);
    bgFn(bgChrome, bgGlobal, bgImportScripts);
  }

  const sendRuntimeMessage = (message) =>
    new Promise((resolve) => {
      let responded = false;
      runtimeOnMessage.fire(message, {}, (response) => {
        if (!responded) {
          responded = true;
          resolve(response);
        }
      });
    });

  return {
    storageData,
    storageSets,
    storageLocal,
    onChanged,
    sendRuntimeMessage,
    background: bgGlobal.__webpageAnnotatorBackground,
    setSuppressOnChanged: (suppressed) => {
      suppressOnChanged = Boolean(suppressed);
    },
    flushDeferredOnChanged: () => {
      const pending = deferredOnChangedEvents.splice(0, deferredOnChangedEvents.length);
      for (const [changes, area] of pending) {
        onChanged.fire(changes, area);
      }
    },
    setStorageGetError: (err) => {
      storageGetError = err;
    },
    setStorageSetError: (err) => {
      storageSetError = err;
    },
  };
};

const createSidepanelEnv = (
  jsyaml,
  sentMessages = [],
  tabResponse = { ok: true, count: 2, warnings: [] },
  options = {}
) => {
  const elements = {
    "current-page-name": new MockElement("span", { id: "current-page-name", connected: true }),
    "current-ruleset-name": new MockElement("span", { id: "current-ruleset-name", connected: true }),
    "ruleset-select": new MockElement("select", { id: "ruleset-select", connected: true }),
    "yaml-editor-label": new MockElement("div", { id: "yaml-editor-label", connected: true }),
    "yaml-input": new MockElement("textarea", { id: "yaml-input", connected: true }),
    "diagnostics-summary": new MockElement("section", { id: "diagnostics-summary", connected: true }),
    "apply-btn": new MockElement("button", { id: "apply-btn", connected: true }),
    "clear-btn": new MockElement("button", { id: "clear-btn", connected: true }),
    "status-message": new MockElement("div", { id: "status-message", connected: true }),
    "warning-message": new MockElement("div", { id: "warning-message", connected: true }),
    "error-message": new MockElement("div", { id: "error-message", connected: true }),
    "storage-recovery-banner": new MockElement("section", { id: "storage-recovery-banner", connected: true }),
    "storage-recovery-message": new MockElement("p", { id: "storage-recovery-message", connected: true }),
    "retry-load-btn": new MockElement("button", { id: "retry-load-btn", connected: true }),
    "reset-default-btn": new MockElement("button", { id: "reset-default-btn", connected: true }),
    "reset-confirm-area": new MockElement("div", { id: "reset-confirm-area", connected: true }),
    "confirm-reset-btn": new MockElement("button", { id: "confirm-reset-btn", connected: true }),
    "cancel-reset-btn": new MockElement("button", { id: "cancel-reset-btn", connected: true }),
    "legacy-migration-banner": new MockElement("section", { id: "legacy-migration-banner", connected: true }),
    "legacy-migration-message": new MockElement("p", { id: "legacy-migration-message", connected: true }),
    "migrate-legacy-btn": new MockElement("button", { id: "migrate-legacy-btn", connected: true }),
    "export-legacy-btn": new MockElement("button", { id: "export-legacy-btn", connected: true }),
    "dismiss-legacy-btn": new MockElement("button", { id: "dismiss-legacy-btn", connected: true }),
    "conflict-banner": new MockElement("section", { id: "conflict-banner", connected: true }),
    "conflict-message": new MockElement("p", { id: "conflict-message", connected: true }),
    "reload-latest-btn": new MockElement("button", { id: "reload-latest-btn", connected: true }),
    "overwrite-yaml-btn": new MockElement("button", { id: "overwrite-yaml-btn", connected: true }),
  };

  const timers = new Map();
  let nextTimerId = 1;

  const mockWindow = {
    jsyaml,
    setTimeout: (callback) => {
      const id = nextTimerId++;
      timers.set(id, callback);
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
  };
  if (typeof options.matchMedia === "function") {
    mockWindow.matchMedia = options.matchMedia;
  }

  const runTimers = () => {
    const callbacks = [...timers.values()];
    timers.clear();
    for (const callback of callbacks) {
      callback();
    }
  };

  const mockDocument = {
    getElementById: (id) => elements[id] || null,
    createDocumentFragment: () => new MockDocumentFragment(),
    createElement: (tag) => new MockElement(tag),
  };

  const mockCSS = {
    supports: (_prop, value) => /^#[0-9a-fA-F]{3,6}$/.test(value) || value === "red" || value === "blue",
  };

  const hub = options.sharedHub || createSharedStorageHub(options);
  const tabQueryGate = options.tabQueryGate;
  let activeTabUrl = options.tabUrl !== undefined ? options.tabUrl : "https://example.com/";
  let activeTabId = options.tabId !== undefined ? options.tabId : 101;
  let nextDocSeq = 0;
  const createDefaultDocId = (tabId) => {
    nextDocSeq += 1;
    return `doc-${tabId}-${nextDocSeq}`;
  };
  const makeTabRecord = (id, url, extra = {}) => {
    const docId =
      extra.documentId !== undefined
        ? extra.documentId
        : createDefaultDocId(id);
    const rec = {
      id,
      url,
      documentId: docId,
      documentToken: extra.documentToken || `token-${docId}`,
    };
    if (extra.status !== undefined) {
      rec.status = extra.status;
    }
    return rec;
  };
  // 実 Chrome と同様、chrome.tabs.Tab / tabs.onUpdated には documentId を含めない
  const toChromeTab = (rec) => {
    const tabObj = { id: rec.id, url: rec.url };
    if (rec.status !== undefined) {
      tabObj.status = rec.status;
    }
    return tabObj;
  };
  const tabsById = new Map([
    [
      activeTabId,
      makeTabRecord(activeTabId, activeTabUrl, {
        status: options.tabStatus,
        documentId: options.tabDocumentId,
      }),
    ],
  ]);

  const createChromeEvent = () => {
    const listeners = [];
    return {
      addListener: (listener) => listeners.push(listener),
      fire: (...args) => {
        for (const listener of listeners) {
          listener(...args);
        }
      },
    };
  };
  const tabEvents = {
    onActivated: createChromeEvent(),
    onUpdated: createChromeEvent(),
    onRemoved: createChromeEvent(),
  };
  const webNavigationEvents = {
    onCommitted: createChromeEvent(),
  };

  const mockChrome = {
    storage: {
      local: hub.storageLocal,
      onChanged: hub.onChanged,
    },
    runtime:
      options.useDirectStorageFallback === true
        ? {}
        : {
            sendMessage: async (message) => {
              const response = await hub.sendRuntimeMessage(message);
              if (options.runtimeResponseGate) {
                await options.runtimeResponseGate(message, response);
              }
              return response;
            },
          },
    tabs: {
      query: async () => {
        if (tabQueryGate) {
          await tabQueryGate();
        }
        if (options.tabQueryError) {
          throw new Error(options.tabQueryError);
        }
        const rec = tabsById.get(activeTabId);
        return [rec ? toChromeTab(rec) : { id: activeTabId, url: activeTabUrl }];
      },
      get: async (tabId) => {
        if (!tabsById.has(tabId)) {
          throw new Error(`No tab with id: ${tabId}`);
        }
        return toChromeTab(tabsById.get(tabId));
      },
      sendMessage: async (tabId, message, msgOptions) => {
        if (typeof options.beforeTabSendMessage === "function") {
          await options.beforeTabSendMessage(tabId, message, msgOptions);
        }
        if (options.enforceDocumentId === true && msgOptions && msgOptions.documentId) {
          const rec = tabsById.get(tabId);
          if (!rec || rec.documentId !== msgOptions.documentId) {
            throw new Error("Could not establish connection. Receiving end does not exist.");
          }
        }
        sentMessages.push(
          msgOptions !== undefined ? { tabId, message, options: msgOptions } : { tabId, message }
        );
        return typeof tabResponse === "function" ? tabResponse(tabId, message, msgOptions) : tabResponse;
      },
      onActivated: tabEvents.onActivated,
      onUpdated: tabEvents.onUpdated,
      onRemoved: tabEvents.onRemoved,
    },
    scripting: {
      executeScript: async (details) => {
        if (typeof options.executeScript === "function") {
          return await options.executeScript(details);
        }
        const tabId = details && details.target ? details.target.tabId : null;
        const rec = tabsById.get(tabId);
        if (!rec) {
          throw new Error(`No tab with id: ${tabId}`);
        }
        if (
          details &&
          details.target &&
          Array.isArray(details.target.documentIds) &&
          !details.target.documentIds.includes(rec.documentId)
        ) {
          throw new Error(`No document with id: ${details.target.documentIds[0]}`);
        }
        if (details && typeof details.func === "function") {
          return [
            {
              frameId: 0,
              documentId: rec.documentId,
              result: {
                url: rec.url,
                documentToken: rec.documentToken,
              },
            },
          ];
        }
        return [{ frameId: 0, documentId: rec.documentId, result: null }];
      },
    },
  };
  if (options.disableWebNavigation !== true) {
    mockChrome.webNavigation = {
      getFrame: async (details) => {
        if (typeof options.getFrame === "function") {
          return await options.getFrame(details);
        }
        if (!details || details.frameId !== 0) {
          return null;
        }
        const rec = tabsById.get(details.tabId);
        if (!rec) {
          return null;
        }
        return {
          tabId: rec.id,
          frameId: 0,
          url: rec.url,
          documentId: rec.documentId,
        };
      },
      onCommitted: webNavigationEvents.onCommitted,
    };
  }

  if (options.disableValidationBundle !== true) {
    mockWindow.__webpageAnnotatorValidation = options.validationBundle || loadValidationBundle();
  }

  const storageSource = readTextFile("src/storage-utils.js");
  const storageFn = new Function("window", "document", storageSource);
  storageFn(mockWindow, mockDocument);

  loadConfigModulesIntoWindow(mockWindow, mockDocument, mockCSS);

  const configSource = readTextFile("config.js");
  const configFn = new Function("window", "document", "CSS", configSource);
  configFn(mockWindow, mockDocument, mockCSS);

  if (options.editorApi !== undefined) {
    mockWindow.__webpageAnnotatorEditor = options.editorApi;
  } else if (options.disableEditorBundle !== true) {
    const editorAdapterSource = readTextFile("src/editor/textarea-editor-adapter.js");
    const editorAdapterFn = new Function("window", "document", editorAdapterSource);
    editorAdapterFn(mockWindow, mockDocument);
  }

  loadSidepanelModulesIntoWindow(mockWindow, mockDocument, mockCSS, mockChrome);

  const source = readTextFile("sidepanel.js");
  const fn = new Function("window", "document", "CSS", "chrome", source);
  fn(mockWindow, mockDocument, mockCSS, mockChrome);

  return {
    window: mockWindow,
    elements,
    hub,
    storageData: hub.storageData,
    storageSets: hub.storageSets,
    tabEvents,
    webNavigationEvents,
    getTabDocumentId: (tabId = activeTabId) => {
      const rec = tabsById.get(tabId);
      return rec ? rec.documentId : null;
    },
    setTabUrl: (url, id = activeTabId, extra = {}) => {
      activeTabUrl = url;
      activeTabId = id;
      const prev = tabsById.get(id) || {};
      tabsById.set(
        id,
        makeTabRecord(id, url, {
          status: extra.status !== undefined ? extra.status : prev.status,
          documentId: extra.documentId !== undefined ? extra.documentId : prev.documentId,
          documentToken: extra.documentToken,
        })
      );
    },
    navigateTab: (
      tabId,
      newUrl,
      { fireEvent = true, fireWebNavigationEvent = true, status, documentId, documentToken } = {}
    ) => {
      const prev = tabsById.get(tabId) || {};
      const nextDocId = documentId !== undefined ? documentId : createDefaultDocId(tabId);
      const nextRec = makeTabRecord(tabId, newUrl, {
        status: status !== undefined ? status : prev.status,
        documentId: nextDocId,
        documentToken,
      });
      tabsById.set(tabId, nextRec);
      if (tabId === activeTabId) {
        activeTabUrl = newUrl;
      }
      if (fireEvent) {
        if (fireWebNavigationEvent && options.disableWebNavigation !== true) {
          webNavigationEvents.onCommitted.fire({
            tabId,
            frameId: 0,
            url: newUrl,
            documentId: nextRec.documentId,
          });
        }
        const changeInfo = { url: newUrl };
        if (status !== undefined) {
          changeInfo.status = status;
        }
        tabEvents.onUpdated.fire(tabId, changeInfo, toChromeTab(nextRec));
      }
    },
    reloadTab: (
      tabId,
      { fireEvent = true, fireWebNavigationEvent = true, completeAfter = true, documentId, documentToken } = {}
    ) => {
      const prev = tabsById.get(tabId) || { id: tabId, url: activeTabUrl };
      const nextDocId = documentId !== undefined ? documentId : createDefaultDocId(tabId);
      const loadingRec = makeTabRecord(tabId, prev.url, {
        status: "loading",
        documentId: nextDocId,
        documentToken,
      });
      tabsById.set(tabId, loadingRec);
      if (fireEvent) {
        tabEvents.onUpdated.fire(tabId, { status: "loading" }, toChromeTab(loadingRec));
        if (fireWebNavigationEvent && options.disableWebNavigation !== true) {
          webNavigationEvents.onCommitted.fire({
            tabId,
            frameId: 0,
            url: loadingRec.url,
            documentId: loadingRec.documentId,
          });
        }
      }
      if (completeAfter) {
        const completeRec = makeTabRecord(tabId, prev.url, {
          status: "complete",
          documentId: nextDocId,
          documentToken: loadingRec.documentToken,
        });
        tabsById.set(tabId, completeRec);
        if (fireEvent) {
          tabEvents.onUpdated.fire(tabId, { status: "complete" }, toChromeTab(completeRec));
        }
      }
    },
    runTimers,
    config: mockWindow.__webpageAnnotatorConfig,
    sidepanel: mockWindow.__webpageAnnotatorSidepanel,
  };
};

const createContentEnv = (pageElements = [], options = {}) => {
  const body = new MockElement("body", { connected: true });
  for (const el of pageElements) {
    body.appendChild(el);
  }

  let messageListener = null;

  const mockWindow = {
    location: options.href !== undefined ? { href: options.href } : undefined,
    innerHeight: options.innerHeight !== undefined ? options.innerHeight : 800,
    getComputedStyle: (el) => ({ display: el._computedDisplay || "block" }),
    requestAnimationFrame: (cb) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const findById = (node, id) => {
    if (node.id === id) {
      return node;
    }
    for (const child of node.children) {
      const found = findById(child, id);
      if (found) {
        return found;
      }
    }
    return null;
  };

  const mockDocument = {
    body,
    getElementById: (id) => findById(body, id),
    createElement: (tag) => new MockElement(tag),
    createDocumentFragment: () => new MockDocumentFragment(),
    querySelectorAll: (selector) => {
      if (selector.includes("[invalid")) {
        throw new Error(`Invalid selector: ${selector}`);
      }
      return pageElements.filter((el) => el._selectors.has(selector));
    },
  };

  const mockChrome = {
    runtime: {
      onMessage: {
        addListener: (listener) => {
          messageListener = listener;
        },
      },
    },
  };

  const source = readTextFile("content.js");
  const fn = new Function("window", "document", "Element", "chrome", source);
  fn(mockWindow, mockDocument, MockElement, mockChrome);

  return {
    window: mockWindow,
    document: mockDocument,
    engine: mockWindow.__webpageAnnotatorEngine,
    dispatchMessage: (message) => {
      let response = null;
      messageListener(message, {}, (res) => {
        response = res;
      });
      return response;
    },
  };
};

const flushMicrotasks = () => {
  const loop = new GLib.MainLoop(null, false);
  GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    loop.quit();
    return GLib.SOURCE_REMOVE;
  });
  loop.run();
};

const tests = [];
const test = (name, fn) => {
  tests.push({ name, fn });
};

const jsyaml = loadJsYaml();

// --- config.js: parseAndValidateConfig / matching / selection ---

const makeSinglePageYaml = ({
  versionLine = 'version: "1.0"',
  pageLines = [],
  rulesetLines = [],
  rulesLines = ['          - selector: "a"'],
} = {}) =>
  [
    ...(versionLine !== null ? [versionLine] : []),
    "pages:",
    '  - name: "テストページ"',
    '    url_pattern: "https://example\\\\.com/area"',
    ...pageLines,
    "    rulesets:",
    '      - name: "画面構成説明"',
    ...rulesetLines,
    "        rules:",
    ...rulesLines,
  ].join("\n");

test("config: DEFAULT_YAML がエラー・警告なしで正常にパースでき複数ルールセットを持つ", () => {
  const { config } = createConfigEnv(jsyaml);
  assertEqual(config.SUPPORTED_VERSION, "1.0", "SUPPORTED_VERSION は '1.0' であるべき");
  const parsed = config.parseAndValidateConfig(config.DEFAULT_YAML);
  assertEqual(parsed.version, "1.0", "version は '1.0' であるべき");
  assertEqual(parsed.pages.length >= 1, true, "pages は 1 件以上あるべき");
  assertEqual(parsed.pages[0].rulesets.length >= 2, true, "デフォルトページは 2 件以上の rulesets を持つべき");
  for (const rs of parsed.pages[0].rulesets) {
    assertEqual(rs.warnings.length, 0, `DEFAULT_YAML の ${rs.name} に警告はないべき`);
  }
});

test("config: version は文字列 '1.0' とクォートなし数値 1.0 をともに '1.0' として受理する", () => {
  const { config } = createConfigEnv(jsyaml);
  const resStr = config.parseAndValidateConfig(makeSinglePageYaml({ versionLine: 'version: "1.0"' }));
  assertEqual(resStr.version, "1.0", "文字列 '1.0' が受理されるべき");

  const resNum = config.parseAndValidateConfig(makeSinglePageYaml({ versionLine: "version: 1.0" }));
  assertEqual(resNum.version, "1.0", "数値 1.0 が '1.0' として受理されるべき");
});

for (const [label, versionLine] of [
  ["未指定", null],
  ["null", "version:"],
  ["文字列 '2.0'", 'version: "2.0"'],
  ["文字列 '1'", 'version: "1"'],
  ["数値 2", "version: 2"],
  ["数値 1.1", "version: 1.1"],
  ["真偽値 true", "version: true"],
  ["配列", 'version: ["1.0"]'],
  ["オブジェクト", "version: {}"],
]) {
  test(`config: 不正な version (${label}) はエラーで中断する`, () => {
    const { config } = createConfigEnv(jsyaml);
    assertThrows(
      () => config.parseAndValidateConfig(makeSinglePageYaml({ versionLine })),
      '\'version\' には "1.0" を指定してください。',
      `不正な version (${label}) はエラーを投げるべき`
    );
  });
}

test("config: pages 未指定・非配列・空配列・非オブジェクトはエラーで中断する", () => {
  const { config } = createConfigEnv(jsyaml);
  assertThrows(
    () => config.parseAndValidateConfig('version: "1.0"\n'),
    "'pages' は配列で指定してください。",
    "pages 未指定はエラーであるべき"
  );
  assertThrows(
    () => config.parseAndValidateConfig('version: "1.0"\npages: {}\n'),
    "'pages' は配列で指定してください。",
    "pages 非配列はエラーであるべき"
  );
  assertThrows(
    () => config.parseAndValidateConfig('version: "1.0"\npages: []\n'),
    "'pages' には 1 件以上のページ定義を指定してください。",
    "pages 空配列はエラーであるべき"
  );
  assertThrows(
    () => config.parseAndValidateConfig('version: "1.0"\npages:\n  - "invalid"\n'),
    "ページ #1: オブジェクトで指定してください。",
    "page 非オブジェクトはエラーであるべき"
  );
});

test("config: page の name・url_pattern の必須チェックと正規表現検証", () => {
  const { config } = createConfigEnv(jsyaml);
  assertThrows(
    () =>
      config.parseAndValidateConfig(
        'version: "1.0"\npages:\n  - name: "   "\n    url_pattern: ".*"\n    rulesets:\n      - name: "rs"\n        rules:\n          - selector: "a"\n'
      ),
    "ページ #1: 'name' は空でない文字列で指定してください。",
    "空白のみの page name はエラーであるべき"
  );
  assertThrows(
    () =>
      config.parseAndValidateConfig(
        'version: "1.0"\npages:\n  - name: "一覧"\n    url_pattern: ""\n    rulesets:\n      - name: "rs"\n        rules:\n          - selector: "a"\n'
      ),
    'ページ "一覧": \'url_pattern\' は空でない文字列で指定してください。',
    "空の url_pattern はエラーであるべき"
  );
  assertThrows(
    () =>
      config.parseAndValidateConfig(
        'version: "1.0"\npages:\n  - name: "一覧"\n    url_pattern_type: "regex"\n    url_pattern: "[unclosed"\n    rulesets:\n      - name: "rs"\n        rules:\n          - selector: "a"\n'
      ),
    'ページ "一覧": \'url_pattern\' の正規表現が不正です',
    "不正な正規表現 url_pattern はエラーであるべき"
  );
});

test("config: rulesets の必須チェック・同一ページ内重複エラー・別ページ同名許可", () => {
  const { config } = createConfigEnv(jsyaml);
  assertThrows(
    () =>
      config.parseAndValidateConfig(
        'version: "1.0"\npages:\n  - name: "一覧"\n    url_pattern: ".*"\n    rulesets: []\n'
      ),
    'ページ "一覧": \'rulesets\' には 1 件以上のルールセットを指定してください。',
    "空の rulesets はエラーであるべき"
  );
  assertThrows(
    () =>
      config.parseAndValidateConfig(
        [
          'version: "1.0"',
          "pages:",
          '  - name: "一覧"',
          '    url_pattern: ".*"',
          "    rulesets:",
          '      - name: "画面構成"',
          "        rules:",
          '          - selector: "a"',
          '      - name: " 画面構成 "',
          "        rules:",
          '          - selector: "button"',
        ].join("\n")
      ),
    'ページ "一覧": ルールセット名 "画面構成" が重複しています。',
    "同一ページ内でトリム後に一致する ruleset 名は重複エラーであるべき"
  );

  const validMultiPage = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "ページA"',
      '    url_pattern: "/a"',
      "    rulesets:",
      '      - name: "画面構成"',
      "        rules:",
      '          - selector: "a"',
      '  - name: "ページB"',
      '    url_pattern: "/b"',
      "    rulesets:",
      '      - name: "画面構成"',
      "        rules:",
      '          - selector: "button"',
    ].join("\n")
  );
  assertEqual(validMultiPage.pages.length, 2, "別ページ間で同名 ruleset は許容されるべき");
});

test("config: startNumber / numberingMode / rounded は page を既定とし ruleset で個別上書き・null 継承できる", () => {
  const { config } = createConfigEnv(jsyaml);
  const yamlText = [
    'version: "1.0"',
    "pages:",
    '  - name: "デフォルトページ"',
    '    url_pattern: "/default"',
    "    rulesets:",
    '      - name: "既定"',
    "        rules:",
    '          - selector: "a"',
    '  - name: "継承ページ"',
    '    url_pattern: "/area"',
    "    startNumber: 5",
    '    numberingMode: "perRule"',
    "    rounded: true",
    "    rulesets:",
    '      - name: "継承のみ"',
    "        rules:",
    '          - selector: "a"',
    '      - name: "null継承"',
    "        startNumber:",
    "        numberingMode:",
    "        rounded:",
    "        rules:",
    '          - selector: "a"',
    '      - name: "個別上書き"',
    "        startNumber: 0",
    '        numberingMode: "global"',
    "        rounded: false",
    "        rules:",
    '          - selector: "button"',
  ].join("\n");

  const parsed = config.parseAndValidateConfig(yamlText);
  const defaultRs = parsed.pages[0].rulesets[0];
  assertEqual(defaultRs.startNumber, 1, "全体デフォルト startNumber は 1");
  assertEqual(defaultRs.numberingMode, "global", "全体デフォルト numberingMode は global");
  assertEqual(defaultRs.rounded, false, "全体デフォルト rounded は false");

  const [inherited, nullInherited, overridden] = parsed.pages[1].rulesets;
  assertEqual(inherited.startNumber, 5, "page の startNumber が継承されるべき");
  assertEqual(inherited.numberingMode, "perRule", "page の numberingMode が継承されるべき");
  assertEqual(inherited.rounded, true, "page の rounded が継承されるべき");

  assertEqual(nullInherited.startNumber, 5, "ruleset の startNumber: null は page 値を継承するべき");
  assertEqual(nullInherited.numberingMode, "perRule", "ruleset の numberingMode: null は page 値を継承するべき");
  assertEqual(nullInherited.rounded, true, "ruleset の rounded: null は page 値を継承するべき");

  assertEqual(overridden.startNumber, 0, "ruleset の startNumber: 0 で上書きできるべき");
  assertEqual(overridden.numberingMode, "global", "ruleset の numberingMode: global で上書きできるべき");
  assertEqual(overridden.rounded, false, "ruleset の rounded: false で上書きできるべき");
});

test("config: fontSize defaults to 11 and inherits page value when ruleset is omitted or null", () => {
  const { config } = createConfigEnv(jsyaml);
  assertEqual(config.DEFAULT_FONT_SIZE, 11, "DEFAULT_FONT_SIZE は 11 であるべき");

  const yamlText = [
    'version: "1.0"',
    "pages:",
    '  - name: "既定ページ"',
    '    url_pattern: "/default"',
    "    rulesets:",
    '      - name: "未指定ルールセット"',
    "        rules:",
    '          - selector: "a"',
    '  - name: "nullページ"',
    '    url_pattern: "/null"',
    "    fontSize: null",
    "    rulesets:",
    '      - name: "null継承ルールセット"',
    "        fontSize: null",
    "        rules:",
    '          - selector: "a"',
    '  - name: "継承ページ"',
    '    url_pattern: "/inherit"',
    "    fontSize: 16",
    "    rulesets:",
    '      - name: "未指定で継承"',
    "        rules:",
    '          - selector: "a"',
    '      - name: "nullで継承"',
    "        fontSize:",
    "        rules:",
    '          - selector: "a"',
    '      - name: "個別上書き"',
    "        fontSize: 24",
    "        rules:",
    '          - selector: "button"',
  ].join("\n");

  const parsed = config.parseAndValidateConfig(yamlText);
  assertEqual(parsed.pages[0].fontSize, 11, "page 未指定時の fontSize は 11 であるべき");
  assertEqual(parsed.pages[0].rulesets[0].fontSize, 11, "ruleset 未指定時はデフォルト 11 であるべき");

  assertEqual(parsed.pages[1].fontSize, 11, "page fontSize: null 時は 11 へフォールバックするべき");
  assertEqual(parsed.pages[1].rulesets[0].fontSize, 11, "ruleset fontSize: null 時は親 page の 11 を継承するべき");

  assertEqual(parsed.pages[2].fontSize, 16, "page の fontSize: 16 が解決されるべき");
  const [inherited, nullInherited, overridden] = parsed.pages[2].rulesets;
  assertEqual(inherited.fontSize, 16, "ruleset 未指定時は親 page の fontSize を継承するべき");
  assertEqual(nullInherited.fontSize, 16, "ruleset fontSize: null 時は親 page の fontSize を継承するべき");
  assertEqual(overridden.fontSize, 24, "ruleset の fontSize 指定で個別上書きできるべき");
});

test("config: fontSize rejects non-positive non-integers and unsafe values", () => {
  const { config } = createConfigEnv(jsyaml);
  assertEqual(
    config.DEFAULT_YAML.includes("fontSize"),
    false,
    "DEFAULT_YAML には fontSize を含めず既定 11 運用を維持するべき"
  );
  const defaultParsed = config.parseAndValidateConfig(config.DEFAULT_YAML);
  assertEqual(defaultParsed.pages[0].fontSize, 11, "DEFAULT_YAML の page fontSize は 11 であるべき");
  assertEqual(defaultParsed.pages[0].rulesets[0].fontSize, 11, "DEFAULT_YAML の ruleset fontSize は 11 であるべき");

  const validFixtures = [
    ["1", 1],
    ["256", 256],
    ["257", 257],
    ["1000", 1000],
    ["9007199254740991", Number.MAX_SAFE_INTEGER],
  ];
  for (const [literal, expected] of validFixtures) {
    const parsedPage = config.parseAndValidateConfig(
      makeSinglePageYaml({ pageLines: [`    fontSize: ${literal}`] })
    );
    assertEqual(parsedPage.pages[0].fontSize, expected, `page fontSize: ${literal} がそのまま保存されるべき`);
    assertEqual(
      parsedPage.pages[0].rulesets[0].fontSize,
      expected,
      `ruleset へ fontSize: ${literal} がそのまま継承されるべき`
    );

    const parsedRs = config.parseAndValidateConfig(
      makeSinglePageYaml({ rulesetLines: [`        fontSize: ${literal}`] })
    );
    assertEqual(
      parsedRs.pages[0].rulesets[0].fontSize,
      expected,
      `ruleset fontSize: ${literal} がそのまま保存されるべき`
    );
  }

  const invalidFixtures = [
    ['"14"', "数値文字列"],
    ['"14px"', "px付き文字列"],
    ["12.5", "小数"],
    ["0", "0"],
    ["-1", "負数"],
    ["true", "真偽値"],
    ["[]", "配列"],
    ["{}", "オブジェクト"],
    [".nan", "NaN"],
    [".inf", "Infinity"],
    ["-.inf", "-Infinity"],
    ["9007199254740992", "MAX_SAFE_INTEGER + 1"],
  ];

  for (const [literal, desc] of invalidFixtures) {
    assertThrows(
      () => config.parseAndValidateConfig(makeSinglePageYaml({ pageLines: [`    fontSize: ${literal}`] })),
      'ページ "テストページ": \'fontSize\' は 1 以上の安全な整数で指定してください。',
      `page レベルの不正 fontSize (${desc}: ${literal}) はエラーであるべき`
    );
    assertThrows(
      () => config.parseAndValidateConfig(makeSinglePageYaml({ rulesetLines: [`        fontSize: ${literal}`] })),
      'ページ "テストページ" > ルールセット "画面構成説明": \'fontSize\' は 1 以上の安全な整数で指定してください。',
      `ruleset レベルの不正 fontSize (${desc}: ${literal}) はエラーであるべき`
    );
  }
});

test("config: page / ruleset レベルの不正オプションおよび rule の不正 prefix / suffix / text は箇所付きエラーで中断する", () => {
  const { config } = createConfigEnv(jsyaml);
  assertThrows(
    () => config.parseAndValidateConfig(makeSinglePageYaml({ pageLines: ["    startNumber: -1"] })),
    'ページ "テストページ": \'startNumber\' は 0 以上の整数で指定してください。',
    "page レベルの不正 startNumber はエラーであるべき"
  );
  assertThrows(
    () => config.parseAndValidateConfig(makeSinglePageYaml({ rulesetLines: ['        numberingMode: "invalid"'] })),
    'ページ "テストページ" > ルールセット "画面構成説明": \'numberingMode\' は "global" または "perRule" で指定してください。',
    "ruleset レベルの不正 numberingMode はエラーであるべき"
  );
  assertThrows(
    () => config.parseAndValidateConfig(makeSinglePageYaml({ rulesetLines: ['        rounded: "true"'] })),
    'ページ "テストページ" > ルールセット "画面構成説明": \'rounded\' は真偽値（true または false）で指定してください。',
    "ruleset レベルの不正 rounded はエラーであるべき"
  );
  assertThrows(
    () =>
      config.parseAndValidateConfig(
        makeSinglePageYaml({
          rulesLines: ['          - selector: "a"', "            text: 123"],
        })
      ),
    'ページ "テストページ" > ルールセット "画面構成説明" > ルール #1: \'text\' は文字列で指定してください。',
    "rule の不正 text は箇所付きエラーであるべき"
  );
});

test("config: 警告はルールセット単位で分離して保持され別ルールセットへ混入しない", () => {
  const { config } = createConfigEnv(jsyaml);
  const parsed = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "area一覧"',
      '    url_pattern: "/area"',
      "    rulesets:",
      '      - name: "警告あり"',
      "        rules:",
      '          - selector: "[invalid"',
      '          - selector: "a"',
      '            color: "not-a-color"',
      "            padding: -5",
      '      - name: "警告なし"',
      "        rules:",
      '          - selector: "button"',
      '            prefix: " P- "',
      '            suffix: " 件"',
      '            text: ""',
    ].join("\n")
  );
  const [withWarn, clean] = parsed.pages[0].rulesets;
  assertEqual(withWarn.rules.length, 1, "不正セレクタはスキップされるべき");
  assertEqual(withWarn.rules[0].color, "#FF3B30", "不正 color はデフォルトにフォールバックするべき");
  assertEqual(withWarn.rules[0].padding, 0, "不正 padding はデフォルトにフォールバックするべき");
  assertEqual(withWarn.warnings.length, 3, "警告ありルールセットは 3 件の警告を持つべき");
  assertEqual(clean.warnings.length, 0, "別ルールセットには警告が混入しないべき");
  assertEqual(clean.rules[0].prefix, " P- ", "prefix の前後空白が保持されるべき");
  assertEqual(clean.rules[0].suffix, " 件", "suffix の前後空白が保持されるべき");
  assertEqual(clean.rules[0].text, null, "空文字 text は null に正規化されるべき");
});

test("config: normalizeUrlKey はハッシュのみ除去しクエリは保持する", () => {
  const { config } = createConfigEnv(jsyaml);
  assertEqual(
    config.normalizeUrlKey("http://example.com/area?page=2#section"),
    "http://example.com/area?page=2",
    "ハッシュは除去しクエリは保持するべき"
  );
  assertEqual(
    config.normalizeUrlKey("http://example.com/area"),
    "http://example.com/area",
    "ハッシュなしURLはそのまま返るべき"
  );
  assertEqual(config.normalizeUrlKey(""), null, "空文字は null を返すべき");
  assertEqual(config.normalizeUrlKey(null), null, "null は null を返すべき");
  assertEqual(config.normalizeUrlKey(undefined), null, "undefined は null を返すべき");
});

test("config: findMatchingPage は正規表現の完全一致で評価し複数一致時は先頭ページを優先する", () => {
  const { config } = createConfigEnv(jsyaml);
  const parsed = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "area詳細"',
      '    url_pattern_type: "regex"',
      '    url_pattern: "http://.*/area\\\\?mode=detail"',
      "    rulesets:",
      '      - name: "詳細"',
      "        rules:",
      '          - selector: "h1"',
      '  - name: "area共通"',
      '    url_pattern_type: "regex"',
      '    url_pattern: "http://.*/area.*"',
      "    rulesets:",
      '      - name: "共通"',
      "        rules:",
      '          - selector: "a"',
    ].join("\n")
  );

  const detailMatch = config.findMatchingPage(
    parsed.pages,
    "http://localhost:8080/area?mode=detail#top"
  );
  assertEqual(detailMatch && detailMatch.name, "area詳細", "複数マッチ時は先頭ページを優先するべき");

  const commonMatch = config.findMatchingPage(parsed.pages, "http://localhost:8080/area/list");
  assertEqual(commonMatch && commonMatch.name, "area共通", "完全一致で2番目のページにマッチするべき");

  assertEqual(
    config.findMatchingPage(parsed.pages, "https://other.example.com/home"),
    null,
    "未一致時は null を返すべき"
  );
  assertEqual(config.findMatchingPage(parsed.pages, ""), null, "空URL時は null を返すべき");
});

test("config: url_pattern_type defaults to wildcard when omitted or null and supports explicit wildcard and regex", () => {
  const { config } = createConfigEnv(jsyaml);
  assertEqual(config.URL_PATTERN_TYPE_WILDCARD, "wildcard", "URL_PATTERN_TYPE_WILDCARD は 'wildcard' であるべき");
  assertEqual(config.URL_PATTERN_TYPE_REGEX, "regex", "URL_PATTERN_TYPE_REGEX は 'regex' であるべき");
  assertEqual(config.DEFAULT_URL_PATTERN_TYPE, "wildcard", "DEFAULT_URL_PATTERN_TYPE は 'wildcard' であるべき");

  const defaultParsed = config.parseAndValidateConfig(config.DEFAULT_YAML);
  assertEqual(defaultParsed.pages[0].urlPatternType, "wildcard", "DEFAULT_YAML の url_pattern_type は wildcard であるべき");
  assertEqual(defaultParsed.pages[0].urlPattern, "*", "DEFAULT_YAML の url_pattern は '*' であるべき");
  assertEqual(
    config.findMatchingPage(defaultParsed.pages, "http://localhost:8080/area") !== null,
    true,
    "DEFAULT_YAML の wildcard '*' はドットを含まない URL にも一致するべき"
  );

  const yamlText = [
    'version: "1.0"',
    "pages:",
    '  - name: "省略ページ"',
    '    url_pattern: "https://example.com/omitted/*"',
    "    rulesets:",
    '      - name: "rs"',
    "        rules:",
    '          - selector: "a"',
    '  - name: "nullページ"',
    '    url_pattern_type: null',
    '    url_pattern: "https://example.com/null/*"',
    "    rulesets:",
    '      - name: "rs"',
    "        rules:",
    '          - selector: "a"',
    '  - name: "明示wildcardページ"',
    '    url_pattern_type: "wildcard"',
    '    url_pattern: "https://example.com/wild/*"',
    "    rulesets:",
    '      - name: "rs"',
    "        rules:",
    '          - selector: "a"',
    '  - name: "明示regexページ"',
    '    url_pattern_type: "regex"',
    '    url_pattern: "https://example\\\\.com/(area|zone)/[0-9]+"',
    "    rulesets:",
    '      - name: "rs"',
    "        rules:",
    '          - selector: "a"',
  ].join("\n");

  const parsed = config.parseAndValidateConfig(yamlText);
  assertEqual(parsed.pages[0].urlPatternType, "wildcard", "未指定時は wildcard であるべき");
  assertEqual(parsed.pages[1].urlPatternType, "wildcard", "null 指定時は wildcard であるべき");
  assertEqual(parsed.pages[2].urlPatternType, "wildcard", "明示 wildcard が解決されるべき");
  assertEqual(parsed.pages[3].urlPatternType, "regex", "明示 regex が解決されるべき");

  const invalidTypes = [
    ['"glob"', "未許容文字列"],
    ['""', "空文字"],
    ['"Wildcard"', "大文字違い"],
    ['"REGEX"', "大文字REGEX"],
    ["123", "数値"],
    ["true", "真偽値"],
    ["[]", "配列"],
    ["{}", "オブジェクト"],
  ];
  for (const [literal, desc] of invalidTypes) {
    assertThrows(
      () =>
        config.parseAndValidateConfig(
          makeSinglePageYaml({ pageLines: [`    url_pattern_type: ${literal}`] })
        ),
      'ページ "テストページ": \'url_pattern_type\' は "wildcard" または "regex" で指定してください。',
      `不正な url_pattern_type (${desc}: ${literal}) はページ名付きエラーであるべき`
    );
  }
});

test("config: wildcard mode expands only asterisk, escapes regex metacharacters, and is case-sensitive", () => {
  const { config } = createConfigEnv(jsyaml);
  const parsed = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "ユーザー編集"',
      '    url_pattern: "https://example.com/users/*/edit?tab=1"',
      "    rulesets:",
      '      - name: "rs"',
      "        rules:",
      '          - selector: "a"',
      '  - name: "メタ文字リテラル"',
      '    url_pattern_type: "wildcard"',
      '    url_pattern: "https://example.com/a+b(c)[d]{1}|^$\\\\?x=1"',
      "    rulesets:",
      '      - name: "rs"',
      "        rules:",
      '          - selector: "a"',
      '  - name: "未閉じ角括弧リテラル"',
      '    url_pattern: "https://example.com/[unclosed"',
      "    rulesets:",
      '      - name: "rs"',
      "        rules:",
      '          - selector: "a"',
    ].join("\n")
  );

  // * は 0文字以上・/ を含む任意文字列に一致
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/users//edit?tab=1")?.name,
    "ユーザー編集",
    "* は 0 文字に一致するべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/users/123/edit?tab=1")?.name,
    "ユーザー編集",
    "* は通常セグメントに一致するべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/users/org/123/edit?tab=1")?.name,
    "ユーザー編集",
    "* は / を含む複数セグメントに一致するべき"
  );

  // . や ? が正規表現メタ文字として解釈されないこと
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://exampleXcom/users/123/edit?tab=1"),
    null,
    ". はリテラル一致し任意文字にはマッチしないべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/users/123/edittab=1"),
    null,
    "? はリテラル一致し直前文字の省略扱いにならないべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/users/123/editXtab=1"),
    null,
    "? は任意1文字のワイルドカードとして扱われないべき"
  );

  // 大文字・小文字を区別すること
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/Users/123/edit?tab=1"),
    null,
    "wildcard モードは大文字・小文字を区別するべき"
  );

  // 全メタ文字（. ? + ^ $ ( ) [ ] { } | \）がリテラル一致すること
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/a+b(c)[d]{1}|^$\\?x=1")?.name,
    "メタ文字リテラル",
    "すべての正規表現メタ文字がリテラル文字として一致するべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/aaabcd"),
    null,
    "メタ文字が正規表現構文として誤マッチしないべき"
  );

  // 未閉じの [ も wildcard モードではリテラルとして有効
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/[unclosed")?.name,
    "未閉じ角括弧リテラル",
    "wildcard モードでは [unclosed がエラーにならずリテラル一致するべき"
  );
});

test("config: regex mode compiles url_pattern as JavaScript RegExp and rejects invalid syntax", () => {
  const { config } = createConfigEnv(jsyaml);
  const parsed = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "正規表現ページ"',
      '    url_pattern_type: "regex"',
      '    url_pattern: "https://example\\\\.com/(area|zone)/[0-9]+"',
      "    rulesets:",
      '      - name: "rs"',
      "        rules:",
      '          - selector: "a"',
    ].join("\n")
  );

  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/area/42")?.name,
    "正規表現ページ",
    "regex モードで area/42 に一致するべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/zone/999")?.name,
    "正規表現ページ",
    "regex モードで zone/999 に一致するべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/area/abc"),
    null,
    "regex モードで [0-9]+ に一致しない URL は null であるべき"
  );

  assertThrows(
    () =>
      config.parseAndValidateConfig(
        [
          'version: "1.0"',
          "pages:",
          '  - name: "不正正規表現"',
          '    url_pattern_type: "regex"',
          '    url_pattern: "[unclosed"',
          "    rulesets:",
          '      - name: "rs"',
          "        rules:",
          '          - selector: "a"',
        ].join("\n")
      ),
    'ページ "不正正規表現": \'url_pattern\' の正規表現が不正です',
    "regex モードで不正構文の url_pattern はページ名付きエラーであるべき"
  );
});

test("config: catch-all detection is URL pattern type aware", () => {
  const { config } = createConfigEnv(jsyaml);
  assertEqual(typeof config.isCatchAllPattern, "function", "isCatchAllPattern がエクスポートされるべき");

  // wildcard (explicit / omitted / null)
  assertEqual(config.isCatchAllPattern("*", "wildcard"), true, "wildcard '*' は catch-all であるべき");
  assertEqual(config.isCatchAllPattern("**", "wildcard"), true, "wildcard '**' は catch-all であるべき");
  assertEqual(config.isCatchAllPattern("***", "wildcard"), true, "wildcard '***' は catch-all であるべき");
  assertEqual(config.isCatchAllPattern("*"), true, "type 省略の '*' は wildcard catch-all であるべき");
  assertEqual(config.isCatchAllPattern("**", null), true, "type null の '**' は wildcard catch-all であるべき");
  assertEqual(config.isCatchAllPattern("a*b", "wildcard"), false, "wildcard 'a*b' は catch-all ではないべき");
  assertEqual(config.isCatchAllPattern(".*"), false, "type 省略の '.*' は wildcard 扱いであり catch-all ではないべき");
  assertEqual(config.isCatchAllPattern(".*", "wildcard"), false, "wildcard '.*' は catch-all ではないべき");
  assertEqual(config.isCatchAllPattern("^.*$", "wildcard"), false, "wildcard '^.*$' は catch-all ではないべき");

  // regex
  assertEqual(config.isCatchAllPattern(".*", "regex"), true, "regex '.*' は catch-all であるべき");
  assertEqual(config.isCatchAllPattern("^.*$", "regex"), true, "regex '^.*$' は catch-all であるべき");
  assertEqual(config.isCatchAllPattern("^.*", "regex"), true, "regex '^.*' は catch-all であるべき");
  assertEqual(config.isCatchAllPattern("*", "regex"), false, "regex '*' は catch-all ではないべき");
  assertEqual(
    config.isCatchAllPattern("https://example\\.com/.*", "regex"),
    false,
    "特定ホスト付き regex は catch-all ではないべき"
  );
});

test("config: legacy migration emits explicit regex URL pattern type", () => {
  const { config } = createConfigEnv(jsyaml);
  const migrated = config.migrateLegacyConfigs([
    {
      key: "yamlConfig:https://example.com/area",
      url: "https://example.com/area",
      yaml: 'rules:\n  - selector: "button"\n    color: "#007AFF"\n',
    },
    {
      key: "yamlConfig",
      url: null,
      yaml: 'rules:\n  - selector: "a"\n    color: "#FF3B30"\n',
    },
  ]);

  const rawDoc = jsyaml.load(migrated.yamlText);
  assertEqual(rawDoc.pages.length, 2, "URL固有ページと共通ページの2件が生成されるべき");
  assertEqual(
    rawDoc.pages[0].url_pattern_type,
    "regex",
    "URL固有の移行ページは明示的に url_pattern_type: 'regex' を出力するべき"
  );
  assertEqual(
    rawDoc.pages[1].url_pattern_type,
    "regex",
    "共通の移行ページは明示的に url_pattern_type: 'regex' を出力するべき"
  );
  assertEqual(rawDoc.pages[1].url_pattern, ".*", "共通の移行ページは regex catch-all '.*' であるべき");

  const parsed = config.parseAndValidateConfig(migrated.yamlText);
  assertEqual(parsed.pages[0].urlPatternType, "regex", "パース後も URL固有ページは regex であるべき");
  assertEqual(parsed.pages[1].urlPatternType, "regex", "パース後も共通ページは regex であるべき");
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/area#section")?.name,
    "移行: https://example.com/area",
    "移行された URL固有ページがハッシュ除外URLに完全一致するべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/area?x=1")?.name,
    "移行された共通設定",
    "異なるクエリ付きURLはURL固有ページに一致せず共通ページへフォールバックするべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "http://localhost:8080/other")?.name,
    "移行された共通設定",
    "移行された共通ページがドットを含まないURLにも一致するべき"
  );

  // 既存 YAML に type 省略の '.*'（wildcard 扱い）がある場合、catch-all 扱いせず共通ページを別生成する
  const existingWithOmittedDotStar = [
    'version: "1.0"',
    "pages:",
    '  - name: "ドット付きページ"',
    '    url_pattern: ".*"',
    "    rulesets:",
    '      - name: "既存ルール"',
    "        rules:",
    '          - selector: "a"',
  ].join("\n");
  const migratedWithOmittedDotStar = config.migrateLegacyConfigs(
    [{ key: "yamlConfig", url: null, yaml: 'rules:\n  - selector: "h1"\n' }],
    { existingYaml: existingWithOmittedDotStar }
  );
  const rawAfterDotStar = jsyaml.load(migratedWithOmittedDotStar.yamlText);
  assertEqual(
    rawAfterDotStar.pages.length,
    2,
    "type 省略の '.*' は wildcard 扱いであり catch-all 統合されないべき"
  );
  assertEqual(rawAfterDotStar.pages[1].url_pattern_type, "regex", "追加された共通ページは regex であるべき");
  assertEqual(rawAfterDotStar.pages[1].url_pattern, ".*", "追加された共通ページは '.*' であるべき");

  // 既存 YAML に wildcard catch-all '*' がある場合はそこへ統合し、URL固有ページを前へ挿入する
  const migratedWithWildcardCatchAll = config.migrateLegacyConfigs(
    [
      {
        key: "yamlConfig:https://example.com/only",
        url: "https://example.com/only",
        yaml: 'rules:\n  - selector: "button"\n',
      },
      {
        key: "yamlConfig",
        url: null,
        yaml: 'rules:\n  - selector: "h2"\n',
      },
    ],
    { existingYaml: config.DEFAULT_YAML }
  );
  const parsedWildcard = config.parseAndValidateConfig(migratedWithWildcardCatchAll.yamlText);
  assertEqual(parsedWildcard.pages.length, 2, "既存 wildcard '*' へ共通設定が統合され合計2ページであるべき");
  assertEqual(parsedWildcard.pages[0].name, "移行: https://example.com/only", "URL固有ページが先頭に来るべき");
  assertEqual(parsedWildcard.pages[1].urlPattern, "*", "2番目が既存 wildcard '*' catch-all であるべき");
  assertEqual(
    parsedWildcard.pages[1].rulesets.some((rs) => rs.name === "移行された共通ルールセット"),
    true,
    "共通設定が既存 wildcard '*' ページへ統合されるべき"
  );
});

test("config: omitted url_pattern '.*' behaves as wildcard literal dot and only matches all URLs with regex type", () => {
  const { config } = createConfigEnv(jsyaml);
  const omittedParsed = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "省略ドットアスタリスク"',
      '    url_pattern: ".*"',
      "    rulesets:",
      '      - name: "rs"',
      "        rules:",
      '          - selector: "a"',
    ].join("\n")
  );
  assertEqual(omittedParsed.pages[0].urlPatternType, "wildcard", "type 省略の '.*' は wildcard として解釈されるべき");
  assertEqual(
    config.findMatchingPage(omittedParsed.pages, ".example.com/area")?.name,
    "省略ドットアスタリスク",
    "先頭リテラル '.' で始まる文字列には一致するべき"
  );
  assertEqual(
    config.findMatchingPage(omittedParsed.pages, "https://example.com/area"),
    null,
    "通常 URL は先頭が '.' ではないため完全一致しないべき"
  );
  assertEqual(
    config.findMatchingPage(omittedParsed.pages, "http://localhost:8080/area"),
    null,
    "リテラル '.' を含まない URL には一致しないべき"
  );

  const regexParsed = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "明示regex全一致"',
      '    url_pattern_type: "regex"',
      '    url_pattern: ".*"',
      "    rulesets:",
      '      - name: "rs"',
      "        rules:",
      '          - selector: "a"',
    ].join("\n")
  );
  assertEqual(
    config.findMatchingPage(regexParsed.pages, "https://example.com/area")?.name,
    "明示regex全一致",
    "regex '.*' はドットあり URL に一致するべき"
  );
  assertEqual(
    config.findMatchingPage(regexParsed.pages, "http://localhost:8080/area")?.name,
    "明示regex全一致",
    "regex '.*' はドットなし URL にも一致するべき"
  );
});

test("config: URL pattern exact matching rejects trailing paths and different queries", () => {
  const { config } = createConfigEnv(jsyaml);
  const parsed = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "areaトップ"',
      '    url_pattern: "https://example.com/area"',
      "    rulesets:",
      '      - name: "rs"',
      "        rules:",
      '          - selector: "a"',
      '  - name: "クエリpage1"',
      '    url_pattern: "https://example.com/list?page=1"',
      "    rulesets:",
      '      - name: "rs"',
      "        rules:",
      '          - selector: "a"',
    ].join("\n")
  );

  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/area")?.name,
    "areaトップ",
    "完全一致する URL には一致するべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/area/detail"),
    null,
    "後続パス /area/detail は完全一致しないべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/area?foo=1"),
    null,
    "未指定のクエリ付き URL は完全一致しないべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/list?page=1")?.name,
    "クエリpage1",
    "同一クエリの URL には一致するべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/list?page=2"),
    null,
    "異なるクエリ ?page=2 は一致しないべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/list?page=1&sort=asc"),
    null,
    "余分なクエリパラメータ付き URL は一致しないべき"
  );
});

test("config: URL pattern ignores hash but rejects URL embedded in query", () => {
  const { config } = createConfigEnv(jsyaml);
  const parsed = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "areaページ"',
      '    url_pattern: "https://example.com/area"',
      "    rulesets:",
      '      - name: "rs"',
      "        rules:",
      '          - selector: "a"',
      '  - name: "クエリ付きページ"',
      '    url_pattern: "https://example.com/area?page=1"',
      "    rulesets:",
      '      - name: "rs"',
      "        rules:",
      '          - selector: "a"',
    ].join("\n")
  );

  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/area#a")?.name,
    "areaページ",
    "ハッシュ #a は除外されて一致するべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/area#b")?.name,
    "areaページ",
    "ハッシュ #b も除外されて同一ページに一致するべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://example.com/area?page=1#section2")?.name,
    "クエリ付きページ",
    "クエリを保持しつつハッシュのみ除外して一致するべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://other.example/?next=https://example.com/area"),
    null,
    "別 URL のクエリ値内に部分出現する場合は一致しないべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "#only-hash"),
    null,
    "ハッシュのみの不正 URL は null であるべき"
  );
});

test("config: full match anchors alternation and pre-anchored regex as a group", () => {
  const { config } = createConfigEnv(jsyaml);
  const parsed = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "選択構文"',
      '    url_pattern_type: "regex"',
      '    url_pattern: "https://a\\\\.example/x|https://b\\\\.example/y"',
      "    rulesets:",
      '      - name: "rs"',
      "        rules:",
      '          - selector: "a"',
      '  - name: "既存アンカー付き"',
      '    url_pattern_type: "regex"',
      '    url_pattern: "^https://c\\\\.example/z$"',
      "    rulesets:",
      '      - name: "rs"',
      "        rules:",
      '          - selector: "a"',
    ].join("\n")
  );

  assertEqual(
    config.findMatchingPage(parsed.pages, "https://a.example/x")?.name,
    "選択構文",
    "選択構文の左枝に完全一致するべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://b.example/y")?.name,
    "選択構文",
    "選択構文の右枝に完全一致するべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://a.example/x/extra"),
    null,
    "選択構文の左枝に後続パスがある場合は一致しないべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://evil.example/?u=https://b.example/y"),
    null,
    "選択構文の右枝に前方テキストがある場合は一致しないべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://c.example/z")?.name,
    "既存アンカー付き",
    "既存 ^...$ 付きパターンが完全一致するべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://c.example/z#hash")?.name,
    "既存アンカー付き",
    "既存 ^...$ 付きパターンもハッシュ除外後に一致するべき"
  );
  assertEqual(
    config.findMatchingPage(parsed.pages, "https://c.example/z/more"),
    null,
    "既存 ^...$ 付きパターンに後続パスがある場合は一致しないべき"
  );

  // 非キャプチャグループ脱出を試みる不正正規表現がラップで隠蔽されないこと
  assertThrows(
    () =>
      config.parseAndValidateConfig(
        [
          'version: "1.0"',
          "pages:",
          '  - name: "グループ脱出不正正規表現"',
          '    url_pattern_type: "regex"',
          '    url_pattern: "a)(?:b"',
          "    rulesets:",
          '      - name: "rs"',
          "        rules:",
          '          - selector: "a"',
        ].join("\n")
      ),
    'ページ "グループ脱出不正正規表現": \'url_pattern\' の正規表現が不正です',
    "^(?:...)$ ラップで不正な括弧が隠蔽されず構文エラーになるべき"
  );
});

test("config: wildcard and regex both full-match normalized URL", () => {
  const { config } = createConfigEnv(jsyaml);
  const wildcardParsed = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "ワイルドカード完全一致"',
      '    url_pattern_type: "wildcard"',
      '    url_pattern: "https://example.com/items/*/view"',
      "    rulesets:",
      '      - name: "rs"',
      "        rules:",
      '          - selector: "a"',
    ].join("\n")
  );
  const regexParsed = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "正規表現完全一致"',
      '    url_pattern_type: "regex"',
      '    url_pattern: "https://example\\\\.com/items/.*/view"',
      "    rulesets:",
      '      - name: "rs"',
      "        rules:",
      '          - selector: "a"',
    ].join("\n")
  );

  const testCases = [
    ["https://example.com/items/42/view", true],
    ["https://example.com/items/42/view#top", true],
    ["https://example.com/items/42/view/edit", false],
    ["https://example.com/items/42/view?tab=1", false],
    ["https://other.example/?r=https://example.com/items/42/view", false],
  ];
  for (const [url, shouldMatch] of testCases) {
    assertEqual(
      config.findMatchingPage(wildcardParsed.pages, url) !== null,
      shouldMatch,
      `wildcard 完全一致判定 (${url}) は ${shouldMatch} であるべき`
    );
    assertEqual(
      config.findMatchingPage(regexParsed.pages, url) !== null,
      shouldMatch,
      `regex 完全一致判定 (${url}) は ${shouldMatch} であるべき`
    );
  }

  // 旧設定移行: 元 URL のハッシュは除いてエスケープし、(?:[?#].*)? を付けずに regex 出力する
  const migrated = config.migrateLegacyConfigs([
    {
      key: "yamlConfig:https://example.com/docs/page#old-section",
      url: "https://example.com/docs/page#old-section",
      yaml: 'rules:\n  - selector: "button"\n',
    },
    {
      key: "yamlConfig",
      url: null,
      yaml: 'rules:\n  - selector: "a"\n',
    },
  ]);

  const rawDoc = jsyaml.load(migrated.yamlText);
  assertEqual(
    rawDoc.pages[0].url_pattern_type,
    "regex",
    "移行URL固有ページは url_pattern_type: 'regex' であるべき"
  );
  assertEqual(
    rawDoc.pages[0].url_pattern,
    "https://example\\.com/docs/page",
    "移行URL固有ページはハッシュ除外・エスケープ済みで追加の (?:[?#].*)? を持たないべき"
  );
  assertEqual(rawDoc.pages[1].url_pattern_type, "regex", "移行共通ページは regex であるべき");
  assertEqual(rawDoc.pages[1].url_pattern, ".*", "移行共通ページは '.*' であるべき");

  const migratedParsed = config.parseAndValidateConfig(migrated.yamlText);
  assertEqual(
    config.findMatchingPage(migratedParsed.pages, "https://example.com/docs/page")?.name,
    "移行: https://example.com/docs/page#old-section",
    "ハッシュなし URL に一致するべき"
  );
  assertEqual(
    config.findMatchingPage(migratedParsed.pages, "https://example.com/docs/page#new-section")?.name,
    "移行: https://example.com/docs/page#old-section",
    "別ハッシュの URL にも一致し元ハッシュを要求しないべき"
  );
  assertEqual(
    config.findMatchingPage(migratedParsed.pages, "https://example.com/docs/page?q=1")?.name,
    "移行された共通設定",
    "別クエリの URL は URL固有ページに一致せず共通ページへフォールバックするべき"
  );
});

test("config: trailing slash equivalence for URL matching", () => {
  const { config } = createConfigEnv(jsyaml);

  // Case matrix: [url_pattern_type, pattern, url, shouldMatch]
  const cases = [
    // Positive cases: root URL and normal path with vs without single trailing slash
    ["wildcard", "https://example.com", "https://example.com/", true],
    ["wildcard", "https://example.com/", "https://example.com", true],
    ["wildcard", "https://example.com/path", "https://example.com/path/", true],
    ["wildcard", "https://example.com/path/", "https://example.com/path", true],
    ["regex", "https://example\\.com", "https://example.com/", true],
    ["regex", "https://example\\.com/", "https://example.com", true],
    ["regex", "https://example\\.com/path", "https://example.com/path/", true],
    ["regex", "https://example\\.com/path/", "https://example.com/path", true],
    // Negative cases
    ["wildcard", "https://example.com/path", "http://example.com/path/", false],
    ["wildcard", "https://example.com/path", "https://example.com/path/?page=1", false],
    ["wildcard", "https://example.com/path?page=1", "https://example.com/path/?page=1", false],
    ["regex", "https://example\\.com/path\\?page=1", "https://example.com/path/?page=1", false],
    ["wildcard", "https://example.com/path/", "https://example.com/path//", false],
    ["wildcard", "https://example.com/path//", "https://example.com/path/", false],
    ["wildcard", "https://example.com/path//", "https://example.com/path", false],
    ["wildcard", "https://example.com/path//", "https://example.com/path//", true],
    ["wildcard", "https://example.com/", "https://example.com//", false],
    ["wildcard", "https://example.com/path", "https://example.com/path/more", false],
    // Hash exclusion remains
    ["wildcard", "https://example.com/path", "https://example.com/path/#section", true],
  ];

  for (const [patternType, pattern, url, shouldMatch] of cases) {
    const yamlConfig = [
      'version: "1.0"',
      "pages:",
      '  - name: "テスト"',
      `    url_pattern_type: "${patternType}"`,
      `    url_pattern: ${JSON.stringify(pattern)}`,
      "    rulesets:",
      '      - name: "rs"',
      "        rules:",
      '          - selector: "a"',
    ].join("\n");

    const parsed = config.parseAndValidateConfig(yamlConfig);
    const matches = config.findMatchingPage(parsed.pages, url) !== null;
    assertEqual(
      matches,
      shouldMatch,
      `trailing slash equivalence (${patternType}): pattern="${pattern}", url="${url}" should match=${shouldMatch}`
    );
  }

  // Page ordering: when first page pattern lacks slash and second page has slash,
  // URL with slash must select first page (pages evaluated in YAML order)
  const orderedConfig = [
    'version: "1.0"',
    "pages:",
    '  - name: "先頭ページ"',
    '    url_pattern_type: "wildcard"',
    '    url_pattern: "https://example.com/ordered"',
    "    rulesets:",
    '      - name: "rs"',
    "        rules:",
    '          - selector: "a"',
    '  - name: "二番目ページ"',
    '    url_pattern_type: "wildcard"',
    '    url_pattern: "https://example.com/ordered/"',
    "    rulesets:",
    '      - name: "rs"',
    "        rules:",
    '          - selector: "b"',
  ].join("\n");

  const orderedParsed = config.parseAndValidateConfig(orderedConfig);
  const selectedPage = config.findMatchingPage(orderedParsed.pages, "https://example.com/ordered/");
  assertEqual(
    selectedPage?.name,
    "先頭ページ",
    "URL with slash must select first page when pages evaluated in order and both could match via slash equivalence"
  );
});

test("config: resolveSelectedRuleset は保存名一致を優先し未記録・削除時は先頭へフォールバックする", () => {
  const { config } = createConfigEnv(jsyaml);
  const parsed = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "area一覧"',
      '    url_pattern: "/area"',
      "    rulesets:",
      '      - name: "画面構成説明"',
      "        rules:",
      '          - selector: "a"',
      '      - name: "操作手順説明"',
      "        rules:",
      '          - selector: "button"',
    ].join("\n")
  );
  const page = parsed.pages[0];

  assertEqual(
    config.resolveSelectedRuleset(page, "操作手順説明").name,
    "操作手順説明",
    "保存名が一致すればそのルールセットを返すべき"
  );
  assertEqual(
    config.resolveSelectedRuleset(page, null).name,
    "画面構成説明",
    "未記録時は先頭ルールセットを返すべき"
  );
  assertEqual(
    config.resolveSelectedRuleset(page, "削除されたルールセット").name,
    "画面構成説明",
    "削除済み名の場合は先頭ルールセットへフォールバックするべき"
  );
  assertEqual(config.resolveSelectedRuleset(null, "画面構成説明"), null, "page が null なら null を返すべき");
});

// --- sidepanel.js: 単一YAML保存・UI同期・ルールセット切替 ---

const MULTI_PAGE_YAML = [
  'version: "1.0"',
  "pages:",
  '  - name: "area定義一覧ページ"',
  '    url_pattern: "http://*/area*"',
  "    startNumber: 5",
  '    numberingMode: "perRule"',
  "    rounded: true",
  "    rulesets:",
  '      - name: "画面構成説明"',
  "        rules:",
  '          - selector: "a"',
  '            color: "#FF3B30"',
  '      - name: "操作手順説明"',
  "        startNumber: 1",
  '        numberingMode: "global"',
  "        rules:",
  '          - selector: "button"',
  '            color: "#00AA99"',
  '            prefix: "手順-"',
  '  - name: "設定ページ"',
  '    url_pattern: "http://*/settings"',
  "    rulesets:",
  '      - name: "設定項目"',
  "        rules:",
  '          - selector: "input"',
].join("\n");

test("sidepanel: 未保存起動時（旧キーなし）は DEFAULT_YAML を表示する", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabUrl: "https://example.com/page",
    storageData: {},
  });
  flushMicrotasks();

  assertEqual(
    env.elements["yaml-input"].value,
    env.config.DEFAULT_YAML,
    "新形式 DEFAULT_YAML を初期表示するべき"
  );
  assertEqual(
    env.elements["current-page-name"].textContent,
    "サンプルページ",
    "DEFAULT_YAML のページ名が表示されるべき"
  );
  assertEqual(
    env.elements["current-ruleset-name"].textContent,
    "画面構成説明",
    "先頭ルールセット名が表示されるべき"
  );
  assertEqual(env.elements["ruleset-select"].disabled, false, "ドロップダウンは有効であるべき");
  assertDeepEqual(
    env.elements["ruleset-select"].options.map((o) => o.value),
    ["画面構成説明", "操作手順説明"],
    "ドロップダウンに全ルールセットが並ぶべき"
  );
  assertEqual(sentMessages.length, 0, "起動時は自動描画しないべき");
});

test("sidepanel: 起動時に単一YAMLとURL別直前選択ルールセット（ハッシュ除外キー）を復元する", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabUrl: "http://localhost/area?tab=1#section",
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      selectedRulesets: {
        "http://localhost/area?tab=1": "操作手順説明",
      },
    },
  });
  flushMicrotasks();

  assertEqual(env.elements["yaml-input"].value, MULTI_PAGE_YAML, "単一YAMLが復元されるべき");
  assertEqual(
    env.elements["current-page-name"].textContent,
    "area定義一覧ページ",
    "一致ページ名が表示されるべき"
  );
  assertEqual(
    env.elements["current-ruleset-name"].textContent,
    "操作手順説明",
    "直前に選択したルールセットが復元されるべき"
  );
  assertEqual(
    env.elements["ruleset-select"].value,
    "操作手順説明",
    "ドロップダウンの選択値も復元されるべき"
  );
  assertEqual(sentMessages.length, 0, "起動時は自動描画しないべき");
});

test("sidepanel: 記録済みルールセットが削除されていた場合は先頭ルールセットへフォールバックしストレージを上書きしない", () => {
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabUrl: "http://localhost/area",
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      selectedRulesets: {
        "http://localhost/area": "削除済みルールセット",
      },
    },
  });
  flushMicrotasks();

  assertEqual(
    env.elements["current-ruleset-name"].textContent,
    "画面構成説明",
    "削除時は先頭ルールセットへフォールバックするべき"
  );
  assertEqual(
    env.elements["ruleset-select"].value,
    "画面構成説明",
    "ドロップダウンも先頭ルールセットを選択するべき"
  );
  assertEqual(env.storageSets.length, 0, "フォールバックだけではストレージを上書きしないべき");
});

test("sidepanel: タブ切替・URL更新でページ名・選択ルールセット・未一致状態がUIへ同期される", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabUrl: "http://localhost/area",
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      selectedRulesets: {
        "http://localhost/area": "操作手順説明",
      },
    },
  });
  flushMicrotasks();

  assertEqual(env.elements["current-page-name"].textContent, "area定義一覧ページ", "初期ページ名");
  assertEqual(env.elements["current-ruleset-name"].textContent, "操作手順説明", "初期ルールセット名");

  // 別ページへ切替
  env.setTabUrl("http://localhost/settings", 102);
  env.tabEvents.onActivated.fire({ tabId: 102, windowId: 1 });
  flushMicrotasks();

  assertEqual(env.elements["current-page-name"].textContent, "設定ページ", "切替先ページ名が表示されるべき");
  assertEqual(env.elements["current-ruleset-name"].textContent, "設定項目", "未記録URLは先頭ルールセット");
  assertEqual(env.elements["ruleset-select"].disabled, false, "一致時はドロップダウン有効");

  // 一致しないURLへ遷移
  env.setTabUrl("https://unmatched.example.com/other", 102);
  env.tabEvents.onUpdated.fire(102, { url: "https://unmatched.example.com/other" }, {});
  flushMicrotasks();

  assertEqual(
    env.elements["current-page-name"].textContent,
    "一致するページなし",
    "未一致時は未一致表示になるべき"
  );
  assertEqual(env.elements["current-ruleset-name"].textContent, "—", "未一致時はルール名 '—'");
  assertEqual(env.elements["ruleset-select"].disabled, true, "未一致時はドロップダウン無効化");
  assertEqual(sentMessages.length, 0, "タブ切替・遷移では自動描画しないべき");
});

test("sidepanel: 遅れて完了したタブ取得結果が最新のタブ表示を上書きしない", () => {
  let releaseSlowQuery = () => {};
  let blockNextQuery = false;
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    tabQueryGate: async () => {
      if (blockNextQuery) {
        blockNextQuery = false;
        await new Promise((resolve) => {
          releaseSlowQuery = resolve;
        });
      }
    },
  });
  flushMicrotasks();
  assertEqual(env.elements["current-page-name"].textContent, "area定義一覧ページ", "初期表示");

  // 設定ページへのクエリを遅延させ、その間に未一致URLへ切替
  blockNextQuery = true;
  env.setTabUrl("http://localhost/settings", 102);
  env.tabEvents.onActivated.fire({ tabId: 102, windowId: 1 });
  flushMicrotasks();

  env.setTabUrl("https://other.example.com/none", 103);
  env.tabEvents.onActivated.fire({ tabId: 103, windowId: 1 });
  flushMicrotasks();

  assertEqual(env.elements["current-page-name"].textContent, "一致するページなし", "最新タブ表示");

  releaseSlowQuery();
  flushMicrotasks();
  assertEqual(
    env.elements["current-page-name"].textContent,
    "一致するページなし",
    "遅れたタブ取得結果が最新表示を上書きしないべき"
  );
});

test("sidepanel: YAML編集は200msデバウンスで単一キーへ保存されUI候補更新とエラー回復を行う", () => {
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
  });
  flushMicrotasks();

  // 構文エラーを入力
  env.elements["yaml-input"].value = "version: 2.0\npages: []";
  env.elements["yaml-input"].dispatchEvent("input");
  assertEqual(env.storageSets.length, 0, "200ms経過前は保存しないべき");

  env.runTimers();
  flushMicrotasks();

  assertEqual(env.storageSets.length, 0, "不正なYAMLは保存されないべき");
  assertEqual(
    env.storageData.annotationsYaml,
    MULTI_PAGE_YAML,
    "不正なYAMLで既存の有効設定が上書きされないべき"
  );
  assertEqual(env.elements["current-page-name"].textContent, "YAMLエラー", "エラー時のページ表示");
  assertEqual(env.elements["current-ruleset-name"].textContent, "—", "エラー時のルール表示");
  assertEqual(env.elements["ruleset-select"].disabled, true, "エラー時はドロップダウン無効化");
  assertEqual(
    env.elements["error-message"].className.includes("visible"),
    true,
    "YAMLエラーが表示されるべき"
  );

  // 有効なYAMLへ修正（新ルールセット追加）
  const updatedYaml = [
    'version: "1.0"',
    "pages:",
    '  - name: "更新後area"',
    '    url_pattern: "http://*/area"',
    "    rulesets:",
    '      - name: "結果説明"',
    "        rules:",
    '          - selector: "p"',
  ].join("\n");
  env.elements["yaml-input"].value = updatedYaml;
  env.elements["yaml-input"].dispatchEvent("input");
  assertEqual(env.storageSets.length, 0, "200ms経過前は保存しないべき");
  env.runTimers();
  flushMicrotasks();

  assertEqual(env.storageSets.length, 1, "有効なYAMLは1回保存されるべき");
  assertEqual(
    env.storageSets[0].annotationsYaml,
    updatedYaml,
    "単一キー annotationsYaml へ保存されるべき"
  );
  assertEqual(env.storageSets[0].yamlRevision, 1, "yamlRevision が 1 にインクリメントされるべき");

  assertEqual(env.elements["current-page-name"].textContent, "更新後area", "正常化後にページ名更新");
  assertEqual(env.elements["current-ruleset-name"].textContent, "結果説明", "正常化後にルール名更新");
  assertEqual(env.elements["ruleset-select"].disabled, false, "正常化後にドロップダウン有効化");
  assertEqual(
    env.elements["error-message"].className.includes("visible"),
    false,
    "正常化後にYAMLエラー表示がクリアされるべき"
  );
});

test("sidepanel: ドロップダウン変更で選択保存と即座の描画適用を行い対象ルールセットの警告のみ表示する", () => {
  const sentMessages = [];
  const yamlWithWarnings = [
    'version: "1.0"',
    "pages:",
    '  - name: "area一覧"',
    '    url_pattern: "http://*/area"',
    "    rulesets:",
    '      - name: "警告ありセット"',
    "        rules:",
    '          - selector: "[invalid"',
    '          - selector: "a"',
    '      - name: "クリーンセット"',
    "        rules:",
    '          - selector: "button"',
  ].join("\n");

  const env = createSidepanelEnv(jsyaml, sentMessages, { ok: true, count: 1, warnings: [] }, {
    tabId: 55,
    tabUrl: "http://localhost/area#top",
    storageData: { annotationsYaml: yamlWithWarnings },
  });
  flushMicrotasks();

  // クリーンセットへ切り替え
  env.elements["ruleset-select"].value = "クリーンセット";
  env.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();

  assertEqual(sentMessages.length, 1, "切替で即座に描画送信されるべき");
  assertEqual(sentMessages[0].tabId, 55, "アクティブタブへ送信されるべき");
  assertEqual(sentMessages[0].message.rules[0].selector, "button", "選択ルールセットのルールが送信されるべき");
  assertEqual(
    env.storageData.selectedRulesets["http://localhost/area"],
    "クリーンセット",
    "ハッシュ除外URLキーで直前選択が保存されるべき"
  );
  assertEqual(
    env.elements["warning-message"].className.includes("visible"),
    false,
    "別ルールセットの警告は表示されないべき"
  );
  assertEqual(
    env.elements["error-message"].className.includes("visible"),
    false,
    "エラー領域にも警告が混入しないべき"
  );

  // 警告ありセットへ切り替え
  env.elements["ruleset-select"].value = "警告ありセット";
  env.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();

  assertEqual(sentMessages.length, 2, "再切替で描画送信されるべき");
  assertEqual(
    env.elements["warning-message"].className.includes("warning"),
    true,
    "選択したルールセット固有の警告が専用の警告領域に表示されるべき"
  );
  assertEqual(
    env.elements["error-message"].className.includes("visible"),
    false,
    "警告表示時にエラー領域は汚染されないべき"
  );
});

test("sidepanel: 保存に失敗したらエラーメッセージを表示する", () => {
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    storageSetError: "QUOTA_BYTES quota exceeded",
  });
  flushMicrotasks();

  env.elements["yaml-input"].value = MULTI_PAGE_YAML + "\n";
  env.elements["yaml-input"].dispatchEvent("input");
  env.runTimers();
  flushMicrotasks();

  const errorBox = env.elements["error-message"];
  assertEqual(errorBox.className.includes("visible"), true, "保存失敗時はエラーメッセージが表示されるべき");
  assertEqual(
    errorBox.textContent.includes("保存できませんでした"),
    true,
    "保存失敗の内容が表示されるべき"
  );
});

test("sidepanel: 一致するページがないURLで描画適用を押すとエラーを表示し送信しない", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabUrl: "https://unmatched.example.com/nope",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
  });
  flushMicrotasks();

  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  assertEqual(sentMessages.length, 0, "未一致時は描画メッセージを送信しないべき");
  assertEqual(
    env.elements["error-message"].textContent,
    "現在のURLに一致するページ定義がありません。",
    "未一致エラーメッセージが表示されるべき"
  );
});

test("sidepanel: 適用中にタブを切り替えても操作開始時のタブへ描画する", () => {
  let releaseSave = () => {};
  let shouldBlock = false;
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    storageSetGate: async () => {
      if (shouldBlock) {
        await new Promise((resolve) => {
          releaseSave = resolve;
        });
        shouldBlock = false;
      }
    },
  });
  flushMicrotasks();

  shouldBlock = true;
  env.elements["yaml-input"].value = MULTI_PAGE_YAML + "\n";
  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  env.setTabUrl("http://localhost/settings", 2);
  env.tabEvents.onActivated.fire({ tabId: 2, windowId: 1 });
  flushMicrotasks();
  releaseSave();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentMessages.length, 1, "描画メッセージは1回送信されるべき");
  assertEqual(sentMessages[0].tabId, 1, "適用開始時のタブIDへ送信されるべき");
  assertEqual(
    sentMessages[0].message.rules[0].selector,
    "a",
    "適用開始時のURLに一致するルールセットが送信されるべき"
  );
});

test("sidepanel: タブ取得に失敗しても不正なYAMLはYAML検証エラーとして表示する", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    tabQueryError: "tab query failed",
  });
  flushMicrotasks();

  env.elements["yaml-input"].value = 'version: "1.0"\nnot-pages: true';
  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    env.elements["error-message"].textContent,
    "'pages' は配列で指定してください。",
    "YAML検証エラーを優先して表示するべき"
  );
  assertEqual(sentMessages.length, 0, "描画メッセージは送信されないべき");
});

test("sidepanel: クリアボタン押下で CLEAR_ANNOTATIONS を送信する", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, { ok: true }, {
    tabId: 77,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
  });
  flushMicrotasks();

  env.elements["clear-btn"].dispatchEvent("click");
  flushMicrotasks();

  assertEqual(sentMessages.length, 1, "クリアメッセージが1回送信されるべき");
  assertEqual(sentMessages[0].tabId, 77, "アクティブタブへ送信されるべき");
  assertEqual(sentMessages[0].message.type, "CLEAR_ANNOTATIONS", "CLEAR_ANNOTATIONS が送信されるべき");
  assertEqual(
    env.elements["status-message"].textContent,
    "オーバーレイをクリアしました。",
    "クリア完了メッセージが表示されるべき"
  );
});

test("config: 色検証手段がない環境では不正色でも警告を出さず値を保持する（fail-openではなく判定不能として受理）", () => {
  const { config } = createConfigEnv(jsyaml, { document: null, CSS: null });
  const result = config.parseAndValidateConfig([
    'version: "1.0"',
    "pages:",
    '  - name: "P"',
    '    url_pattern: "*"',
    "    rulesets:",
    '      - name: "R"',
    "        rules:",
    '          - selector: "a"',
    '            color: "definitely-not-a-css-color"',
  ].join("\n"));
  assertEqual(result.pages[0].rulesets[0].rules[0].color, "definitely-not-a-css-color", "判定不能時は色値を保持するべき");
  assertEqual(result.pages[0].rulesets[0].warnings.length, 0, "判定不能時は不正色警告を出さないべき");
});

test("config: color の非文字列（配列・数値・真偽値・オブジェクト）は暗黙変換せず警告＋デフォルト色にする", () => {
  const { config } = createConfigEnv(jsyaml);
  const parsed = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "型検証ページ"',
      '    url_pattern: ".*"',
      "    rulesets:",
      '      - name: "色チェック"',
      "        rules:",
      '          - selector: "a"',
      '            color: ["red"]',
      '          - selector: "button"',
      "            color: 123456",
      '          - selector: "input"',
      "            color: true",
      '          - selector: "span"',
      "            color: { value: red }",
      '          - selector: "div"',
      '            color: "  red  "',
    ].join("\n")
  );
  const rs = parsed.pages[0].rulesets[0];
  assertEqual(rs.rules[0].color, "#FF3B30", "配列 ['red'] は 'red' に暗黙変換されずデフォルト色になるべき");
  assertEqual(rs.rules[1].color, "#FF3B30", "数値はデフォルト色になるべき");
  assertEqual(rs.rules[2].color, "#FF3B30", "真偽値はデフォルト色になるべき");
  assertEqual(rs.rules[3].color, "#FF3B30", "オブジェクトはデフォルト色になるべき");
  assertEqual(rs.rules[4].color, "red", "有効な文字列はトリムして受理されるべき");
  assertEqual(rs.warnings.length, 4, "非文字列 color 4件に対して警告が記録されるべき");
});

test("config: padding の非数値（真偽値・数値文字列・空文字・配列・オブジェクト）は暗黙変換せず警告＋デフォルト値にする", () => {
  const { config } = createConfigEnv(jsyaml);
  const parsed = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "型検証ページ"',
      '    url_pattern: ".*"',
      "    rulesets:",
      '      - name: "余白チェック"',
      "        rules:",
      '          - selector: "a"',
      "            padding: true",
      '          - selector: "button"',
      "            padding: false",
      '          - selector: "input"',
      '            padding: "4"',
      '          - selector: "span"',
      '            padding: ""',
      '          - selector: "p"',
      "            padding: [4]",
      '          - selector: "h1"',
      "            padding: {}",
      '          - selector: "div"',
      "            padding: 6",
    ].join("\n")
  );
  const rs = parsed.pages[0].rulesets[0];
  assertEqual(rs.rules[0].padding, 0, "true は 1 に変換されずデフォルト 0 になるべき");
  assertEqual(rs.rules[1].padding, 0, "false はデフォルト 0 になるべき");
  assertEqual(rs.rules[2].padding, 0, '文字列 "4" はデフォルト 0 になるべき');
  assertEqual(rs.rules[3].padding, 0, '空文字列 "" はデフォルト 0 になるべき');
  assertEqual(rs.rules[4].padding, 0, "配列 [4] はデフォルト 0 になるべき");
  assertEqual(rs.rules[5].padding, 0, "オブジェクト {} はデフォルト 0 になるべき");
  assertEqual(rs.rules[6].padding, 6, "有効な数値 6 はそのまま受理されるべき");
  assertEqual(rs.warnings.length, 6, "非数値 padding 6件に対して警告が記録されるべき");
});

test("config: 不正 selector や空 selector でも prefix / suffix / text の型エラーがスキップされず検出される", () => {
  const { config } = createConfigEnv(jsyaml);
  assertThrows(
    () =>
      config.parseAndValidateConfig(
        makeSinglePageYaml({
          rulesLines: [
            '          - selector: "[invalid"',
            "            text: 123",
            '          - selector: "a"',
          ],
        })
      ),
    "ルール #1: 'text' は文字列で指定してください。",
    "不正 selector と同時に存在する text 型違反はエラーになるべき"
  );
  assertThrows(
    () =>
      config.parseAndValidateConfig(
        makeSinglePageYaml({
          rulesLines: [
            '          - selector: ""',
            "            prefix: true",
            '          - selector: "a"',
          ],
        })
      ),
    "ルール #1: 'prefix' は文字列で指定してください。",
    "空 selector と同時に存在する prefix 型違反はエラーになるべき"
  );
  assertThrows(
    () =>
      config.parseAndValidateConfig(
        makeSinglePageYaml({
          rulesLines: [
            "          - suffix: []",
            '          - selector: "a"',
          ],
        })
      ),
    "ルール #1: 'suffix' は文字列で指定してください。",
    "selector 未指定と同時に存在する suffix 型違反はエラーになるべき"
  );
});

test("config: migrateLegacyConfigs が旧 yamlConfig と yamlConfig:* を新形式YAMLへ変換し無効エントリは警告スキップする", () => {
  const { config } = createConfigEnv(jsyaml);
  const legacyEntries = config.extractLegacyEntries({
    yamlConfig: [
      "startNumber: 3",
      'numberingMode: "perRule"',
      "rounded: true",
      "rules:",
      '  - selector: "a"',
      '    color: "#FF3B30"',
      "    padding: 2",
    ].join("\n"),
    "yamlConfig:https://example.com/area": [
      "rules:",
      '  - selector: "button"',
      '    color: "#007AFF"',
      '    prefix: "P-"',
      '    text: "固定"',
    ].join("\n"),
    "yamlConfig:https://broken.example.com/bad": "rules: not-an-array",
  });

  assertEqual(legacyEntries.length, 3, "旧設定キー3件が抽出されるべき");
  assertEqual(legacyEntries[2].url, null, "共通 yamlConfig キーは末尾に配置されるべき");

  const migrated = config.migrateLegacyConfigs(legacyEntries);
  assertEqual(migrated.migratedCount, 2, "有効な2件が移行されるべき");
  assertEqual(migrated.failedEntries.length, 1, "破損1件が失敗リストに記録されるべき");
  assertEqual(migrated.warnings.length >= 1, true, "スキップ警告が記録されるべき");

  const parsed = config.parseAndValidateConfig(migrated.yamlText);
  assertEqual(parsed.pages.length, 2, "新形式に2ページが生成されるべき");

  const matchedSpecific = config.findMatchingPage(parsed.pages, "https://example.com/area#top");
  assertEqual(
    matchedSpecific && matchedSpecific.name,
    "移行: https://example.com/area",
    "URL固有ページがハッシュ付きURLにも先頭優先で一致するべき"
  );
  assertEqual(matchedSpecific.rulesets[0].rules[0].text, "固定", "text が引き継がれるべき");

  const matchedQueryFallback = config.findMatchingPage(parsed.pages, "https://example.com/area?page=2#top");
  assertEqual(
    matchedQueryFallback && matchedQueryFallback.name,
    "移行された共通設定",
    "別クエリ付きURLはURL固有ページに一致せず末尾の共通設定ページに一致するべき"
  );

  const matchedCommon = config.findMatchingPage(parsed.pages, "https://other.example.com/");
  assertEqual(
    matchedCommon && matchedCommon.name,
    "移行された共通設定",
    "他URLは末尾の共通設定ページに一致するべき"
  );
  assertEqual(matchedCommon.startNumber, 3, "startNumber が引き継がれるべき");
  assertEqual(matchedCommon.numberingMode, "perRule", "numberingMode が引き継がれるべき");
  assertEqual(matchedCommon.rounded, true, "rounded が引き継がれるべき");
});

test("sidepanel: Storage読込失敗時は操作をすべて無効化しDEFAULT_YAMLで上書きしない", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    storageGetError: "IndexedDB unavailable",
  });
  flushMicrotasks();

  assertEqual(env.elements["yaml-input"].disabled, true, "読込失敗時はエディタを無効化するべき");
  assertEqual(env.elements["apply-btn"].disabled, true, "読込失敗時は描画適用ボタンを無効化するべき");
  assertEqual(env.elements["clear-btn"].disabled, true, "読込失敗時はクリアボタンを無効化するべき");
  assertEqual(env.elements["ruleset-select"].disabled, true, "読込失敗時はルールセット選択を無効化するべき");
  assertEqual(env.elements["yaml-input"].value, "", "読込失敗時にDEFAULT_YAMLをエディタへ流し込まないべき");
  assertEqual(
    env.elements["storage-recovery-banner"].className.includes("visible"),
    true,
    "復旧バナーが表示されるべき"
  );

  // ショートカットやクリックを強制発火しても既存設定を上書きしない
  env.elements["yaml-input"].dispatchEvent("keydown", {
    ctrlKey: true,
    key: "Enter",
    preventDefault: () => {},
  });
  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  assertEqual(env.storageSets.length, 0, "読込失敗中はストレージ書き込みを一切行わないべき");
  assertEqual(env.storageData.annotationsYaml, MULTI_PAGE_YAML, "既存設定が保護されるべき");
  assertEqual(sentMessages.length, 0, "読込失敗中は描画送信しないべき");
});

test("sidepanel: Storage読込失敗後に再読み込みで復旧できる", () => {
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    storageGetError: "temporary read failure",
  });
  flushMicrotasks();
  assertEqual(env.elements["apply-btn"].disabled, true, "最初は操作無効であるべき");

  // ストレージ障害が解消し、再読み込みをクリック
  env.hub.setStorageGetError(null);
  env.elements["retry-load-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(env.elements["apply-btn"].disabled, false, "再読み込み成功後は操作可能になるべき");
  assertEqual(env.elements["yaml-input"].disabled, false, "エディタも有効化されるべき");
  assertEqual(env.elements["yaml-input"].value, MULTI_PAGE_YAML, "既存設定が正しく復元されるべき");
  assertEqual(
    env.elements["storage-recovery-banner"].className.includes("visible"),
    false,
    "復旧バナーが非表示になるべき"
  );
});

test("sidepanel: Storage読込失敗後に確認UI経由でのみ既定値初期化できる（キャンセル・確認両方）", () => {
  let storageCorrupted = true;
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    storageGetError: () => (storageCorrupted ? "corrupted storage" : null),
    storageSetGate: async () => {
      storageCorrupted = false;
    },
  });
  flushMicrotasks();

  // 既定値で初期化ボタン -> 確認エリア表示のみ（まだ書き込まない）
  env.elements["reset-default-btn"].dispatchEvent("click");
  flushMicrotasks();
  assertEqual(
    env.elements["reset-confirm-area"].className.includes("visible"),
    true,
    "初期化確認エリアが表示されるべき"
  );
  assertEqual(env.storageSets.length, 0, "確認前はまだ書き込まないべき");

  // キャンセル
  env.elements["cancel-reset-btn"].dispatchEvent("click");
  flushMicrotasks();
  assertEqual(
    env.elements["reset-confirm-area"].className.includes("visible"),
    false,
    "キャンセルで確認エリアが閉じるべき"
  );
  assertEqual(env.elements["apply-btn"].disabled, true, "キャンセル後も保護状態が継続するべき");

  // 再度押して明示的に確定
  env.elements["reset-default-btn"].dispatchEvent("click");
  env.elements["confirm-reset-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(env.elements["apply-btn"].disabled, false, "確定後は操作可能になるべき");
  assertEqual(env.elements["yaml-input"].value, env.config.DEFAULT_YAML, "DEFAULT_YAML で初期化されるべき");
  assertEqual(env.storageData.annotationsYaml, env.config.DEFAULT_YAML, "ストレージへ保存されるべき");
  assertEqual(
    env.elements["storage-recovery-banner"].className.includes("visible"),
    false,
    "復旧バナーが閉じるべき"
  );
});

test("sidepanel: Apply時にYAML保存が失敗したら描画適用を中断しエラー表示する", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 10,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    storageSetError: "QUOTA_BYTES quota exceeded",
  });
  flushMicrotasks();

  env.elements["yaml-input"].value = MULTI_PAGE_YAML + "\n";
  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentMessages.length, 0, "保存失敗時は描画メッセージを送信しないべき");
  assertEqual(
    env.elements["status-message"].className.includes("visible"),
    false,
    "成功ステータスは表示されないべき"
  );
  assertEqual(
    env.elements["error-message"].className.includes("visible"),
    true,
    "保存エラーが表示されるべき"
  );
  assertEqual(
    env.elements["error-message"].textContent.includes("保存できませんでした"),
    true,
    "保存失敗メッセージが表示されるべき"
  );
});

test("sidepanel: ルールセット切替時に保存が失敗したら描画適用を中断しUI選択を元に戻す", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 10,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
  });
  flushMicrotasks();

  assertEqual(env.elements["ruleset-select"].value, "画面構成説明", "初期選択は先頭ルールセット");

  env.hub.setStorageSetError("DISK_FULL");
  env.elements["ruleset-select"].value = "操作手順説明";
  env.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentMessages.length, 0, "選択保存失敗時は描画適用を中断するべき");
  assertEqual(
    env.elements["ruleset-select"].value,
    "画面構成説明",
    "保存失敗時は選択UIが元のルールセットへ戻るべき"
  );
  assertEqual(
    env.elements["current-ruleset-name"].textContent,
    "画面構成説明",
    "選択中ルール表示も元のまま維持されるべき"
  );
  assertEqual(
    env.elements["error-message"].textContent.includes("保存できませんでした"),
    true,
    "選択保存失敗エラーが表示されるべき"
  );
});

test("sidepanel: デバウンス自動保存が失敗しても直後の有効YAMLパースで保存エラー表示が消えない", () => {
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    storageSetError: "QUOTA_EXCEEDED",
  });
  flushMicrotasks();

  env.elements["yaml-input"].value = MULTI_PAGE_YAML + "\n";
  env.elements["yaml-input"].dispatchEvent("input");
  env.runTimers();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    env.elements["error-message"].className.includes("visible"),
    true,
    "自動保存失敗エラーが表示されるべき"
  );
  assertEqual(
    env.elements["error-message"].textContent.includes("保存できませんでした"),
    true,
    "保存失敗エラーが消えずに維持されるべき"
  );
});

test("sidepanel: Apply時にcurrentTabUrlが古いままでもtargetUrlへUI同期し適用対象と一致させる", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
  });
  flushMicrotasks();
  assertEqual(env.elements["current-page-name"].textContent, "area定義一覧ページ", "初期表示は area");

  // イベント発火なしで同一タブのURLが変わった状態を模擬
  env.setTabUrl("http://localhost/settings", 1);
  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentMessages.length, 1, "描画が1回送信されるべき");
  assertEqual(sentMessages[0].tabId, 1, "操作開始時のタブへ送信されるべき");
  assertEqual(sentMessages[0].message.rules[0].selector, "input", "設定ページのルールが送信されるべき");
  assertEqual(
    env.elements["current-page-name"].textContent,
    "設定ページ",
    "選択UIも適用した targetUrl のページへ同期されるべき"
  );
  assertEqual(
    env.elements["current-ruleset-name"].textContent,
    "設定項目",
    "選択UIのルールセット名も適用対象と一致するべき"
  );
});

test("sidepanel: ルールセット切替時にアクティブタブが別ページへ変わっていたら誤適用せずUIを最新タブへ同期する", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
  });
  flushMicrotasks();

  // areaページのドロップダウンで「操作手順説明」を選んだが、実際のアクティブタブは既に settings ページ
  env.setTabUrl("http://localhost/settings", 2);
  env.elements["ruleset-select"].value = "操作手順説明";
  env.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentMessages.length, 0, "別ページの先頭ルールセットを誤適用しないべき");
  assertEqual(
    env.elements["current-page-name"].textContent,
    "設定ページ",
    "UIは最新アクティブタブのページへ同期されるべき"
  );
  assertEqual(
    env.elements["error-message"].className.includes("visible"),
    true,
    "不一致エラーが表示されるべき"
  );
});

test("multi-window: 複数ウィンドウで別URLのルールセットを変更しても差分マージで互いの選択を消さない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      selectedRulesets: {},
    },
  });

  const sentA = [];
  const sentB = [];
  const panelA = createSidepanelEnv(jsyaml, sentA, undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  const panelB = createSidepanelEnv(jsyaml, sentB, undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/settings",
  });
  flushMicrotasks();

  // ウィンドウAが /area のルールセットを選択
  panelA.elements["ruleset-select"].value = "操作手順説明";
  panelA.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();

  // ウィンドウBが /settings のルールセットを選択
  panelB.elements["ruleset-select"].value = "設定項目";
  panelB.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();

  assertDeepEqual(
    sharedHub.storageData.selectedRulesets,
    {
      "http://localhost/area": "操作手順説明",
      "http://localhost/settings": "設定項目",
    },
    "両ウィンドウの別URL選択が両方保持されるべき"
  );
});

test("multi-window: 他ウィンドウがYAMLを更新すると未編集ウィンドウへonChangedで自動同期される", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
    },
  });

  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();

  const updatedYaml = MULTI_PAGE_YAML.replace("area定義一覧ページ", "更新後area一覧");
  panelA.elements["yaml-input"].value = updatedYaml;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(panelB.elements["yaml-input"].value, updatedYaml, "未編集のウィンドウBへ自動同期されるべき");
  assertEqual(
    panelB.elements["current-page-name"].textContent,
    "更新後area一覧",
    "ウィンドウBのUIも更新されるべき"
  );
  assertEqual(
    panelB.elements["conflict-banner"].className.includes("visible"),
    false,
    "未編集ウィンドウでは競合バナーを出さないべき"
  );
});

test("multi-window: 複数ウィンドウでYAML同時編集するとリビジョン競合で上書きを中断し最新読込または強制上書きで解決できる", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
    },
  });

  const sentB = [];
  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  const panelB = createSidepanelEnv(jsyaml, sentB, undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();

  // ウィンドウBがローカル編集中（まだデバウンス前）
  const yamlFromB = MULTI_PAGE_YAML.replace("画面構成説明", "Bの編集ルール");
  panelB.elements["yaml-input"].value = yamlFromB;
  panelB.elements["yaml-input"].dispatchEvent("input");

  // ウィンドウAが先に保存
  const yamlFromA = MULTI_PAGE_YAML.replace("画面構成説明", "Aの保存ルール");
  panelA.elements["yaml-input"].value = yamlFromA;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sharedHub.storageData.annotationsYaml, yamlFromA, "ウィンドウAの更新が保存されるべき");
  assertEqual(
    panelB.elements["conflict-banner"].className.includes("visible"),
    true,
    "編集中のウィンドウBに競合バナーが表示されるべき"
  );
  assertEqual(panelB.elements["yaml-input"].value, yamlFromB, "ウィンドウBの編集中内容は消されないべき");

  // 競合未解決のままウィンドウBで Apply しても A の設定を上書きしない
  panelB.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  assertEqual(sharedHub.storageData.annotationsYaml, yamlFromA, "競合中は上書きされないべき");
  assertEqual(sentB.length, 0, "競合中は適用も中断されるべき");

  // 強制上書きを選択すると保存でき、競合が解消される
  panelB.elements["overwrite-yaml-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sharedHub.storageData.annotationsYaml, yamlFromB, "強制上書きでBの内容が保存されるべき");
  assertEqual(
    panelB.elements["conflict-banner"].className.includes("visible"),
    false,
    "上書き後は競合バナーが閉じるべき"
  );

  // さらに別競合を起こして「最新設定を読み込む」で解決できることを確認
  const yamlFromB2 = yamlFromB.replace("Bの編集ルール", "Bの再編集");
  panelB.elements["yaml-input"].value = yamlFromB2;
  panelB.elements["yaml-input"].dispatchEvent("input");

  const yamlFromA2 = yamlFromA.replace("Aの保存ルール", "Aの最新保存");
  panelA.elements["yaml-input"].value = yamlFromA2;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(panelB.elements["conflict-banner"].className.includes("visible"), true, "再度競合検知");
  panelB.elements["reload-latest-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(panelB.elements["yaml-input"].value, yamlFromA2, "最新設定を読み込めるべき");
  assertEqual(panelB.elements["conflict-banner"].className.includes("visible"), false, "競合解消されるべき");
});

test("sidepanel: Ctrl+Enter / Cmd+Enter 連打がBusy制御を迂回せずApplyが重複実行されない", () => {
  let releaseFirstSave = () => {};
  let saveCalls = 0;
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    storageSetGate: async () => {
      saveCalls += 1;
      if (saveCalls === 1) {
        await new Promise((resolve) => {
          releaseFirstSave = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  // Ctrl+Enter と Cmd+Enter とボタンクリックを連打（変更ありYAMLで保存ゲートを発火）
  env.elements["yaml-input"].value = MULTI_PAGE_YAML + "\n";
  env.elements["yaml-input"].dispatchEvent("keydown", {
    ctrlKey: true,
    key: "Enter",
    preventDefault: () => {},
  });
  env.elements["yaml-input"].dispatchEvent("keydown", {
    metaKey: true,
    key: "Enter",
    preventDefault: () => {},
  });
  env.elements["yaml-input"].dispatchEvent("keydown", {
    ctrlKey: true,
    key: "Enter",
    preventDefault: () => {},
  });
  env.elements["clear-btn"].dispatchEvent("click");
  flushMicrotasks();

  assertEqual(env.sidepanel.getStateSnapshot().isBusy, true, "1回目のApply実行中はBusyであるべき");

  releaseFirstSave();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(saveCalls, 1, "保存は1回しか実行されないべき");
  assertEqual(sentMessages.length, 1, "描画メッセージも1回しか送信されないべき");
  assertEqual(env.sidepanel.getStateSnapshot().isBusy, false, "完了後にBusyが解除されるべき");
});

test("sidepanel: 旧 yamlConfig* 存在かつ新形式未保存時は移行確認バナーを表示し未確認での上書きを防止する", () => {
  const sentMessages = [];
  const legacyUrlYaml = 'rules:\n  - selector: "button"\n    color: "#007AFF"\n';
  const legacyDefaultYaml = 'rules:\n  - selector: "a"\n    color: "#FF3B30"\n';
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabUrl: "https://example.com/page",
    storageData: {
      yamlConfig: legacyDefaultYaml,
      "yamlConfig:https://example.com/page": legacyUrlYaml,
    },
  });
  flushMicrotasks();

  assertEqual(
    env.elements["legacy-migration-banner"].className.includes("visible"),
    true,
    "旧設定検出時は移行確認バナーが表示されるべき"
  );
  assertEqual(env.elements["yaml-input"].disabled, true, "移行確認前はエディタが無効化されるべき");
  assertEqual(env.elements["apply-btn"].disabled, true, "移行確認前はApplyが無効化されるべき");
  assertEqual(env.storageSets.length, 0, "起動時に自動で既定値を書き込まないべき");

  // 1) エクスポートを実行
  env.elements["export-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  const exportedJson = env.sidepanel.getLastExportedLegacyJson();
  assertEqual(typeof exportedJson, "string", "エクスポートJSONが生成されるべき");
  const parsedExport = JSON.parse(exportedJson);
  assertEqual(parsedExport.entries.length, 2, "旧設定2件がすべてエクスポートに含まれるべき");

  // 2) 自動移行を実行
  env.elements["migrate-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    env.elements["legacy-migration-banner"].className.includes("visible"),
    false,
    "移行完了後はバナーが閉じるべき"
  );
  assertEqual(env.elements["yaml-input"].disabled, false, "移行完了後はエディタが有効化されるべき");
  assertEqual(env.elements["apply-btn"].disabled, false, "移行完了後はApplyが有効化されるべき");
  assertEqual(
    env.elements["current-page-name"].textContent,
    "移行: https://example.com/page",
    "移行されたURL固有ページが現在のタブに一致するべき"
  );
  assertEqual(env.storageData.legacyMigrationHandled, true, "移行済みフラグが記録されるべき");
  assertEqual(
    env.storageData["yamlConfig:https://example.com/page"],
    legacyUrlYaml,
    "安全のため元の旧キーは削除せず保持されるべき"
  );
});

test("sidepanel: 明示的に移行をスキップした場合のみ既定値で開始し旧設定キーは保持する", () => {
  const legacyYaml = 'rules:\n  - selector: "a"\n';
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabUrl: "https://example.com/page",
    storageData: {
      yamlConfig: legacyYaml,
    },
  });
  flushMicrotasks();

  assertEqual(env.elements["legacy-migration-banner"].className.includes("visible"), true, "バナー表示");
  env.elements["dismiss-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    env.elements["legacy-migration-banner"].className.includes("visible"),
    false,
    "スキップ後はバナーが閉じるべき"
  );
  assertEqual(env.elements["yaml-input"].value, env.config.DEFAULT_YAML, "既定値で開始されるべき");
  assertEqual(env.elements["apply-btn"].disabled, false, "操作が有効化されるべき");
  assertEqual(env.storageData.legacyMigrationHandled, true, "処理済みフラグが保存されるべき");
  assertEqual(env.storageData.yamlConfig, legacyYaml, "旧設定キー自体は削除されず保持されるべき");
});

test("multi-window: onChanged到達前の同時送信レースでもbackgroundのリビジョン検証が古いスナップショットの上書きを拒否する", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });

  const yamlA = MULTI_PAGE_YAML.replace("画面構成説明", "A先着");
  const yamlB = MULTI_PAGE_YAML.replace("画面構成説明", "B後着");

  let resA = null;
  let resB = null;
  sharedHub.background
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: yamlA,
      expectedGeneration: "initial",
      expectedRevision: 1,
      mutationId: "mut-A-1",
    })
    .then((r) => {
      resA = r;
    });
  sharedHub.background
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: yamlB,
      expectedGeneration: "initial",
      expectedRevision: 1,
      mutationId: "mut-B-1",
    })
    .then((r) => {
      resB = r;
    });

  flushMicrotasks();
  flushMicrotasks();

  assertEqual(resA && resA.ok, true, "先着Aは成功するべき");
  assertEqual(resA.state.yamlRevision, 2, "リビジョンが2になるべき");
  assertEqual(resB && resB.ok, false, "古いリビジョン1の後着Bは拒否されるべき");
  assertEqual(resB.code, "REVISION_CONFLICT", "REVISION_CONFLICTコードが返るべき");
  assertEqual(sharedHub.storageData.annotationsYaml, yamlA, "先着AのYAMLが保護されるべき");
});

test("sidepanel: Apply処理中に同一タブIDが別URLへ遷移したらルール適用をキャンセルしUIを最新タブへ同期する", () => {
  let releaseSave = () => {};
  let blockSave = false;
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    storageSetGate: async () => {
      if (blockSave) {
        blockSave = false;
        await new Promise((resolve) => {
          releaseSave = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  blockSave = true;
  env.elements["yaml-input"].value = MULTI_PAGE_YAML + "\n";
  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  // 保存中に同一タブID (1) が /area -> /settings へ画面遷移
  env.navigateTab(1, "http://localhost/settings");
  flushMicrotasks();

  releaseSave();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentMessages.length, 0, "同一タブ遷移後は旧URLのルールを送信せずキャンセルするべき");
  assertEqual(
    env.elements["current-page-name"].textContent,
    "設定ページ",
    "UIは遷移後のURLのページへ同期されるべき"
  );
  assertEqual(
    env.elements["error-message"].textContent.includes("遷移したため"),
    true,
    "画面遷移によるキャンセルエラーが表示されるべき"
  );
});

test("sidepanel: ルールセット切替中に同一タブIDが別URLへ遷移したら保存・適用をキャンセルしUIを最新タブへ同期する", () => {
  let releaseSave = () => {};
  let blockSave = false;
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    storageSetGate: async () => {
      if (blockSave) {
        blockSave = false;
        await new Promise((resolve) => {
          releaseSave = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  // 未フラッシュYAML編集の直後にドロップダウン切替し、フラッシュ保存中に同一タブが遷移
  blockSave = true;
  env.elements["yaml-input"].value = MULTI_PAGE_YAML + "\n";
  env.elements["yaml-input"].dispatchEvent("input");
  env.elements["ruleset-select"].value = "操作手順説明";
  env.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();

  env.navigateTab(1, "http://localhost/settings");
  flushMicrotasks();

  releaseSave();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentMessages.length, 0, "同一タブ遷移後は適用をキャンセルするべき");
  assertEqual(
    env.storageData.selectedRulesets && env.storageData.selectedRulesets["http://localhost/area"],
    undefined,
    "遷移後のキャンセル時は旧URLへの選択保存も中断するべき"
  );
  assertEqual(
    env.elements["current-page-name"].textContent,
    "設定ページ",
    "UIは遷移後ページへ同期されるべき"
  );
});

test("content: APPLY_ANNOTATIONS の expectedUrl と window.location.href が不一致なら描画せず URL_CHANGED を返す", () => {
  const elements = [new MockElement("a", { id: "a1", selectors: ["a"] })];
  const contentEnv = createContentEnv(elements, { href: "http://localhost/settings" });
  const res = contentEnv.dispatchMessage({
    type: "APPLY_ANNOTATIONS",
    expectedUrl: "http://localhost/area",
    rules: [{ selector: "a", color: "#FF3B30", padding: 0 }],
    startNumber: 1,
    numberingMode: "global",
    rounded: false,
  });

  assertEqual(res.ok, false, "URL不一致時は ok: false であるべき");
  assertEqual(res.code, "URL_CHANGED", "code は URL_CHANGED であるべき");
  assertEqual(
    contentEnv.document.getElementById("__webpage-annotator-overlay-root"),
    null,
    "オーバーレイは描画されないべき"
  );
});

test("multi-window: 移行スキップは既定YAMLと処理済み状態を同一トランザクションで保存し別パネルも空文字にならず既定YAMLへ同期される", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      yamlConfig: 'rules:\n  - selector: "a"\n',
    },
  });

  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "https://example.com/a",
  });
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "https://example.com/b",
  });
  flushMicrotasks();

  assertEqual(panelA.elements["legacy-migration-banner"].className.includes("visible"), true, "Aにバナー表示");
  assertEqual(panelB.elements["legacy-migration-banner"].className.includes("visible"), true, "Bにバナー表示");

  // パネルAで「移行せず既定値で開始」を押す
  panelA.elements["dismiss-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sharedHub.storageSets.length, 1, "既定YAMLと処理済みフラグは単一トランザクション（1回のset）で保存されるべき");
  assertEqual(sharedHub.storageData.annotationsYaml, panelA.config.DEFAULT_YAML, "既定YAMLがストレージに保存されるべき");
  assertEqual(sharedHub.storageData.legacyMigrationHandled, true, "処理済みフラグが保存されるべき");

  // パネルBも自動的に移行待ち解除＋既定YAMLへ同期される（空文字のままにならない）
  assertEqual(panelB.elements["legacy-migration-banner"].className.includes("visible"), false, "Bのバナーも閉じるべき");
  assertEqual(panelB.elements["yaml-input"].disabled, false, "Bのエディタが有効化されるべき");
  assertEqual(
    panelB.elements["yaml-input"].value,
    panelB.config.DEFAULT_YAML,
    "Bのエディタが空文字にならず既定YAMLへ同期されるべき"
  );
  assertEqual(
    panelB.sidepanel.getStateSnapshot().knownYamlRevision,
    sharedHub.storageData.yamlRevision,
    "Bのリビジョンも最新へ同期されるべき"
  );
});

test("multi-window: 読込失敗後のリセット復旧で新しい世代IDが発行され、既存パネルの高リビジョンによるCAS上書きや不整合が起きない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 5,
      storageGeneration: "initial",
    },
  });

  // パネルAは rev=5, gen="initial" で正常起動し編集中
  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();
  assertEqual(panelA.sidepanel.getStateSnapshot().knownYamlRevision, 5, "Aはrev=5を保持");

  const staleEditFromA = MULTI_PAGE_YAML.replace("画面構成説明", "Aの旧世代編集");
  panelA.elements["yaml-input"].value = staleEditFromA;
  panelA.elements["yaml-input"].dispatchEvent("input");

  // パネルBは一時的な読込障害でエラー状態に入る
  sharedHub.setStorageGetError("disk read failure");
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();
  assertEqual(panelB.sidepanel.getStateSnapshot().storageState, "error", "Bは読込エラー状態");

  // 読込が依然失敗する状況でも、Bが明示的リセットを実行 -> 新世代ID + rev=1 が発行される
  panelB.elements["reset-default-btn"].dispatchEvent("click");
  panelB.elements["confirm-reset-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  const newGen = sharedHub.storageData.storageGeneration;
  assertEqual(newGen !== "initial", true, "リセット後は新しい永続世代IDが発行されるべき");
  assertEqual(sharedHub.storageData.yamlRevision, 1, "新世代のリビジョンは1から開始されるべき");
  assertEqual(sharedHub.storageData.annotationsYaml, panelB.config.DEFAULT_YAML, "Bの初期化内容が保存されるべき");

  // パネルAは rev=5 > 1 であっても世代IDの変化を検知して競合状態に入るべき
  assertEqual(
    panelA.elements["conflict-banner"].className.includes("visible"),
    true,
    "rev番号が5->1へ変わっても世代ID変化によりAが競合を検知するべき"
  );

  // ストレージ読込障害が解消された後、Aの旧世代トークンで直接更新してもCASで拒否されるべき
  sharedHub.setStorageGetError(null);
  let staleRes = null;
  sharedHub.background
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: staleEditFromA,
      expectedGeneration: "initial",
      expectedRevision: 5,
      mutationId: "mut-stale-A",
    })
    .then((r) => {
      staleRes = r;
    });
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(staleRes && staleRes.ok, false, "旧世代からの更新は拒否されるべき");
  assertEqual(staleRes.code, "REVISION_CONFLICT", "REVISION_CONFLICTが返るべき");
  assertEqual(
    sharedHub.storageData.annotationsYaml,
    panelB.config.DEFAULT_YAML,
    "Bが初期化した新世代データが旧世代Aに上書きされないべき"
  );
});

test("background: STORAGE_UPDATE_YAML は expectedGeneration/expectedRevision 省略や force フラグを拒否し強制上書きは STORAGE_FORCE_OVERWRITE_YAML のみ許可する", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 3,
      storageGeneration: "gen-1",
    },
  });

  const newYaml = MULTI_PAGE_YAML.replace("画面構成説明", "不正上書き");
  let resMissing = null;
  let resForceFlag = null;
  let resForceMsg = null;

  sharedHub.background
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: newYaml,
    })
    .then((r) => {
      resMissing = r;
    });
  sharedHub.background
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: newYaml,
      force: true,
    })
    .then((r) => {
      resForceFlag = r;
    });

  flushMicrotasks();
  flushMicrotasks();

  assertEqual(resMissing && resMissing.ok, false, "CAS条件省略は拒否されるべき");
  assertEqual(resMissing.code, "INVALID_ARGUMENT", "INVALID_ARGUMENTを返すべき");
  assertEqual(resForceFlag && resForceFlag.ok, false, "通常メッセージのforceフラグは拒否されるべき");
  assertEqual(resForceFlag.code, "INVALID_ARGUMENT", "forceフラグだけでは通らないべき");
  assertEqual(sharedHub.storageData.annotationsYaml, MULTI_PAGE_YAML, "設定が上書きされないべき");

  // 専用メッセージ STORAGE_FORCE_OVERWRITE_YAML なら上書き可能
  sharedHub.background
    .handleStorageMessage({
      type: "STORAGE_FORCE_OVERWRITE_YAML",
      yaml: newYaml,
      mutationId: "mut-force-1",
    })
    .then((r) => {
      resForceMsg = r;
    });
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(resForceMsg && resForceMsg.ok, true, "専用メッセージは成功するべき");
  assertEqual(resForceMsg.state.yamlRevision, 4, "リビジョンが4に進むべき");
  assertEqual(sharedHub.storageData.annotationsYaml, newYaml, "専用メッセージで上書きされるべき");
});

test("multi-window: 同一内容でのApplyは冪等化されてリビジョンが上がらず、別ウィンドウの編集と不要な競合を起こさない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 2,
      storageGeneration: "gen-keep",
    },
  });

  const sentA = [];
  const panelA = createSidepanelEnv(jsyaml, sentA, undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();

  // ウィンドウBがYAMLを編集中（まだ保存前）
  const editFromB = MULTI_PAGE_YAML.replace("画面構成説明", "Bの編集中ルール");
  panelB.elements["yaml-input"].value = editFromB;
  panelB.elements["yaml-input"].dispatchEvent("input");

  // ウィンドウAがYAMLを変更せずにApplyを実行 -> 冪等化され書き込み・リビジョン増加なし
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentA.length, 1, "Aの描画適用自体は正常に実行されるべき");
  assertEqual(sharedHub.storageSets.length, 0, "同一内容のためストレージ書き込みは発生しないべき");
  assertEqual(sharedHub.storageData.yamlRevision, 2, "yamlRevisionは2のまま増えないべき");
  assertEqual(
    panelB.elements["conflict-banner"].className.includes("visible"),
    false,
    "Bに不要な競合バナーが出ないべき"
  );

  // その後Bがデバウンス保存しても競合せず正常保存できる
  panelB.runTimers();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sharedHub.storageData.annotationsYaml, editFromB, "Bの編集が競合なく保存されるべき");
  assertEqual(sharedHub.storageData.yamlRevision, 3, "Bの保存で初めてリビジョンが3になるべき");
});

test("multi-window: リクエスト単位のmutationIdにより自身の保存反映中に続けて編集しても誤って競合判定されない", () => {
  let releaseFirstSet = () => {};
  let blockFirstSet = true;
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
    storageSetGate: async () => {
      if (blockFirstSet) {
        blockFirstSet = false;
        await new Promise((resolve) => {
          releaseFirstSet = resolve;
        });
      }
    },
  });

  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();

  // 1回目の編集を保存開始（set の中で待機）
  const edit1 = MULTI_PAGE_YAML.replace("画面構成説明", "編集1");
  panelA.elements["yaml-input"].value = edit1;
  panelA.elements["yaml-input"].dispatchEvent("input");
  panelA.runTimers();
  flushMicrotasks();

  // 1回目の保存完了前にユーザーがエディタへ続けて2回目の編集を入力
  const edit2 = MULTI_PAGE_YAML.replace("画面構成説明", "編集2");
  panelA.elements["yaml-input"].value = edit2;
  panelA.elements["yaml-input"].dispatchEvent("input");

  // 1回目の保存が完了し onChanged が発火
  releaseFirstSet();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    panelA.elements["conflict-banner"].className.includes("visible"),
    false,
    "自身のmutationIdによるonChangedを外部競合と誤認しないべき"
  );
  assertEqual(
    panelA.elements["yaml-input"].value,
    edit2,
    "編集中の2回目の内容が1回目の反映で巻き戻されないべき"
  );

  // 続けて2回目のデバウンス保存も正常に完了できる
  panelA.runTimers();
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(sharedHub.storageData.annotationsYaml, edit2, "2回目の編集が正常に保存されるべき");
  assertEqual(sharedHub.storageData.yamlRevision, 3, "リビジョンが3へ進むべき");
});

test("multi-window: 旧設定の自動移行もCAS検証が働き、他パネルが先行移行済みの場合は強制上書きしない", () => {
  let releaseFirstSet = () => {};
  let blockFirstSet = false;
  const sharedHub = createSharedStorageHub({
    storageData: {
      yamlConfig: 'rules:\n  - selector: "a"\n',
    },
    storageSetGate: async () => {
      if (blockFirstSet) {
        blockFirstSet = false;
        await new Promise((resolve) => {
          releaseFirstSet = resolve;
        });
      }
    },
  });

  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "https://example.com/",
  });
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "https://example.com/",
  });
  flushMicrotasks();

  // パネルAが先に移行を完了し、さらに独自編集を保存する
  panelA.elements["migrate-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  const customYamlAfterMigration = panelA.elements["yaml-input"].value.replace(
    "移行されたルールセット",
    "移行後に編集したルール"
  );
  panelA.elements["yaml-input"].value = customYamlAfterMigration;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  // すでにパネルBはonChangedで最新化されているが、仮に古いCASトークン(rev=0)で移行リクエストが飛んでも拒否される
  let staleMigrateRes = null;
  sharedHub.background
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: MULTI_PAGE_YAML,
      expectedGeneration: "initial",
      expectedRevision: 0,
      markLegacyHandled: true,
      mutationId: "mut-stale-migrate",
    })
    .then((r) => {
      staleMigrateRes = r;
    });
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(staleMigrateRes && staleMigrateRes.ok, false, "古いリビジョンでの移行更新は拒否されるべき");
  assertEqual(staleMigrateRes.code, "REVISION_CONFLICT", "REVISION_CONFLICTが返るべき");
  assertEqual(
    sharedHub.storageData.annotationsYaml,
    customYamlAfterMigration,
    "パネルAの移行後編集が保護されるべき"
  );
  assertEqual(
    panelB.elements["yaml-input"].value,
    customYamlAfterMigration,
    "パネルBも最新内容に同期されているべき"
  );
});

test("multi-window: 初期化のSTORAGE_GET_STATE応答待ち中に他パネルがYAMLと選択ルールセットを更新しても古いスナップショットで確定せず再読込する", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
      selectedRulesets: {},
    },
  });

  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();

  let releasePanelBFirstGet = () => {};
  let panelBGetCount = 0;
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
    runtimeResponseGate: async (message) => {
      if (message && message.type === "STORAGE_GET_STATE") {
        panelBGetCount += 1;
        if (panelBGetCount === 1) {
          await new Promise((resolve) => {
            releasePanelBFirstGet = resolve;
          });
        }
      }
    },
  });
  flushMicrotasks();

  // パネルBは初期化の応答待ち（loading）状態
  assertEqual(panelB.sidepanel.getStateSnapshot().storageState, "loading", "パネルBは読込中であるべき");
  assertEqual(panelB.elements["yaml-input"].disabled, true, "読込中はエディタが無効であるべき");

  // その間にパネルAがYAMLと選択ルールセットを更新（onChangedがloading中のパネルBへ届く）
  const updatedYaml = MULTI_PAGE_YAML.replace("area定義一覧ページ", "最新area一覧ページ");
  panelA.elements["yaml-input"].value = updatedYaml;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  panelA.elements["ruleset-select"].value = "操作手順説明";
  panelA.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sharedHub.storageData.yamlRevision, 2, "ストレージはrev=2へ進んでいるべき");

  // 古いrev=1スナップショットを持っていたパネルBの初回STORAGE_GET_STATE応答を解放
  releasePanelBFirstGet();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(panelBGetCount >= 2, true, "初期化中変更を検知して最新状態を再読込するべき");
  assertEqual(panelB.sidepanel.getStateSnapshot().storageState, "ready", "パネルBがreadyへ遷移するべき");
  assertEqual(panelB.sidepanel.getStateSnapshot().knownYamlRevision, 2, "最新リビジョン2で確定するべき");
  assertEqual(panelB.elements["yaml-input"].value, updatedYaml, "最新YAMLで画面が確定するべき");
  assertEqual(
    panelB.elements["current-page-name"].textContent,
    "最新area一覧ページ",
    "最新ページ名が表示されるべき"
  );
  assertEqual(
    panelB.elements["current-ruleset-name"].textContent,
    "操作手順説明",
    "他パネルが更新した選択ルールセットも反映されるべき"
  );

  // パネルBがそのまま編集保存しても古いリビジョンによる競合にならず rev=3 へ保存できる
  const editFromB = updatedYaml.replace("操作手順説明", "Bからの更新ルール");
  panelB.elements["yaml-input"].value = editFromB;
  panelB.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    panelB.elements["conflict-banner"].className.includes("visible"),
    false,
    "最新リビジョン同期済みなので競合にならないべき"
  );
  assertEqual(sharedHub.storageData.annotationsYaml, editFromB, "パネルBの保存が成功するべき");
  assertEqual(sharedHub.storageData.yamlRevision, 3, "リビジョンが3へ進むべき");
});

test("multi-window: 初期化の読込中に他パネルが旧設定移行を完了しても移行バナーのまま確定せず最新状態で確定する", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      yamlConfig: 'rules:\n  - selector: "a"\n',
    },
  });

  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "https://example.com/",
  });
  flushMicrotasks();

  let releasePanelBFirstGet = () => {};
  let panelBGetCount = 0;
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "https://example.com/",
    runtimeResponseGate: async (message) => {
      if (message && message.type === "STORAGE_GET_STATE") {
        panelBGetCount += 1;
        if (panelBGetCount === 1) {
          await new Promise((resolve) => {
            releasePanelBFirstGet = resolve;
          });
        }
      }
    },
  });
  flushMicrotasks();

  // パネルBが移行待ちスナップショットを受信する前にパネルAが移行完了
  panelA.elements["migrate-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  releasePanelBFirstGet();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(panelBGetCount >= 2, true, "初期化中移行を検知して再読込するべき");
  assertEqual(panelB.sidepanel.getStateSnapshot().isMigrationPending, false, "移行待ち解除で確定するべき");
  assertEqual(
    panelB.elements["legacy-migration-banner"].className.includes("visible"),
    false,
    "移行確認バナーは非表示であるべき"
  );
  assertEqual(panelB.elements["yaml-input"].disabled, false, "エディタが有効化されるべき");
  assertEqual(
    panelB.elements["yaml-input"].value,
    sharedHub.storageData.annotationsYaml,
    "移行済みYAMLが表示されるべき"
  );
});

test("multi-window: 競合バナーの最新設定読込の応答待ち中に他パネルがさらに更新しても古い読込結果で巻き戻らない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });

  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });

  let blockReloadGet = false;
  let releaseReloadGet = () => {};
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
    runtimeResponseGate: async (message) => {
      if (blockReloadGet && message && message.type === "STORAGE_GET_STATE") {
        blockReloadGet = false;
        await new Promise((resolve) => {
          releaseReloadGet = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  // パネルBをローカル編集状態にし、パネルAがrev=2を保存 -> パネルBが競合状態に入る
  panelB.elements["yaml-input"].value = MULTI_PAGE_YAML.replace("画面構成説明", "Bのローカル編集");
  panelB.elements["yaml-input"].dispatchEvent("input");

  const yamlV2 = MULTI_PAGE_YAML.replace("画面構成説明", "Aのrev2");
  panelA.elements["yaml-input"].value = yamlV2;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(panelB.sidepanel.getStateSnapshot().hasExternalYamlConflict, true, "Bは競合状態であるべき");

  // パネルBが「最新設定を読み込む」を押下し、rev=2応答を保留
  blockReloadGet = true;
  panelB.elements["reload-latest-btn"].dispatchEvent("click");
  flushMicrotasks();

  // 応答待ち中にパネルAがrev=3を保存
  const yamlV3 = MULTI_PAGE_YAML.replace("画面構成説明", "Aのrev3");
  panelA.elements["yaml-input"].value = yamlV3;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  // 古いrev=2応答を解放
  releaseReloadGet();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(panelB.elements["yaml-input"].value, yamlV3, "rev=2で巻き戻らず最新のrev=3が表示されるべき");
  assertEqual(panelB.sidepanel.getStateSnapshot().knownYamlRevision, 3, "knownYamlRevisionは3であるべき");
  assertEqual(
    panelB.sidepanel.getStateSnapshot().hasExternalYamlConflict,
    false,
    "最新同期後に競合状態が解消されるべき"
  );
});

test("multi-window: 初期化中に外部変更が上限回数を超えて割り込み続けた場合は古い状態で編集許可せずエラー状態にする", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });

  let injectContinuousChanges = true;
  let changeCounter = 1;
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
    runtimeResponseGate: async (message) => {
      if (injectContinuousChanges && message && message.type === "STORAGE_GET_STATE") {
        changeCounter += 1;
        sharedHub.onChanged.fire(
          {
            annotationsYaml: {
              oldValue: MULTI_PAGE_YAML,
              newValue: MULTI_PAGE_YAML.replace("画面構成説明", `連続更新-${changeCounter}`),
            },
            yamlRevision: { oldValue: changeCounter - 1, newValue: changeCounter },
            storageGeneration: { oldValue: "initial", newValue: "initial" },
            yamlMutationId: { oldValue: null, newValue: `mut-other-${changeCounter}` },
          },
          "local"
        );
      }
    },
  });
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    env.sidepanel.getStateSnapshot().storageState,
    "error",
    "収束しない場合は古い状態でreadyにせずerror状態になるべき"
  );
  assertEqual(env.elements["yaml-input"].disabled, true, "エラー状態ではエディタが無効であるべき");
  assertEqual(env.elements["apply-btn"].disabled, true, "エラー状態ではApplyが無効であるべき");

  // 連続変更が止まったら再読み込みで正常復旧できる
  injectContinuousChanges = false;
  env.elements["retry-load-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(env.sidepanel.getStateSnapshot().storageState, "ready", "再読み込みでreadyへ復旧するべき");
  assertEqual(env.elements["yaml-input"].disabled, false, "復旧後はエディタが有効化されるべき");
});

test("sidepanel: 警告表示とエラー表示は独立しており警告表示後に保存失敗してもエラーが警告に上書きされない", () => {
  const yamlWithWarning = [
    'version: "1.0"',
    "pages:",
    '  - name: "area一覧"',
    '    url_pattern: "http://*/area"',
    "    rulesets:",
    '      - name: "警告あり"',
    "        rules:",
    '          - selector: "a"',
    '            color: ["red"]',
  ].join("\n");

  const env = createSidepanelEnv(jsyaml, [], { ok: true, count: 1, warnings: ["content警告"] }, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: yamlWithWarning },
  });
  flushMicrotasks();

  // 正常適用して警告を表示
  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(env.elements["warning-message"].className.includes("warning"), true, "警告領域に表示されるべき");
  assertEqual(env.elements["error-message"].className.includes("visible"), false, "エラー領域は空であるべき");

  // その後デバウンス保存が失敗しても警告領域とは独立してエラー領域に表示される
  env.hub.setStorageSetError("QUOTA_BYTES");
  env.elements["yaml-input"].value = yamlWithWarning + "\n";
  env.elements["yaml-input"].dispatchEvent("input");
  env.runTimers();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(env.elements["error-message"].className.includes("error"), true, "エラー領域に保存失敗が表示されるべき");
  assertEqual(env.elements["warning-message"].className.includes("warning"), true, "警告領域も独立して保持されるべき");
});

test("multi-window: 外部変更後に遅延したSTORAGE_UPDATE_YAMLレスポンスが届いても状態が巻き戻らずApplyが中止される", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });

  const sentA = [];
  let blockPanelAUpdateResponse = false;
  let releasePanelAUpdateResponse = () => {};
  const panelA = createSidepanelEnv(jsyaml, sentA, undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
    runtimeResponseGate: async (message) => {
      if (blockPanelAUpdateResponse && message && message.type === "STORAGE_UPDATE_YAML") {
        blockPanelAUpdateResponse = false;
        await new Promise((resolve) => {
          releasePanelAUpdateResponse = resolve;
        });
      }
    },
  });
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();

  // パネルAが編集してApply（backgroundでのrev=2保存は完了するが、パネルAへのレスポンスだけ遅延）
  const yamlFromA = MULTI_PAGE_YAML.replace("画面構成説明", "Aのルール").replace("area定義一覧ページ", "Aのページ名");
  panelA.elements["yaml-input"].value = yamlFromA;
  blockPanelAUpdateResponse = true;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sharedHub.storageData.yamlRevision, 2, "Aの保存自体はrev=2として完了しているべき");

  // レスポンス遅延中にパネルBがrev=3を保存 -> onChangedでパネルAの表示YAMLはBの最新へ更新される
  const yamlFromB = MULTI_PAGE_YAML.replace("画面構成説明", "Bの最新ルール").replace("area定義一覧ページ", "Bの最新ページ名");
  panelB.elements["yaml-input"].value = yamlFromB;
  panelB.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sharedHub.storageData.yamlRevision, 3, "Bの保存でrev=3へ進んでいるべき");
  assertEqual(panelA.elements["yaml-input"].value, yamlFromB, "パネルAの表示は既にBの最新YAMLへ同期済み");

  // 遅延していたパネルAの古い保存レスポンス(rev=2)を解放
  releasePanelAUpdateResponse();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentA.length, 0, "表示YAMLと異なる古いルールをタブへ送信せずApplyを中止するべき");
  assertEqual(panelA.elements["yaml-input"].value, yamlFromB, "表示YAMLは最新のyamlFromBのまま維持されるべき");
  assertEqual(panelA.sidepanel.getStateSnapshot().knownYamlRevision, 3, "knownYamlRevisionがrev=2へ巻き戻らないべき");
  assertEqual(
    panelA.elements["current-page-name"].textContent,
    "Bの最新ページ名",
    "ページ名UIも古いyamlFromAへ巻き戻らないべき"
  );
  assertEqual(
    panelA.elements["current-ruleset-name"].textContent,
    "Bの最新ルール",
    "ルールセット名UIも古いyamlFromAへ巻き戻らないべき"
  );
  assertEqual(
    panelA.elements["error-message"].className.includes("visible"),
    true,
    "中断理由のメッセージが表示されるべき"
  );

  // 確認後に再度Applyすれば最新のyamlFromBのルールが正しく適用される
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(sentA.length, 1, "再実行では最新ルールが1回送信されるべき");
  assertEqual(
    panelA.elements["status-message"].textContent.includes("Bの最新ルール"),
    true,
    "最新ルールセットが適用されたことが通知されるべき"
  );
});

test("multi-window: 外部リセットで世代が切り替わった後に遅延した旧世代の保存レスポンスが届いても巻き戻らずApplyが中止される", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 5,
      storageGeneration: "initial",
    },
  });

  const sentA = [];
  let blockPanelAUpdateResponse = false;
  let releasePanelAUpdateResponse = () => {};
  const panelA = createSidepanelEnv(jsyaml, sentA, undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
    runtimeResponseGate: async (message) => {
      if (blockPanelAUpdateResponse && message && message.type === "STORAGE_UPDATE_YAML") {
        blockPanelAUpdateResponse = false;
        await new Promise((resolve) => {
          releasePanelAUpdateResponse = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  // パネルAがrev=6を保存するがレスポンスが遅延
  const yamlFromA = MULTI_PAGE_YAML.replace("画面構成説明", "Aの旧世代更新");
  panelA.elements["yaml-input"].value = yamlFromA;
  blockPanelAUpdateResponse = true;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  // レスポンス遅延中に別パネルがエラー復旧リセットを実行（新世代 + rev=1）
  sharedHub.setStorageGetError("disk read error");
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();
  panelB.elements["reset-default-btn"].dispatchEvent("click");
  panelB.elements["confirm-reset-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  sharedHub.setStorageGetError(null);

  const newGeneration = sharedHub.storageData.storageGeneration;
  assertEqual(newGeneration !== "initial", true, "新世代IDが発行されているべき");
  assertEqual(sharedHub.storageData.yamlRevision, 1, "新世代のリビジョンは1であるべき");

  // 遅延していた旧世代(initial, rev=6 > 1)のレスポンスを解放
  releasePanelAUpdateResponse();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentA.length, 0, "旧世代のルールはタブへ送信せずApplyを中止するべき");
  assertEqual(
    panelA.sidepanel.getStateSnapshot().knownStorageGeneration,
    newGeneration,
    "knownStorageGenerationが旧世代initialへ巻き戻らないべき"
  );
  assertEqual(
    panelA.sidepanel.getStateSnapshot().knownYamlRevision,
    1,
    "knownYamlRevisionが旧世代の6へ巻き戻らないべき"
  );
  assertEqual(
    panelA.elements["yaml-input"].value,
    panelA.config.DEFAULT_YAML,
    "表示YAMLはリセット後の既定YAMLのまま維持されるべき"
  );
});

test("multi-window: 競合解決の強制上書きレスポンス遅延中に他パネルがさらに更新しても古いレスポンスで巻き戻らない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });

  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });

  let blockPanelBOverwriteResponse = false;
  let releasePanelBOverwriteResponse = () => {};
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
    runtimeResponseGate: async (message) => {
      if (blockPanelBOverwriteResponse && message && message.type === "STORAGE_FORCE_OVERWRITE_YAML") {
        blockPanelBOverwriteResponse = false;
        await new Promise((resolve) => {
          releasePanelBOverwriteResponse = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  // パネルBがローカル編集、パネルAがrev=2保存 -> パネルBが競合状態
  const yamlFromB = MULTI_PAGE_YAML.replace("画面構成説明", "Bの強制上書きルール");
  panelB.elements["yaml-input"].value = yamlFromB;
  panelB.elements["yaml-input"].dispatchEvent("input");

  const yamlFromA1 = MULTI_PAGE_YAML.replace("画面構成説明", "Aのrev2ルール");
  panelA.elements["yaml-input"].value = yamlFromA1;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(panelB.sidepanel.getStateSnapshot().hasExternalYamlConflict, true, "Bは競合状態であるべき");

  // パネルBが強制上書きを実行（rev=3）し、レスポンスを保留
  blockPanelBOverwriteResponse = true;
  panelB.elements["overwrite-yaml-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(sharedHub.storageData.yamlRevision, 3, "Bの強制上書き自体はrev=3で保存済み");

  // レスポンス保留中にパネルAがさらにrev=4を保存
  const yamlFromA2 = MULTI_PAGE_YAML.replace("画面構成説明", "Aの最新rev4ルール").replace(
    "area定義一覧ページ",
    "Aの最新rev4ページ"
  );
  panelA.elements["yaml-input"].value = yamlFromA2;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(sharedHub.storageData.yamlRevision, 4, "Aの更新でrev=4へ進んでいるべき");

  // 遅延していたBの強制上書きレスポンス(rev=3)を解放
  releasePanelBOverwriteResponse();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(panelB.elements["yaml-input"].value, yamlFromA2, "表示YAMLは最新のrev=4を維持するべき");
  assertEqual(panelB.sidepanel.getStateSnapshot().knownYamlRevision, 4, "knownYamlRevisionが3へ巻き戻らないべき");
  assertEqual(
    panelB.elements["current-page-name"].textContent,
    "Aの最新rev4ページ",
    "古いyamlFromBでUIが上書きされないべき"
  );
  assertEqual(
    panelB.elements["current-ruleset-name"].textContent,
    "Aの最新rev4ルール",
    "選択中ルール表示も最新のrev=4と一致するべき"
  );
});

test("multi-window: 遅延保存レスポンス到着前にローカル追加入力と外部更新で競合していた場合、古いレスポンスで競合状態やローカル編集が消されない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });

  let blockPanelAUpdateResponse = false;
  let releasePanelAUpdateResponse = () => {};
  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
    runtimeResponseGate: async (message) => {
      if (blockPanelAUpdateResponse && message && message.type === "STORAGE_UPDATE_YAML") {
        blockPanelAUpdateResponse = false;
        await new Promise((resolve) => {
          releasePanelAUpdateResponse = resolve;
        });
      }
    },
  });
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();

  // パネルAがedit1をデバウンス保存し、レスポンスを保留
  const edit1 = MULTI_PAGE_YAML.replace("画面構成説明", "Aの編集1");
  panelA.elements["yaml-input"].value = edit1;
  panelA.elements["yaml-input"].dispatchEvent("input");
  blockPanelAUpdateResponse = true;
  panelA.runTimers();
  flushMicrotasks();
  flushMicrotasks();

  // レスポンス待ち中にパネルAでさらにedit2へ追加入力
  const edit2 = MULTI_PAGE_YAML.replace("画面構成説明", "Aのローカル編集2");
  panelA.elements["yaml-input"].value = edit2;
  panelA.elements["yaml-input"].dispatchEvent("input");

  // パネルBがrev=3を保存 -> パネルAはedit2を保持したまま競合状態に入る
  const yamlFromB = MULTI_PAGE_YAML.replace("画面構成説明", "Bのrev3保存");
  panelB.elements["yaml-input"].value = yamlFromB;
  panelB.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(panelA.sidepanel.getStateSnapshot().hasExternalYamlConflict, true, "Aは競合状態に入るべき");

  // 遅延していたedit1(rev=2)のレスポンスを解放
  releasePanelAUpdateResponse();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(panelA.sidepanel.getStateSnapshot().hasExternalYamlConflict, true, "古いレスポンスで競合状態が解除されないべき");
  assertEqual(panelA.elements["conflict-banner"].className.includes("visible"), true, "競合バナーが維持されるべき");
  assertEqual(panelA.elements["yaml-input"].value, edit2, "ローカル編集中のedit2が破壊されないべき");
  assertEqual(sharedHub.storageData.annotationsYaml, yamlFromB, "ストレージの最新yamlFromBが維持されるべき");
});

test("multi-window: 外部更新後に遅れて届いた自己mutationのonChangedイベントでリビジョンや世代が巻き戻らない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });

  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();

  // パネルAがrev=2を保存（mutationIdを記録）
  const yamlFromA = MULTI_PAGE_YAML.replace("画面構成説明", "Aのrev2");
  panelA.elements["yaml-input"].value = yamlFromA;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  const selfMutationId = sharedHub.storageData.yamlMutationId;
  assertEqual(sharedHub.storageData.yamlRevision, 2, "rev=2になっているべき");

  // パネルBがrev=3を保存
  const yamlFromB = MULTI_PAGE_YAML.replace("画面構成説明", "Bのrev3");
  panelB.elements["yaml-input"].value = yamlFromB;
  panelB.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(panelA.sidepanel.getStateSnapshot().knownYamlRevision, 3, "パネルAはrev=3へ同期済み");

  // 遅れて届いた古い自己mutationイベント(rev=2)を再配信しても巻き戻らない
  sharedHub.onChanged.fire(
    {
      annotationsYaml: { oldValue: MULTI_PAGE_YAML, newValue: yamlFromA },
      yamlRevision: { oldValue: 1, newValue: 2 },
      storageGeneration: { oldValue: "initial", newValue: "initial" },
      yamlMutationId: { oldValue: null, newValue: selfMutationId },
    },
    "local"
  );

  assertEqual(panelA.sidepanel.getStateSnapshot().knownYamlRevision, 3, "古い自己イベントでrev=2へ巻き戻らないべき");
  assertEqual(panelA.elements["yaml-input"].value, yamlFromB, "表示YAMLも最新のyamlFromBのまま維持されるべき");
});

test("multi-window: 移行競合中は上書き保存ボタンが無効化され空YAMLによる強制上書きがブロックされ最新状態の再読込が要求される", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      yamlConfig: 'rules:\n  - selector: "a"\n',
    },
  });

  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "https://example.com/",
  });
  flushMicrotasks();

  assertEqual(panelB.sidepanel.getStateSnapshot().isMigrationPending, true, "パネルBは移行確認待ちであるべき");
  assertEqual(panelB.elements["yaml-input"].value, "", "移行確認待ち中はエディタが空であるべき");
  assertEqual(panelB.elements["overwrite-yaml-btn"].disabled, true, "移行中はOverwriteボタンが無効であるべき");

  // 別パネルが先行して移行を完了したが、パネルBへonChangedが届く前のCAS競合レースを模擬
  const migratedByOtherPanel = [
    'version: "1.0"',
    "pages:",
    '  - name: "他パネル移行済み"',
    '    url_pattern: ".*"',
    "    rulesets:",
    '      - name: "移行ルール"',
    "        rules:",
    '          - selector: "a"',
  ].join("\n");
  sharedHub.storageData.annotationsYaml = migratedByOtherPanel;
  sharedHub.storageData.yamlRevision = 1;
  sharedHub.storageData.storageGeneration = "initial";
  sharedHub.storageData.legacyMigrationHandled = true;

  // パネルBで「新形式へ自動移行」を押下 -> CAS競合が発生
  panelB.elements["migrate-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(panelB.sidepanel.getStateSnapshot().isMigrationPending, true, "競合後はまだ移行待ちのまま");
  assertEqual(panelB.sidepanel.getStateSnapshot().hasExternalYamlConflict, true, "競合状態に入るべき");
  assertEqual(panelB.elements["conflict-banner"].className.includes("visible"), true, "競合バナーが表示されるべき");
  assertEqual(panelB.elements["overwrite-yaml-btn"].disabled, true, "移行競合中はOverwriteが無効化されるべき");
  assertEqual(panelB.elements["reload-latest-btn"].disabled, false, "最新設定を読み込むボタンは有効であるべき");
  assertEqual(
    panelB.elements["conflict-message"].textContent.includes("最新設定を読み込む"),
    true,
    "競合バナーで最新状態の再読込を要求するべき"
  );

  // 直接クリックイベントを発火しても空YAMLで強制上書きされない
  const setsBeforeOverwriteAttempt = sharedHub.storageSets.length;
  panelB.elements["overwrite-yaml-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    sharedHub.storageSets.length,
    setsBeforeOverwriteAttempt,
    "移行中の強制上書き試行でストレージへ書き込まないべき"
  );
  assertEqual(
    sharedHub.storageData.annotationsYaml,
    migratedByOtherPanel,
    "他パネルの移行済みYAMLが空YAMLで破壊されないべき"
  );
  assertEqual(
    panelB.elements["error-message"].textContent.includes("最新設定を読み込む"),
    true,
    "最新設定の読み込みを要求するエラーが表示されるべき"
  );

  // 「最新設定を読み込む」で最新状態を読み込むと正常に競合・移行待ちが解消される
  panelB.elements["reload-latest-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(panelB.sidepanel.getStateSnapshot().isMigrationPending, false, "再読込後は移行待ちが解消されるべき");
  assertEqual(panelB.sidepanel.getStateSnapshot().hasExternalYamlConflict, false, "再読込後は競合が解消されるべき");
  assertEqual(panelB.elements["yaml-input"].value, migratedByOtherPanel, "最新の移行済みYAMLが読み込まれるべき");
  assertEqual(panelB.elements["yaml-input"].disabled, false, "エディタが有効化されるべき");
});

test("multi-window: 移行保存のレスポンス遅延中に他パネルがさらに更新しても移行直後YAMLで最新状態を巻き戻さない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      yamlConfig: 'rules:\n  - selector: "a"\n',
    },
  });

  let blockPanelAMigrateResponse = false;
  let releasePanelAMigrateResponse = () => {};
  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "https://example.com/",
    runtimeResponseGate: async (message) => {
      if (blockPanelAMigrateResponse && message && message.type === "STORAGE_UPDATE_YAML") {
        blockPanelAMigrateResponse = false;
        await new Promise((resolve) => {
          releasePanelAMigrateResponse = resolve;
        });
      }
    },
  });
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "https://example.com/",
  });
  flushMicrotasks();

  // パネルAが移行を実行（rev=1保存済みだがパネルAへのレスポンスは遅延）
  blockPanelAMigrateResponse = true;
  panelA.elements["migrate-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  // パネルBはonChangedで移行完了を受け取り、さらに独自編集をrev=2として保存
  const editedByB = panelB.elements["yaml-input"].value.replace("移行されたルールセット", "Bが更新したルール");
  panelB.elements["yaml-input"].value = editedByB;
  panelB.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(sharedHub.storageData.yamlRevision, 2, "Bの更新でrev=2になっているべき");

  // 遅延していたパネルAの移行レスポンス(rev=1)を解放
  releasePanelAMigrateResponse();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(panelA.elements["yaml-input"].value, editedByB, "移行直後YAMLへ巻き戻らず最新のeditedByBを維持するべき");
  assertEqual(panelA.sidepanel.getStateSnapshot().knownYamlRevision, 2, "knownYamlRevisionも2を維持するべき");
  assertEqual(panelA.sidepanel.getStateSnapshot().isMigrationPending, false, "移行待ちは解除されているべき");
});

test("multi-window: 別パネルの保存が完了済みでonChanged未着のままApplyしても送信直前のブローカー確認で古いルールを送信せず最新設定へ同期する", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });

  const sentA = [];
  let blockTabQuery = false;
  let releaseTabQuery = () => {};
  const panelA = createSidepanelEnv(jsyaml, sentA, undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
    tabQueryGate: async () => {
      if (blockTabQuery) {
        blockTabQuery = false;
        await new Promise((resolve) => {
          releaseTabQuery = resolve;
        });
      }
    },
  });
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();

  // パネルAがrev=2を保存後、タブ取得で待機する
  const yamlFromA = MULTI_PAGE_YAML.replace("画面構成説明", "Aの古いルール").replace("area定義一覧ページ", "Aの古いページ");
  panelA.elements["yaml-input"].value = yamlFromA;
  blockTabQuery = true;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(sharedHub.storageData.yamlRevision, 2, "パネルAの保存はrev=2として完了しているべき");

  // onChangedの配信を抑止した状態で、パネルBがrev=3を保存完了（パネルAへonChangedは未着）
  sharedHub.setSuppressOnChanged(true);
  const yamlFromB = MULTI_PAGE_YAML.replace("画面構成説明", "Bの最新ルール").replace("area定義一覧ページ", "Bの最新ページ");
  let resB = null;
  sharedHub.background
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: yamlFromB,
      expectedGeneration: "initial",
      expectedRevision: 2,
      mutationId: "mut-b-unnotified",
    })
    .then((r) => {
      resB = r;
    });
  flushMicrotasks();
  assertEqual(resB && resB.ok, true, "パネルBのrev=3保存は成功しているべき");
  assertEqual(sharedHub.storageData.yamlRevision, 3, "ストレージ上はrev=3へ進んでいるべき");
  assertEqual(panelA.sidepanel.getStateSnapshot().knownYamlRevision, 2, "onChanged未着のためパネルAのローカル認識はまだrev=2");

  // パネルAのタブ取得を解放 -> 送信直前のブローカー再確認でrev=3を検知し送信中止
  releaseTabQuery();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentA.length, 0, "onChanged未着でも古いrev=2のルールをタブへ送信しないべき");
  assertEqual(panelA.sidepanel.getStateSnapshot().knownYamlRevision, 3, "パネルAはブローカーの最新rev=3へ同期されるべき");
  assertEqual(panelA.elements["yaml-input"].value, yamlFromB, "パネルAのエディタも最新YAMLへ同期されるべき");
  assertEqual(
    panelA.elements["current-ruleset-name"].textContent,
    "Bの最新ルール",
    "UIも最新ルールセットへ同期されるべき"
  );
  assertEqual(
    panelA.elements["error-message"].className.includes("visible"),
    true,
    "中断エラーが表示されるべき"
  );

  // 遅延していたonChangedを後から解放しても状態は壊れない
  sharedHub.setSuppressOnChanged(false);
  sharedHub.flushDeferredOnChanged();
  flushMicrotasks();
  assertEqual(panelA.sidepanel.getStateSnapshot().knownYamlRevision, 3, "遅延onChanged後もrev=3を維持するべき");
  assertEqual(panelA.elements["yaml-input"].value, yamlFromB, "遅延onChanged後も最新YAMLを維持するべき");
});

test("multi-window: onChanged未着のまま保存レスポンス遅延中に別パネルが更新またはリセットしても古い状態を採用せず送信しない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });

  const sentA = [];
  let blockPanelAUpdateResponse = false;
  let releasePanelAUpdateResponse = () => {};
  const panelA = createSidepanelEnv(jsyaml, sentA, undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
    runtimeResponseGate: async (message) => {
      if (blockPanelAUpdateResponse && message && message.type === "STORAGE_UPDATE_YAML") {
        blockPanelAUpdateResponse = false;
        await new Promise((resolve) => {
          releasePanelAUpdateResponse = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  // パネルAがrev=2を保存するがレスポンスが遅延
  const yamlFromA = MULTI_PAGE_YAML.replace("画面構成説明", "Aの遅延保存");
  panelA.elements["yaml-input"].value = yamlFromA;
  blockPanelAUpdateResponse = true;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(sharedHub.storageData.yamlRevision, 2, "Aの保存はrev=2完了済み");

  // onChangedを抑止したまま、別パネルが新世代へリセット（generation変更 + rev=1）
  sharedHub.setSuppressOnChanged(true);
  let resetRes = null;
  sharedHub.background
    .handleStorageMessage({
      type: "STORAGE_RESET_DEFAULT",
      yaml: panelA.config.DEFAULT_YAML,
      markLegacyHandled: true,
      mutationId: "mut-reset-unnotified",
    })
    .then((r) => {
      resetRes = r;
    });
  flushMicrotasks();
  assertEqual(resetRes && resetRes.ok, true, "リセットは成功しているべき");
  const newGeneration = resetRes.state.storageGeneration;
  assertEqual(newGeneration !== "initial", true, "新世代が発行されているべき");

  // 遅延していたrev=2レスポンスを解放（onChangedは依然として未着）
  releasePanelAUpdateResponse();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentA.length, 0, "onChanged未着でも旧世代のルールを送信しないべき");
  assertEqual(
    panelA.sidepanel.getStateSnapshot().knownStorageGeneration,
    newGeneration,
    "新世代へ同期されるべき"
  );
  assertEqual(panelA.sidepanel.getStateSnapshot().knownYamlRevision, 1, "新世代rev=1へ同期されるべき");
  assertEqual(
    panelA.elements["yaml-input"].value,
    panelA.config.DEFAULT_YAML,
    "リセット後の既定YAMLへ同期されるべき"
  );
  sharedHub.setSuppressOnChanged(false);
});

test("multi-window: content.js再注入中に別パネルが保存完了（onChanged未着）した場合、再送前のブローカー検証で古いルールを再送しない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });

  const sentA = [];
  let sendAttemptCount = 0;
  let executeScriptCount = 0;
  let releaseExecuteScript = () => {};

  const panelA = createSidepanelEnv(
    jsyaml,
    sentA,
    () => {
      sendAttemptCount += 1;
      if (sendAttemptCount === 1) {
        throw new Error("Could not establish connection. Receiving end does not exist.");
      }
      return { ok: true, count: 1, warnings: [] };
    },
    {
      sharedHub,
      tabId: 1,
      tabUrl: "http://localhost/area",
      executeScript: async () => {
        executeScriptCount += 1;
        await new Promise((resolve) => {
          releaseExecuteScript = resolve;
        });
        return [];
      },
    }
  );
  flushMicrotasks();

  // パネルAがApply -> 初回送信が未注入エラーで失敗し executeScript 待ちになる
  const yamlFromA = MULTI_PAGE_YAML.replace("画面構成説明", "Aの再注入前ルール");
  panelA.elements["yaml-input"].value = yamlFromA;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sendAttemptCount, 1, "初回sendMessageが1回試行されて失敗しているべき");
  assertEqual(executeScriptCount, 1, "content.jsの再注入が開始されているべき");

  // 再注入完了待ちの間に、onChanged未着のまま別パネルがrev=3を保存完了
  sharedHub.setSuppressOnChanged(true);
  const yamlFromB = MULTI_PAGE_YAML.replace("画面構成説明", "Bの最新ルール").replace("area定義一覧ページ", "Bの最新ページ");
  let resB = null;
  sharedHub.background
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: yamlFromB,
      expectedGeneration: "initial",
      expectedRevision: 2,
      mutationId: "mut-b-during-inject",
    })
    .then((r) => {
      resB = r;
    });
  flushMicrotasks();
  assertEqual(resB && resB.ok, true, "再注入中の別パネル保存は成功しているべき");

  // 再注入完了を解放 -> 再送前のブローカー再検証でrev=3を検知し再送を中止するべき
  releaseExecuteScript();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sendAttemptCount, 1, "再注入後の再送（2回目のsendMessage）は実行されないべき");
  assertEqual(sentA.length, 1, "成功する再送メッセージは送信されないべき");
  assertEqual(panelA.sidepanel.getStateSnapshot().knownYamlRevision, 3, "パネルAは最新rev=3へ同期されるべき");
  assertEqual(panelA.elements["yaml-input"].value, yamlFromB, "エディタも最新のyamlFromBへ同期されるべき");
  assertEqual(
    panelA.elements["error-message"].className.includes("visible"),
    true,
    "再送中断のエラーが表示されるべき"
  );
  sharedHub.setSuppressOnChanged(false);
});

test("multi-window: ドロップダウン切替で別パネルの保存完了済みかつonChanged未着なら選択保存も古いルール送信も中断して最新設定へ同期する", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });

  const sentA = [];
  const panelA = createSidepanelEnv(jsyaml, sentA, undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();

  // onChangedを抑止したまま、別パネルが別ルール構成(rev=2)を保存完了
  sharedHub.setSuppressOnChanged(true);
  const yamlFromB = [
    'version: "1.0"',
    "pages:",
    '  - name: "Bが更新したページ"',
    '    url_pattern: "http://*/area"',
    "    rulesets:",
    '      - name: "新ルールのみ"',
    "        rules:",
    '          - selector: "h1"',
  ].join("\n");
  let resB = null;
  sharedHub.background
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: yamlFromB,
      expectedGeneration: "initial",
      expectedRevision: 1,
      mutationId: "mut-b-before-dropdown",
    })
    .then((r) => {
      resB = r;
    });
  flushMicrotasks();
  assertEqual(resB && resB.ok, true, "別パネルのrev=2保存は成功しているべき");

  // パネルAはonChanged未着のためまだ古いルールセット「操作手順説明」を選べてしまう -> 切替実行
  panelA.elements["ruleset-select"].value = "操作手順説明";
  panelA.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentA.length, 0, "古いルールセットをタブへ送信しないべき");
  assertEqual(
    sharedHub.storageData.selectedRulesets,
    undefined,
    "古いYAMLのルールセット選択をストレージへ保存しないべき"
  );
  assertEqual(panelA.sidepanel.getStateSnapshot().knownYamlRevision, 2, "最新rev=2へ同期されるべき");
  assertEqual(panelA.elements["yaml-input"].value, yamlFromB, "最新YAMLへ同期されるべき");
  assertEqual(
    panelA.elements["current-ruleset-name"].textContent,
    "新ルールのみ",
    "UIも最新ルールセットへ更新されるべき"
  );
  sharedHub.setSuppressOnChanged(false);
});

test("multi-window: ドロップダウン切替の再注入中に別パネルが保存完了（onChanged未着）した場合、再送前のブローカー検証で古いルールを再送しない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });

  const sentA = [];
  let sendAttemptCount = 0;
  let releaseExecuteScript = () => {};

  const panelA = createSidepanelEnv(
    jsyaml,
    sentA,
    () => {
      sendAttemptCount += 1;
      if (sendAttemptCount === 1) {
        throw new Error("Receiving end does not exist.");
      }
      return { ok: true, count: 1, warnings: [] };
    },
    {
      sharedHub,
      tabId: 1,
      tabUrl: "http://localhost/area",
      executeScript: async () => {
        await new Promise((resolve) => {
          releaseExecuteScript = resolve;
        });
        return [];
      },
    }
  );
  flushMicrotasks();

  panelA.elements["ruleset-select"].value = "操作手順説明";
  panelA.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sendAttemptCount, 1, "初回sendMessageが失敗して再注入待ちであるべき");

  // 再注入中にonChanged未着のまま別パネルがrev=2へ更新
  sharedHub.setSuppressOnChanged(true);
  const yamlFromB = MULTI_PAGE_YAML.replace("操作手順説明", "Bの新しい手順");
  let resB = null;
  sharedHub.background
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: yamlFromB,
      expectedGeneration: "initial",
      expectedRevision: 1,
      mutationId: "mut-b-dropdown-inject",
    })
    .then((r) => {
      resB = r;
    });
  flushMicrotasks();
  assertEqual(resB && resB.ok, true, "別パネル更新は成功しているべき");

  releaseExecuteScript();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sendAttemptCount, 1, "再注入後に古いルールを再送しないべき");
  assertEqual(panelA.sidepanel.getStateSnapshot().knownYamlRevision, 2, "最新rev=2へ同期されるべき");
  assertEqual(panelA.elements["yaml-input"].value, yamlFromB, "最新YAMLへ同期されるべき");
  sharedHub.setSuppressOnChanged(false);
});

test("multi-window: 通常CAS競合後に空文字または不正なYAMLではOverwriteボタンが無効化されクリックしても保存前に検証でブロックされる", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });

  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();

  // パネルBが有効なローカル編集中（デバウンス前）に、パネルAがonChanged未着で先にrev=2保存 -> 通常CAS競合
  const yamlFromA = MULTI_PAGE_YAML.replace("画面構成説明", "Aの有効な設定");
  const validDraftFromB = MULTI_PAGE_YAML.replace("画面構成説明", "Bの編集中設定");
  panelB.elements["yaml-input"].value = validDraftFromB;
  panelB.elements["yaml-input"].dispatchEvent("input");

  sharedHub.setSuppressOnChanged(true);
  panelA.elements["yaml-input"].value = yamlFromA;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  sharedHub.setSuppressOnChanged(false);
  assertEqual(sharedHub.storageData.annotationsYaml, yamlFromA, "パネルAの有効設定がrev=2で保存されているべき");

  // パネルBでApply実行 -> 通常CAS競合発生
  panelB.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(panelB.sidepanel.getStateSnapshot().hasExternalYamlConflict, true, "パネルBは競合状態に入るべき");

  // 競合中にパネルBのエディタを空文字へ編集 -> Overwriteボタンは無効化されるべき
  panelB.elements["yaml-input"].value = "";
  panelB.elements["yaml-input"].dispatchEvent("input");
  assertEqual(
    panelB.elements["overwrite-yaml-btn"].disabled,
    true,
    "空文字へ編集したらOverwriteボタンは無効化されるべき"
  );
  assertEqual(
    panelB.elements["conflict-message"].textContent.includes("上書き保存は無効化"),
    true,
    "競合バナーで上書き無効の理由を案内するべき"
  );

  // 直接クリックイベントを発火しても保存前検証でブロックされ有効設定が破壊されない
  const setsBeforeEmptyOverwrite = sharedHub.storageSets.length;
  panelB.elements["overwrite-yaml-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    sharedHub.storageSets.length,
    setsBeforeEmptyOverwrite,
    "空文字の強制上書きではストレージへ一切書き込まないべき"
  );
  assertEqual(
    sharedHub.storageData.annotationsYaml,
    yamlFromA,
    "パネルAの有効設定が空文字で破壊されないべき"
  );
  assertEqual(
    panelB.sidepanel.getStateSnapshot().hasExternalYamlConflict,
    true,
    "ブロック後も競合状態が維持されるべき"
  );
  assertEqual(
    panelB.elements["error-message"].textContent.includes("YAMLを入力してください"),
    true,
    "空YAMLの検証エラーが表示されるべき"
  );

  // 構文エラー・スキーマ不正なYAMLへ編集してもOverwriteは無効のまま保存ブロックされる
  for (const invalidYaml of ["pages: [", 'version: "2.0"\npages: []', "   \n\t  "]) {
    panelB.elements["yaml-input"].value = invalidYaml;
    panelB.elements["yaml-input"].dispatchEvent("input");
    assertEqual(
      panelB.elements["overwrite-yaml-btn"].disabled,
      true,
      `不正YAML (${JSON.stringify(invalidYaml)}) ではOverwriteボタンが無効であるべき`
    );

    const setsBefore = sharedHub.storageSets.length;
    panelB.elements["overwrite-yaml-btn"].dispatchEvent("click");
    flushMicrotasks();
    flushMicrotasks();
    assertEqual(sharedHub.storageSets.length, setsBefore, "不正YAMLでは保存されないべき");
    assertEqual(sharedHub.storageData.annotationsYaml, yamlFromA, "有効設定が保持されるべき");
  }

  // 有効なYAMLへ修正するとOverwriteボタンが再び有効化され上書き保存できる
  const fixedYamlFromB = MULTI_PAGE_YAML.replace("画面構成説明", "Bの有効な上書き設定");
  panelB.elements["yaml-input"].value = fixedYamlFromB;
  panelB.elements["yaml-input"].dispatchEvent("input");
  assertEqual(
    panelB.elements["overwrite-yaml-btn"].disabled,
    false,
    "有効なYAMLへ修正したらOverwriteボタンが有効化されるべき"
  );

  panelB.elements["overwrite-yaml-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sharedHub.storageData.annotationsYaml, fixedYamlFromB, "有効なYAMLなら強制上書きできるべき");
  assertEqual(panelB.sidepanel.getStateSnapshot().hasExternalYamlConflict, false, "上書き成功後に競合が解消されるべき");
});

test("background: STORAGE_FORCE_OVERWRITE_YAML は空文字・空白のみ・構文エラー・スキーマ不正なYAMLをブローカー側で拒否し有効設定を保護する", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 3,
      storageGeneration: "gen-1",
    },
  });

  const invalidCases = [
    ["空文字", "", "INVALID_YAML"],
    ["空白のみ", "   \n\t  ", "INVALID_YAML"],
    ["構文エラー", "version: \"1.0\"\npages: [", "INVALID_YAML"],
    ["version不正", 'version: "2.0"\npages: []', "INVALID_YAML"],
    ["pages空配列", 'version: "1.0"\npages: []', "INVALID_YAML"],
    ["rules空配列", 'version: "1.0"\npages:\n  - name: "p"\n    url_pattern: ".*"\n    rulesets:\n      - name: "r"\n        rules: []', "INVALID_YAML"],
    ["非文字列", null, "INVALID_ARGUMENT"],
  ];

  for (const [label, invalidYaml, expectedCode] of invalidCases) {
    let res = null;
    sharedHub.background
      .handleStorageMessage({
        type: "STORAGE_FORCE_OVERWRITE_YAML",
        yaml: invalidYaml,
        mutationId: `mut-invalid-${label}`,
      })
      .then((r) => {
        res = r;
      });
    flushMicrotasks();

    assertEqual(res && res.ok, false, `ブローカーは ${label} の強制上書きを拒否するべき`);
    assertEqual(res && res.code, expectedCode, `${label} のエラーコードが ${expectedCode} であるべき`);
  }

  assertEqual(sharedHub.storageSets.length, 0, "不正な強制上書きでは1度もストレージへ書き込まないべき");
  assertEqual(sharedHub.storageData.annotationsYaml, MULTI_PAGE_YAML, "有効設定が一切破壊されないべき");
  assertEqual(sharedHub.storageData.yamlRevision, 3, "リビジョンも3のまま変化しないべき");

  // importScripts なし環境でも最低限の空文字防御が機能することを確認
  const fallbackHub = createSharedStorageHub({
    disableImportScripts: true,
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 2,
      storageGeneration: "gen-fb",
    },
  });
  let emptyFallbackRes = null;
  fallbackHub.background
    .handleStorageMessage({
      type: "STORAGE_FORCE_OVERWRITE_YAML",
      yaml: "   ",
    })
    .then((r) => {
      emptyFallbackRes = r;
    });
  flushMicrotasks();
  assertEqual(emptyFallbackRes && emptyFallbackRes.ok, false, "importScriptsなし環境でも空文字を拒否するべき");
  assertEqual(emptyFallbackRes && emptyFallbackRes.code, "INVALID_YAML", "INVALID_YAMLを返すべき");
  assertEqual(fallbackHub.storageData.annotationsYaml, MULTI_PAGE_YAML, "有効設定が維持されるべき");

  // sidepanel の直接ストレージフォールバック経路でも空文字・不正YAMLの強制上書きを拒否する
  const directEnv = createSidepanelEnv(jsyaml, [], undefined, {
    useDirectStorageFallback: true,
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });
  flushMicrotasks();
  directEnv.elements["yaml-input"].value = "";
  directEnv.elements["yaml-input"].dispatchEvent("input");
  directEnv.hub.onChanged.fire(
    {
      annotationsYaml: { oldValue: MULTI_PAGE_YAML, newValue: MULTI_PAGE_YAML.replace("画面構成説明", "他パネル更新") },
      yamlRevision: { oldValue: 1, newValue: 2 },
      storageGeneration: { oldValue: "initial", newValue: "initial" },
      yamlMutationId: { oldValue: null, newValue: "mut-other" },
    },
    "local"
  );
  directEnv.hub.storageData.annotationsYaml = MULTI_PAGE_YAML.replace("画面構成説明", "他パネル更新");
  directEnv.hub.storageData.yamlRevision = 2;
  assertEqual(directEnv.elements["overwrite-yaml-btn"].disabled, true, "フォールバック経路でも空YAML時はOverwrite無効");
  const setsBeforeDirect = directEnv.storageSets.length;
  directEnv.elements["overwrite-yaml-btn"].dispatchEvent("click");
  flushMicrotasks();
  assertEqual(directEnv.storageSets.length, setsBeforeDirect, "フォールバック経路でも空YAMLは上書きされないべき");
});

test("sidepanel: 選択ルールセット保存中にA→B→Aとタブ切替しても完了後に新しい選択状態がAへ復元・再同期される", () => {
  let blockSelectionSave = false;
  let releaseSelectionSave = () => {};
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
    storageSetGate: async (items) => {
      if (blockSelectionSave && Object.prototype.hasOwnProperty.call(items, "selectedRulesets")) {
        blockSelectionSave = false;
        await new Promise((resolve) => {
          releaseSelectionSave = resolve;
        });
      }
    },
  });

  const env = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();
  assertEqual(env.elements["ruleset-select"].value, "画面構成説明", "初期選択は先頭ルールセット");

  // onChanged未着かつselectedRulesets保存待機中に A -> B -> A へ切り替え
  sharedHub.setSuppressOnChanged(true);
  blockSelectionSave = true;
  env.elements["ruleset-select"].value = "操作手順説明";
  env.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();

  env.setTabUrl("http://localhost/settings", 2);
  env.tabEvents.onActivated.fire({ tabId: 2, windowId: 1 });
  flushMicrotasks();

  env.setTabUrl("http://localhost/area", 1);
  env.tabEvents.onActivated.fire({ tabId: 1, windowId: 1 });
  flushMicrotasks();

  releaseSelectionSave();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    env.elements["ruleset-select"].value,
    "操作手順説明",
    "保存完了後にAの新しい選択状態へ復元・再同期されるべき"
  );
  assertEqual(
    env.elements["current-ruleset-name"].textContent,
    "操作手順説明",
    "選択中ルール表示も新しい選択状態へ同期されるべき"
  );
  assertEqual(
    sharedHub.storageData.selectedRulesets["http://localhost/area"],
    "操作手順説明",
    "ストレージにも新しい選択状態が保存されているべき"
  );
  sharedHub.setSuppressOnChanged(false);
});

test("sidepanel: デバウンス未保存のYAML編集直後にタブ切替すると保存をフラッシュしてから切替先ページの候補を復元する", () => {
  const onlyAreaYaml = [
    'version: "1.0"',
    "pages:",
    '  - name: "area定義一覧ページ"',
    '    url_pattern: "http://*/area"',
    "    rulesets:",
    '      - name: "画面構成説明"',
    "        rules:",
    '          - selector: "a"',
  ].join("\n");

  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: onlyAreaYaml },
  });
  flushMicrotasks();

  // デバウンスタイマー発火前に設定ページを含むYAMLへ編集し、直後に設定ページタブへ切替
  env.elements["yaml-input"].value = MULTI_PAGE_YAML;
  env.elements["yaml-input"].dispatchEvent("input");
  assertEqual(env.storageSets.length, 0, "タブ切替前はデバウンス待ちで未保存");

  env.setTabUrl("http://localhost/settings", 2);
  env.tabEvents.onActivated.fire({ tabId: 2, windowId: 1 });
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(env.storageData.annotationsYaml, MULTI_PAGE_YAML, "タブ切替時に未保存YAMLがフラッシュ保存されるべき");
  assertEqual(
    env.elements["current-page-name"].textContent,
    "設定ページ",
    "フラッシュ後の最新設定を使って切替先ページが復元されるべき"
  );
  assertEqual(
    env.elements["current-ruleset-name"].textContent,
    "設定項目",
    "切替先ページのルールセットも最新設定から復元されるべき"
  );
});

test("sidepanel: Applyのタブ検索遅延中にタブBへ切り替えるとタブBへ誤描画せずキャンセルする", () => {
  let blockQuery = false;
  let releaseQuery = () => {};
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    tabQueryGate: async () => {
      if (blockQuery) {
        blockQuery = false;
        await new Promise((resolve) => {
          releaseQuery = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  // Apply開始時のgetActiveTabを遅延させ、検索完了前にタブBへ切り替え
  blockQuery = true;
  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  env.setTabUrl("http://localhost/settings", 2);
  env.tabEvents.onActivated.fire({ tabId: 2, windowId: 1 });
  flushMicrotasks();

  // 遅延していたgetActiveTabがタブBを返す
  releaseQuery();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentMessages.length, 0, "検索中のタブ切替で返ったタブBへ誤描画しないべき");
  assertEqual(
    env.elements["current-page-name"].textContent,
    "設定ページ",
    "UIは最新のタブBへ同期されるべき"
  );
  assertEqual(
    env.elements["error-message"].textContent.includes("タブが切り替わったため"),
    true,
    "タブ切替による適用キャンセルメッセージが表示されるべき"
  );
});

test("sidepanel: ルールセット切替のタブ検索遅延中に同名ルールセットを持つ別タブBへ切り替えると誤保存・誤描画せずキャンセルする", () => {
  const twoSimilarPagesYaml = [
    'version: "1.0"',
    "pages:",
    '  - name: "area1"',
    '    url_pattern_type: "regex"',
    '    url_pattern: "http://.*/area1$"',
    "    rulesets:",
    '      - name: "画面構成説明"',
    "        rules:",
    '          - selector: "a"',
    '      - name: "操作手順説明"',
    "        rules:",
    '          - selector: "button"',
    '  - name: "area2"',
    '    url_pattern_type: "regex"',
    '    url_pattern: "http://.*/area2$"',
    "    rulesets:",
    '      - name: "画面構成説明"',
    "        rules:",
    '          - selector: "h1"',
    '      - name: "操作手順説明"',
    "        rules:",
    '          - selector: "input"',
  ].join("\n");

  let blockQuery = false;
  let releaseQuery = () => {};
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area1",
    storageData: { annotationsYaml: twoSimilarPagesYaml },
    tabQueryGate: async () => {
      if (blockQuery) {
        blockQuery = false;
        await new Promise((resolve) => {
          releaseQuery = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  blockQuery = true;
  env.elements["ruleset-select"].value = "操作手順説明";
  env.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();

  env.setTabUrl("http://localhost/area2", 2);
  env.tabEvents.onActivated.fire({ tabId: 2, windowId: 1 });
  flushMicrotasks();

  releaseQuery();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentMessages.length, 0, "検索中に切り替わった別タブBへ誤描画しないべき");
  assertEqual(
    env.storageData.selectedRulesets && env.storageData.selectedRulesets["http://localhost/area2"],
    undefined,
    "別タブBのURLへ選択状態を誤保存しないべき"
  );
  assertEqual(
    env.elements["current-page-name"].textContent,
    "area2",
    "UIは最新のタブBへ同期されるべき"
  );
  assertEqual(
    env.elements["error-message"].textContent.includes("タブが切り替わったため"),
    true,
    "タブ切替によるキャンセルエラーが表示されるべき"
  );
});

test("sidepanel: Apply時に不正なYAMLと保存失敗が同時に起きても保存エラーよりYAML検証エラーを優先表示する", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    storageSetError: "QUOTA_BYTES quota exceeded",
  });
  flushMicrotasks();

  env.elements["yaml-input"].value = 'version: "1.0"\nnot-pages: true';
  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    env.elements["error-message"].textContent,
    "'pages' は配列で指定してください。",
    "保存失敗よりYAML検証エラーを優先して表示するべき"
  );
  assertEqual(
    env.elements["current-page-name"].textContent,
    "YAMLエラー",
    "ページ表示もYAMLエラー状態になるべき"
  );
  assertEqual(sentMessages.length, 0, "描画メッセージは送信されないべき");
});

test("sidepanel: ルールセット切替時に未保存の不正YAMLと保存失敗が同時に起きてもYAML検証エラーを優先表示する", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    storageSetError: "QUOTA_BYTES quota exceeded",
  });
  flushMicrotasks();

  env.elements["yaml-input"].value = 'version: "1.0"\nnot-pages: true';
  env.elements["yaml-input"].dispatchEvent("input");
  env.elements["ruleset-select"].value = "操作手順説明";
  env.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    env.elements["error-message"].textContent,
    "'pages' は配列で指定してください。",
    "切替時の保存失敗よりYAML検証エラーを優先表示するべき"
  );
  assertEqual(sentMessages.length, 0, "描画メッセージは送信されないべき");
});

test("sidepanel: Applyのtabs.queryがonActivatedより先に新規タブBを返してもタブBへ誤描画せずキャンセルする", () => {
  let blockQuery = false;
  let releaseQuery = () => {};
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    tabQueryGate: async () => {
      if (blockQuery) {
        blockQuery = false;
        await new Promise((resolve) => {
          releaseQuery = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  // Apply開始後、onActivated未着のまま実アクティブタブがタブBに変わり、tabs.queryが先にタブBを返す
  blockQuery = true;
  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  env.setTabUrl("http://localhost/settings", 2);
  releaseQuery();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentMessages.length, 0, "onActivated未着でも別タブBへ誤描画しないべき");
  assertEqual(
    env.elements["current-page-name"].textContent,
    "設定ページ",
    "UIは最新のタブBへ同期されるべき"
  );
  assertEqual(
    env.elements["error-message"].textContent.includes("タブが切り替わったため"),
    true,
    "タブ切替による適用キャンセルメッセージが表示されるべき"
  );
});

test("sidepanel: ルールセット切替のtabs.queryがonActivatedより先に同名ルールセットを持つ新規タブBを返しても誤保存・誤描画せずキャンセルする", () => {
  const twoSimilarPagesYaml = [
    'version: "1.0"',
    "pages:",
    '  - name: "area1"',
    '    url_pattern_type: "regex"',
    '    url_pattern: "http://.*/area1$"',
    "    rulesets:",
    '      - name: "画面構成説明"',
    "        rules:",
    '          - selector: "a"',
    '      - name: "操作手順説明"',
    "        rules:",
    '          - selector: "button"',
    '  - name: "area2"',
    '    url_pattern_type: "regex"',
    '    url_pattern: "http://.*/area2$"',
    "    rulesets:",
    '      - name: "画面構成説明"',
    "        rules:",
    '          - selector: "h1"',
    '      - name: "操作手順説明"',
    "        rules:",
    '          - selector: "input"',
  ].join("\n");

  let blockQuery = false;
  let releaseQuery = () => {};
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area1",
    storageData: { annotationsYaml: twoSimilarPagesYaml },
    tabQueryGate: async () => {
      if (blockQuery) {
        blockQuery = false;
        await new Promise((resolve) => {
          releaseQuery = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  blockQuery = true;
  env.elements["ruleset-select"].value = "操作手順説明";
  env.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();

  // onActivated未着のまま実アクティブタブがタブBに変わり、tabs.queryが先にタブBを返す
  env.setTabUrl("http://localhost/area2", 2);
  releaseQuery();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentMessages.length, 0, "onActivated未着でも別タブBへ誤描画しないべき");
  assertEqual(
    env.storageData.selectedRulesets && env.storageData.selectedRulesets["http://localhost/area2"],
    undefined,
    "別タブBのURLへ選択状態を誤保存しないべき"
  );
  assertEqual(
    env.elements["current-page-name"].textContent,
    "area2",
    "UIは最新のタブBへ同期されるべき"
  );
  assertEqual(
    env.elements["error-message"].textContent.includes("タブが切り替わったため"),
    true,
    "タブ切替によるキャンセルエラーが表示されるべき"
  );
});

test("sidepanel: クリアのtabs.queryがonActivatedより先に新規タブBを返しても別タブBをクリアせずキャンセルする", () => {
  let blockQuery = false;
  let releaseQuery = () => {};
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, { ok: true }, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    tabQueryGate: async () => {
      if (blockQuery) {
        blockQuery = false;
        await new Promise((resolve) => {
          releaseQuery = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  blockQuery = true;
  env.elements["clear-btn"].dispatchEvent("click");
  flushMicrotasks();

  env.setTabUrl("http://localhost/settings", 2);
  releaseQuery();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentMessages.length, 0, "onActivated未着でも別タブBへクリア送信しないべき");
  assertEqual(
    env.elements["current-page-name"].textContent,
    "設定ページ",
    "UIは最新のタブBへ同期されるべき"
  );
  assertEqual(
    env.elements["error-message"].textContent.includes("タブが切り替わったため"),
    true,
    "タブ切替によるクリアキャンセルメッセージが表示されるべき"
  );
});

test("multi-window: 不正YAMLのデバウンス保存・Apply・ルールセット切替・タブ切替フラッシュでは保存せずREVISION_CONFLICTでYAMLエラーを上書きしない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });

  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  const sentB = [];
  const panelB = createSidepanelEnv(jsyaml, sentB, undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();

  // パネルAがonChanged未着でrev=2へ更新（パネルBはrev=1のまま -> 保存を試みるとREVISION_CONFLICTになる状態）
  const yamlFromA = MULTI_PAGE_YAML.replace("画面構成説明", "Aの最新設定");
  sharedHub.setSuppressOnChanged(true);
  panelA.elements["yaml-input"].value = yamlFromA;
  panelA.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  sharedHub.setSuppressOnChanged(false);
  assertEqual(sharedHub.storageData.annotationsYaml, yamlFromA, "パネルAの有効設定が保存されているべき");
  const setsAfterA = sharedHub.storageSets.length;

  const invalidYaml = 'version: "1.0"\nnot-pages: true';

  // 1) デバウンス自動保存: 検証失敗で即終了し、保存も競合エラー上書きも行わない
  panelB.elements["yaml-input"].value = invalidYaml;
  panelB.elements["yaml-input"].dispatchEvent("input");
  panelB.runTimers();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sharedHub.storageSets.length, setsAfterA, "デバウンス時に不正YAMLを保存しないべき");
  assertEqual(sharedHub.storageData.annotationsYaml, yamlFromA, "有効な保存済みYAMLが維持されるべき");
  assertEqual(
    panelB.elements["error-message"].textContent,
    "'pages' は配列で指定してください。",
    "デバウンス時にREVISION_CONFLICTがYAMLエラーを上書きしないべき"
  );
  assertEqual(
    panelB.sidepanel.getStateSnapshot().hasExternalYamlConflict,
    false,
    "デバウンス検証失敗時に保存経路へ進まず競合状態にも遷移しないべき"
  );

  // 2) Apply: 検証失敗で即終了し、保存も競合エラー上書きも行わない
  panelB.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sharedHub.storageSets.length, setsAfterA, "Apply時に不正YAMLを保存しないべき");
  assertEqual(sharedHub.storageData.annotationsYaml, yamlFromA, "有効な保存済みYAMLが維持されるべき");
  assertEqual(
    panelB.elements["error-message"].textContent,
    "'pages' は配列で指定してください。",
    "Apply時にREVISION_CONFLICTがYAMLエラーを上書きしないべき"
  );
  assertEqual(sentB.length, 0, "不正YAMLでは描画送信しないべき");

  // 3) ルールセット切替: 未保存の不正YAMLがある状態で切替しても保存せずYAMLエラーを維持する
  panelB.elements["yaml-input"].value = invalidYaml;
  panelB.elements["yaml-input"].dispatchEvent("input");
  panelB.elements["ruleset-select"].value = "操作手順説明";
  panelB.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sharedHub.storageSets.length, setsAfterA, "ルールセット切替時に不正YAMLを保存しないべき");
  assertEqual(sharedHub.storageData.annotationsYaml, yamlFromA, "有効な保存済みYAMLが維持されるべき");
  assertEqual(
    panelB.elements["error-message"].textContent,
    "'pages' は配列で指定してください。",
    "ルールセット切替時にREVISION_CONFLICTがYAMLエラーを上書きしないべき"
  );
  assertEqual(sentB.length, 0, "不正YAMLでは描画送信しないべき");

  // 4) タブ切替フラッシュ: 未保存の不正YAMLがある状態でタブ切替しても保存せずYAMLエラーを維持する
  panelB.elements["yaml-input"].value = invalidYaml;
  panelB.elements["yaml-input"].dispatchEvent("input");
  panelB.setTabUrl("http://localhost/settings", 3);
  panelB.tabEvents.onActivated.fire({ tabId: 3, windowId: 1 });
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sharedHub.storageSets.length, setsAfterA, "タブ切替フラッシュ時に不正YAMLを保存しないべき");
  assertEqual(sharedHub.storageData.annotationsYaml, yamlFromA, "有効な保存済みYAMLが維持されるべき");
  assertEqual(
    panelB.elements["error-message"].textContent,
    "'pages' は配列で指定してください。",
    "タブ切替フラッシュ時にREVISION_CONFLICTがYAMLエラーを上書きしないべき"
  );
});

test("sidepanel: 単一ウィンドウでも不正YAMLのデバウンス保存・Apply・ルールセット切替・タブ切替で不正YAMLをストレージへ保存しない", () => {
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
  });
  flushMicrotasks();

  const invalidYaml = 'version: "1.0"\nnot-pages: true';

  // デバウンス保存
  env.elements["yaml-input"].value = invalidYaml;
  env.elements["yaml-input"].dispatchEvent("input");
  env.runTimers();
  flushMicrotasks();
  assertEqual(env.storageSets.length, 0, "デバウンス保存で不正YAMLを書き込まないべき");
  assertEqual(env.storageData.annotationsYaml, MULTI_PAGE_YAML, "有効なYAMLが保護されるべき");

  // Apply
  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  assertEqual(env.storageSets.length, 0, "Applyで不正YAMLを書き込まないべき");
  assertEqual(env.storageData.annotationsYaml, MULTI_PAGE_YAML, "有効なYAMLが保護されるべき");

  // ルールセット切替
  env.elements["yaml-input"].value = invalidYaml;
  env.elements["yaml-input"].dispatchEvent("input");
  env.elements["ruleset-select"].value = "操作手順説明";
  env.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  assertEqual(env.storageSets.length, 0, "ルールセット切替で不正YAMLを書き込まないべき");
  assertEqual(env.storageData.annotationsYaml, MULTI_PAGE_YAML, "有効なYAMLが保護されるべき");

  // タブ切替フラッシュ
  env.elements["yaml-input"].value = invalidYaml;
  env.elements["yaml-input"].dispatchEvent("input");
  env.setTabUrl("http://localhost/settings", 2);
  env.tabEvents.onActivated.fire({ tabId: 2, windowId: 1 });
  flushMicrotasks();
  assertEqual(env.storageSets.length, 0, "タブ切替フラッシュで不正YAMLを書き込まないべき");
  assertEqual(env.storageData.annotationsYaml, MULTI_PAGE_YAML, "有効なYAMLが保護されるべき");
});

test("sidepanel: レガシー移行が一部失敗した場合、完了扱いにせず未移行キーの表示・エクスポート・再試行マージ経路を維持する", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      yamlConfig: 'rules:\n  - selector: "a"\n    color: "#FF3B30"\n',
      "yamlConfig:https://example.com/ok": 'rules:\n  - selector: "button"\n    color: "#007AFF"\n',
      "yamlConfig:https://example.com/broken": "rules: not-an-array",
    },
  });

  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "https://example.com/ok",
  });
  flushMicrotasks();

  assertEqual(
    panelA.elements["legacy-migration-banner"].className.includes("visible"),
    true,
    "初期状態で移行確認バナーが表示されるべき"
  );

  // 1) 一部失敗する移行を実行 -> 2件成功・1件失敗
  panelA.elements["migrate-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    sharedHub.storageData.legacyMigrationHandled === true,
    false,
    "未移行エントリが残る場合は legacyMigrationHandled を完了(true)にしないべき"
  );
  assertDeepEqual(
    sharedHub.storageData.legacyUnmigratedKeys,
    ["yamlConfig:https://example.com/broken"],
    "失敗した旧キーが未移行キー一覧として永続化されるべき"
  );
  assertEqual(
    panelA.elements["legacy-migration-banner"].className.includes("visible"),
    true,
    "未移行エントリが残る間は移行バナーが表示され続けるべき"
  );
  assertEqual(
    panelA.elements["legacy-migration-message"].textContent.includes("https://example.com/broken"),
    true,
    "未移行キーの情報がバナーに表示されるべき"
  );
  assertEqual(panelA.elements["yaml-input"].disabled, false, "移行成功分の編集は可能になるべき");
  assertEqual(
    panelA.elements["warning-message"].textContent.includes("スキップ"),
    true,
    "スキップ警告が表示されるべき"
  );

  // 2) パネルを再オープンしても未移行バナーと再試行・エクスポート経路が維持される
  const panelReloaded = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "https://example.com/ok",
  });
  flushMicrotasks();

  assertEqual(
    panelReloaded.elements["legacy-migration-banner"].className.includes("visible"),
    true,
    "再起動後も未移行バナーが消えず表示され続けるべき"
  );
  assertEqual(
    panelReloaded.sidepanel.getStateSnapshot().isMigrationPending,
    false,
    "移行済みYAMLがあるため編集ロックにはならないべき"
  );
  assertDeepEqual(
    panelReloaded.sidepanel.getStateSnapshot().legacyUnmigratedKeys,
    ["yamlConfig:https://example.com/broken"],
    "再起動後も未移行キー状態が復元されるべき"
  );

  // 3) エクスポートで未移行エントリをバックアップできる
  panelReloaded.elements["export-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  const exported = JSON.parse(panelReloaded.sidepanel.getLastExportedLegacyJson());
  assertEqual(exported.entries.length, 1, "未移行の1件がエクスポートされるべき");
  assertEqual(
    exported.entries[0].key,
    "yamlConfig:https://example.com/broken",
    "失敗した旧キーがエクスポートに含まれるべき"
  );
  assertEqual(exported.entries[0].yaml, "rules: not-an-array", "元の壊れたYAMLがエクスポートされるべき");

  // 4) 破損のまま再試行しても完了にならずバナーが残る
  panelReloaded.elements["migrate-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(
    panelReloaded.elements["legacy-migration-banner"].className.includes("visible"),
    true,
    "再試行失敗時はバナーが維持されるべき"
  );
  assertEqual(
    sharedHub.storageData.legacyMigrationHandled === true,
    false,
    "再試行失敗時は完了フラグを立てないべき"
  );

  // 5) 失敗していた旧キーを修復して再試行すると既存YAMLへマージされて移行完了になる
  sharedHub.storageLocal.set({
    "yamlConfig:https://example.com/broken": 'rules:\n  - selector: "h1"\n    color: "#34C759"\n',
  });
  flushMicrotasks();

  panelReloaded.elements["migrate-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    sharedHub.storageData.legacyMigrationHandled,
    true,
    "全未移行エントリの再移行成功で初めて完了フラグが立つべき"
  );
  assertDeepEqual(
    sharedHub.storageData.legacyUnmigratedKeys,
    [],
    "完了後は未移行キー一覧が空になるべき"
  );
  assertEqual(
    panelReloaded.elements["legacy-migration-banner"].className.includes("visible"),
    false,
    "全件完了後にバナーが閉じるべき"
  );

  const parsedFinal = panelReloaded.config.parseAndValidateConfig(sharedHub.storageData.annotationsYaml);
  assertEqual(parsedFinal.pages.length, 3, "既存2ページ＋再移行1ページの計3ページがマージされるべき");
  const matchedRepaired = panelReloaded.config.findMatchingPage(
    parsedFinal.pages,
    "https://example.com/broken"
  );
  assertEqual(
    matchedRepaired && matchedRepaired.name,
    "移行: https://example.com/broken",
    "再移行したURL固有ページが共通(.*)より優先してマッチするべき"
  );
});

test("sidepanel: レガシー一部失敗後に通知を閉じると既存の新形式YAMLを保持したまま移行完了にできる", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      yamlConfig: 'rules:\n  - selector: "a"\n',
      "yamlConfig:https://example.com/broken": "rules: not-an-array",
    },
  });

  const env = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "https://example.com/",
  });
  flushMicrotasks();

  env.elements["migrate-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(
    env.elements["legacy-migration-banner"].className.includes("visible"),
    true,
    "一部失敗時はバナーが残るべき"
  );

  // ユーザーが移行後のYAMLを編集（デバウンス前）してから通知を閉じる
  const editedYaml = env.elements["yaml-input"].value.replace(
    "移行されたルールセット",
    "ユーザー編集ルール"
  );
  env.elements["yaml-input"].value = editedYaml;
  env.elements["yaml-input"].dispatchEvent("input");

  env.elements["dismiss-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    env.elements["legacy-migration-banner"].className.includes("visible"),
    false,
    "明示的に閉じたらバナーが非表示になるべき"
  );
  assertEqual(sharedHub.storageData.legacyMigrationHandled, true, "完了フラグが保存されるべき");
  assertDeepEqual(sharedHub.storageData.legacyUnmigratedKeys, [], "未移行キー一覧がクリアされるべき");
  assertEqual(
    sharedHub.storageData.annotationsYaml,
    editedYaml,
    "既定値で上書きされずユーザーの編集済みYAMLが保持されるべき"
  );
  assertEqual(
    sharedHub.storageData["yamlConfig:https://example.com/broken"],
    "rules: not-an-array",
    "元の旧設定キーは削除されず保持されるべき"
  );
});

test("sidepanel: Apply処理中に同一タブがA→B→A遷移または再読込した場合、最終URLが同じでも古い適用を送信しない", () => {
  // ケース1: saveYamlImmediate 遅延中に A -> B -> A 遷移
  let releaseSave = () => {};
  let blockSave = false;
  const sentAba = [];
  const envAba = createSidepanelEnv(jsyaml, sentAba, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    storageSetGate: async () => {
      if (blockSave) {
        blockSave = false;
        await new Promise((resolve) => {
          releaseSave = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  blockSave = true;
  envAba.elements["yaml-input"].value = MULTI_PAGE_YAML + "\n";
  envAba.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  // A -> B -> A と遷移して最終URLが元の /area に戻る
  envAba.navigateTab(1, "http://localhost/settings");
  envAba.navigateTab(1, "http://localhost/area");
  flushMicrotasks();

  releaseSave();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentAba.length, 0, "A→B→A遷移後は最終URLが同じでも古いApplyを送信しないべき");
  assertEqual(
    envAba.elements["error-message"].textContent.includes("再読み込みまたは遷移したため"),
    true,
    "遷移キャンセルのエラーメッセージが表示されるべき"
  );

  // ケース2: tabs.query 遅延中に A -> B -> A 遷移および同一URL再読込
  for (const mode of ["aba", "reload"]) {
    let blockQuery = false;
    let releaseQuery = () => {};
    const sentMessages = [];
    const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
      tabId: 1,
      tabUrl: "http://localhost/area",
      tabStatus: "complete",
      storageData: { annotationsYaml: MULTI_PAGE_YAML },
      tabQueryGate: async () => {
        if (blockQuery) {
          blockQuery = false;
          await new Promise((resolve) => {
            releaseQuery = resolve;
          });
        }
      },
    });
    flushMicrotasks();

    blockQuery = true;
    env.elements["apply-btn"].dispatchEvent("click");
    flushMicrotasks();

    if (mode === "aba") {
      env.navigateTab(1, "http://localhost/settings");
      env.navigateTab(1, "http://localhost/area");
    } else {
      env.reloadTab(1, { completeAfter: true });
    }
    flushMicrotasks();

    releaseQuery();
    flushMicrotasks();
    flushMicrotasks();
    flushMicrotasks();

    assertEqual(
      sentMessages.length,
      0,
      `tabs.query遅延中の ${mode} 後に最終URLが同じでも古いApplyを送信しないべき`
    );
    assertEqual(
      env.elements["error-message"].textContent.includes("再読み込みまたは遷移したため"),
      true,
      `${mode} によるキャンセルメッセージが表示されるべき`
    );
  }
});

test("sidepanel: ルールセット切替の遅延中・再注入中に同一タブがA→B→A遷移・再読込・documentId変化した場合は送信せず、同一documentId時はdocumentId付きで再送する", () => {
  // 1) 再注入中にリロード (status: loading -> complete) が起きた場合、最終URLが同じでも再送しない
  const sentReload = [];
  let attemptReload = 0;
  let releaseInjectReload = () => {};
  const envReload = createSidepanelEnv(
    jsyaml,
    sentReload,
    () => {
      attemptReload += 1;
      if (attemptReload === 1) {
        throw new Error("Receiving end does not exist.");
      }
      return { ok: true, count: 1, warnings: [] };
    },
    {
      tabId: 1,
      tabUrl: "http://localhost/area",
      tabStatus: "complete",
      storageData: { annotationsYaml: MULTI_PAGE_YAML },
      executeScript: async () => {
        await new Promise((resolve) => {
          releaseInjectReload = resolve;
        });
        return [{ documentId: "doc-new" }];
      },
    }
  );
  flushMicrotasks();

  envReload.elements["ruleset-select"].value = "操作手順説明";
  envReload.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(attemptReload, 1, "初回sendMessageが失敗して再注入待ちであるべき");

  envReload.reloadTab(1, { completeAfter: true });
  releaseInjectReload();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(attemptReload, 1, "再注入中の再読込後は最終URLが同じでも再送しないべき");
  assertEqual(
    envReload.elements["error-message"].textContent.includes("再読み込みまたは遷移したため"),
    true,
    "再読込キャンセルのエラーメッセージが表示されるべき"
  );

  // 2) onUpdated未着でも executeScript の戻り値 documentId が開始時と異なる場合はキャンセルする
  const sentDocMismatch = [];
  let attemptDocMismatch = 0;
  const envDocMismatch = createSidepanelEnv(
    jsyaml,
    sentDocMismatch,
    () => {
      attemptDocMismatch += 1;
      if (attemptDocMismatch === 1) {
        throw new Error("Receiving end does not exist.");
      }
      return { ok: true, count: 1, warnings: [] };
    },
    {
      tabId: 1,
      tabUrl: "http://localhost/area",
      tabDocumentId: "doc-initial",
      storageData: { annotationsYaml: MULTI_PAGE_YAML },
      executeScript: async () => [{ documentId: "doc-reloaded" }],
    }
  );
  flushMicrotasks();

  envDocMismatch.elements["ruleset-select"].value = "操作手順説明";
  envDocMismatch.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(attemptDocMismatch, 1, "documentId不一致時は再送せずキャンセルするべき");
  assertEqual(
    envDocMismatch.elements["error-message"].textContent.includes("再読み込みまたは遷移したため"),
    true,
    "documentId不一致によるキャンセルエラーが表示されるべき"
  );

  // 3) 遷移・再読込がなく同一 documentId の再注入なら documentId オプション付きで再送成功する
  const sentDocOk = [];
  let attemptDocOk = 0;
  const envDocOk = createSidepanelEnv(
    jsyaml,
    sentDocOk,
    () => {
      attemptDocOk += 1;
      if (attemptDocOk === 1) {
        throw new Error("Receiving end does not exist.");
      }
      return { ok: true, count: 2, warnings: [] };
    },
    {
      tabId: 1,
      tabUrl: "http://localhost/area",
      tabDocumentId: "doc-same",
      storageData: { annotationsYaml: MULTI_PAGE_YAML },
      executeScript: async () => [{ documentId: "doc-same" }],
    }
  );
  flushMicrotasks();

  envDocOk.elements["ruleset-select"].value = "操作手順説明";
  envDocOk.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(attemptDocOk, 2, "同一documentIdの再注入後は再送が成功するべき");
  assertDeepEqual(
    sentDocOk[1].options,
    { documentId: "doc-same" },
    "再送時は documentId オプション付きで sendMessage が呼ばれるべき"
  );
});

test("multi-window: YAMLが一致していても保存後・送信直前に別パネルが同一URLの選択ルールセットを変更した場合（onChanged未着）は古いルールを適用せず最新選択へ同期する", () => {
  const threeRulesetsYaml = [
    'version: "1.0"',
    "pages:",
    '  - name: "area定義一覧ページ"',
    '    url_pattern: "http://*/area"',
    "    rulesets:",
    '      - name: "画面構成説明"',
    "        rules:",
    '          - selector: "a"',
    '      - name: "操作手順説明"',
    "        rules:",
    '          - selector: "button"',
    '      - name: "検証用ルール"',
    "        rules:",
    '          - selector: "h1"',
    '  - name: "設定ページ"',
    '    url_pattern: "http://*/settings"',
    "    rulesets:",
    '      - name: "設定項目"',
    "        rules:",
    '          - selector: "input"',
    '      - name: "詳細項目"',
    "        rules:",
    '          - selector: "select"',
  ].join("\n");

  // ケース1: ルールセット保存レスポンス遅延中（YAML・rev同一、onChanged未着）に別パネルが同URLを別ルールへ上書き
  const sharedHub1 = createSharedStorageHub({
    storageData: {
      annotationsYaml: threeRulesetsYaml,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });
  let blockSetRulesetResponse = false;
  let releaseSetRulesetResponse = () => {};
  const sentA1 = [];
  const panelA1 = createSidepanelEnv(jsyaml, sentA1, undefined, {
    sharedHub: sharedHub1,
    tabId: 1,
    tabUrl: "http://localhost/area",
    runtimeResponseGate: async (message) => {
      if (blockSetRulesetResponse && message && message.type === "STORAGE_SET_SELECTED_RULESET") {
        blockSetRulesetResponse = false;
        await new Promise((resolve) => {
          releaseSetRulesetResponse = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  sharedHub1.setSuppressOnChanged(true);
  blockSetRulesetResponse = true;
  panelA1.elements["ruleset-select"].value = "操作手順説明";
  panelA1.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();

  // 別パネルが同一YAML(rev=1)のまま同URLの選択ルールセットを「検証用ルール」へ変更
  let resB1 = null;
  sharedHub1.background
    .handleStorageMessage({
      type: "STORAGE_SET_SELECTED_RULESET",
      urlKey: "http://localhost/area",
      rulesetName: "検証用ルール",
      expectedGeneration: "initial",
      expectedRevision: 1,
      expectedYaml: threeRulesetsYaml,
    })
    .then((r) => {
      resB1 = r;
    });
  flushMicrotasks();
  assertEqual(resB1 && resB1.ok, true, "別パネルの選択変更は成功しているべき");

  releaseSetRulesetResponse();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentA1.length, 0, "保存後に別パネルが同URLの選択を変更したら古いルールをタブへ送信しないべき");
  assertEqual(
    panelA1.elements["current-ruleset-name"].textContent,
    "検証用ルール",
    "UIは最新の権威選択ルールセットへ同期されるべき"
  );
  assertEqual(
    panelA1.elements["error-message"].textContent.includes("選択中のルールセットが変更されたため"),
    true,
    "ルールセット変更による中断メッセージが表示されるべき"
  );
  sharedHub1.setSuppressOnChanged(false);

  // ケース2: Applyの再注入中に別パネルが同URLの選択ルールセットを変更（YAML・rev同一、onChanged未着）
  const sharedHub2 = createSharedStorageHub({
    storageData: {
      annotationsYaml: threeRulesetsYaml,
      yamlRevision: 1,
      storageGeneration: "initial",
      selectedRulesets: { "http://localhost/area": "画面構成説明" },
    },
  });
  const sentA2 = [];
  let attemptA2 = 0;
  let releaseInjectA2 = () => {};
  const panelA2 = createSidepanelEnv(
    jsyaml,
    sentA2,
    () => {
      attemptA2 += 1;
      if (attemptA2 === 1) {
        throw new Error("Receiving end does not exist.");
      }
      return { ok: true, count: 1, warnings: [] };
    },
    {
      sharedHub: sharedHub2,
      tabId: 1,
      tabUrl: "http://localhost/area",
      executeScript: async () => {
        await new Promise((resolve) => {
          releaseInjectA2 = resolve;
        });
        return [];
      },
    }
  );
  flushMicrotasks();

  panelA2.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(attemptA2, 1, "初回sendMessageが失敗して再注入待ちであるべき");

  sharedHub2.setSuppressOnChanged(true);
  let resB2 = null;
  sharedHub2.background
    .handleStorageMessage({
      type: "STORAGE_SET_SELECTED_RULESET",
      urlKey: "http://localhost/area",
      rulesetName: "検証用ルール",
      expectedGeneration: "initial",
      expectedRevision: 1,
      expectedYaml: threeRulesetsYaml,
    })
    .then((r) => {
      resB2 = r;
    });
  flushMicrotasks();
  assertEqual(resB2 && resB2.ok, true, "別パネルの選択変更は成功しているべき");

  releaseInjectA2();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(attemptA2, 1, "再注入後の送信直前照合で選択ルールセット不一致を検知し古いルールを再送しないべき");
  assertEqual(
    panelA2.elements["current-ruleset-name"].textContent,
    "検証用ルール",
    "Apply中断後もUIが最新の選択ルールセットへ同期されるべき"
  );
  sharedHub2.setSuppressOnChanged(false);

  // ケース3: 別URL(/settings)の選択ルールセットが変更されただけなら /area の適用は妨げられない
  const sharedHub3 = createSharedStorageHub({
    storageData: {
      annotationsYaml: threeRulesetsYaml,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });
  let blockOtherUrlResponse = false;
  let releaseOtherUrlResponse = () => {};
  const sentA3 = [];
  const panelA3 = createSidepanelEnv(jsyaml, sentA3, undefined, {
    sharedHub: sharedHub3,
    tabId: 1,
    tabUrl: "http://localhost/area",
    runtimeResponseGate: async (message) => {
      if (blockOtherUrlResponse && message && message.type === "STORAGE_SET_SELECTED_RULESET") {
        blockOtherUrlResponse = false;
        await new Promise((resolve) => {
          releaseOtherUrlResponse = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  sharedHub3.setSuppressOnChanged(true);
  blockOtherUrlResponse = true;
  panelA3.elements["ruleset-select"].value = "操作手順説明";
  panelA3.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();

  sharedHub3.background.handleStorageMessage({
    type: "STORAGE_SET_SELECTED_RULESET",
    urlKey: "http://localhost/settings",
    rulesetName: "詳細項目",
    expectedGeneration: "initial",
    expectedRevision: 1,
    expectedYaml: threeRulesetsYaml,
  });
  flushMicrotasks();

  releaseOtherUrlResponse();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentA3.length, 1, "別URLの選択変更だけなら対象URLのルール適用は成功するべき");
  assertEqual(sentA3[0].message.rules[0].selector, "button", "選択した操作手順説明が適用されるべき");
  sharedHub3.setSuppressOnChanged(false);
});

test("multi-window: リセット復旧レスポンス遅延中に他パネルが更新（onChanged未着）しても保存後の権威状態再読込により古いYAML・revisionへ巻き戻らない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 3,
      storageGeneration: "initial",
    },
  });

  // パネルBは一時的な読込障害でエラー状態に入る
  sharedHub.setStorageGetError("temporary disk failure");
  let blockResetResponse = false;
  let releaseResetResponse = () => {};
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
    runtimeResponseGate: async (message) => {
      if (blockResetResponse && message && message.type === "STORAGE_RESET_DEFAULT") {
        blockResetResponse = false;
        await new Promise((resolve) => {
          releaseResetResponse = resolve;
        });
      }
    },
  });
  flushMicrotasks();
  assertEqual(panelB.sidepanel.getStateSnapshot().storageState, "error", "Bは読込エラー状態");

  // ストレージ読込障害が解消された状況でBがリセット復旧を実行（レスポンス遅延＋onChanged抑止）
  sharedHub.setStorageGetError(null);
  sharedHub.setSuppressOnChanged(true);
  blockResetResponse = true;
  panelB.elements["reset-default-btn"].dispatchEvent("click");
  panelB.elements["confirm-reset-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  const resetGeneration = sharedHub.storageData.storageGeneration;
  assertEqual(resetGeneration !== "initial", true, "リセットで新世代IDが発行されているべき");
  assertEqual(sharedHub.storageData.yamlRevision, 1, "リセット直後はrev=1");

  // Bのリセットレスポンスが遅延している間に、別パネルが新世代のrev=2へカスタムYAMLを保存完了
  const newerYaml = MULTI_PAGE_YAML.replace("画面構成説明", "リセット後の最新設定");
  let resA = null;
  sharedHub.background
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: newerYaml,
      expectedGeneration: resetGeneration,
      expectedRevision: 1,
      mutationId: "mut-after-reset",
    })
    .then((r) => {
      resA = r;
    });
  flushMicrotasks();
  assertEqual(resA && resA.ok, true, "リセット後の別パネル更新は成功しているべき");
  assertEqual(sharedHub.storageData.yamlRevision, 2, "ストレージはrev=2へ進んでいるべき");

  // 遅延していたBの古いリセットレスポンス(rev=1, DEFAULT_YAML)を解放
  releaseResetResponse();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    panelB.sidepanel.getStateSnapshot().knownStorageGeneration,
    resetGeneration,
    "新世代IDが維持されるべき"
  );
  assertEqual(
    panelB.sidepanel.getStateSnapshot().knownYamlRevision,
    2,
    "遅延したリセットレスポンスのrev=1へ巻き戻らず権威状態のrev=2になるべき"
  );
  assertEqual(
    panelB.elements["yaml-input"].value,
    newerYaml,
    "遅延したリセットレスポンスのDEFAULT_YAMLへ巻き戻らず最新YAMLへ同期されるべき"
  );

  // 後から遅延していたonChanged（自分自身のrev=1含む）が到着しても巻き戻らない
  sharedHub.setSuppressOnChanged(false);
  sharedHub.flushDeferredOnChanged();
  flushMicrotasks();

  assertEqual(
    panelB.sidepanel.getStateSnapshot().knownYamlRevision,
    2,
    "遅延onChanged到着後もrev=2が維持されるべき"
  );
  assertEqual(
    panelB.elements["yaml-input"].value,
    newerYaml,
    "遅延onChanged到着後も最新YAMLが維持されるべき"
  );
});

test("multi-window: 移行破棄レスポンス遅延中（成功・競合とも）に他パネルが更新（onChanged未着）しても保存後の権威状態再読込により古いYAML・revisionへ巻き戻らない", () => {
  // ケース1: STORAGE_DISMISS_LEGACY が成功(rev=1)した後、レスポンス遅延中に他パネルがrev=2へ更新
  const sharedHub1 = createSharedStorageHub({
    storageData: {
      yamlConfig: 'rules:\n  - selector: "a"\n',
    },
  });
  let blockDismiss1 = false;
  let releaseDismiss1 = () => {};
  const panelA1 = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub: sharedHub1,
    tabId: 1,
    tabUrl: "https://example.com/a",
    runtimeResponseGate: async (message) => {
      if (blockDismiss1 && message && message.type === "STORAGE_DISMISS_LEGACY") {
        blockDismiss1 = false;
        await new Promise((resolve) => {
          releaseDismiss1 = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  sharedHub1.setSuppressOnChanged(true);
  blockDismiss1 = true;
  panelA1.elements["dismiss-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(sharedHub1.storageData.yamlRevision, 1, "移行破棄直後はrev=1");

  const newerYaml1 = MULTI_PAGE_YAML.replace("画面構成説明", "移行破棄後の最新設定");
  let resB1 = null;
  sharedHub1.background
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: newerYaml1,
      expectedGeneration: "initial",
      expectedRevision: 1,
      mutationId: "mut-after-dismiss",
    })
    .then((r) => {
      resB1 = r;
    });
  flushMicrotasks();
  assertEqual(resB1 && resB1.ok, true, "別パネルのrev=2更新は成功しているべき");

  releaseDismiss1();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    panelA1.sidepanel.getStateSnapshot().knownYamlRevision,
    2,
    "移行破棄の遅延レスポンス(rev=1)へ巻き戻らず権威状態のrev=2になるべき"
  );
  assertEqual(
    panelA1.elements["yaml-input"].value,
    newerYaml1,
    "移行破棄の遅延レスポンス(DEFAULT_YAML)へ巻き戻らず最新YAMLになるべき"
  );
  assertEqual(
    panelA1.elements["legacy-migration-banner"].className.includes("visible"),
    false,
    "移行バナーは閉じているべき"
  );

  sharedHub1.setSuppressOnChanged(false);
  sharedHub1.flushDeferredOnChanged();
  flushMicrotasks();
  assertEqual(panelA1.sidepanel.getStateSnapshot().knownYamlRevision, 2, "遅延onChanged後もrev=2維持");
  assertEqual(panelA1.elements["yaml-input"].value, newerYaml1, "遅延onChanged後も最新YAML維持");

  // ケース2: STORAGE_DISMISS_LEGACY が REVISION_CONFLICT(rev=1) を返し、その遅延中にさらにrev=2へ進んだ場合
  const sharedHub2 = createSharedStorageHub({
    storageData: {
      yamlConfig: 'rules:\n  - selector: "a"\n',
    },
  });
  let blockDismiss2 = false;
  let releaseDismiss2 = () => {};
  const panelA2 = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub: sharedHub2,
    tabId: 1,
    tabUrl: "https://example.com/a",
    runtimeResponseGate: async (message) => {
      if (blockDismiss2 && message && message.type === "STORAGE_DISMISS_LEGACY") {
        blockDismiss2 = false;
        await new Promise((resolve) => {
          releaseDismiss2 = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  sharedHub2.setSuppressOnChanged(true);
  // 先に別パネルが移行完了してrev=1を作成
  const yamlRev1 = MULTI_PAGE_YAML.replace("画面構成説明", "先着移行rev1");
  sharedHub2.background.handleStorageMessage({
    type: "STORAGE_UPDATE_YAML",
    yaml: yamlRev1,
    expectedGeneration: "initial",
    expectedRevision: 0,
    markLegacyHandled: true,
    mutationId: "mut-rev1",
  });
  flushMicrotasks();

  // パネルA2はrev=0のまま移行破棄を実行 -> REVISION_CONFLICT(state: rev=1)が返るが遅延させる
  blockDismiss2 = true;
  panelA2.elements["dismiss-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  // 競合レスポンス遅延中にさらに別パネルがrev=2へ更新
  const yamlRev2 = MULTI_PAGE_YAML.replace("画面構成説明", "最新rev2");
  sharedHub2.background.handleStorageMessage({
    type: "STORAGE_UPDATE_YAML",
    yaml: yamlRev2,
    expectedGeneration: "initial",
    expectedRevision: 1,
    mutationId: "mut-rev2",
  });
  flushMicrotasks();

  releaseDismiss2();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    panelA2.sidepanel.getStateSnapshot().knownYamlRevision,
    2,
    "競合レスポンスの古いrev=1へ巻き戻らず権威状態のrev=2になるべき"
  );
  assertEqual(
    panelA2.elements["yaml-input"].value,
    yamlRev2,
    "競合レスポンスの古いYAMLへ巻き戻らず最新rev=2のYAMLになるべき"
  );
  sharedHub2.setSuppressOnChanged(false);
});

test("sidepanel: 待機中の同一URL再読込後はcurrentTabDocumentIdが更新され次回Applyが成功し、実行中の再読込だけキャンセルされる", () => {
  // パターン1: onUpdated の loading / complete に新 documentId が載るケース
  const sent1 = [];
  const env1 = createSidepanelEnv(jsyaml, sent1, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    tabStatus: "complete",
    tabDocumentId: "doc-1",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
  });
  flushMicrotasks();

  // 待機中に同一URLでリロード（doc-1 -> doc-2）
  env1.reloadTab(1, { completeAfter: true, documentId: "doc-2" });
  flushMicrotasks();

  // リロード完了後の次回Applyは誤ってキャンセルされず正常に送信されるべき
  env1.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sent1.length, 1, "待機中の同一URL再読込後の次回Applyは成功するべき");
  assertDeepEqual(
    sent1[0].options,
    { documentId: "doc-2" },
    "更新された新documentId(doc-2)で送信されるべき"
  );

  // パターン2: onUpdated に documentId が載らないケース（loading/complete では未定義、tabs.query で新 documentId 返却）
  const sent2 = [];
  const env2 = createSidepanelEnv(jsyaml, sent2, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    tabStatus: "complete",
    tabDocumentId: "doc-a",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
  });
  flushMicrotasks();

  env2.tabEvents.onUpdated.fire(1, { status: "loading" }, { id: 1, url: "http://localhost/area", status: "loading" });
  env2.setTabUrl("http://localhost/area", 1, { status: "complete", documentId: "doc-b" });
  env2.tabEvents.onUpdated.fire(1, { status: "complete" }, { id: 1, url: "http://localhost/area", status: "complete" });
  flushMicrotasks();

  env2.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sent2.length, 1, "onUpdatedにdocumentIdが無くても待機中再読込後の次回Applyは成功するべき");
  assertDeepEqual(
    sent2[0].options,
    { documentId: "doc-b" },
    "再取得した新documentId(doc-b)で送信されるべき"
  );

  // パターン3: 実行中（tabs.query遅延中）の再読込だけキャンセルされ、その直後の再Applyは成功する
  let blockQuery3 = false;
  let releaseQuery3 = () => {};
  const sent3 = [];
  const env3 = createSidepanelEnv(jsyaml, sent3, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    tabStatus: "complete",
    tabDocumentId: "doc-10",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    tabQueryGate: async () => {
      if (blockQuery3) {
        blockQuery3 = false;
        await new Promise((resolve) => {
          releaseQuery3 = resolve;
        });
      }
    },
  });
  flushMicrotasks();

  blockQuery3 = true;
  env3.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  // Apply実行中に同一URLでリロード（doc-10 -> doc-11）
  env3.reloadTab(1, { completeAfter: true, documentId: "doc-11" });
  flushMicrotasks();

  releaseQuery3();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sent3.length, 0, "実行中の同一URL再読込では実行中Applyがキャンセルされるべき");
  assertEqual(
    env3.elements["error-message"].textContent.includes("再読み込みまたは遷移したため"),
    true,
    "実行中Applyのキャンセルエラーが表示されるべき"
  );

  // キャンセル後の次のApplyは新documentId(doc-11)で成功するべき
  env3.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sent3.length, 1, "実行中キャンセル後の次回Applyは成功するべき");
  assertDeepEqual(
    sent3[0].options,
    { documentId: "doc-11" },
    "次回Applyは最新のdoc-11で送信されるべき"
  );
});

test("multi-window: リセット復旧後の権威読込に失敗した場合は旧レスポンスを採用せずStorage Error状態を維持し再試行を要求する", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 3,
      storageGeneration: "initial",
    },
  });

  // パネルBは読込障害でエラー状態に入る
  sharedHub.setStorageGetError("persistent disk read failure");
  let blockResetResponse = false;
  let releaseResetResponse = () => {};
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabId: 2,
    tabUrl: "http://localhost/area",
    runtimeResponseGate: async (message) => {
      if (blockResetResponse && message && message.type === "STORAGE_RESET_DEFAULT") {
        blockResetResponse = false;
        await new Promise((resolve) => {
          releaseResetResponse = resolve;
        });
      }
    },
  });
  flushMicrotasks();
  assertEqual(panelB.sidepanel.getStateSnapshot().storageState, "error", "初期状態はerror");

  // 読込障害が続く状態でリセット確定（onChanged未着＋レスポンス遅延中に他パネルが更新した状況も再現）
  sharedHub.setSuppressOnChanged(true);
  blockResetResponse = true;
  panelB.elements["reset-default-btn"].dispatchEvent("click");
  panelB.elements["confirm-reset-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  const resetGeneration = sharedHub.storageData.storageGeneration;
  // 別経路でストレージがさらに新設定へ進んだ後に、パネルBの権威読込が依然失敗する状況を作る
  const newerYaml = MULTI_PAGE_YAML.replace("画面構成説明", "復旧検証失敗中の最新設定");
  sharedHub.storageData.annotationsYaml = newerYaml;
  sharedHub.storageData.yamlRevision = 2;

  releaseResetResponse();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  // 検証失敗時はresponse.state(DEFAULT_YAML, rev=1)を採用せずStorage Error状態を維持するべき
  assertEqual(
    panelB.sidepanel.getStateSnapshot().storageState,
    "error",
    "reset後の権威読込失敗時はStorage Error状態を維持するべき"
  );
  assertEqual(panelB.elements["yaml-input"].disabled, true, "エディタは無効のまま維持するべき");
  assertEqual(panelB.elements["apply-btn"].disabled, true, "適用ボタンは無効のまま維持するべき");
  assertEqual(panelB.elements["yaml-input"].value, "", "古いDEFAULT_YAMLをエディタへ反映しないべき");
  assertEqual(
    panelB.elements["storage-recovery-banner"].className.includes("visible"),
    true,
    "復旧バナーを表示したまま維持するべき"
  );
  assertEqual(
    panelB.elements["error-message"].textContent.includes("再試行"),
    true,
    "再試行を要求するエラーメッセージが表示されるべき"
  );

  // 読込障害が解消した後に「再読み込み」を押すと最新の権威状態へ安全に復帰できる
  sharedHub.setStorageGetError(null);
  sharedHub.setSuppressOnChanged(false);
  panelB.elements["retry-load-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(panelB.sidepanel.getStateSnapshot().storageState, "ready", "再読み込み成功後はreadyに復帰するべき");
  assertEqual(
    panelB.sidepanel.getStateSnapshot().knownStorageGeneration,
    resetGeneration,
    "新世代IDが同期されるべき"
  );
  assertEqual(
    panelB.sidepanel.getStateSnapshot().knownYamlRevision,
    2,
    "最新権威状態のrev=2が同期されるべき"
  );
  assertEqual(
    panelB.elements["yaml-input"].value,
    newerYaml,
    "最新権威状態のYAMLへ復帰するべき"
  );
});

test("sidepanel: tabs.TabにdocumentIdがない実Chrome構成でもwebNavigation.getFrame/onCommitted経由で注入・送信の両方をmain-frame documentIdへ限定する", () => {
  // 1) 再注入時に executeScript の target.documentIds と tabs.sendMessage の options.documentId の両方が限定される
  const sent1 = [];
  const injectTargets = [];
  let attempt1 = 0;
  const env1 = createSidepanelEnv(
    jsyaml,
    sent1,
    () => {
      attempt1 += 1;
      if (attempt1 === 1) {
        throw new Error("Could not establish connection. Receiving end does not exist.");
      }
      return { ok: true, count: 2, warnings: [] };
    },
    {
      tabId: 1,
      tabUrl: "http://localhost/area",
      tabStatus: "complete",
      tabDocumentId: "doc-main-1",
      storageData: { annotationsYaml: MULTI_PAGE_YAML },
      executeScript: async (details) => {
        injectTargets.push(details.target);
        return [{ frameId: 0, documentId: "doc-main-1", result: null }];
      },
    }
  );
  flushMicrotasks();

  env1.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sent1.length, 2, "初回送信＋再注入後再送の2回呼ばれるべき");
  assertDeepEqual(
    sent1[0].options,
    { documentId: "doc-main-1" },
    "初回tabs.sendMessageもmain-frame documentIdへ限定されるべき"
  );
  assertEqual(injectTargets.length, 1, "content.js再注入が1回呼ばれるべき");
  assertDeepEqual(
    injectTargets[0],
    { tabId: 1, documentIds: ["doc-main-1"] },
    "scripting.executeScriptの注入対象もdocumentIdsで限定されるべき"
  );
  assertDeepEqual(
    sent1[1].options,
    { documentId: "doc-main-1" },
    "再注入後のtabs.sendMessageもmain-frame documentIdへ限定されるべき"
  );

  // 2) onCommitted/onUpdated未着のまま同一URLで新documentへ切り替わった場合、getFrame検証とdocumentIds限定により新documentへ注入・送信しない
  const sent2 = [];
  let injectCalled2 = false;
  let blockSave2 = false;
  let releaseSave2 = () => {};
  const env2 = createSidepanelEnv(
    jsyaml,
    sent2,
    undefined,
    {
      tabId: 1,
      tabUrl: "http://localhost/area",
      tabStatus: "complete",
      tabDocumentId: "doc-old",
      enforceDocumentId: true,
      storageData: { annotationsYaml: MULTI_PAGE_YAML },
      storageSetGate: async () => {
        if (blockSave2) {
          blockSave2 = false;
          await new Promise((resolve) => {
            releaseSave2 = resolve;
          });
        }
      },
      executeScript: async (details) => {
        injectCalled2 = true;
        if (details.target.documentIds && !details.target.documentIds.includes(env2.getTabDocumentId(1))) {
          throw new Error(`No document with id: ${details.target.documentIds[0]}`);
        }
        return [{ frameId: 0, documentId: env2.getTabDocumentId(1) }];
      },
    }
  );
  flushMicrotasks();

  blockSave2 = true;
  env2.elements["yaml-input"].value = MULTI_PAGE_YAML + "\n";
  env2.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  // イベント発火なしで同一URLの新ドキュメントへ置き換わる
  env2.reloadTab(1, { fireEvent: false, completeAfter: true, documentId: "doc-new" });
  releaseSave2();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sent2.length, 0, "イベント未着でもwebNavigation.getFrameのdocumentId不一致で送信をキャンセルするべき");
  assertEqual(injectCalled2, false, "新ドキュメントへcontent.jsを注入しないべき");
  assertEqual(
    env2.elements["error-message"].textContent.includes("再読み込みまたは遷移したため"),
    true,
    "キャンセルエラーが表示されるべき"
  );

  // 3) 送信直前の極小レースで初回sendMessage後にdocumentが切り替わっても、executeScriptのdocumentIds限定エラーで新documentへ注入せずキャンセルする
  const sent3 = [];
  let injectAttempts3 = 0;
  const env3 = createSidepanelEnv(
    jsyaml,
    sent3,
    () => {
      throw new Error("Could not establish connection. Receiving end does not exist.");
    },
    {
      tabId: 1,
      tabUrl: "http://localhost/area",
      tabStatus: "complete",
      tabDocumentId: "doc-race-1",
      storageData: { annotationsYaml: MULTI_PAGE_YAML },
      beforeTabSendMessage: async () => {
        // 初回sendMessage送信後に別ドキュメントへ切り替わり（beforeInject検証をすり抜けてexecuteScriptまで到達するケースを模倣）
        env3.reloadTab(1, { fireEvent: false, completeAfter: true, documentId: "doc-race-2" });
      },
      getFrame: async () => ({
        // getFrameも遅延してまだ古いdoc-race-1を返したと仮定しても、Chrome側のexecuteScript(documentIds)が拒否する
        tabId: 1,
        frameId: 0,
        url: "http://localhost/area",
        documentId: "doc-race-1",
      }),
      executeScript: async (details) => {
        injectAttempts3 += 1;
        assertDeepEqual(
          details.target,
          { tabId: 1, documentIds: ["doc-race-1"] },
          "注入ターゲットは開始時のdoc-race-1に限定されるべき"
        );
        throw new Error("No document with id: doc-race-1");
      },
    }
  );
  flushMicrotasks();

  env3.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(injectAttempts3, 1, "doc-race-1限定でのみ注入が試行されるべき");
  assertEqual(sent3.length, 1, "再注入が拒否されたため再送は行われないべき");
  assertEqual(
    env3.elements["error-message"].textContent.includes("再読み込みまたは遷移したため"),
    true,
    "document不在エラーがキャンセルエラーとして扱われるべき"
  );
});

test("sidepanel: webNavigation不在環境ではscripting probeからmain-frame documentIdとtokenを取得し注入・送信を限定する", () => {
  const sent = [];
  const execCalls = [];
  let sendCount = 0;
  const env = createSidepanelEnv(
    jsyaml,
    sent,
    () => {
      sendCount += 1;
      if (sendCount === 1) {
        throw new Error("Could not establish connection. Receiving end does not exist.");
      }
      return { ok: true, count: 1, warnings: [] };
    },
    {
      tabId: 1,
      tabUrl: "http://localhost/area",
      tabStatus: "complete",
      tabDocumentId: "doc-probe-1",
      disableWebNavigation: true,
      storageData: { annotationsYaml: MULTI_PAGE_YAML },
      executeScript: async (details) => {
        execCalls.push(details);
        if (typeof details.func === "function") {
          return [
            {
              frameId: 0,
              documentId: env.getTabDocumentId(1),
              result: {
                url: "http://localhost/area",
                documentToken: `tok-${env.getTabDocumentId(1)}`,
              },
            },
          ];
        }
        return [{ frameId: 0, documentId: env.getTabDocumentId(1), result: null }];
      },
    }
  );
  flushMicrotasks();

  // 起動時にはscripting probeを勝手に走らせない
  assertEqual(execCalls.length, 0, "起動時に無断でscripting probeを実行しないべき");

  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  const probeCall = execCalls.find((c) => typeof c.func === "function");
  const injectCall = execCalls.find((c) => Array.isArray(c.files));
  assertEqual(Boolean(probeCall), true, "webNavigation不在時はscripting probeが実行されるべき");
  assertDeepEqual(
    probeCall.target,
    { tabId: 1, frameIds: [0] },
    "probeはmain-frame (frameIds: [0]) を対象にするべき"
  );
  assertEqual(Boolean(injectCall), true, "再注入が実行されるべき");
  assertDeepEqual(
    injectCall.target,
    { tabId: 1, documentIds: ["doc-probe-1"] },
    "probeで得たdocumentIdで注入対象が限定されるべき"
  );
  assertDeepEqual(
    sent[0].options,
    { documentId: "doc-probe-1" },
    "初回sendMessageもprobeで得たdocumentIdへ限定されるべき"
  );
  assertEqual(
    sent[0].message.expectedDocumentToken,
    "tok-doc-probe-1",
    "probeで得たdocumentTokenもメッセージへ付与されるべき"
  );
  assertDeepEqual(
    sent[1].options,
    { documentId: "doc-probe-1" },
    "再注入後のsendMessageもprobeで得たdocumentIdへ限定されるべき"
  );
});

test("content: expectedUrlが一致してもexpectedDocumentTokenが不一致ならAPPLY/CLEARともDOCUMENT_CHANGEDで拒否する", () => {
  const elements = [new MockElement("a", { id: "a1", selectors: ["a"] })];
  const contentEnv = createContentEnv(elements, { href: "http://localhost/area" });
  const actualToken = contentEnv.window.__webpageAnnotatorDocumentToken;
  assertEqual(typeof actualToken === "string" && actualToken.length > 0, true, "documentTokenが生成されるべき");

  const applyMismatch = contentEnv.dispatchMessage({
    type: "APPLY_ANNOTATIONS",
    expectedUrl: "http://localhost/area",
    expectedDocumentToken: "different-document-token",
    rules: [{ selector: "a", color: "#FF3B30", padding: 0 }],
    startNumber: 1,
    numberingMode: "global",
    rounded: false,
  });
  assertEqual(applyMismatch.ok, false, "token不一致のApplyは拒否されるべき");
  assertEqual(applyMismatch.code, "DOCUMENT_CHANGED", "codeはDOCUMENT_CHANGEDであるべき");
  assertEqual(
    contentEnv.document.getElementById("__webpage-annotator-overlay-root"),
    null,
    "オーバーレイは描画されないべき"
  );

  // 正しいtokenなら描画成功する
  const applyOk = contentEnv.dispatchMessage({
    type: "APPLY_ANNOTATIONS",
    expectedUrl: "http://localhost/area",
    expectedDocumentToken: actualToken,
    rules: [{ selector: "a", color: "#FF3B30", padding: 0 }],
    startNumber: 1,
    numberingMode: "global",
    rounded: false,
  });
  assertEqual(applyOk.ok, true, "token一致のApplyは成功するべき");

  // 別tokenのCLEARは既存オーバーレイを消さず拒否する
  const clearMismatch = contentEnv.dispatchMessage({
    type: "CLEAR_ANNOTATIONS",
    expectedUrl: "http://localhost/area",
    expectedDocumentToken: "different-document-token",
  });
  assertEqual(clearMismatch.ok, false, "token不一致のClearは拒否されるべき");
  assertEqual(clearMismatch.code, "DOCUMENT_CHANGED", "ClearのcodeもDOCUMENT_CHANGEDであるべき");
  assertEqual(
    Boolean(contentEnv.document.getElementById("__webpage-annotator-overlay-root")),
    true,
    "token不一致のClearでは既存オーバーレイが消されないべき"
  );
});

test("background/fallback: STORAGE_UPDATE_YAML はCAS一致・不一致を問わずリビジョン比較前に不正YAMLをINVALID_YAMLで拒否し保存しない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 3,
      storageGeneration: "gen-1",
    },
  });

  const invalidCases = [
    ["空文字", ""],
    ["空白のみ", "   \n\t  "],
    ["構文エラー", 'version: "1.0"\npages: ['],
    ["version不正", 'version: "2.0"\npages: []'],
    ["pages空配列", 'version: "1.0"\npages: []'],
    [
      "rules空配列",
      'version: "1.0"\npages:\n  - name: "p"\n    url_pattern: ".*"\n    rulesets:\n      - name: "r"\n        rules: []',
    ],
  ];

  // 1) background: CAS一致時でも不正YAMLを拒否し保存しない
  for (const [label, invalidYaml] of invalidCases) {
    let res = null;
    sharedHub.background
      .handleStorageMessage({
        type: "STORAGE_UPDATE_YAML",
        yaml: invalidYaml,
        expectedGeneration: "gen-1",
        expectedRevision: 3,
        mutationId: `mut-update-match-${label}`,
      })
      .then((r) => {
        res = r;
      });
    flushMicrotasks();
    assertEqual(res && res.ok, false, `CAS一致時でも ${label} は拒否されるべき`);
    assertEqual(res && res.code, "INVALID_YAML", `CAS一致時の ${label} は INVALID_YAML であるべき`);
  }

  // 2) background: CAS不一致時でも REVISION_CONFLICT より先に INVALID_YAML を返す
  for (const [label, invalidYaml] of invalidCases) {
    let res = null;
    sharedHub.background
      .handleStorageMessage({
        type: "STORAGE_UPDATE_YAML",
        yaml: invalidYaml,
        expectedGeneration: "stale-gen",
        expectedRevision: 1,
        mutationId: `mut-update-stale-${label}`,
      })
      .then((r) => {
        res = r;
      });
    flushMicrotasks();
    assertEqual(res && res.ok, false, `CAS不一致時でも ${label} は拒否されるべき`);
    assertEqual(
      res && res.code,
      "INVALID_YAML",
      `CAS不一致時の ${label} は REVISION_CONFLICT より先に INVALID_YAML であるべき`
    );
  }

  assertEqual(sharedHub.storageSets.length, 0, "不正YAMLでは一度もストレージへ書き込まないべき");
  assertEqual(sharedHub.storageData.annotationsYaml, MULTI_PAGE_YAML, "有効な保存済みYAMLが維持されるべき");
  assertEqual(sharedHub.storageData.yamlRevision, 3, "リビジョンも3のまま維持されるべき");

  // 3) importScriptsなし環境でも同様に拒否する
  const noImportHub = createSharedStorageHub({
    disableImportScripts: true,
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 2,
      storageGeneration: "gen-no-import",
    },
  });
  let noImportRes = null;
  noImportHub.background
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: "   ",
      expectedGeneration: "stale-gen",
      expectedRevision: 0,
    })
    .then((r) => {
      noImportRes = r;
    });
  flushMicrotasks();
  assertEqual(noImportRes && noImportRes.ok, false, "importScriptsなし環境でも空YAMLを拒否するべき");
  assertEqual(noImportRes && noImportRes.code, "INVALID_YAML", "REVISION_CONFLICTより先にINVALID_YAMLを返すべき");

  // 4) sidepanel の直接ストレージフォールバック経路でも CAS一致・不一致ともリビジョン比較前に INVALID_YAML を返す
  const directEnv = createSidepanelEnv(jsyaml, [], undefined, {
    useDirectStorageFallback: true,
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 3,
      storageGeneration: "gen-direct",
    },
  });
  flushMicrotasks();

  let fbMatchRes = null;
  directEnv.sidepanel
    .executeLocalStorageFallback({
      type: "STORAGE_UPDATE_YAML",
      yaml: 'version: "1.0"\nnot-pages: true',
      expectedGeneration: "gen-direct",
      expectedRevision: 3,
    })
    .then((r) => {
      fbMatchRes = r;
    });
  flushMicrotasks();
  assertEqual(fbMatchRes && fbMatchRes.ok, false, "フォールバック経路でもCAS一致時の不正YAMLを拒否するべき");
  assertEqual(fbMatchRes && fbMatchRes.code, "INVALID_YAML", "フォールバック経路でもINVALID_YAMLを返すべき");

  let fbStaleRes = null;
  directEnv.sidepanel
    .executeLocalStorageFallback({
      type: "STORAGE_UPDATE_YAML",
      yaml: "",
      expectedGeneration: "other-gen",
      expectedRevision: 0,
    })
    .then((r) => {
      fbStaleRes = r;
    });
  flushMicrotasks();
  assertEqual(fbStaleRes && fbStaleRes.ok, false, "フォールバック経路でもCAS不一致時の空YAMLを拒否するべき");
  assertEqual(
    fbStaleRes && fbStaleRes.code,
    "INVALID_YAML",
    "フォールバック経路でもREVISION_CONFLICTより先にINVALID_YAMLを返すべき"
  );
  assertEqual(directEnv.storageSets.length, 0, "フォールバック経路でもストレージへ一切書き込まないべき");
  assertEqual(directEnv.storageData.annotationsYaml, MULTI_PAGE_YAML, "有効なYAMLが保護されるべき");
});

test("config/sidepanel: 既存catch-allページ(url_pattern: '.*')がある状態で共通旧設定(yamlConfig)を再移行すると既存catch-allへ統合され到達可能になる", () => {
  const { config } = createConfigEnv(jsyaml);
  const existingYamlWithCatchAll = [
    'version: "1.0"',
    "pages:",
    '  - name: "管理画面"',
    '    url_pattern_type: "regex"',
    '    url_pattern: "https://example\\\\.com/admin"',
    "    rulesets:",
    '      - name: "管理ルール"',
    "        rules:",
    '          - selector: ".admin"',
    '  - name: "既存共通設定"',
    '    url_pattern_type: "regex"',
    '    url_pattern: ".*"',
    "    startNumber: 10",
    '    numberingMode: "global"',
    "    rounded: true",
    "    rulesets:",
    '      - name: "既存共通ルール"',
    "        rules:",
    '          - selector: "a"',
    '      - name: "移行された共通ルールセット"',
    "        rules:",
    '          - selector: "span"',
  ].join("\n");

  const migrated = config.migrateLegacyConfigs(
    [
      {
        key: "yamlConfig:https://example.com/only",
        url: "https://example.com/only",
        yaml: 'rules:\n  - selector: "button"\n    color: "#007AFF"\n',
      },
      {
        key: "yamlConfig",
        url: null,
        yaml: [
          "startNumber: 1",
          'numberingMode: "perRule"',
          "rounded: false",
          "rules:",
          '  - selector: "h1"',
          '    color: "#34C759"',
        ].join("\n"),
      },
    ],
    { existingYaml: existingYamlWithCatchAll }
  );

  const parsed = config.parseAndValidateConfig(migrated.yamlText);
  const catchAllPages = parsed.pages.filter((p) => p.urlPattern === ".*");
  assertEqual(catchAllPages.length, 1, "catch-allページが重複生成されず既存catch-allへ統合されるべき");

  // 1) URL固有の新規移行ページは catch-all より前で優先マッチする
  const matchedSpecific = config.findMatchingPage(parsed.pages, "https://example.com/only");
  assertEqual(
    matchedSpecific && matchedSpecific.name,
    "移行: https://example.com/only",
    "URL固有の移行ページがcatch-allより優先マッチするべき"
  );

  // 2) 任意URLでは統合されたcatch-allページがマッチし、既存・移行両方の共通ルールセットに到達できる
  const matchedCommon = config.findMatchingPage(parsed.pages, "https://any-other.example.com/page");
  assertEqual(matchedCommon && matchedCommon.name, "既存共通設定", "統合先catch-allページがマッチするべき");
  assertDeepEqual(
    matchedCommon.rulesets.map((rs) => rs.name),
    ["既存共通ルール", "移行された共通ルールセット", "移行された共通ルールセット (2)"],
    "既存ルールセットと重複回避した移行共通ルールセットがすべて到達可能であるべき"
  );

  const migratedCommonRs = matchedCommon.rulesets.find(
    (rs) => rs.name === "移行された共通ルールセット (2)"
  );
  assertEqual(migratedCommonRs.startNumber, 1, "移行共通ルールセットのstartNumberが既存ページ設定に上書きされないべき");
  assertEqual(migratedCommonRs.numberingMode, "perRule", "移行共通ルールセットのnumberingModeが保持されるべき");
  assertEqual(migratedCommonRs.rounded, false, "移行共通ルールセットのroundedが保持されるべき");
  assertEqual(migratedCommonRs.rules[0].selector, "h1", "移行共通ルールセットのselectorが保持されるべき");

  // 3) sidepanel 経由の部分再移行でもUIドロップダウンから移行共通ルールセットを選択・適用できる
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: config.DEFAULT_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
      legacyMigrationHandled: false,
      legacyUnmigratedKeys: ["yamlConfig"],
      yamlConfig: 'rules:\n  - selector: "h2"\n    color: "#FF9500"\n',
    },
  });
  const sent = [];
  const env = createSidepanelEnv(jsyaml, sent, undefined, {
    sharedHub,
    tabId: 1,
    tabUrl: "https://unmatched.example.org/docs",
  });
  flushMicrotasks();

  env.elements["migrate-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sharedHub.storageData.legacyMigrationHandled, true, "再移行完了になるべき");
  const selectOptions = env.elements["ruleset-select"].children.map((opt) => opt.value);
  assertEqual(
    selectOptions.includes("移行された共通ルールセット"),
    true,
    "ドロップダウンに移行された共通ルールセットが表示され到達可能になるべき"
  );

  env.elements["ruleset-select"].value = "移行された共通ルールセット";
  env.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sent.length, 1, "移行された共通ルールセットを選択・適用できるべき");
  assertEqual(sent[0].message.rules[0].selector, "h2", "移行された共通ルールセットのルールが適用されるべき");
});

test("background: 検証環境不足(config.jsまたはjs-yaml欠落)時は非空YAMLでもfail-openせずSTORAGE_ERRORで全保存経路を拒否する", () => {
  const hubNoModules = createSharedStorageHub({
    disableImportScripts: true,
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 4,
      storageGeneration: "gen-fail-closed",
    },
  });

  const requests = [
    [
      "STORAGE_UPDATE_YAML(不正YAML)",
      {
        type: "STORAGE_UPDATE_YAML",
        yaml: 'version: "2.0"\npages: []',
        expectedGeneration: "gen-fail-closed",
        expectedRevision: 4,
      },
    ],
    [
      "STORAGE_UPDATE_YAML(非空YAML)",
      {
        type: "STORAGE_UPDATE_YAML",
        yaml: MULTI_PAGE_YAML,
        expectedGeneration: "gen-fail-closed",
        expectedRevision: 4,
      },
    ],
    [
      "STORAGE_FORCE_OVERWRITE_YAML(不正YAML)",
      {
        type: "STORAGE_FORCE_OVERWRITE_YAML",
        yaml: "pages: [",
      },
    ],
    [
      "STORAGE_RESET_DEFAULT(非空YAML)",
      {
        type: "STORAGE_RESET_DEFAULT",
        yaml: MULTI_PAGE_YAML,
        markLegacyHandled: true,
      },
    ],
    [
      "STORAGE_DISMISS_LEGACY(非空YAML)",
      {
        type: "STORAGE_DISMISS_LEGACY",
        defaultYaml: MULTI_PAGE_YAML,
        expectedGeneration: "gen-fail-closed",
        expectedRevision: 4,
      },
    ],
  ];

  for (const [label, msg] of requests) {
    let res = null;
    hubNoModules.background.handleStorageMessage(msg).then((r) => {
      res = r;
    });
    flushMicrotasks();
    assertEqual(res && res.ok, false, `${label}: 検証不能時はfail-openせず拒否されるべき`);
    assertEqual(res && res.code, "STORAGE_ERROR", `${label}: codeはSTORAGE_ERRORであるべき`);
  }

  assertEqual(hubNoModules.storageSets.length, 0, "検証不能時は一度もストレージへ書き込まないべき");
  assertEqual(hubNoModules.storageData.annotationsYaml, MULTI_PAGE_YAML, "既存YAMLが保護されるべき");
  assertEqual(hubNoModules.storageData.yamlRevision, 4, "既存リビジョンが保護されるべき");

  // jsyaml のみ存在し config.js が欠落した不完全環境でも fail-open しないことを直接確認
  const partialGlobal = { jsyaml };
  const bgSource = readTextFile("background.js");
  const storageSource = readTextFile("src/storage-utils.js");
  new Function("globalThis", "self", storageSource)(partialGlobal, partialGlobal);
  const partialSets = [];
  const partialChrome = {
    storage: {
      local: {
        get: async () => ({
          annotationsYaml: MULTI_PAGE_YAML,
          yamlRevision: 1,
          storageGeneration: "gen-partial",
        }),
        set: async (items) => {
          partialSets.push(items);
        },
      },
    },
    runtime: {
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      onMessage: { addListener: () => {} },
    },
  };
  new Function("chrome", "globalThis", bgSource)(partialChrome, partialGlobal);
  let partialRes = null;
  partialGlobal.__webpageAnnotatorBackground
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: 'version: "1.0"\npages:\n  - name: "bad"\n    url_pattern: "["\n    rulesets: []',
      expectedGeneration: "gen-partial",
      expectedRevision: 1,
    })
    .then((r) => {
      partialRes = r;
    });
  flushMicrotasks();
  assertEqual(partialRes && partialRes.ok, false, "config.js欠落時はjsyamlのみでも拒否されるべき");
  assertEqual(partialRes && partialRes.code, "STORAGE_ERROR", "config.js欠落時はSTORAGE_ERRORを返すべき");
  assertEqual(partialSets.length, 0, "config.js欠落時はストレージへ書き込まないべき");
});

test("background/fallback: STORAGE_RESET_DEFAULT と STORAGE_DISMISS_LEGACY でもスキーマ検証を行い不正YAMLを保存させない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 3,
      storageGeneration: "gen-1",
      yamlConfig: 'rules:\n  - selector: "a"\n',
    },
  });

  const invalidYamls = [
    ["空文字", ""],
    ["空白のみ", "   \n  "],
    ["構文エラー", 'version: "1.0"\npages: ['],
    ["スキーマ不正", 'version: "2.0"\npages: []'],
    [
      "不正な正規表現",
      'version: "1.0"\npages:\n  - name: "p"\n    url_pattern_type: "regex"\n    url_pattern: "["\n    rulesets:\n      - name: "r"\n        rules:\n          - selector: "a"',
    ],
  ];

  // 1) background: STORAGE_RESET_DEFAULT
  for (const [label, invalidYaml] of invalidYamls) {
    let res = null;
    sharedHub.background
      .handleStorageMessage({
        type: "STORAGE_RESET_DEFAULT",
        yaml: invalidYaml,
        markLegacyHandled: true,
      })
      .then((r) => {
        res = r;
      });
    flushMicrotasks();
    assertEqual(res && res.ok, false, `STORAGE_RESET_DEFAULT(${label}) は拒否されるべき`);
    assertEqual(res && res.code, "INVALID_YAML", `STORAGE_RESET_DEFAULT(${label}) は INVALID_YAML であるべき`);
  }

  // 2) background: STORAGE_DISMISS_LEGACY (CAS一致・CAS不一致ともリビジョン比較前に検証)
  for (const [label, invalidYaml] of invalidYamls) {
    let resMatch = null;
    sharedHub.background
      .handleStorageMessage({
        type: "STORAGE_DISMISS_LEGACY",
        defaultYaml: invalidYaml,
        expectedGeneration: "gen-1",
        expectedRevision: 3,
      })
      .then((r) => {
        resMatch = r;
      });
    flushMicrotasks();
    assertEqual(resMatch && resMatch.ok, false, `STORAGE_DISMISS_LEGACY CAS一致(${label}) は拒否されるべき`);
    assertEqual(resMatch && resMatch.code, "INVALID_YAML", `STORAGE_DISMISS_LEGACY CAS一致(${label}) は INVALID_YAML であるべき`);

    let resStale = null;
    sharedHub.background
      .handleStorageMessage({
        type: "STORAGE_DISMISS_LEGACY",
        defaultYaml: invalidYaml,
        expectedGeneration: "stale-gen",
        expectedRevision: 0,
      })
      .then((r) => {
        resStale = r;
      });
    flushMicrotasks();
    assertEqual(resStale && resStale.ok, false, `STORAGE_DISMISS_LEGACY CAS不一致(${label}) は拒否されるべき`);
    assertEqual(
      resStale && resStale.code,
      "INVALID_YAML",
      `STORAGE_DISMISS_LEGACY CAS不一致(${label}) は REVISION_CONFLICT より先に INVALID_YAML であるべき`
    );
  }

  assertEqual(sharedHub.storageSets.length, 0, "不正YAMLのReset/Dismissでは一切ストレージへ書き込まないべき");
  assertEqual(sharedHub.storageData.annotationsYaml, MULTI_PAGE_YAML, "有効設定が保護されるべき");
  assertEqual(sharedHub.storageData.yamlRevision, 3, "リビジョン3が維持されるべき");
  assertEqual(sharedHub.storageData.storageGeneration, "gen-1", "世代gen-1が維持されるべき");

  // 3) background: 既存の保存済み annotationsYaml 自体が破損している状態での STORAGE_DISMISS_LEGACY も再保存を拒否する
  const corruptedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: 'version: "1.0"\nnot-pages: true',
      yamlRevision: 1,
      storageGeneration: "gen-corrupt",
      legacyMigrationHandled: false,
      legacyUnmigratedKeys: ["yamlConfig"],
      yamlConfig: 'rules:\n  - selector: "a"\n',
    },
  });
  let corruptDismissRes = null;
  corruptedHub.background
    .handleStorageMessage({
      type: "STORAGE_DISMISS_LEGACY",
      defaultYaml: MULTI_PAGE_YAML,
      expectedGeneration: "gen-corrupt",
      expectedRevision: 1,
    })
    .then((r) => {
      corruptDismissRes = r;
    });
  flushMicrotasks();
  assertEqual(corruptDismissRes && corruptDismissRes.ok, false, "既存YAML破損時のDismissも拒否されるべき");
  assertEqual(corruptDismissRes && corruptDismissRes.code, "INVALID_YAML", "codeはINVALID_YAMLであるべき");
  assertEqual(corruptedHub.storageSets.length, 0, "破損YAMLを新リビジョンで再保存しないべき");

  // 4) sidepanel 直接ストレージフォールバック経路でも Reset / Dismiss の不正YAMLを拒否する
  const directEnv = createSidepanelEnv(jsyaml, [], undefined, {
    useDirectStorageFallback: true,
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 2,
      storageGeneration: "gen-fb",
    },
  });
  flushMicrotasks();

  let fbResetNonStr = null;
  directEnv.sidepanel
    .executeLocalStorageFallback({
      type: "STORAGE_RESET_DEFAULT",
      yaml: null,
    })
    .then((r) => {
      fbResetNonStr = r;
    });
  flushMicrotasks();
  assertEqual(fbResetNonStr && fbResetNonStr.ok, false, "フォールバックResetで非文字列は拒否されるべき");
  assertEqual(fbResetNonStr && fbResetNonStr.code, "INVALID_ARGUMENT", "非文字列はINVALID_ARGUMENTであるべき");

  let fbResetInvalid = null;
  directEnv.sidepanel
    .executeLocalStorageFallback({
      type: "STORAGE_RESET_DEFAULT",
      yaml: 'version: "2.0"\npages: []',
    })
    .then((r) => {
      fbResetInvalid = r;
    });
  flushMicrotasks();
  assertEqual(fbResetInvalid && fbResetInvalid.ok, false, "フォールバックResetで不正YAMLは拒否されるべき");
  assertEqual(fbResetInvalid && fbResetInvalid.code, "INVALID_YAML", "不正YAMLはINVALID_YAMLであるべき");

  let fbDismissStaleInvalid = null;
  directEnv.sidepanel
    .executeLocalStorageFallback({
      type: "STORAGE_DISMISS_LEGACY",
      defaultYaml: "pages: [",
      expectedGeneration: "stale-gen",
      expectedRevision: 0,
    })
    .then((r) => {
      fbDismissStaleInvalid = r;
    });
  flushMicrotasks();
  assertEqual(fbDismissStaleInvalid && fbDismissStaleInvalid.ok, false, "フォールバックDismissで不正YAMLは拒否されるべき");
  assertEqual(
    fbDismissStaleInvalid && fbDismissStaleInvalid.code,
    "INVALID_YAML",
    "フォールバックDismissでもREVISION_CONFLICTより先にINVALID_YAMLを返すべき"
  );

  assertEqual(directEnv.storageSets.length, 0, "フォールバック経路でも一切ストレージへ書き込まないべき");
  assertEqual(directEnv.storageData.annotationsYaml, MULTI_PAGE_YAML, "フォールバック経路でも有効設定が保護されるべき");
});

test("sidepanel: ブローカーが検証不能などのSTORAGE_ERROR詳細を返した場合、Normal update・強制上書き・Reset・Legacy-dismissの全経路で詳細がUIに表示される", () => {
  const expectedDetail = "YAML検証モジュールが利用できないため";

  // 1) Normal update (Apply)
  const hubNormal = createSharedStorageHub({
    disableImportScripts: true,
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });
  const envNormal = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub: hubNormal,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();
  envNormal.elements["yaml-input"].value = MULTI_PAGE_YAML.replace("画面構成説明", "更新試行");
  envNormal.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(
    envNormal.elements["error-message"].textContent.includes(expectedDetail),
    true,
    "Normal update失敗時にブローカーのresponse.error詳細がUIに表示されるべき"
  );

  // 2) 強制上書き (Overwrite)
  const hubOverwrite = createSharedStorageHub({
    disableImportScripts: true,
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });
  const envOverwrite = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub: hubOverwrite,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();
  // ローカル編集＋外部変更通知で競合状態に入る
  envOverwrite.elements["yaml-input"].value = MULTI_PAGE_YAML.replace("画面構成説明", "ローカル案");
  envOverwrite.elements["yaml-input"].dispatchEvent("input");
  hubOverwrite.onChanged.fire(
    {
      annotationsYaml: {
        oldValue: MULTI_PAGE_YAML,
        newValue: MULTI_PAGE_YAML.replace("画面構成説明", "他ウィンドウ更新"),
      },
      yamlRevision: { oldValue: 1, newValue: 2 },
      storageGeneration: { oldValue: "initial", newValue: "initial" },
      yamlMutationId: { oldValue: null, newValue: "mut-other-ow" },
    },
    "local"
  );
  envOverwrite.elements["overwrite-yaml-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(
    envOverwrite.elements["error-message"].textContent.includes(expectedDetail),
    true,
    "強制上書き失敗時にブローカーのresponse.error詳細がUIに表示されるべき"
  );

  // 3) Reset (既定値で初期化)
  const hubReset = createSharedStorageHub({
    disableImportScripts: true,
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    storageGetError: "initial read error",
  });
  const envReset = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub: hubReset,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();
  hubReset.setStorageGetError(null);
  envReset.elements["reset-default-btn"].dispatchEvent("click");
  envReset.elements["confirm-reset-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(
    envReset.elements["error-message"].textContent.includes(expectedDetail),
    true,
    "Reset失敗時にブローカーのresponse.error詳細がUIに表示されるべき"
  );

  // 4) Legacy-dismiss (移行スキップ)
  const hubDismiss = createSharedStorageHub({
    disableImportScripts: true,
    storageData: {
      yamlConfig: 'rules:\n  - selector: "a"\n',
    },
  });
  const envDismiss = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub: hubDismiss,
    tabId: 1,
    tabUrl: "https://example.com/",
  });
  flushMicrotasks();
  envDismiss.elements["dismiss-legacy-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(
    envDismiss.elements["error-message"].textContent.includes(expectedDetail),
    true,
    "Legacy-dismiss失敗時にブローカーのresponse.error詳細がUIに表示されるべき"
  );
});

test("background/fallback: 型確認→YAML検証→CAS検証→CAS比較の順序で評価されCAS引数欠落時でも不正YAMLや検証不能エラーが優先される", () => {
  const hubNormal = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 2,
      storageGeneration: "gen-order",
    },
  });
  const hubNoValidator = createSharedStorageHub({
    disableImportScripts: true,
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 2,
      storageGeneration: "gen-order",
    },
  });

  // 1) background: CAS欠落＋不正YAML -> INVALID_YAML (CAS検証より先)
  for (const [label, msg] of [
    ["UPDATE(CAS欠落+不正YAML)", { type: "STORAGE_UPDATE_YAML", yaml: 'version: "2.0"\npages: []' }],
    [
      "DISMISS(CAS欠落+不正YAML)",
      { type: "STORAGE_DISMISS_LEGACY", defaultYaml: "pages: [" },
    ],
  ]) {
    let res = null;
    hubNormal.background.handleStorageMessage(msg).then((r) => {
      res = r;
    });
    flushMicrotasks();
    assertEqual(res && res.code, "INVALID_YAML", `${label}: CAS欠落より先にINVALID_YAMLが返るべき`);
  }

  // 2) background: CAS欠落＋検証モジュール欠落＋非空YAML -> STORAGE_ERROR (CAS検証より先)
  for (const [label, msg] of [
    ["UPDATE(CAS欠落+検証不能)", { type: "STORAGE_UPDATE_YAML", yaml: MULTI_PAGE_YAML }],
    [
      "DISMISS(CAS不正+検証不能)",
      {
        type: "STORAGE_DISMISS_LEGACY",
        defaultYaml: MULTI_PAGE_YAML,
        expectedGeneration: "",
        expectedRevision: -1,
      },
    ],
  ]) {
    let res = null;
    hubNoValidator.background.handleStorageMessage(msg).then((r) => {
      res = r;
    });
    flushMicrotasks();
    assertEqual(res && res.code, "STORAGE_ERROR", `${label}: CAS検証より先にSTORAGE_ERRORが返るべき`);
  }

  // 3) background: CAS欠落＋有効YAML -> INVALID_ARGUMENT (YAML検証通過後にCAS検証)
  for (const [label, msg] of [
    ["UPDATE(CAS欠落+有効YAML)", { type: "STORAGE_UPDATE_YAML", yaml: MULTI_PAGE_YAML }],
    ["DISMISS(CAS欠落+有効YAML)", { type: "STORAGE_DISMISS_LEGACY", defaultYaml: MULTI_PAGE_YAML }],
  ]) {
    let res = null;
    hubNormal.background.handleStorageMessage(msg).then((r) => {
      res = r;
    });
    flushMicrotasks();
    assertEqual(res && res.code, "INVALID_ARGUMENT", `${label}: 有効YAMLならCAS検証でINVALID_ARGUMENTが返るべき`);
  }

  // 4) sidepanel fallback: CAS欠落＋不正YAML -> INVALID_YAML、CAS欠落＋有効YAML -> INVALID_ARGUMENT
  const directEnv = createSidepanelEnv(jsyaml, [], undefined, {
    useDirectStorageFallback: true,
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 2,
      storageGeneration: "gen-fb-order",
    },
  });
  flushMicrotasks();

  for (const [label, msg, expectedCode] of [
    ["FB UPDATE(CAS欠落+不正YAML)", { type: "STORAGE_UPDATE_YAML", yaml: "pages: [" }, "INVALID_YAML"],
    ["FB DISMISS(CAS欠落+不正YAML)", { type: "STORAGE_DISMISS_LEGACY", defaultYaml: "" }, "INVALID_YAML"],
    ["FB UPDATE(CAS欠落+有効YAML)", { type: "STORAGE_UPDATE_YAML", yaml: MULTI_PAGE_YAML }, "INVALID_ARGUMENT"],
    ["FB DISMISS(CAS欠落+有効YAML)", { type: "STORAGE_DISMISS_LEGACY", defaultYaml: MULTI_PAGE_YAML }, "INVALID_ARGUMENT"],
  ]) {
    let res = null;
    directEnv.sidepanel.executeLocalStorageFallback(msg).then((r) => {
      res = r;
    });
    flushMicrotasks();
    assertEqual(res && res.code, expectedCode, `${label}: ${expectedCode} が返るべき`);
  }
});

test("sidepanel: ブローカー利用不能時(fallback)は全書き込み操作がfail-closedになり複数パネルの無ロック競合による設定消失を防ぐ", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "initial",
    },
  });

  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    useDirectStorageFallback: true,
    tabId: 1,
    tabUrl: "http://localhost/area",
  });
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    useDirectStorageFallback: true,
    tabId: 2,
    tabUrl: "http://localhost/area",
  });
  flushMicrotasks();

  // 両パネルから同時に有効YAMLで保存を試みても、ブローカー不在のため fail-closed で拒否される
  panelA.elements["yaml-input"].value = MULTI_PAGE_YAML.replace("画面構成説明", "Aの編集");
  panelB.elements["yaml-input"].value = MULTI_PAGE_YAML.replace("画面構成説明", "Bの編集");
  panelA.elements["apply-btn"].dispatchEvent("click");
  panelB.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sharedHub.storageSets.length, 0, "ブローカー不在時は一切ストレージへ書き込まないべき");
  assertEqual(sharedHub.storageData.annotationsYaml, MULTI_PAGE_YAML, "既存設定が後勝ちで破壊されないべき");
  assertEqual(
    panelA.elements["error-message"].textContent.includes("ストレージブローカーが利用できないため"),
    true,
    "パネルAのUIにブローカー利用不能の詳細エラーが表示されるべき"
  );
  assertEqual(
    panelB.elements["error-message"].textContent.includes("ストレージブローカーが利用できないため"),
    true,
    "パネルBのUIにブローカー利用不能の詳細エラーが表示されるべき"
  );

  // 他の全書き込み操作（強制上書き・選択ルールセット・Reset・Legacy-dismiss）もすべて fail-closed になる
  const validWriteMsgs = [
    {
      type: "STORAGE_UPDATE_YAML",
      yaml: MULTI_PAGE_YAML,
      expectedGeneration: "initial",
      expectedRevision: 1,
    },
    {
      type: "STORAGE_FORCE_OVERWRITE_YAML",
      yaml: MULTI_PAGE_YAML,
    },
    {
      type: "STORAGE_SET_SELECTED_RULESET",
      urlKey: "http://localhost/area",
      rulesetName: "操作手順説明",
      expectedGeneration: "initial",
      expectedRevision: 1,
    },
    {
      type: "STORAGE_RESET_DEFAULT",
      yaml: MULTI_PAGE_YAML,
      markLegacyHandled: true,
    },
    {
      type: "STORAGE_DISMISS_LEGACY",
      defaultYaml: MULTI_PAGE_YAML,
      expectedGeneration: "initial",
      expectedRevision: 1,
    },
  ];
  for (const msg of validWriteMsgs) {
    let res = null;
    panelA.sidepanel.executeLocalStorageFallback(msg).then((r) => {
      res = r;
    });
    flushMicrotasks();
    assertEqual(res && res.ok, false, `${msg.type} はブローカー不在時にfail-closedで拒否されるべき`);
    assertEqual(res && res.code, "STORAGE_ERROR", `${msg.type} のcodeはSTORAGE_ERRORであるべき`);
  }
  assertEqual(sharedHub.storageSets.length, 0, "全書き込み操作で一度もchrome.storage.local.setが呼ばれないべき");
});

// --- content.js: applyAnnotations ---

test("content: 第2引数省略（後方互換）で 1 から連番採番される", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
  ];
  const { engine, document } = createContentEnv(elements);
  const res = engine.applyAnnotations([{ selector: "a", color: "#FF3B30", padding: 0 }]);

  assertEqual(res.ok, true, "ok は true であるべき");
  assertEqual(res.count, 2, "count は 2 であるべき");

  const container = document.getElementById("__webpage-annotator-overlay-root");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  const boxes = container.querySelectorAllByAttr("data-webpage-annotator-box");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["1", "2"],
    "バッジテキストは 1, 2 であるべき"
  );
  assertDeepEqual(
    badges.map((b) => b.getAttribute("data-webpage-annotator-badge")),
    ["1", "2"],
    "badge 属性は 1, 2 であるべき"
  );
  assertDeepEqual(
    boxes.map((b) => b.getAttribute("data-webpage-annotator-box")),
    ["1", "2"],
    "box 属性は 1, 2 であるべき"
  );
});

test("content: startNumber: 0 で 0, 1, 2 から採番される", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
  ];
  const { engine, document } = createContentEnv(elements);
  const res = engine.applyAnnotations(
    [
      { selector: "a", color: "#FF3B30", padding: 0 },
      { selector: "button", color: "#007AFF", padding: 2 },
    ],
    { startNumber: 0 }
  );

  assertEqual(res.ok, true, "ok は true であるべき");
  assertEqual(res.count, 3, "count は描画件数 3 であるべき");

  const container = document.getElementById("__webpage-annotator-overlay-root");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  const boxes = container.querySelectorAllByAttr("data-webpage-annotator-box");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["0", "1", "2"],
    "バッジテキストは 0, 1, 2 であるべき"
  );
  assertDeepEqual(
    boxes.map((b) => b.getAttribute("data-webpage-annotator-box")),
    ["0", "1", "2"],
    "box 属性は 0, 1, 2 であるべき"
  );
});

test("content: startNumber: 10 かつ重複・非表示要素スキップ時でも欠番なく 10, 11 と採番される", () => {
  const dupVisible = new MockElement("a", { id: "a1", selectors: ["a", ".special"] });
  const hidden = new MockElement("a", { id: "a2", selectors: ["a"], display: "none" });
  const zeroWidth = new MockElement("a", {
    id: "a3",
    selectors: ["a"],
    rect: { left: 0, top: 0, width: 0, height: 20 },
  });
  const secondVisible = new MockElement("button", { id: "b1", selectors: [".special"] });

  const { engine, document } = createContentEnv([dupVisible, hidden, zeroWidth, secondVisible]);
  const res = engine.applyAnnotations(
    [
      { selector: "a", color: "#FF3B30", padding: 0 },
      { selector: ".special", color: "#007AFF", padding: 0 },
    ],
    { startNumber: 10 }
  );

  assertEqual(res.ok, true, "ok は true であるべき");
  assertEqual(res.count, 2, "count は 2 であるべき");

  const container = document.getElementById("__webpage-annotator-overlay-root");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["10", "11"],
    "欠番なく 10, 11 と採番されるべき"
  );
});

for (const [label, invalidValue] of [
  ["負数 (-1)", -1],
  ["小数 (1.5)", 1.5],
  ["文字列 (\"10\")", "10"],
  ["真偽値 (true)", true],
  ["NaN", NaN],
  ["Infinity", Infinity],
  ["MAX_SAFE_INTEGER + 1", Number.MAX_SAFE_INTEGER + 1],
]) {
  test(`content: 不正な startNumber (${label}) はエラーを返しオーバーレイを生成しない`, () => {
    const elements = [new MockElement("a", { id: "a1", selectors: ["a"] })];
    const { engine, document } = createContentEnv(elements);
    const res = engine.applyAnnotations([{ selector: "a", color: "#FF3B30", padding: 0 }], {
      startNumber: invalidValue,
    });

    assertEqual(res.ok, false, "ok は false であるべき");
    assertEqual(
      res.error,
      "'startNumber' は 0 以上の整数で指定してください。",
      "期待するエラーメッセージが返るべき"
    );
    assertEqual(
      document.getElementById("__webpage-annotator-overlay-root"),
      null,
      "オーバーレイコンテナは生成されないべき"
    );
  });
}

test("content: 不正な options（配列やプリミティブ）はエラーを返す", () => {
  const elements = [new MockElement("a", { id: "a1", selectors: ["a"] })];
  const { engine } = createContentEnv(elements);
  const res1 = engine.applyAnnotations([{ selector: "a" }], []);
  const res2 = engine.applyAnnotations([{ selector: "a" }], 10);
  assertEqual(res1.ok, false, "配列 options はエラーであるべき");
  assertEqual(res2.ok, false, "数値 options はエラーであるべき");
});

test("content: startNumber が MAX_SAFE_INTEGER のとき1件なら成功し2件以上ならエラーを返す", () => {
  const oneEl = [new MockElement("a", { id: "a1", selectors: ["a"] })];
  const env1 = createContentEnv(oneEl);
  const res1 = env1.engine.applyAnnotations([{ selector: "a" }], {
    startNumber: Number.MAX_SAFE_INTEGER,
  });
  assertEqual(res1.ok, true, "1件なら成功するべき");
  const container1 = env1.document.getElementById("__webpage-annotator-overlay-root");
  assertDeepEqual(
    container1.querySelectorAllByAttr("data-webpage-annotator-badge").map((b) => b.textContent),
    [String(Number.MAX_SAFE_INTEGER)],
    "MAX_SAFE_INTEGER がバッジに表示されるべき"
  );

  const twoEls = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
  ];
  const env2 = createContentEnv(twoEls);
  const res2 = env2.engine.applyAnnotations([{ selector: "a" }], {
    startNumber: Number.MAX_SAFE_INTEGER,
  });
  assertEqual(res2.ok, false, "2件以上で安全な整数上限を超えたらエラーを返すべき");
  assertEqual(
    res2.error,
    "連番が安全な整数の上限を超えました。",
    "上限超過エラーメッセージが返るべき"
  );
  assertEqual(
    env2.document.getElementById("__webpage-annotator-overlay-root"),
    null,
    "オーバーレイは生成されないべき"
  );
});

test("content: numberingMode: 'global' 指定時は複数ルールを通して連番採番される", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
    new MockElement("button", { id: "b2", selectors: ["button"] }),
  ];
  const { engine, document } = createContentEnv(elements);
  const res = engine.applyAnnotations(
    [
      { selector: "a", color: "#FF3B30", padding: 0 },
      { selector: "button", color: "#007AFF", padding: 0 },
    ],
    { numberingMode: "global" }
  );

  assertEqual(res.ok, true, "ok は true であるべき");
  assertEqual(res.count, 4, "count は 4 であるべき");

  const container = document.getElementById("__webpage-annotator-overlay-root");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["1", "2", "3", "4"],
    "全体で 1, 2, 3, 4 と採番されるべき"
  );
});

test("content: numberingMode: 'perRule' 指定時は各ルールごとにデフォルト 1 からリセット採番される", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
    new MockElement("button", { id: "b2", selectors: ["button"] }),
    new MockElement("button", { id: "b3", selectors: ["button"] }),
  ];
  const { engine, document } = createContentEnv(elements);
  const res = engine.applyAnnotations(
    [
      { selector: "a", color: "#FF3B30", padding: 0 },
      { selector: "button", color: "#007AFF", padding: 0 },
    ],
    { numberingMode: "perRule" }
  );

  assertEqual(res.ok, true, "ok は true であるべき");
  assertEqual(res.count, 5, "count は合計描画件数 5 であるべき");

  const container = document.getElementById("__webpage-annotator-overlay-root");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  const boxes = container.querySelectorAllByAttr("data-webpage-annotator-box");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["1", "2", "1", "2", "3"],
    "ルールごとに 1, 2 / 1, 2, 3 と採番されるべき"
  );
  assertDeepEqual(
    badges.map((b) => b.getAttribute("data-webpage-annotator-badge")),
    ["1", "2", "1", "2", "3"],
    "badge 属性もルールごとに採番されるべき"
  );
  assertDeepEqual(
    boxes.map((b) => b.getAttribute("data-webpage-annotator-box")),
    ["1", "2", "1", "2", "3"],
    "box 属性もルールごとに採番されるべき"
  );
});

test("content: numberingMode: 'perRule' かつ startNumber: 0 / 10 で各ルールが指定番号からリセット採番される", () => {
  const makeElements = () => [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
    new MockElement("button", { id: "b2", selectors: ["button"] }),
  ];

  const envZero = createContentEnv(makeElements());
  const resZero = envZero.engine.applyAnnotations(
    [
      { selector: "a", color: "#FF3B30", padding: 0 },
      { selector: "button", color: "#007AFF", padding: 0 },
    ],
    { startNumber: 0, numberingMode: "perRule" }
  );
  assertEqual(resZero.ok, true, "startNumber: 0 で ok は true であるべき");
  assertDeepEqual(
    envZero.document
      .getElementById("__webpage-annotator-overlay-root")
      .querySelectorAllByAttr("data-webpage-annotator-badge")
      .map((b) => b.textContent),
    ["0", "1", "0", "1"],
    "各ルールが 0 から採番されるべき"
  );

  const envTen = createContentEnv(makeElements());
  const resTen = envTen.engine.applyAnnotations(
    [
      { selector: "a", color: "#FF3B30", padding: 0 },
      { selector: "button", color: "#007AFF", padding: 0 },
    ],
    { startNumber: 10, numberingMode: "perRule" }
  );
  assertEqual(resTen.ok, true, "startNumber: 10 で ok は true であるべき");
  assertDeepEqual(
    envTen.document
      .getElementById("__webpage-annotator-overlay-root")
      .querySelectorAllByAttr("data-webpage-annotator-badge")
      .map((b) => b.textContent),
    ["10", "11", "10", "11"],
    "各ルールが 10 から採番されるべき"
  );
});

test("content: numberingMode: 'perRule' で重複・非表示・幅0要素をスキップしても欠番なく採番される", () => {
  const dupVisible = new MockElement("a", { id: "a1", selectors: ["a", ".special"] });
  const hidden = new MockElement("a", { id: "a2", selectors: ["a"], display: "none" });
  const zeroWidth = new MockElement("a", {
    id: "a3",
    selectors: ["a"],
    rect: { left: 0, top: 0, width: 0, height: 20 },
  });
  const secondA = new MockElement("a", { id: "a4", selectors: ["a"] });
  const firstSpecialOnly = new MockElement("button", { id: "b1", selectors: [".special"] });
  const secondSpecialOnly = new MockElement("button", { id: "b2", selectors: [".special"] });

  const { engine, document } = createContentEnv([
    dupVisible,
    hidden,
    zeroWidth,
    secondA,
    firstSpecialOnly,
    secondSpecialOnly,
  ]);
  const res = engine.applyAnnotations(
    [
      { selector: "a", color: "#FF3B30", padding: 0 },
      { selector: ".special", color: "#007AFF", padding: 0 },
    ],
    { startNumber: 1, numberingMode: "perRule" }
  );

  assertEqual(res.ok, true, "ok は true であるべき");
  assertEqual(res.count, 4, "count は 4 であるべき");

  const container = document.getElementById("__webpage-annotator-overlay-root");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["1", "2", "1", "2"],
    "重複・非表示要素スキップ後もルールごとに欠番なく 1, 2 / 1, 2 と採番されるべき"
  );
});

test("content: numberingMode: 'perRule' で 0 件マッチのルールを挟んでも後続ルールが正しく採番される", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
    new MockElement("button", { id: "b2", selectors: ["button"] }),
  ];
  const { engine, document } = createContentEnv(elements);
  const res = engine.applyAnnotations(
    [
      { selector: "a", color: "#FF3B30", padding: 0 },
      { selector: ".not-found", color: "#34C759", padding: 0 },
      { selector: "button", color: "#007AFF", padding: 0 },
    ],
    { startNumber: 3, numberingMode: "perRule" }
  );

  assertEqual(res.ok, true, "ok は true であるべき");
  assertEqual(res.count, 3, "count は 3 であるべき");
  assertDeepEqual(
    document
      .getElementById("__webpage-annotator-overlay-root")
      .querySelectorAllByAttr("data-webpage-annotator-badge")
      .map((b) => b.textContent),
    ["3", "3", "4"],
    "0件マッチのルールを挟んでも後続ルールが 3, 4 で採番されるべき"
  );
});

test("content: numberingMode: 'perRule' かつ MAX_SAFE_INTEGER のとき各ルール1件なら成功し同一ルール2件ならエラー", () => {
  const onePerRule = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
  ];
  const envOk = createContentEnv(onePerRule);
  const resOk = envOk.engine.applyAnnotations(
    [{ selector: "a" }, { selector: "button" }],
    { startNumber: Number.MAX_SAFE_INTEGER, numberingMode: "perRule" }
  );
  assertEqual(resOk.ok, true, "各ルール1件ずつなら成功するべき");
  assertDeepEqual(
    envOk.document
      .getElementById("__webpage-annotator-overlay-root")
      .querySelectorAllByAttr("data-webpage-annotator-badge")
      .map((b) => b.textContent),
    [String(Number.MAX_SAFE_INTEGER), String(Number.MAX_SAFE_INTEGER)],
    "各ルールが MAX_SAFE_INTEGER で描画されるべき"
  );

  const twoInSameRule = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
  ];
  const envErr = createContentEnv(twoInSameRule);
  const resErr = envErr.engine.applyAnnotations([{ selector: "a" }], {
    startNumber: Number.MAX_SAFE_INTEGER,
    numberingMode: "perRule",
  });
  assertEqual(resErr.ok, false, "同一ルール2件で上限超過エラーを返すべき");
  assertEqual(
    resErr.error,
    "連番が安全な整数の上限を超えました。",
    "上限超過エラーメッセージが返るべき"
  );
  assertEqual(
    envErr.document.getElementById("__webpage-annotator-overlay-root"),
    null,
    "オーバーレイは生成されないべき"
  );
});

for (const [label, invalidMode] of [
  ["空文字列 (\"\")", ""],
  ["大文字違い (\"Global\")", "Global"],
  ["ハイフン区切り (\"per-rule\")", "per-rule"],
  ["前後空白あり (\" perRule \")", " perRule "],
  ["数値 (1)", 1],
  ["真偽値 (true)", true],
  ["配列 ([])", []],
  ["オブジェクト ({})", {}],
]) {
  test(`content: 不正な numberingMode (${label}) はエラーを返しオーバーレイを生成しない`, () => {
    const elements = [new MockElement("a", { id: "a1", selectors: ["a"] })];
    const { engine, document } = createContentEnv(elements);
    const res = engine.applyAnnotations([{ selector: "a", color: "#FF3B30", padding: 0 }], {
      numberingMode: invalidMode,
    });

    assertEqual(res.ok, false, "ok は false であるべき");
    assertEqual(
      res.error,
      '\'numberingMode\' は "global" または "perRule" で指定してください。',
      "期待するエラーメッセージが返るべき"
    );
    assertEqual(
      document.getElementById("__webpage-annotator-overlay-root"),
      null,
      "オーバーレイコンテナは生成されないべき"
    );
  });
}

test("content: ルールごとに prefix / suffix を設定するとバッジと data 属性に反映される", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
    new MockElement("input", { id: "i1", selectors: ["input"] }),
    new MockElement("span", { id: "s1", selectors: ["span"] }),
  ];
  const { engine, document } = createContentEnv(elements);
  const res = engine.applyAnnotations(
    [
      { selector: "a", color: "#FF3B30", padding: 0, prefix: "L-" },
      { selector: "button", color: "#007AFF", padding: 0, suffix: "件" },
      { selector: "input", color: "#34C759", padding: 0, prefix: " IN ", suffix: " pt" },
      { selector: "span", color: "#AF52DE", padding: 0 },
    ],
    { startNumber: 1, numberingMode: "perRule" }
  );

  assertEqual(res.ok, true, "ok は true であるべき");
  assertEqual(res.count, 5, "count は 5 であるべき");

  const container = document.getElementById("__webpage-annotator-overlay-root");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  const boxes = container.querySelectorAllByAttr("data-webpage-annotator-box");
  const expectedLabels = ["L-1", "L-2", "1件", " IN 1 pt", "1"];

  assertDeepEqual(
    badges.map((b) => b.textContent),
    expectedLabels,
    "バッジテキストが期待するラベルと一致するべき"
  );
  assertDeepEqual(
    badges.map((b) => b.getAttribute("data-webpage-annotator-badge")),
    expectedLabels,
    "data-webpage-annotator-badge 属性が期待するラベルと一致するべき"
  );
  assertDeepEqual(
    boxes.map((b) => b.getAttribute("data-webpage-annotator-box")),
    expectedLabels,
    "data-webpage-annotator-box 属性が期待するラベルと一致するべき"
  );
});

test("content: prefix / suffix と numberingMode: 'global'・startNumber: 10 の組み合わせ", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
  ];
  const { engine, document } = createContentEnv(elements);
  const res = engine.applyAnnotations(
    [
      { selector: "a", color: "#FF3B30", padding: 0, prefix: "A-" },
      { selector: "button", color: "#007AFF", padding: 0, prefix: "B-", suffix: "!" },
    ],
    { startNumber: 10, numberingMode: "global" }
  );

  assertEqual(res.ok, true, "ok は true であるべき");
  const badges = document
    .getElementById("__webpage-annotator-overlay-root")
    .querySelectorAllByAttr("data-webpage-annotator-badge");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["A-10", "B-11!"],
    "全体採番とルール別接頭辞・接尾辞が組み合わさるべき"
  );
});

for (const field of ["prefix", "suffix"]) {
  for (const [label, invalidValue] of [
    ["数値 (123)", 123],
    ["真偽値 (true)", true],
    ["配列 ([])", []],
    ["オブジェクト ({})", {}],
  ]) {
    test(`content: 不正な ${field} (${label}) はマッチ 0 件のルールでもエラーを返しオーバーレイを生成しない`, () => {
      const elements = [new MockElement("a", { id: "a1", selectors: ["a"] })];
      const { engine, document } = createContentEnv(elements);
      const res = engine.applyAnnotations([
        { selector: "a", color: "#FF3B30", padding: 0 },
        { selector: ".no-match", color: "#007AFF", padding: 0, [field]: invalidValue },
      ]);

      assertEqual(res.ok, false, "ok は false であるべき");
      assertEqual(
        res.error,
        `ルール #2: '${field}' は文字列で指定してください。`,
        "期待するエラーメッセージが返るべき"
      );
      assertEqual(
        document.getElementById("__webpage-annotator-overlay-root"),
        null,
        "オーバーレイコンテナは生成されないべき"
      );
    });
  }
}

test("content: rounded 省略および false 指定時は直角枠と従来バッジ形状になる", () => {
  for (const options of [undefined, { rounded: false }]) {
    const outsideEl = new MockElement("a", {
      id: "outside",
      selectors: ["a"],
      rect: { left: 20, top: 40, width: 100, height: 24 },
    });
    const insideEl = new MockElement("a", {
      id: "inside",
      selectors: ["a"],
      rect: { left: 20, top: 5, width: 100, height: 24 },
    });
    const { engine, document } = createContentEnv([outsideEl, insideEl]);
    const res =
      options === undefined
        ? engine.applyAnnotations([{ selector: "a", color: "#FF3B30", padding: 0 }])
        : engine.applyAnnotations([{ selector: "a", color: "#FF3B30", padding: 0 }], options);

    assertEqual(res.ok, true, "ok は true であるべき");
    const container = document.getElementById("__webpage-annotator-overlay-root");
    const boxes = container.querySelectorAllByAttr("data-webpage-annotator-box");
    const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");

    assertEqual(badges[0].dataset.placement, "outside", "1件目は outside であるべき");
    assertEqual(boxes[0].style.borderRadius, "0px", "外側配置かつ直角時の枠は 0px であるべき");
    assertEqual(badges[0].style.borderRadius, "3px 3px 0 0", "外側配置時のバッジは 3px 3px 0 0 であるべき");

    assertEqual(badges[1].dataset.placement, "inside", "2件目は inside であるべき");
    assertEqual(boxes[1].style.borderRadius, "0px", "内側配置かつ直角時の枠は 0px であるべき");
    assertEqual(badges[1].style.borderRadius, "0 0 3px 0", "内側配置かつ直角時のバッジは 0 0 3px 0 であるべき");
  }
});

test("content: rounded: true 指定時は外側・内側配置に応じて枠とバッジの角丸が接続される", () => {
  const outsideEl = new MockElement("a", {
    id: "outside",
    selectors: ["a"],
    rect: { left: 20, top: 40, width: 100, height: 24 },
  });
  const insideEl = new MockElement("a", {
    id: "inside",
    selectors: ["a"],
    rect: { left: 20, top: 5, width: 100, height: 24 },
  });
  const { engine, document } = createContentEnv([outsideEl, insideEl]);
  const res = engine.applyAnnotations([{ selector: "a", color: "#FF3B30", padding: 0 }], {
    rounded: true,
  });

  assertEqual(res.ok, true, "ok は true であるべき");
  const container = document.getElementById("__webpage-annotator-overlay-root");
  const boxes = container.querySelectorAllByAttr("data-webpage-annotator-box");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");

  assertEqual(badges[0].dataset.placement, "outside", "1件目は outside であるべき");
  assertEqual(boxes[0].style.borderRadius, "0 6px 6px 6px", "外側配置かつ角丸時の枠は 0 6px 6px 6px であるべき");
  assertEqual(badges[0].style.borderRadius, "3px 3px 0 0", "外側配置時のバッジは 3px 3px 0 0 であるべき");

  assertEqual(badges[1].dataset.placement, "inside", "2件目は inside であるべき");
  assertEqual(boxes[1].style.borderRadius, "6px", "内側配置かつ角丸時の枠は 6px であるべき");
  assertEqual(badges[1].style.borderRadius, "4px 0 3px 0", "内側配置かつ角丸時のバッジは 4px 0 3px 0 であるべき");
});

test("content: rounded: true で updateAllPositions により outside と inside が切り替わると角丸も追従する", () => {
  const el = new MockElement("a", {
    id: "moving",
    selectors: ["a"],
    rect: { left: 20, top: 40, width: 100, height: 24 },
  });
  const { engine, document } = createContentEnv([el]);
  const res = engine.applyAnnotations([{ selector: "a", color: "#FF3B30", padding: 0 }], {
    rounded: true,
  });
  assertEqual(res.ok, true, "ok は true であるべき");

  const container = document.getElementById("__webpage-annotator-overlay-root");
  const box = container.querySelectorAllByAttr("data-webpage-annotator-box")[0];
  const badge = container.querySelectorAllByAttr("data-webpage-annotator-badge")[0];

  assertEqual(badge.dataset.placement, "outside", "初期状態は outside であるべき");
  assertEqual(box.style.borderRadius, "0 6px 6px 6px", "初期枠は 0 6px 6px 6px であるべき");
  assertEqual(badge.style.borderRadius, "3px 3px 0 0", "初期バッジは 3px 3px 0 0 であるべき");

  el._rect = { left: 20, top: 4, width: 100, height: 24 };
  engine.updateAllPositions();
  assertEqual(badge.dataset.placement, "inside", "上端移動後は inside に切り替わるべき");
  assertEqual(box.style.borderRadius, "6px", "inside 切替後の枠は 6px であるべき");
  assertEqual(badge.style.borderRadius, "4px 0 3px 0", "inside 切替後のバッジは 4px 0 3px 0 であるべき");

  el._rect = { left: 20, top: 50, width: 100, height: 24 };
  engine.updateAllPositions();
  assertEqual(badge.dataset.placement, "outside", "下方移動後は outside に戻るべき");
  assertEqual(box.style.borderRadius, "0 6px 6px 6px", "outside 復帰後の枠は 0 6px 6px 6px であるべき");
  assertEqual(badge.style.borderRadius, "3px 3px 0 0", "outside 復帰後のバッジは 3px 3px 0 0 であるべき");
});

for (const [label, invalidRounded] of [
  ["文字列 (\"true\")", "true"],
  ["空文字列 (\"\")", ""],
  ["数値 (1)", 1],
  ["数値 (0)", 0],
  ["配列 ([])", []],
  ["オブジェクト ({})", {}],
]) {
  test(`content: 不正な rounded (${label}) はエラーを返しオーバーレイを生成しない`, () => {
    const elements = [new MockElement("a", { id: "a1", selectors: ["a"] })];
    const { engine, document } = createContentEnv(elements);
    const res = engine.applyAnnotations([{ selector: "a", color: "#FF3B30", padding: 0 }], {
      rounded: invalidRounded,
    });

    assertEqual(res.ok, false, "ok は false であるべき");
    assertEqual(
      res.error,
      "'rounded' は真偽値（true または false）で指定してください。",
      "期待するエラーメッセージが返るべき"
    );
    assertEqual(
      document.getElementById("__webpage-annotator-overlay-root"),
      null,
      "オーバーレイコンテナは生成されないべき"
    );
  });
}

test("content: text 指定ルールは採番せず全一致要素に指定テキストを表示し data 属性も一致する", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
  ];
  const { engine, document } = createContentEnv(elements);
  const res = engine.applyAnnotations([
    { selector: "a", color: "#FF3B30", padding: 0, text: " 重要 " },
  ]);

  assertEqual(res.ok, true, "ok は true であるべき");
  assertEqual(res.count, 2, "count は 2 であるべき");

  const container = document.getElementById("__webpage-annotator-overlay-root");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  const boxes = container.querySelectorAllByAttr("data-webpage-annotator-box");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    [" 重要 ", " 重要 "],
    "バッジテキストは前後空白を含め ' 重要 ' であるべき"
  );
  assertDeepEqual(
    badges.map((b) => b.getAttribute("data-webpage-annotator-badge")),
    [" 重要 ", " 重要 "],
    "badge 属性も ' 重要 ' であるべき"
  );
  assertDeepEqual(
    boxes.map((b) => b.getAttribute("data-webpage-annotator-box")),
    [" 重要 ", " 重要 "],
    "box 属性も ' 重要 ' であるべき"
  );
});

test("content: numberingMode: 'global' で text ルールを挟んでも採番カウンタが増えない", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
    new MockElement("button", { id: "b2", selectors: ["button"] }),
    new MockElement("input", { id: "i1", selectors: ["input"] }),
  ];
  const { engine, document } = createContentEnv(elements);
  const res = engine.applyAnnotations(
    [
      { selector: "a", color: "#FF3B30", padding: 0 },
      { selector: "button", color: "#FF9500", padding: 0, text: "重要" },
      { selector: "input", color: "#007AFF", padding: 0 },
    ],
    { startNumber: 1, numberingMode: "global" }
  );

  assertEqual(res.ok, true, "ok は true であるべき");
  assertEqual(res.count, 5, "count は text ルール分も含め 5 であるべき");

  const badges = document
    .getElementById("__webpage-annotator-overlay-root")
    .querySelectorAllByAttr("data-webpage-annotator-badge");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["1", "2", "重要", "重要", "3"],
    "text ルールは採番カウンタを増やさず 1, 2, 重要, 重要, 3 となるべき"
  );
});

test("content: numberingMode: 'perRule' で採番ルールと text ルールが混在しても正しく描画される", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
    new MockElement("input", { id: "i1", selectors: ["input"] }),
    new MockElement("input", { id: "i2", selectors: ["input"] }),
  ];
  const { engine, document } = createContentEnv(elements);
  const res = engine.applyAnnotations(
    [
      { selector: "a", color: "#FF3B30", padding: 0 },
      { selector: "button", color: "#FF9500", padding: 0, text: "CTA" },
      { selector: "input", color: "#007AFF", padding: 0 },
    ],
    { startNumber: 10, numberingMode: "perRule" }
  );

  assertEqual(res.ok, true, "ok は true であるべき");
  assertEqual(res.count, 5, "count は 5 であるべき");

  const badges = document
    .getElementById("__webpage-annotator-overlay-root")
    .querySelectorAllByAttr("data-webpage-annotator-badge");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["10", "11", "CTA", "10", "11"],
    "perRule では各採番ルールが 10 から採番され、text ルールは CTA になるべき"
  );
});

test("content: text と prefix / suffix を同時指定すると text が優先され prefix / suffix は付与されない", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
    new MockElement("input", { id: "i1", selectors: ["input"] }),
  ];
  const { engine, document } = createContentEnv(elements);
  const res = engine.applyAnnotations(
    [
      { selector: "a", color: "#FF3B30", padding: 0, prefix: "P-", suffix: "-S", text: "固定" },
      { selector: "button", color: "#007AFF", padding: 0, prefix: "B-", suffix: "!", text: "" },
      { selector: "input", color: "#34C759", padding: 0, prefix: "I-", text: null },
    ],
    { startNumber: 1, numberingMode: "global" }
  );

  assertEqual(res.ok, true, "ok は true であるべき");
  const badges = document
    .getElementById("__webpage-annotator-overlay-root")
    .querySelectorAllByAttr("data-webpage-annotator-badge");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["固定", "B-1!", "I-2"],
    "text 指定時は prefix/suffix 無視、空文字・null 時は通常採番＋prefix/suffix 適用になるべき"
  );
});

test("content: text ルールでも重複要素の先頭優先と非表示スキップが機能する", () => {
  const dupEl = new MockElement("button", { id: "b1", selectors: [".primary", "button"] });
  const hiddenEl = new MockElement("button", { id: "b2", selectors: [".primary"], display: "none" });
  const normalBtn = new MockElement("button", { id: "b3", selectors: ["button"] });

  const { engine, document } = createContentEnv([dupEl, hiddenEl, normalBtn]);
  const res = engine.applyAnnotations(
    [
      { selector: ".primary", color: "#FF9500", padding: 0, text: "主操作" },
      { selector: "button", color: "#007AFF", padding: 0 },
    ],
    { startNumber: 1, numberingMode: "global" }
  );

  assertEqual(res.ok, true, "ok は true であるべき");
  assertEqual(res.count, 2, "表示されている 2 要素のみ描画されるべき");
  const badges = document
    .getElementById("__webpage-annotator-overlay-root")
    .querySelectorAllByAttr("data-webpage-annotator-badge");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["主操作", "1"],
    "重複要素は先頭 text ルール優先、後続採番ルールは 1 から採番されるべき"
  );
});

test("content: startNumber が MAX_SAFE_INTEGER でも text ルールは複数件描画でき直後の採番1件目も成功する", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
  ];
  const { engine, document } = createContentEnv(elements);
  const res = engine.applyAnnotations(
    [
      { selector: "a", color: "#FF9500", padding: 0, text: "固定" },
      { selector: "button", color: "#007AFF", padding: 0 },
    ],
    { startNumber: Number.MAX_SAFE_INTEGER, numberingMode: "global" }
  );

  assertEqual(res.ok, true, "text ルールでカウンタが進まないため成功するべき");
  assertEqual(res.count, 3, "count は 3 であるべき");
  const badges = document
    .getElementById("__webpage-annotator-overlay-root")
    .querySelectorAllByAttr("data-webpage-annotator-badge");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["固定", "固定", String(Number.MAX_SAFE_INTEGER)],
    "固定テキスト 2 件の後に MAX_SAFE_INTEGER が描画されるべき"
  );
});

for (const [label, invalidValue] of [
  ["数値 (123)", 123],
  ["真偽値 (true)", true],
  ["配列 ([])", []],
  ["オブジェクト ({})", {}],
]) {
  test(`content: 不正な text (${label}) はマッチ 0 件のルールでもエラーを返しオーバーレイを生成しない`, () => {
    const elements = [new MockElement("a", { id: "a1", selectors: ["a"] })];
    const { engine, document } = createContentEnv(elements);
    const res = engine.applyAnnotations([
      { selector: "a", color: "#FF3B30", padding: 0 },
      { selector: ".no-match", color: "#007AFF", padding: 0, text: invalidValue },
    ]);

    assertEqual(res.ok, false, "ok は false であるべき");
    assertEqual(
      res.error,
      "ルール #2: 'text' は文字列で指定してください。",
      "期待するエラーメッセージが返るべき"
    );
    assertEqual(
      document.getElementById("__webpage-annotator-overlay-root"),
      null,
      "オーバーレイコンテナは生成されないべき"
    );
  });
}

test("content: fontSize accepts null/default and safe integers and rejects invalid values", () => {
  const validOptionsList = [
    ["未指定", undefined],
    ["null", { fontSize: null }],
    ["1", { fontSize: 1 }],
    ["256", { fontSize: 256 }],
    ["MAX_SAFE_INTEGER", { fontSize: Number.MAX_SAFE_INTEGER }],
  ];
  for (const [label, opts] of validOptionsList) {
    const elements = [new MockElement("a", { id: "a1", selectors: ["a"] })];
    const { engine, document } = createContentEnv(elements);
    const res =
      opts === undefined
        ? engine.applyAnnotations([{ selector: "a", color: "#FF3B30", padding: 0 }])
        : engine.applyAnnotations([{ selector: "a", color: "#FF3B30", padding: 0 }], opts);
    assertEqual(res.ok, true, `有効な fontSize (${label}) は ok: true であるべき`);
    assertEqual(res.count, 1, `有効な fontSize (${label}) は 1 件描画されるべき`);
    assertEqual(
      document.getElementById("__webpage-annotator-overlay-root") !== null,
      true,
      `有効な fontSize (${label}) はオーバーレイを生成するべき`
    );
  }

  const invalidValues = [
    ["文字列 '14'", "14"],
    ["文字列 '14px'", "14px"],
    ["0", 0],
    ["負数 -1", -1],
    ["小数 12.5", 12.5],
    ["真偽値 true", true],
    ["配列", []],
    ["オブジェクト", {}],
    ["NaN", NaN],
    ["Infinity", Infinity],
    ["-Infinity", -Infinity],
    ["MAX_SAFE_INTEGER + 1", Number.MAX_SAFE_INTEGER + 1],
  ];
  for (const [label, invalidFontSize] of invalidValues) {
    const elements = [new MockElement("a", { id: "a1", selectors: ["a"] })];
    const { engine, document, dispatchMessage } = createContentEnv(elements);
    let createElCalls = 0;
    const origCreateElement = document.createElement;
    document.createElement = (tag) => {
      createElCalls += 1;
      return origCreateElement(tag);
    };

    const res = engine.applyAnnotations([{ selector: "a", color: "#FF3B30", padding: 0 }], {
      fontSize: invalidFontSize,
    });
    assertEqual(res.ok, false, `不正な fontSize (${label}) は ok: false であるべき`);
    assertEqual(
      res.error,
      "'fontSize' は 1 以上の安全な整数で指定してください。",
      `不正な fontSize (${label}) は期待するエラーメッセージを返すべき`
    );
    assertEqual(
      document.getElementById("__webpage-annotator-overlay-root"),
      null,
      `不正な fontSize (${label}) ではオーバーレイが生成されないべき`
    );
    assertEqual(
      createElCalls,
      0,
      `不正な fontSize (${label}) では createAnnotationElements / overlay 生成が走らないべき`
    );

    const msgRes = dispatchMessage({
      type: "APPLY_ANNOTATIONS",
      rules: [{ selector: "a", color: "#FF3B30", padding: 0 }],
      fontSize: invalidFontSize,
    });
    assertEqual(msgRes.ok, false, `APPLY_ANNOTATIONS 経由の不正 fontSize (${label}) も ok: false であるべき`);
    assertEqual(
      document.getElementById("__webpage-annotator-overlay-root"),
      null,
      `APPLY_ANNOTATIONS 経由の不正 fontSize (${label}) でもオーバーレイが生成されないべき`
    );
    assertEqual(
      createElCalls,
      0,
      `APPLY_ANNOTATIONS 経由の不正 fontSize (${label}) でも要素生成が走らないべき`
    );
  }
});

test("content: badge CSS uses scaled effective fontSize and preserves 11px defaults", () => {
  const cases = [
    { label: "未指定", options: undefined, effective: 11, height: 18, paddingX: 5, expectWarning: false },
    { label: "1", options: { fontSize: 1 }, effective: 1, height: 2, paddingX: 0, expectWarning: false },
    { label: "11", options: { fontSize: 11 }, effective: 11, height: 18, paddingX: 5, expectWarning: false },
    { label: "22", options: { fontSize: 22 }, effective: 22, height: 36, paddingX: 10, expectWarning: false },
    { label: "256", options: { fontSize: 256 }, effective: 256, height: 419, paddingX: 116, expectWarning: false },
    { label: "257", options: { fontSize: 257 }, effective: 256, height: 419, paddingX: 116, expectWarning: true },
    { label: "1000", options: { fontSize: 1000 }, effective: 256, height: 419, paddingX: 116, expectWarning: true },
    {
      label: "MAX_SAFE_INTEGER",
      options: { fontSize: Number.MAX_SAFE_INTEGER },
      effective: 256,
      height: 419,
      paddingX: 116,
      expectWarning: true,
    },
  ];

  for (const tc of cases) {
    const elements = [
      new MockElement("a", { id: "a1", selectors: ["a"], rect: { left: 20, top: 450, width: 100, height: 24 } }),
      new MockElement("a", { id: "a2", selectors: ["a"], rect: { left: 20, top: 500, width: 100, height: 24 } }),
    ];
    const { engine, document } = createContentEnv(elements, { innerHeight: 1000 });
    const res =
      tc.options === undefined
        ? engine.applyAnnotations([{ selector: "a", color: "#FF3B30", padding: 0 }])
        : engine.applyAnnotations([{ selector: "a", color: "#FF3B30", padding: 0 }], tc.options);

    assertEqual(res.ok, true, `fontSize=${tc.label} は ok: true であるべき`);
    assertEqual(res.count, 2, `fontSize=${tc.label} は 2 件描画されるべき`);
    assertEqual(
      res.warnings.length,
      tc.expectWarning ? 1 : 0,
      `fontSize=${tc.label} の警告件数は ${tc.expectWarning ? 1 : 0} 件（要素数に依らず最大1件）であるべき`
    );
    if (tc.expectWarning) {
      assertEqual(
        res.warnings[0].includes("256px"),
        true,
        `fontSize=${tc.label} の警告には実効上限 256px が含まれるべき`
      );
    }

    const container = document.getElementById("__webpage-annotator-overlay-root");
    const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
    assertEqual(badges.length, 2, `fontSize=${tc.label} はバッジ 2 件を生成するべき`);
    for (const badge of badges) {
      assertEqual(badge.style.fontSize, `${tc.effective}px`, `fontSize=${tc.label} の badge.style.fontSize`);
      assertEqual(badge.style.height, `${tc.height}px`, `fontSize=${tc.label} の badge.style.height`);
      assertEqual(badge.style.minWidth, `${tc.height}px`, `fontSize=${tc.label} の badge.style.minWidth`);
      assertEqual(badge.style.padding, `0 ${tc.paddingX}px`, `fontSize=${tc.label} の badge.style.padding`);
      assertEqual(
        badge.style.cssText.includes(`font-size: ${tc.effective}px`),
        true,
        `fontSize=${tc.label} の cssText に font-size が含まれるべき`
      );
      assertEqual(
        badge.style.cssText.includes(`height: ${tc.height}px`),
        true,
        `fontSize=${tc.label} の cssText に height が含まれるべき`
      );
      assertEqual(
        badge.style.cssText.includes(`min-width: ${tc.height}px`),
        true,
        `fontSize=${tc.label} の cssText に min-width が含まれるべき`
      );
      assertEqual(
        badge.style.cssText.includes(`padding: 0 ${tc.paddingX}px`),
        true,
        `fontSize=${tc.label} の cssText に padding が含まれるべき`
      );
    }
  }

  // マッチ0件でも256超のクランプ警告は1件返る
  const emptyEnv = createContentEnv([]);
  const emptyRes = emptyEnv.engine.applyAnnotations([{ selector: "a", color: "#FF3B30", padding: 0 }], {
    fontSize: 300,
  });
  assertEqual(emptyRes.ok, true, "マッチ0件でも ok: true であるべき");
  assertEqual(emptyRes.count, 0, "マッチ0件の count は 0 であるべき");
  assertEqual(emptyRes.warnings.length, 1, "マッチ0件でも 256px クランプ警告が 1 件返るべき");
});

test("content: font-aware badge placement remains visible at viewport boundaries", () => {
  // fontSize: 22 -> badgeHeight = Math.round(22 * 18 / 11) = 36
  const badgeHeight = 36;
  const shortEl = new MockElement("a", {
    id: "short",
    selectors: ["a"],
    rect: { left: 20, top: badgeHeight, width: 100, height: 24 },
  });
  const tallEl = new MockElement("div", {
    id: "tall",
    selectors: ["div"],
    rect: { left: 20, top: 100, width: 100, height: 200 },
  });
  const { engine, document, window: mockWindow } = createContentEnv([shortEl, tallEl], {
    innerHeight: 800,
  });

  const res = engine.applyAnnotations(
    [
      { selector: "a", color: "#FF3B30", padding: 0 },
      { selector: "div", color: "#007AFF", padding: 0 },
    ],
    { fontSize: 22 }
  );
  assertEqual(res.ok, true, "ok は true であるべき");

  const container = document.getElementById("__webpage-annotator-overlay-root");
  const [shortBadge, tallBadge] = container.querySelectorAllByAttr("data-webpage-annotator-badge");

  // 1) boxTop === badgeHeight は outside
  assertEqual(shortBadge.dataset.placement, "outside", "boxTop === badgeHeight は outside であるべき");
  assertEqual(shortBadge.style.display, "inline-flex", "outside 時は表示されるべき");

  // 2) boxTop === badgeHeight - 1 は inside
  shortEl._rect = { left: 20, top: badgeHeight - 1, width: 100, height: 24 };
  engine.updateAllPositions();
  assertEqual(shortBadge.dataset.placement, "inside", "boxTop === badgeHeight - 1 は inside であるべき");
  assertEqual(shortBadge.style.top, "0px", "boxTop >= 0 の inside 時は top: 0px であるべき");
  assertEqual(shortBadge.style.display, "inline-flex", "boxTop === badgeHeight - 1 は表示されるべき");

  // 3) boxTop === 0 は inside かつ表示
  shortEl._rect = { left: 20, top: 0, width: 100, height: 24 };
  engine.updateAllPositions();
  assertEqual(shortBadge.dataset.placement, "inside", "boxTop === 0 は inside であるべき");
  assertEqual(shortBadge.style.top, "0px", "boxTop === 0 の inside 時は top: 0px であるべき");
  assertEqual(shortBadge.style.display, "inline-flex", "boxTop === 0 は表示されるべき");

  // 4) boxTop === -1 で viewport 交差部 [0, 23] に badgeHeight=36 が収まらない場合は非表示
  shortEl._rect = { left: 20, top: -1, width: 100, height: 24 };
  engine.updateAllPositions();
  assertEqual(shortBadge.dataset.placement, "inside", "boxTop === -1 は inside 扱いであるべき");
  assertEqual(
    shortBadge.style.display,
    "none",
    "boxTop === -1 で viewport 交差部にバッジが収まらない場合は非表示であるべき"
  );

  // 5) 完全に viewport 外（上側）へ出た場合も非表示
  shortEl._rect = { left: 20, top: -100, width: 100, height: 24 };
  engine.updateAllPositions();
  assertEqual(shortBadge.style.display, "none", "完全に viewport 外の box はバッジ非表示であるべき");

  // 6) 正位置（inside / outside）へ戻ると再表示される
  shortEl._rect = { left: 20, top: 10, width: 100, height: 24 };
  engine.updateAllPositions();
  assertEqual(shortBadge.dataset.placement, "inside", "正位置(10)復帰時は inside であるべき");
  assertEqual(shortBadge.style.display, "inline-flex", "正位置(10)復帰時は再表示されるべき");
  assertEqual(shortBadge.style.top, "0px", "正位置(10)復帰時は top: 0px であるべき");

  shortEl._rect = { left: 20, top: badgeHeight + 10, width: 100, height: 24 };
  engine.updateAllPositions();
  assertEqual(shortBadge.dataset.placement, "outside", "十分な下方位置復帰時は outside であるべき");
  assertEqual(shortBadge.style.display, "inline-flex", "outside 復帰時も再表示されるべき");

  // 7) 背の高い box が上端をはみ出しても交差部に収まれば相対 top で viewport 内に維持される
  tallEl._rect = { left: 20, top: -20, width: 100, height: 200 };
  engine.updateAllPositions();
  assertEqual(tallBadge.dataset.placement, "inside", "上端超過の tall box は inside であるべき");
  assertEqual(tallBadge.style.top, "18px", "上端 -20 (border 2px) 時は viewport 上端へ合わせる相対 top 18px であるべき");
  assertEqual(tallBadge.style.display, "inline-flex", "交差部 [0, 180] に収まるため表示されるべき");

  // 8) さらにスクロールして交差部 [0, 30] < badgeHeight(36) になったら非表示、戻ると再表示
  tallEl._rect = { left: 20, top: -170, width: 100, height: 200 };
  engine.updateAllPositions();
  assertEqual(tallBadge.style.display, "none", "交差部に収まらなくなったら非表示であるべき");

  tallEl._rect = { left: 20, top: 50, width: 100, height: 200 };
  engine.updateAllPositions();
  assertEqual(tallBadge.dataset.placement, "outside", "正位置へ戻ると outside になるべき");
  assertEqual(tallBadge.style.display, "inline-flex", "正位置へ戻ると再表示されるべき");

  // 9) viewport 自体がバッジ高さより小さい inside ケースは非表示、拡大すると再表示
  mockWindow.innerHeight = 30;
  shortEl._rect = { left: 20, top: 0, width: 100, height: 24 };
  engine.updateAllPositions();
  assertEqual(shortBadge.style.display, "none", "viewport 内にバッジが収まらない場合は非表示であるべき");

  mockWindow.innerHeight = 800;
  engine.updateAllPositions();
  assertEqual(shortBadge.style.display, "inline-flex", "viewport 復帰後は再表示されるべき");
});

// --- 結合テスト: sidepanel.js -> content.js ---

test("integration: 描画適用とドロップダウン切替で既存オーバーレイをクリアして別ルールセットへ切り替える", () => {
  const elements = [
    new MockElement("a", {
      id: "a1",
      selectors: ["a"],
      rect: { left: 20, top: 40, width: 100, height: 24 },
    }),
    new MockElement("a", {
      id: "a2",
      selectors: ["a"],
      rect: { left: 20, top: 80, width: 100, height: 24 },
    }),
    new MockElement("button", {
      id: "b1",
      selectors: ["button"],
      rect: { left: 20, top: 5, width: 100, height: 24 },
    }),
    new MockElement("input", {
      id: "i1",
      selectors: ["input"],
      rect: { left: 20, top: 120, width: 100, height: 24 },
    }),
  ];
  const contentEnv = createContentEnv(elements);
  const sentMessages = [];
  const yamlText = [
    'version: "1.0"',
    "pages:",
    '  - name: "area定義一覧ページ"',
    '    url_pattern: "http://*/area"',
    "    startNumber: 5",
    '    numberingMode: "perRule"',
    "    rounded: true",
    "    rulesets:",
    '      - name: "画面構成説明"',
    "        rules:",
    '          - selector: "a"',
    '            color: "#FF3B30"',
    "            padding: 2",
    '            prefix: "L-"',
    '          - selector: "button"',
    '            color: "#FF9500"',
    "            padding: 2",
    '            text: "重要"',
    '      - name: "操作手順説明"',
    "        startNumber: 1",
    '        numberingMode: "global"',
    "        rounded: false",
    "        rules:",
    '          - selector: "button"',
    '            color: "#00AA99"',
    '            prefix: "手順-"',
    '          - selector: "input"',
    '            color: "#007AFF"',
    '            prefix: "手順-"',
  ].join("\n");

  const sidepanelEnv = createSidepanelEnv(
    jsyaml,
    sentMessages,
    (_tabId, message) => contentEnv.dispatchMessage(message),
    {
      tabUrl: "http://localhost:8080/area",
      storageData: { annotationsYaml: yamlText },
    }
  );
  flushMicrotasks();

  assertEqual(
    sidepanelEnv.elements["current-page-name"].textContent,
    "area定義一覧ページ",
    "一致したページ名が表示されるべき"
  );
  assertEqual(
    sidepanelEnv.elements["current-ruleset-name"].textContent,
    "画面構成説明",
    "先頭ルールセット名が選択表示されるべき"
  );
  assertEqual(sentMessages.length, 0, "起動時は自動描画しないべき");

  // 1) 描画適用ボタンで「画面構成説明」を描画
  sidepanelEnv.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  assertEqual(sentMessages.length, 1, "描画メッセージが1回送信されるべき");
  assertEqual(sentMessages[0].message.rounded, true, "page の rounded: true が引き継がれるべき");
  let container = contentEnv.document.getElementById("__webpage-annotator-overlay-root");
  let badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  let boxes = container.querySelectorAllByAttr("data-webpage-annotator-box");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["L-5", "L-6", "重要"],
    "画面構成説明のラベルが描画されるべき"
  );
  assertEqual(boxes[0].style.borderRadius, "0 6px 6px 6px", "page の rounded: true が反映されるべき");
  assertEqual(
    sidepanelEnv.elements["status-message"].textContent,
    "画面構成説明 を適用しました（3 件の要素にオーバーレイを描画）。",
    "ルールセット名付きのステータスが表示されるべき"
  );

  // 2) ドロップダウンで「操作手順説明」へ切り替え -> 既存クリア＆再描画
  sidepanelEnv.elements["ruleset-select"].value = "操作手順説明";
  sidepanelEnv.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();

  assertEqual(sentMessages.length, 2, "ドロップダウン切替で即座に再描画が送信されるべき");
  assertEqual(
    sidepanelEnv.elements["current-ruleset-name"].textContent,
    "操作手順説明",
    "選択中ルール名表示が更新されるべき"
  );
  assertEqual(
    sidepanelEnv.storageData.selectedRulesets["http://localhost:8080/area"],
    "操作手順説明",
    "URLごとの直前選択ルールセットが保存されるべき"
  );

  container = contentEnv.document.getElementById("__webpage-annotator-overlay-root");
  badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  boxes = container.querySelectorAllByAttr("data-webpage-annotator-box");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["手順-1", "手順-2"],
    "既存アノテーションがクリアされ操作手順説明のラベルへ切り替わるべき"
  );
  assertEqual(boxes[0].style.borderRadius, "0px", "ruleset の rounded: false 上書きが反映されるべき");
  assertEqual(
    sidepanelEnv.elements["status-message"].textContent,
    "操作手順説明 を適用しました（2 件の要素にオーバーレイを描画）。",
    "切替後のルールセット名と件数が表示されるべき"
  );
});

test("integration: ルール別の text 指定と suffix が page / ruleset 継承経由で content に正しく反映される", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
    new MockElement("input", { id: "i1", selectors: ["input"] }),
    new MockElement("span", { id: "s1", selectors: ["span"] }),
  ];
  const contentEnv = createContentEnv(elements);
  const sentMessages = [];
  const sidepanelEnv = createSidepanelEnv(
    jsyaml,
    sentMessages,
    (_tabId, message) => contentEnv.dispatchMessage(message),
    { tabUrl: "https://example.com/form" }
  );
  flushMicrotasks();

  sidepanelEnv.elements["yaml-input"].value = [
    'version: "1.0"',
    "pages:",
    '  - name: "フォーム"',
    '    url_pattern: "https://example.com/form"',
    "    startNumber: 1",
    '    numberingMode: "global"',
    "    rulesets:",
    '      - name: "構成"',
    "        rules:",
    '          - selector: "a"',
    '            color: "#FF3B30"',
    '          - selector: "button"',
    '            color: "#FF9500"',
    '            prefix: "IGN-"',
    '            suffix: "-IGN"',
    '            text: "重要"',
    '          - selector: "input"',
    '            color: "#007AFF"',
    '            text: ""',
    '            prefix: "IN-"',
    '            suffix: "件"',
    '          - selector: "span"',
    '            color: "#34C759"',
  ].join("\n");

  sidepanelEnv.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  assertEqual(sentMessages.length, 1, "メッセージが1回送信されるべき");
  const container = contentEnv.document.getElementById("__webpage-annotator-overlay-root");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  const boxes = container.querySelectorAllByAttr("data-webpage-annotator-box");
  const expectedLabels = ["1", "2", "重要", "IN-3件", "4"];

  assertDeepEqual(
    badges.map((b) => b.textContent),
    expectedLabels,
    "text ルールは採番せず後続ルールが欠番なく連番になるべき"
  );
  assertDeepEqual(
    boxes.map((b) => b.getAttribute("data-webpage-annotator-box")),
    expectedLabels,
    "box 属性も期待するラベルと一致するべき"
  );
});

test("integration: sidepanel sends inherited and overridden fontSize", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
  ];
  const contentEnv = createContentEnv(elements);
  const sentMessages = [];
  const yamlText = [
    'version: "1.0"',
    "pages:",
    '  - name: "文字サイズページ"',
    '    url_pattern: "https://example.com/font"',
    "    fontSize: 16",
    "    rulesets:",
    '      - name: "継承ルールセット"',
    "        rules:",
    '          - selector: "a"',
    '      - name: "null継承ルールセット"',
    "        fontSize: null",
    "        rules:",
    '          - selector: "a"',
    '      - name: "上書きルールセット"',
    "        fontSize: 28",
    "        rules:",
    '          - selector: "button"',
  ].join("\n");

  const sidepanelEnv = createSidepanelEnv(
    jsyaml,
    sentMessages,
    (_tabId, message) => contentEnv.dispatchMessage(message),
    {
      tabUrl: "https://example.com/font",
      storageData: { annotationsYaml: yamlText },
    }
  );
  flushMicrotasks();

  sidepanelEnv.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  assertEqual(sentMessages.length, 1, "1回目の描画適用でメッセージが送信されるべき");
  assertEqual(sentMessages[0].message.fontSize, 16, "page の fontSize: 16 がペイロードへ渡されるべき");

  sidepanelEnv.elements["ruleset-select"].value = "null継承ルールセット";
  sidepanelEnv.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();

  assertEqual(sentMessages.length, 2, "null継承ルールセット切替でメッセージが送信されるべき");
  assertEqual(sentMessages[1].message.fontSize, 16, "ruleset fontSize: null は親 page の 16 をペイロードへ渡すべき");

  sidepanelEnv.elements["ruleset-select"].value = "上書きルールセット";
  sidepanelEnv.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();

  assertEqual(sentMessages.length, 3, "上書きルールセット切替でメッセージが送信されるべき");
  assertEqual(sentMessages[2].message.fontSize, 28, "ruleset の fontSize: 28 がペイロードへ渡されるべき");

  const container = contentEnv.document.getElementById("__webpage-annotator-overlay-root");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  assertEqual(badges[0].style.fontSize, "28px", "上書きされた fontSize: 28 が実際のバッジへ反映されるべき");
});

test("integration: fontSize > 256 saves YAML, clamps badge to 256px, and shows content warning in sidepanel", () => {
  const elements = [
    new MockElement("a", {
      id: "a1",
      selectors: ["a"],
      rect: { left: 20, top: 500, width: 100, height: 24 },
    }),
  ];
  const contentEnv = createContentEnv(elements, { innerHeight: 1000 });
  const sentMessages = [];
  const yamlText = [
    'version: "1.0"',
    "pages:",
    '  - name: "上限テスト"',
    '    url_pattern: "https://example.com/cap"',
    "    fontSize: 300",
    "    rulesets:",
    '      - name: "超大型バッジ"',
    "        rules:",
    '          - selector: "a"',
  ].join("\n");

  const sidepanelEnv = createSidepanelEnv(
    jsyaml,
    sentMessages,
    (_tabId, message) => contentEnv.dispatchMessage(message),
    {
      tabUrl: "https://example.com/cap",
      storageData: { annotationsYaml: yamlText },
    }
  );
  flushMicrotasks();

  sidepanelEnv.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  assertEqual(sentMessages.length, 1, "APPLY_ANNOTATIONS が1回送信されるべき");
  assertEqual(sentMessages[0].message.fontSize, 300, "設定値 300 がそのまま送信されるべき");
  assertEqual(
    sidepanelEnv.storageData.annotationsYaml,
    yamlText,
    "256超の fontSize でも YAML がそのまま保存されるべき"
  );

  const container = contentEnv.document.getElementById("__webpage-annotator-overlay-root");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  assertEqual(badges.length, 1, "バッジが描画されるべき");
  assertEqual(badges[0].style.fontSize, "256px", "実効フォントサイズは 256px へクランプされるべき");
  assertEqual(badges[0].style.height, "419px", "高さは実効 256px から算出されるべき");
  assertEqual(badges[0].style.minWidth, "419px", "最小幅は実効 256px から算出されるべき");
  assertEqual(badges[0].style.padding, "0 116px", "左右余白は実効 256px から算出されるべき");

  assertEqual(
    sidepanelEnv.elements["warning-message"].textContent.includes("256px"),
    true,
    "サイドパネルの警告領域に実効 256px クランプ警告が表示されるべき"
  );
  assertEqual(
    sidepanelEnv.elements["error-message"].textContent,
    "",
    "エラー領域は空であるべき"
  );
});

test("sidepanel: displays content fontSize cap warning without treating it as error", () => {
  const sentMessages = [];
  const capWarning = "'fontSize' (300) が実効上限 (256px) を超えているため、実効 256px で描画しました。";
  const yamlText = [
    'version: "1.0"',
    "pages:",
    '  - name: "巨大フォントページ"',
    '    url_pattern: "https://example.com/large-font"',
    "    rulesets:",
    '      - name: "クランプ確認"',
    "        fontSize: 300",
    "        rules:",
    '          - selector: "a"',
    '      - name: "ルール警告併用"',
    "        fontSize: 300",
    "        rules:",
    '          - selector: "a"',
    '            color: "not-a-color"',
  ].join("\n");

  const sidepanelEnv = createSidepanelEnv(
    jsyaml,
    sentMessages,
    (_tabId, message) => {
      if (message.type === "APPLY_ANNOTATIONS") {
        return { ok: true, count: 1, warnings: [capWarning] };
      }
      return { ok: true };
    },
    {
      tabUrl: "https://example.com/large-font",
      storageData: { annotationsYaml: yamlText },
    }
  );
  flushMicrotasks();

  sidepanelEnv.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  assertEqual(sentMessages.length, 1, "APPLY_ANNOTATIONS が1回送信されるべき");
  assertEqual(sentMessages[0].message.fontSize, 300, "256超の入力値 300 がそのまま送信されるべき");
  assertEqual(
    sidepanelEnv.storageData.annotationsYaml,
    yamlText,
    "256超の fontSize を含む YAML がブロックされず保存されるべき"
  );
  assertEqual(
    sidepanelEnv.elements["warning-message"].textContent,
    capWarning,
    "content の 256px クランプ警告が warning 領域に表示されるべき"
  );
  assertEqual(
    sidepanelEnv.elements["status-message"].textContent,
    "クランプ確認 を適用しました（1 件の要素にオーバーレイを描画）。",
    "警告があっても適用成功ステータスが表示されるべき"
  );
  assertEqual(
    sidepanelEnv.elements["error-message"].textContent,
    "",
    "クランプ警告はエラー領域へ表示されないべき"
  );

  // ruleset.warnings と content response.warnings が重複なく1回だけ結合されること
  sidepanelEnv.elements["ruleset-select"].value = "ルール警告併用";
  sidepanelEnv.elements["ruleset-select"].dispatchEvent("change");
  flushMicrotasks();

  const warningLines = sidepanelEnv.elements["warning-message"].textContent.split("\n");
  assertEqual(warningLines.length, 2, "ruleset.warnings と content warning が1回ずつ結合されるべき");
  assertEqual(
    warningLines[0].includes("不正な色"),
    true,
    "1件目は ruleset 側の色警告であるべき"
  );
  assertEqual(warningLines[1], capWarning, "2件目は content 側のクランプ警告であるべき");
  assertEqual(
    sidepanelEnv.elements["error-message"].textContent,
    "",
    "警告併用時もエラー領域は空であるべき"
  );
});

const loadEditorBundleInSandbox = () => {
  const bundleSource = readTextFile("lib/sidepanel-editor.bundle.js");
  const mockWin = {};
  const mockDoc = { documentElement: { style: {} } };
  const mockNav = { userAgent: "Mozilla/5.0 Chrome/120.0.0.0", platform: "Linux" };
  const fn = new Function("window", "self", "document", "navigator", bundleSource);
  fn(mockWin, mockWin, mockDoc, mockNav);
  return {
    bundleSource,
    api: mockWin.__webpageAnnotatorEditor,
  };
};

test("editor: lib/sidepanel-editor.bundle.js と sidepanel.html が MV3 CSP に準拠しローカルバンドル構成である", () => {
  const bundleSource = readTextFile("lib/sidepanel-editor.bundle.js");
  assertEqual(bundleSource.length > 0, true, "バンドルが空でないべき");
  assertEqual(/\beval\s*\(/.test(bundleSource), false, "バンドルに eval() を含まないべき");
  assertEqual(
    /\bnew\s+Function\s*\(/.test(bundleSource),
    false,
    "バンドルに new Function() を含まないべき"
  );

  const html = readTextFile("sidepanel.html");
  assertEqual(
    html.includes('<div id="yaml-editor"'),
    true,
    "sidepanel.html に CodeMirror 用コンテナ #yaml-editor が存在するべき"
  );
  assertEqual(
    html.includes('<script src="lib/sidepanel-editor.bundle.js"></script>'),
    true,
    "sidepanel.html がローカルの lib/sidepanel-editor.bundle.js を読み込むべき"
  );
  const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assertEqual(scriptTags.length > 0, true, "sidepanel.html に script タグが存在するべき");
  for (const [, attrs, body] of scriptTags) {
    assertEqual(
      body.trim(),
      "",
      `sidepanel.html にインラインスクリプトを含まないべき (attrs=${attrs})`
    );
    const srcMatch = attrs.match(/\bsrc=["']([^"']+)["']/i);
    assertEqual(Boolean(srcMatch), true, "全 script タグが src 属性を持つべき");
    assertEqual(
      /^https?:\/\//i.test(srcMatch[1]),
      false,
      `外部 CDN スクリプトを読み込まないべき: ${srcMatch[1]}`
    );
  }
});

test("editor: CodeMirror バンドルが YAML 構文解析・スカラー分類・行番号・テーマ切替・2スペースインデントを構成できる", () => {
  const { api } = loadEditorBundleInSandbox();
  assertEqual(typeof api.createYamlEditorAdapter, "function", "createYamlEditorAdapter が公開されるべき");
  assertEqual(typeof api.classifyYamlScalar, "function", "classifyYamlScalar が公開されるべき");

  assertEqual(api.classifyYamlScalar("true"), "bool", "true は bool として分類されるべき");
  assertEqual(api.classifyYamlScalar("false"), "bool", "false は bool として分類されるべき");
  assertEqual(api.classifyYamlScalar("null"), "null", "null は null として分類されるべき");
  assertEqual(api.classifyYamlScalar("~"), "null", "~ は null として分類されるべき");
  assertEqual(api.classifyYamlScalar("42"), "number", "整数は number として分類されるべき");
  assertEqual(api.classifyYamlScalar("-3.14"), "number", "小数は number として分類されるべき");
  assertEqual(api.classifyYamlScalar("0x10"), "number", "16進数は number として分類されるべき");
  assertEqual(api.classifyYamlScalar("#FF3B30"), null, "通常文字列は null 分類であるべき");

  const { EditorState, Compartment, EditorView, indentUnit, syntaxTree } = api._internals;
  const readOnlyCompartment = new Compartment();
  const themeCompartment = new Compartment();
  const { baseExtensions, getThemeExtension } = api.createCodeMirrorExtensions({
    isDark: false,
    readOnly: false,
    readOnlyCompartment,
    themeCompartment,
    onApplyShortcut: () => true,
    onDocChanged: () => {},
  });

  const sampleYaml = [
    '# comment line',
    'version: "1.0"',
    'pages:',
    '  - name: "demo"',
    '    rounded: true',
    '    fontSize: 14',
    '    text: null',
  ].join("\n");

  const lightState = EditorState.create({
    doc: sampleYaml,
    extensions: baseExtensions,
  });

  assertEqual(lightState.facet(indentUnit), "  ", "インデント単位はスペース2文字であるべき");
  assertEqual(lightState.tabSize, 2, "tabSize は 2 であるべき");
  assertEqual(lightState.facet(EditorView.darkTheme), false, "ライトテーマ初期化時は darkTheme が false であるべき");

  const nodeNames = new Set();
  syntaxTree(lightState).iterate({
    enter: (node) => {
      nodeNames.add(node.name);
    },
  });
  assertEqual(nodeNames.has("Comment"), true, "YAML コメントが解析されるべき");
  assertEqual(nodeNames.has("Key"), true, "YAML キーが解析されるべき");
  assertEqual(nodeNames.has("QuotedLiteral"), true, "YAML 文字列が解析されるべき");
  assertEqual(nodeNames.has("Literal"), true, "YAML スカラーリテラルが解析されるべき");
  assertEqual(nodeNames.has("BlockSequence"), true, "YAML リスト構造が解析されるべき");

  // ダークテーマへ切り替え
  const darkState = lightState.update({
    effects: themeCompartment.reconfigure(getThemeExtension(true)),
  }).state;
  assertEqual(darkState.facet(EditorView.darkTheme), true, "ダークテーマ切替後は darkTheme が true になるべき");
});

test("editor: CodeMirror バンドルで Tab / Shift+Tab（単一行・複数行）・Enter オートインデント・Ctrl/Cmd+Enter が動作し readOnly 時は編集を抑止する", () => {
  const { api } = loadEditorBundleInSandbox();
  const {
    EditorState,
    Compartment,
    EditorView,
    keymap,
    indentMore,
    indentLess,
    insertNewlineAndIndent,
  } = api._internals;

  const readOnlyCompartment = new Compartment();
  const themeCompartment = new Compartment();
  let applyShortcutCount = 0;

  const { baseExtensions } = api.createCodeMirrorExtensions({
    isDark: false,
    readOnly: false,
    readOnlyCompartment,
    themeCompartment,
    onApplyShortcut: () => {
      applyShortcutCount += 1;
      return true;
    },
    onDocChanged: () => {},
  });

  const runCommand = (doc, anchor, head, command, { readOnly = false } = {}) => {
    let state = EditorState.create({
      doc,
      selection: { anchor, head },
      extensions: baseExtensions,
    });
    if (readOnly) {
      state = state.update({
        effects: readOnlyCompartment.reconfigure([
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
        ]),
      }).state;
    }
    const handled = command({
      state,
      dispatch: (tr) => {
        state = tr.state;
      },
    });
    return { handled, doc: state.doc.toString(), state };
  };

  // 単一行 Tab / Shift+Tab
  const singleTab = runCommand("pages:\n  - name: a", 9, 9, indentMore);
  assertEqual(singleTab.handled, true, "単一行 Tab でインデントが実行されるべき");
  assertEqual(singleTab.doc, "pages:\n    - name: a", "単一行 Tab でスペース2文字インデントされるべき");

  const singleShiftTab = runCommand("pages:\n    - name: a", 11, 11, indentLess);
  assertEqual(singleShiftTab.handled, true, "単一行 Shift+Tab でアンインデントが実行されるべき");
  assertEqual(singleShiftTab.doc, "pages:\n  - name: a", "単一行 Shift+Tab でスペース2文字解除されるべき");

  // 複数行選択 Tab / Shift+Tab
  const multiTab = runCommand("foo: 1\nbar: 2\nbaz: 3", 0, 13, indentMore);
  assertEqual(multiTab.doc, "  foo: 1\n  bar: 2\nbaz: 3", "複数行選択 Tab で選択行が一括インデントされるべき");

  const multiShiftTab = runCommand("  foo: 1\n  bar: 2\nbaz: 3", 0, 17, indentLess);
  assertEqual(multiShiftTab.doc, "foo: 1\nbar: 2\nbaz: 3", "複数行選択 Shift+Tab で選択行が一括アンインデントされるべき");

  // Enter オートインデント
  const enterSource = 'pages:\n  - name: "a"\n    rules:';
  const enterResult = runCommand(enterSource, enterSource.length, enterSource.length, insertNewlineAndIndent);
  assertEqual(
    enterResult.doc,
    'pages:\n  - name: "a"\n    rules:\n    ',
    "Enter 改行時に現在行のインデントが維持されるべき"
  );

  // readOnly 時は Tab / Shift+Tab 編集が抑止される
  const roTab = runCommand("foo: 1", 0, 0, indentMore, { readOnly: true });
  assertEqual(roTab.handled, false, "readOnly 時は indentMore が false を返すべき");
  assertEqual(roTab.doc, "foo: 1", "readOnly 時はドキュメントが変化しないべき");

  // Mod-Enter / Ctrl-Enter キーバインドが最高優先で登録され onApplyShortcut を発火する
  const bindings = singleTab.state.facet(keymap).flat();
  const modEnterBinding = bindings.find((b) => b && b.key === "Mod-Enter");
  const ctrlEnterBinding = bindings.find((b) => b && b.key === "Ctrl-Enter");
  assertEqual(Boolean(modEnterBinding), true, "Mod-Enter キーバインドが登録されるべき");
  assertEqual(Boolean(ctrlEnterBinding), true, "Ctrl-Enter キーバインドが登録されるべき");
  assertEqual(modEnterBinding.run(), true, "Mod-Enter 実行で true を返すべき");
  assertEqual(ctrlEnterBinding.run(), true, "Ctrl-Enter 実行で true を返すべき");
  assertEqual(applyShortcutCount, 2, "Mod-Enter と Ctrl-Enter の双方で onApplyShortcut が発火するべき");
});

test("editor: 外部 YAML 更新は Transaction.addToHistory(false) かつ履歴 compartment 再生成で Undo/Redo 履歴を初期化する", () => {
  const { api } = loadEditorBundleInSandbox();
  const {
    EditorState,
    Compartment,
    Transaction,
    undo,
    redo,
    undoDepth,
    redoDepth,
    externalUpdateAnnotation,
    dispatchExternalValue,
  } = api._internals;

  const readOnlyCompartment = new Compartment();
  const themeCompartment = new Compartment();
  const historyCompartment = new Compartment();

  const { baseExtensions, getHistoryExtension } = api.createCodeMirrorExtensions({
    isDark: false,
    readOnly: false,
    readOnlyCompartment,
    themeCompartment,
    historyCompartment,
    onApplyShortcut: () => true,
    onDocChanged: () => {},
  });

  let state = EditorState.create({
    doc: "",
    extensions: baseExtensions,
  });

  const externalTransactions = [];
  const applyExternal = (nextValue) => {
    dispatchExternalValue(
      (spec) => {
        const tr = state.update(spec);
        externalTransactions.push(tr);
        state = tr.state;
      },
      {
        currentValue: state.doc.toString(),
        nextValue,
        historyCompartment,
        getHistoryExtension,
      }
    );
  };

  // 1) 初期読込（"" -> 初期 YAML）が Undo 履歴に残らないこと
  const initialYaml = 'version: "1.0"\npages: []';
  applyExternal(initialYaml);
  assertEqual(state.doc.toString(), initialYaml, "初期 YAML が反映されるべき");
  assertEqual(
    externalTransactions.every(
      (tr) =>
        tr.annotation(externalUpdateAnnotation) === true &&
        tr.annotation(Transaction.addToHistory) === false
    ),
    true,
    "外部更新トランザクションには externalUpdateAnnotation と Transaction.addToHistory(false) が付与されるべき"
  );
  assertEqual(undoDepth(state), 0, "初期読込直後は undoDepth が 0 であるべき");
  assertEqual(redoDepth(state), 0, "初期読込直後は redoDepth が 0 であるべき");
  const undoAfterInit = undo({ state, dispatch: (tr) => { state = tr.state; } });
  assertEqual(undoAfterInit, false, "初期読込直後の undo は何もせず false を返すべき");
  assertEqual(state.doc.toString(), initialYaml, "初期読込直後の undo で空に戻らないべき");

  // 2) ローカルでユーザー編集し、Undo/Redo 履歴を積む
  state = state.update({
    changes: { from: state.doc.length, insert: "\n# local edit 1" },
    userEvent: "input.type",
  }).state;
  state = state.update({
    changes: { from: state.doc.length, insert: "\n# local edit 2" },
    userEvent: "input.type",
  }).state;
  // 1 回 Undo して Redo 履歴も存在させる
  const didLocalUndo = undo({ state, dispatch: (tr) => { state = tr.state; } });
  assertEqual(didLocalUndo, true, "ユーザー編集後は undo できるべき");
  assertEqual(undoDepth(state) > 0 || redoDepth(state) > 0, true, "外部更新前はローカル履歴が存在するべき");

  // 3) 別ウィンドウからの外部更新を反映 -> 既存 Undo/Redo 履歴が完全初期化されること
  const remoteYaml = 'version: "1.0"\n# from remote window';
  applyExternal(remoteYaml);
  assertEqual(state.doc.toString(), remoteYaml, "外部更新 YAML が反映されるべき");
  assertEqual(undoDepth(state), 0, "外部更新後は既存 undo 履歴が 0 に初期化されるべき");
  assertEqual(redoDepth(state), 0, "外部更新後は既存 redo 履歴が 0 に初期化されるべき");
  const undoAfterRemote = undo({ state, dispatch: (tr) => { state = tr.state; } });
  const redoAfterRemote = redo({ state, dispatch: (tr) => { state = tr.state; } });
  assertEqual(undoAfterRemote, false, "外部更新直後の undo は false を返すべき");
  assertEqual(redoAfterRemote, false, "外部更新直後の redo は false を返すべき");
  assertEqual(state.doc.toString(), remoteYaml, "外部更新直後の undo/redo で古い設定へ戻らないべき");

  // 4) 外部更新後の新規ユーザー編集は正常に Undo/Redo でき、外部更新直後の内容で止まること
  const afterNewEdit = remoteYaml + "\n# user edit after sync";
  state = state.update({
    changes: { from: state.doc.length, insert: "\n# user edit after sync" },
    userEvent: "input.type",
  }).state;
  assertEqual(undoDepth(state), 1, "外部更新後の新規編集は undo 履歴に積まれるべき");

  const undoNewEdit = undo({ state, dispatch: (tr) => { state = tr.state; } });
  assertEqual(undoNewEdit, true, "外部更新後の新規編集は undo できるべき");
  assertEqual(state.doc.toString(), remoteYaml, "undo で外部更新直後の内容に戻るべき");
  const undoPastRemote = undo({ state, dispatch: (tr) => { state = tr.state; } });
  assertEqual(undoPastRemote, false, "外部更新より前の状態へは undo できないべき");

  const redoNewEdit = redo({ state, dispatch: (tr) => { state = tr.state; } });
  assertEqual(redoNewEdit, true, "外部更新後の新規編集は redo できるべき");
  assertEqual(state.doc.toString(), afterNewEdit, "redo で新規編集後へ戻るべき");

  // 5) 現在値と同一のテキストによる外部再同期でも既存履歴を初期化する
  applyExternal(afterNewEdit);
  assertEqual(undoDepth(state), 0, "同一テキストの外部再同期でも undo 履歴が初期化されるべき");
  assertEqual(redoDepth(state), 0, "同一テキストの外部再同期でも redo 履歴が初期化されるべき");
});

test("editor: textarea-editor-adapter の契約（getValue / setValue emit 制御 / setReadOnly / subscribe / focus / destroy / matchMedia 追従）", () => {
  const mockWin = {};
  const mockDoc = {};
  const adapterSource = readTextFile("src/editor/textarea-editor-adapter.js");
  new Function("window", "document", adapterSource)(mockWin, mockDoc);

  const mediaListeners = [];
  const mockMediaQuery = {
    matches: false,
    addEventListener: (_type, listener) => mediaListeners.push(listener),
    removeEventListener: (_type, listener) => {
      const idx = mediaListeners.indexOf(listener);
      if (idx >= 0) mediaListeners.splice(idx, 1);
    },
  };

  const textarea = new MockElement("textarea", { id: "yaml-input", connected: true });
  let shortcutCalls = 0;
  const adapter = mockWin.__webpageAnnotatorEditor.createYamlEditorAdapter({
    container: textarea,
    initialValue: "version: \"1.0\"",
    readOnly: true,
    onApplyShortcut: () => {
      shortcutCalls += 1;
    },
    matchMedia: () => mockMediaQuery,
  });

  assertEqual(adapter.getValue(), 'version: "1.0"', "初期値が反映されるべき");
  assertEqual(textarea.disabled, true, "初期 readOnly: true が反映されるべき");
  assertEqual(textarea.getAttribute("aria-readonly"), "true", "aria-readonly が設定されるべき");
  assertEqual(adapter.getStateInfo().isDarkTheme, false, "初期テーマはライトであるべき");

  // ダークモード切替
  for (const listener of mediaListeners) {
    listener({ matches: true });
  }
  assertEqual(adapter.getStateInfo().isDarkTheme, true, "matchMedia change でダークテーマに追従するべき");

  // readOnly 中は focus されない
  adapter.focus();
  assertEqual(Boolean(textarea._focused), false, "readOnly 中は focus しないべき");

  adapter.setReadOnly(false);
  assertEqual(textarea.disabled, false, "setReadOnly(false) で編集可能になるべき");
  adapter.focus();
  assertEqual(textarea._focused, true, "編集可能時は focus() が要素へ委譲されるべき");

  const received = [];
  const unsubscribe = adapter.subscribe((val) => received.push(val));

  // emit: false では購読コールバックが発火しない
  adapter.setValue("external-update", { emit: false });
  assertEqual(adapter.getValue(), "external-update", "外部反映で値が更新されるべき");
  assertEqual(received.length, 0, "emit: false では購読コールバックが発火しないべき");

  // emit: true では購読コールバックが発火する
  adapter.setValue("emitted-update", { emit: true });
  assertDeepEqual(received, ["emitted-update"], "emit: true では購読コールバックが発火するべき");

  // ユーザー input イベントで購読コールバックが発火する
  textarea.value = "user-typed";
  textarea.dispatchEvent("input");
  assertDeepEqual(received, ["emitted-update", "user-typed"], "input イベントで購読コールバックが発火するべき");

  // Ctrl+Enter / Cmd+Enter で onApplyShortcut が呼ばれる
  let prevented = 0;
  textarea.dispatchEvent("keydown", { ctrlKey: true, key: "Enter", preventDefault: () => { prevented += 1; } });
  textarea.dispatchEvent("keydown", { metaKey: true, key: "Enter", preventDefault: () => { prevented += 1; } });
  assertEqual(shortcutCalls, 2, "Ctrl+Enter と Cmd+Enter で onApplyShortcut が呼ばれるべき");
  assertEqual(prevented, 2, "ショートカット発火時は preventDefault() が呼ばれるべき");

  // unsubscribe と destroy 後は通知されない
  unsubscribe();
  textarea.value = "after-unsub";
  textarea.dispatchEvent("input");
  assertEqual(received.length, 2, "unsubscribe 後は通知されないべき");

  adapter.destroy();
  assertEqual(mediaListeners.length, 0, "destroy() で matchMedia リスナーが解除されるべき");
  textarea.dispatchEvent("keydown", { ctrlKey: true, key: "Enter", preventDefault: () => {} });
  assertEqual(shortcutCalls, 2, "destroy() 後はショートカットが発火しないべき");
});

test("sidepanel: window.__webpageAnnotatorEditor が存在しない時はフォールバック編集せず明示エラー＋読み取り専用ロックにする", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    disableEditorBundle: true,
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
  });
  flushMicrotasks();

  const snapshot = env.sidepanel.getStateSnapshot();
  assertEqual(snapshot.editorLoadFailed, true, "editorLoadFailed が true であるべき");
  assertEqual(snapshot.isEditorReadOnly, true, "isEditorReadOnly が true であるべき");
  assertEqual(env.elements["yaml-input"].disabled, true, "エディタコンテナが無効化されるべき");
  assertEqual(
    env.elements["yaml-input"].getAttribute("aria-readonly"),
    "true",
    "aria-readonly が true であるべき"
  );
  assertEqual(env.elements["apply-btn"].disabled, true, "描画適用ボタンが無効であるべき");
  assertEqual(env.elements["clear-btn"].disabled, true, "クリアボタンが無効であるべき");
  assertEqual(env.elements["ruleset-select"].disabled, true, "ルールセット選択が無効であるべき");
  assertEqual(
    env.elements["error-message"].textContent.includes("YAMLエディタモジュールの読み込みに失敗しました"),
    true,
    "明示エラーメッセージが表示されるべき"
  );
  assertEqual(env.storageSets.length, 0, "ストレージへ書き込みが発生しないべき");
});

test("sidepanel: エディタ初期化例外時はフォールバック編集せず明示エラー＋読み取り専用ロックにする", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    editorApi: {
      createYamlEditorAdapter: () => {
        throw new Error("CodeMirror init boom");
      },
    },
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
  });
  flushMicrotasks();

  const snapshot = env.sidepanel.getStateSnapshot();
  assertEqual(snapshot.editorLoadFailed, true, "初期化例外時は editorLoadFailed が true であるべき");
  assertEqual(snapshot.isEditorReadOnly, true, "初期化例外時は読み取り専用であるべき");
  assertEqual(env.elements["apply-btn"].disabled, true, "適用ボタンは無効であるべき");
  assertEqual(
    env.elements["error-message"].textContent.includes("CodeMirror init boom"),
    true,
    "初期化失敗の詳細エラーが表示されるべき"
  );
});

test("sidepanel: 読込中・読込失敗・移行確認中・適用処理中 (isBusy) でエディタが読み取り専用になり、復帰時に解除される", () => {
  // 1) 適用処理中 (isBusy) でエディタが読み取り専用になり、完了後に解除される
  let releaseSave = () => {};
  let blockSave = false;
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
    storageSetGate: async () => {
      if (blockSave) {
        blockSave = false;
        await new Promise((resolve) => {
          releaseSave = resolve;
        });
      }
    },
  });
  // 読込完了前は readOnly
  assertEqual(env.sidepanel.getStateSnapshot().isEditorReadOnly, true, "読込中はエディタが読み取り専用であるべき");
  assertEqual(env.elements["yaml-input"].disabled, true, "読込中は disabled であるべき");

  flushMicrotasks();
  assertEqual(env.sidepanel.getStateSnapshot().isEditorReadOnly, false, "読込完了後は編集可能になるべき");
  assertEqual(env.elements["yaml-input"].disabled, false, "読込完了後は disabled が解除されるべき");

  // 適用処理中 (isBusy)
  blockSave = true;
  env.elements["yaml-input"].value = MULTI_PAGE_YAML + "\n";
  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  assertEqual(env.sidepanel.getStateSnapshot().isBusy, true, "適用処理中は isBusy が true であるべき");
  assertEqual(env.sidepanel.getStateSnapshot().isEditorReadOnly, true, "適用処理中はエディタが読み取り専用になるべき");
  assertEqual(env.elements["yaml-input"].disabled, true, "適用処理中は disabled になるべき");
  assertEqual(
    env.elements["yaml-input"].getAttribute("aria-readonly"),
    "true",
    "適用処理中は aria-readonly=true になるべき"
  );

  releaseSave();
  flushMicrotasks();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(env.sidepanel.getStateSnapshot().isBusy, false, "適用完了後は isBusy が false であるべき");
  assertEqual(env.sidepanel.getStateSnapshot().isEditorReadOnly, false, "適用完了後は読み取り専用が解除されるべき");
  assertEqual(env.elements["yaml-input"].disabled, false, "適用完了後は disabled が解除されるべき");

  // 2) ストレージ読込失敗時は読み取り専用
  const errEnv = createSidepanelEnv(jsyaml, [], undefined, {
    storageGetError: "disk error",
  });
  flushMicrotasks();
  assertEqual(errEnv.sidepanel.getStateSnapshot().isEditorReadOnly, true, "読込失敗時は読み取り専用であるべき");
  assertEqual(errEnv.elements["yaml-input"].disabled, true, "読込失敗時は disabled であるべき");

  // 3) 移行確認中は読み取り専用
  const migEnv = createSidepanelEnv(jsyaml, [], undefined, {
    storageData: { yamlConfig: 'rules:\n  - selector: "a"\n' },
  });
  flushMicrotasks();
  assertEqual(migEnv.sidepanel.getStateSnapshot().isEditorReadOnly, true, "移行確認中は読み取り専用であるべき");
  assertEqual(migEnv.elements["yaml-input"].disabled, true, "移行確認中は disabled であるべき");
});

test("sidepanel: 外部更新（初期ロード・chrome.storage.onChanged・最新読込）は setValue(emit:false) で反映し自動保存を再発火しない", () => {
  const sharedHub = createSharedStorageHub({
    storageData: {
      annotationsYaml: MULTI_PAGE_YAML,
      yamlRevision: 1,
      storageGeneration: "gen-1",
    },
  });

  const spyCalls = [];
  const createSpyEditorApi = () => {
    const adapterSource = readTextFile("src/editor/textarea-editor-adapter.js");
    const tmpWin = {};
    new Function("window", "document", adapterSource)(tmpWin, {});
    const baseCreate = tmpWin.__webpageAnnotatorEditor.createYamlEditorAdapter;
    return {
      createYamlEditorAdapter: (opts) => {
        const inner = baseCreate(opts);
        return {
          ...inner,
          setValue: (value, setOpts) => {
            spyCalls.push({ value, emit: setOpts ? setOpts.emit : undefined });
            return inner.setValue(value, setOpts);
          },
        };
      },
    };
  };

  const panelA = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabUrl: "http://localhost/area",
  });
  const panelB = createSidepanelEnv(jsyaml, [], undefined, {
    sharedHub,
    tabUrl: "http://localhost/area",
    editorApi: createSpyEditorApi(),
  });
  flushMicrotasks();

  assertEqual(spyCalls.length >= 1, true, "初期ロードで setValue が呼ばれるべき");
  assertEqual(spyCalls[spyCalls.length - 1].emit, false, "初期ロードの setValue は emit: false であるべき");

  // パネル A から保存 -> パネル B に chrome.storage.onChanged で反映
  const setsBeforeSync = sharedHub.storageSets.length;
  const updatedFromA = MULTI_PAGE_YAML.replace("画面構成説明", "外部更新テスト");
  panelA.elements["yaml-input"].value = updatedFromA;
  panelA.elements["yaml-input"].dispatchEvent("input");
  panelA.runTimers();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sharedHub.storageSets.length, setsBeforeSync + 1, "パネルAの保存のみ1回記録されるべき");
  assertEqual(panelB.elements["yaml-input"].value, updatedFromA, "パネルBに外部更新が反映されるべき");
  assertEqual(spyCalls[spyCalls.length - 1].emit, false, "onChanged 反映時の setValue は emit: false であるべき");

  // パネル B のタイマーを実行しても再保存（再放送）されない
  const setsAfterSync = sharedHub.storageSets.length;
  panelB.runTimers();
  flushMicrotasks();
  assertEqual(
    sharedHub.storageSets.length,
    setsAfterSync,
    "外部更新反映後にパネルBから不要な自動保存が再発火しないべき"
  );
});

test("sidepanel: Ctrl+Enter / Cmd+Enter で描画適用が発火し、ラベルクリックでエディタへフォーカスする", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 10,
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: MULTI_PAGE_YAML },
  });
  flushMicrotasks();

  // ラベルクリックで focus が呼ばれる
  env.elements["yaml-editor-label"].dispatchEvent("click");
  assertEqual(env.elements["yaml-input"]._focused, true, "ラベルクリックでエディタにフォーカスするべき");

  // Ctrl+Enter で適用
  env.elements["yaml-input"].dispatchEvent("keydown", {
    ctrlKey: true,
    key: "Enter",
    preventDefault: () => {},
  });
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(sentMessages.length, 1, "Ctrl+Enter で描画適用が実行されるべき");

  // Cmd+Enter でも適用
  env.elements["yaml-input"].dispatchEvent("keydown", {
    metaKey: true,
    key: "Enter",
    preventDefault: () => {},
  });
  flushMicrotasks();
  flushMicrotasks();
  assertEqual(sentMessages.length, 2, "Cmd+Enter でも描画適用が実行されるべき");
});

// --- Issue #5: JSON Schema・位置付き YAML AST・共有セレクタ検証・リアルタイム診断 ---

test("validation: lib/validation.bundle.js と sidepanel.html / background.js が MV3 CSP 準拠でローカルバンドル構成である", () => {
  const validationBundleSrc = readTextFile("lib/validation.bundle.js");
  const editorBundleSrc = readTextFile("lib/sidepanel-editor.bundle.js");
  const sidepanelHtml = readTextFile("sidepanel.html");
  const backgroundSrc = readTextFile("background.js");
  const schemaRaw = readTextFile("schema.json");
  const schemaObj = JSON.parse(schemaRaw);

  assertEqual(schemaObj.additionalProperties, false, "schema.json ルートは additionalProperties: false であるべき");
  assertEqual(schemaObj.$defs.page.additionalProperties, false, "page は additionalProperties: false であるべき");
  assertEqual(schemaObj.$defs.ruleset.additionalProperties, false, "ruleset は additionalProperties: false であるべき");
  assertEqual(schemaObj.$defs.ruleEntry.then.additionalProperties, false, "rule object は additionalProperties: false であるべき");

  assertEqual(/\beval\s*\(/.test(validationBundleSrc), false, "validation.bundle.js に eval() を含まないべき");
  assertEqual(/\bnew\s+Function\s*\(/.test(validationBundleSrc), false, "validation.bundle.js に new Function() を含まないべき");
  assertEqual(/\beval\s*\(/.test(editorBundleSrc), false, "sidepanel-editor.bundle.js に eval() を含まないべき");
  assertEqual(/\bnew\s+Function\s*\(/.test(editorBundleSrc), false, "sidepanel-editor.bundle.js に new Function() を含まないべき");

  const validationScriptIdx = sidepanelHtml.indexOf('<script src="lib/validation.bundle.js"></script>');
  const storageScriptIdx = sidepanelHtml.indexOf('<script src="src/storage-utils.js"></script>');
  const configScriptIdx = sidepanelHtml.indexOf('<script src="config.js"></script>');
  assertEqual(validationScriptIdx >= 0, true, "sidepanel.html は lib/validation.bundle.js を読み込むべき");
  assertEqual(storageScriptIdx >= 0, true, "sidepanel.html は src/storage-utils.js を読み込むべき");
  assertEqual(
    validationScriptIdx < storageScriptIdx,
    true,
    "sidepanel.html は storage-utils.js より前に lib/validation.bundle.js を読み込むべき"
  );
  assertEqual(
    storageScriptIdx < configScriptIdx,
    true,
    "sidepanel.html は config.js より前に src/storage-utils.js を読み込むべき"
  );
  assertEqual(
    sidepanelHtml.includes("js-yaml.min.js"),
    false,
    "sidepanel.html は旧 js-yaml.min.js に依存しないべき"
  );
  assertEqual(
    backgroundSrc.includes('importScripts("lib/validation.bundle.js")'),
    true,
    "background.js は lib/validation.bundle.js を importScripts で読み込むべき"
  );
  assertEqual(
    backgroundSrc.includes('importScripts("src/storage-utils.js")'),
    true,
    "background.js は src/storage-utils.js を importScripts で読み込むべき"
  );
  const bgValidationImportIdx = backgroundSrc.indexOf('importScripts("lib/validation.bundle.js")');
  const bgStorageImportIdx = backgroundSrc.indexOf('importScripts("src/storage-utils.js")');
  const bgConfigImportIdx = backgroundSrc.indexOf('importScripts("config.js")');
  assertEqual(
    bgValidationImportIdx < bgStorageImportIdx && bgStorageImportIdx < bgConfigImportIdx,
    true,
    "background.js は validation -> storage-utils -> config の順で importScripts するべき"
  );
});

test("validation: bundle 欠落時は worker で STORAGE_ERROR・sidepanel で読み取り専用＋明示エラーになる", () => {
  // 1) background worker で validation bundle 欠落時
  const hub = createSharedStorageHub({ disableValidationBundle: true });
  let bgRes = null;
  hub.background
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: MULTI_PAGE_YAML,
      expectedGeneration: "initial",
      expectedRevision: 0,
    })
    .then((r) => {
      bgRes = r;
    });
  flushMicrotasks();
  assertEqual(bgRes && bgRes.ok, false, "validation bundle 欠落時は保存を拒否するべき");
  assertEqual(bgRes && bgRes.code, "STORAGE_ERROR", "validation bundle 欠落時は STORAGE_ERROR であるべき");
  assertEqual(hub.storageSets.length, 0, "validation bundle 欠落時はストレージへ書き込まないべき");

  // 2) sidepanel で validation bundle 欠落時
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabUrl: "http://localhost/area",
    disableValidationBundle: true,
  });
  flushMicrotasks();
  assertEqual(env.sidepanel.getStateSnapshot().validationLoadFailed, true, "validationLoadFailed が true であるべき");
  assertEqual(env.sidepanel.getStateSnapshot().isEditorReadOnly, true, "エディタは読み取り専用になるべき");
  assertEqual(env.elements["apply-btn"].disabled, true, "描画適用ボタンは無効化されるべき");
  assertEqual(
    env.elements["error-message"].textContent.includes("YAML検証モジュール"),
    true,
    "明示的な読み込みエラーが表示されるべき"
  );
});

test("validation: schema.json と diagnoseConfig が未知キー・複数エラー・警告を同時検出し正確な範囲を返す", () => {
  const { config } = createConfigEnv(jsyaml);
  const yamlText = [
    'version: "1.0"',
    "unknownRootKey: 1",
    "pages:",
    '  - name: "対象ページ"',
    '    url_pattern_type: "regex"',
    '    url_pattern: "[unclosed"',
    "    rouned: true",
    "    fontSize: 9007199254740992",
    "    rulesets:",
    '      - name: "重複セット"',
    "        extraRsKey: true",
    "        rules:",
    '          - selector: "a"',
    "            pading: 4",
    '            color: "not-a-color"',
    "            padding: -2",
    '          - selector: "div >>> p"',
    '      - name: "重複セット"',
    "        rules:",
    '          - selector: "button"',
  ].join("\n");

  const diag = config.diagnoseConfig(yamlText);
  assertEqual(diag.ok, false, "エラーがあるため ok は false であるべき");

  const errorMessages = diag.errors.map((d) => d.message);
  const warningMessages = diag.warnings.map((d) => d.message);

  // 未知キーが 4 階層すべて同時に検出される
  for (const unknownKey of ["unknownRootKey", "rouned", "extraRsKey", "pading"]) {
    const found = diag.errors.find((d) => d.message.includes(`未定義のキー '${unknownKey}'`));
    assertEqual(Boolean(found), true, `未定義キー '${unknownKey}' がエラーとして検出されるべき`);
    assertEqual(
      yamlText.slice(found.from, found.to),
      unknownKey,
      `未定義キー '${unknownKey}' の範囲は値ではなくキー自身のトークンを指すべき`
    );
  }

  // 安全整数上限超 (MAX_SAFE_INTEGER + 1)
  const fontSizeErr = diag.errors.find((d) => d.message.includes("'fontSize'"));
  assertEqual(Boolean(fontSizeErr), true, "MAX_SAFE_INTEGER + 1 の fontSize がエラー検出されるべき");
  assertEqual(
    yamlText.slice(fontSizeErr.from, fontSizeErr.to),
    "9007199254740992",
    "fontSize エラー範囲は該当値トークンを指すべき"
  );

  // 意味検証エラー: 不正正規表現 + ルールセット名重複
  assertEqual(
    errorMessages.some((m) => m.includes("正規表現が不正")),
    true,
    "不正な regex url_pattern も同時に検出されるべき"
  );
  assertEqual(
    errorMessages.some((m) => m.includes('ルールセット名 "重複セット" が重複しています')),
    true,
    "ルールセット名重複も同時に検出されるべき"
  );

  // 警告: 不正セレクタ + 不正色 + 負の padding（schema error ではなく warning）
  assertEqual(
    warningMessages.some((m) => m.includes("不正なCSSセレクタ")),
    true,
    "不正セレクタ警告も同時に収集されるべき"
  );
  assertEqual(
    warningMessages.some((m) => m.includes("不正な色")),
    true,
    "不正色警告も同時に収集されるべき"
  );
  assertEqual(
    warningMessages.some((m) => m.includes("不正な padding")),
    true,
    "不正 padding 警告も同時に収集されるべき"
  );
});

test("validation: 位置マッピング（空文書 [0,0]・required 親範囲・CRLF・Unicode・anchor/merge/alias・重複キー・複数文書・alias上限）", () => {
  const { config } = createConfigEnv(jsyaml);

  // 1) 空文書は [0, 0] point diagnostic
  const emptyDiag = config.diagnoseConfig("");
  assertEqual(emptyDiag.ok, false, "空文書はエラーであるべき");
  assertEqual(emptyDiag.errors.length, 1, "空文書エラーは1件であるべき");
  assertEqual(emptyDiag.errors[0].from, 0, "空文書 from は 0");
  assertEqual(emptyDiag.errors[0].to, 0, "空文書 to は 0");
  assertEqual(emptyDiag.errors[0].line, 1, "空文書 line は 1");
  assertEqual(emptyDiag.errors[0].col, 1, "空文書 col は 1");

  // 2) 非空文書は必ず non-zero-width 範囲（CRLF・日本語 Unicode 含む）
  const crlfUnicodeYaml = [
    'version: "1.0"',
    "pages:",
    '  - name: "日本語ページ名"',
    '    url_pattern: "*"',
    "    rulesets:",
    '      - name: "日本語ルールセット"',
    "        rules:",
    '          - selector: "a"',
    "            タイポキー: 123",
  ].join("\r\n");
  const crlfDiag = config.diagnoseConfig(crlfUnicodeYaml);
  assertEqual(crlfDiag.ok, false, "CRLF+Unicode の未知キーはエラーであるべき");
  const typoErr = crlfDiag.errors.find((d) => d.message.includes("タイポキー"));
  assertEqual(Boolean(typoErr), true, "日本語未知キーが検出されるべき");
  assertEqual(typoErr.line, 9, "CRLF 改行でも行番号が 9 になるべき");
  assertEqual(typoErr.col, 13, "列番号が 13 になるべき");
  assertEqual(
    crlfUnicodeYaml.slice(typoErr.from, typoErr.to),
    "タイポキー",
    "CRLF+Unicode 環境でも文字オフセットがキーを正確に切り出せるべき"
  );

  // 3) required 欠落は親オブジェクト範囲を指す
  const missingReqYaml = [
    'version: "1.0"',
    "pages:",
    '  - name: "url欠落ページ"',
    "    rulesets:",
    '      - name: "rs"',
    "        rules:",
    '          - selector: "a"',
  ].join("\n");
  const missingReqDiag = config.diagnoseConfig(missingReqYaml);
  assertEqual(missingReqDiag.ok, false, "url_pattern 欠落はエラーであるべき");
  const reqErr = missingReqDiag.errors.find((d) => d.message.includes("'url_pattern'"));
  assertEqual(Boolean(reqErr), true, "url_pattern 必須エラーが検出されるべき");
  assertEqual(reqErr.line, 3, "required エラーは親 page オブジェクト開始行を指すべき");
  assertEqual(reqErr.to > reqErr.from, true, "非空文書エラーは non-zero-width であるべき");

  // 4) anchor / merge key (<<) 経由のプロパティ検証と位置解決
  const mergeYaml = [
    'version: "1.0"',
    "pages:",
    '  - &base_page',
    '    name: "基準ページ"',
    '    url_pattern: "*"',
    "    fontSize: 14",
    "    rulesets:",
    '      - name: "rs"',
    "        rules:",
    '          - selector: "a"',
    "  - <<: *base_page",
    '    name: "派生ページ"',
  ].join("\n");
  const mergeDiag = config.diagnoseConfig(mergeYaml);
  assertEqual(mergeDiag.ok, true, "有効な anchor / merge key は受理されるべき");
  assertEqual(mergeDiag.config.pages.length, 2, "merge で2ページが解決されるべき");
  assertEqual(mergeDiag.config.pages[1].fontSize, 14, "merge 元の fontSize が継承されるべき");

  // 5) 重複キー拒否
  const dupKeyYaml = [
    'version: "1.0"',
    "pages:",
    '  - name: "A"',
    '    name: "B"',
    '    url_pattern: "*"',
    "    rulesets:",
    '      - name: "rs"',
    "        rules:",
    '          - selector: "a"',
  ].join("\n");
  const dupDiag = config.diagnoseConfig(dupKeyYaml);
  assertEqual(dupDiag.ok, false, "重複キーはエラーになるべき");

  // 6) 複数ドキュメント拒否
  const multiDocYaml = [
    'version: "1.0"',
    "pages:",
    '  - name: "A"',
    '    url_pattern: "*"',
    "    rulesets:",
    '      - name: "rs"',
    "        rules:",
    '          - selector: "a"',
    "---",
    'version: "1.0"',
  ].join("\n");
  const multiDocDiag = config.diagnoseConfig(multiDocYaml);
  assertEqual(multiDocDiag.ok, false, "複数ドキュメント YAML はエラーになるべき");
  assertEqual(
    multiDocDiag.errors.some((d) => d.message.includes("複数のYAMLドキュメント")),
    true,
    "複数ドキュメントエラーメッセージが返るべき"
  );

  // 7) alias 展開上限 (>100) 拒否
  const aliasBombYaml = [
    "a: &a [1, 1, 1, 1, 1]",
    "b: &b [*a, *a, *a, *a, *a]",
    "c: &c [*b, *b, *b, *b, *b]",
    "d: &d [*c, *c, *c, *c, *c]",
    'version: "1.0"',
  ].join("\n");
  const bombDiag = config.diagnoseConfig(aliasBombYaml);
  assertEqual(bombDiag.ok, false, "過剰な alias 展開は maxAliasCount で拒否されるべき");
});

test("validation: yaml パッケージ移行のパーサ差分互換（anchor / merge / timestamp / duplicate / multi-doc / malformed）", () => {
  const bundle = loadValidationBundle();
  const parseNew = (src) => {
    const docs = bundle.yaml.parseAllDocuments(src, {
      version: "1.2",
      merge: true,
      customTags: ["timestamp"],
      uniqueKeys: true,
    });
    if (docs.length > 1) {
      throw new Error("multi-doc");
    }
    if (docs[0].errors.length > 0) {
      throw new Error(docs[0].errors[0].message);
    }
    return docs[0].toJS({ maxAliasCount: 100 });
  };

  const fixtures = [
    ["anchor+merge", "base: &b\n  x: 1\nchild:\n  <<: *b\n  y: 2\n", true],
    ["timestamp", "ts: 2026-12-09T00:00:00Z\n", true],
    ["duplicate key", "a: 1\na: 2\n", false],
    ["multi-doc", "a: 1\n---\nb: 2\n", false],
    ["malformed YAML", "a: [1, 2\n", false],
  ];

  for (const [label, src, expectValid] of fixtures) {
    let oldOk = true;
    let oldVal = null;
    try {
      oldVal = jsyaml.load(src);
    } catch (_e) {
      oldOk = false;
    }
    let newOk = true;
    let newVal = null;
    try {
      newVal = parseNew(src);
    } catch (_e) {
      newOk = false;
    }
    assertEqual(oldOk, expectValid, `js-yaml (${label}) の受理結果`);
    assertEqual(newOk, expectValid, `yaml (${label}) の受理結果が js-yaml と一致するべき`);
    if (expectValid && label === "timestamp") {
      assertEqual(newVal.ts instanceof Date, true, "timestamp タグが Date として解釈されるべき");
      assertEqual(
        newVal.ts.toISOString(),
        oldVal.ts.toISOString(),
        "timestamp の解釈結果が js-yaml と一致するべき"
      );
    }
    if (expectValid && label === "anchor+merge") {
      assertDeepEqual(newVal.child, oldVal.child, "anchor/merge の展開結果が js-yaml と一致するべき");
    }
  }
});

test("validation: 共有 CSS セレクタ検証・DOM 互換警告・worker と sidepanel の保存判定同値性", () => {
  const bundle = loadValidationBundle();

  const validSelectors = [
    "a",
    "button, input[type='submit']",
    "div:has(> a)",
    ":is(.a, .b)",
    ":where(h1, h2)",
    "li:nth-child(2n+1 of .item)",
    "input:not(:disabled)",
    "a::after",
  ];
  for (const sel of validSelectors) {
    assertEqual(bundle.validateCssSelector(sel).valid, true, `有効なセレクタ "${sel}" が受理されるべき`);
  }

  const invalidSelectors = [
    "",
    "a,",
    ",a",
    "a, , b",
    "div >>> p",
    "div > > p",
    ":unknown-pseudo",
    "::unknown-element",
    ":is()",
    ":not()",
    ":nth-child(foo)",
    ":has(:has(a))",
    ":hover(a)",
    "[unclosed",
    `${"a".repeat(4097)}`,
    `${":is(".repeat(33)}a${")".repeat(33)}`,
  ];
  const browserUnsupportedSelectors = [
    ":blank",
    ":buffering",
    ":closed",
    ":local-link",
    ":muted",
    ":paused",
    ":playing",
    ":seeking",
    ":stalled",
    ":target-within",
    ":volume-locked",
  ];
  invalidSelectors.push(...browserUnsupportedSelectors);
  for (const sel of invalidSelectors) {
    assertEqual(
      bundle.validateCssSelector(sel).valid,
      false,
      `不正なセレクタ (${sel.slice(0, 30)}) が拒否されるべき`
    );
  }

  // Worker は globalThis.jsyaml 不在でも validation.bundle.js で全保存経路を検証し、
  // 全セレクタ不正（ブラウザ未対応 pseudo 等）を拒否する
  const allInvalidSelectorYaml = [
    'version: "1.0"',
    "pages:",
    '  - name: "不正セレクタのみ"',
    '    url_pattern: "*"',
    "    rulesets:",
    '      - name: "rs"',
    "        rules:",
    '          - selector: ":blank"',
    '          - selector: ":buffering"',
  ].join("\n");

  const workerHub = createSharedStorageHub({ jsyaml: undefined });
  for (const msg of [
    {
      type: "STORAGE_UPDATE_YAML",
      yaml: allInvalidSelectorYaml,
      expectedGeneration: "initial",
      expectedRevision: 0,
    },
    {
      type: "STORAGE_FORCE_OVERWRITE_YAML",
      yaml: allInvalidSelectorYaml,
    },
    {
      type: "STORAGE_RESET_DEFAULT",
      yaml: allInvalidSelectorYaml,
    },
    {
      type: "STORAGE_DISMISS_LEGACY",
      defaultYaml: allInvalidSelectorYaml,
      expectedGeneration: "initial",
      expectedRevision: 0,
    },
  ]) {
    let res = null;
    workerHub.background.handleStorageMessage(msg).then((r) => {
      res = r;
    });
    flushMicrotasks();
    assertEqual(res && res.ok, false, `worker ${msg.type} は全セレクタ不正 YAML を拒否するべき`);
    assertEqual(res && res.code, "INVALID_YAML", `worker ${msg.type} は INVALID_YAML を返すべき`);
  }
  assertEqual(workerHub.storageSets.length, 0, "全セレクタ不正 YAML は一度も保存されないべき");

  // sidepanel と worker の保存判定同値（DOM が拒否しても共有 validator が有効なら保存を分岐させず互換性警告のみ表示）
  const strictDom = {
    createDocumentFragment: () => ({
      querySelector: (sel) => {
        if (sel === "div:has(> a)") {
          throw new Error("Simulated older DOM rejection");
        }
        return null;
      },
    }),
    createElement: (tag) => new MockElement(tag),
  };
  const compatYaml = [
    'version: "1.0"',
    "pages:",
    '  - name: "互換テスト"',
    '    url_pattern: "*"',
    "    rulesets:",
    '      - name: "rs"',
    "        rules:",
    '          - selector: "div:has(> a)"',
  ].join("\n");
  const { config: sidepanelConfig } = createConfigEnv(jsyaml, { document: strictDom });
  const sidepanelDiag = sidepanelConfig.diagnoseConfig(compatYaml);
  assertEqual(sidepanelDiag.ok, true, "DOM 互換差異だけでは保存判定を worker と分岐させないべき");
  assertEqual(sidepanelDiag.config.pages[0].rulesets[0].rules.length, 1, "有効ルール件数は worker と一致するべき");
  assertEqual(
    sidepanelDiag.warnings.some((w) => w.source === "compat" && w.message.includes("互換性警告")),
    true,
    "DOM 拒否時はユーザーへ互換性警告を返すべき"
  );

  let workerCompatRes = null;
  workerHub.background
    .handleStorageMessage({
      type: "STORAGE_UPDATE_YAML",
      yaml: compatYaml,
      expectedGeneration: "initial",
      expectedRevision: 0,
    })
    .then((r) => {
      workerCompatRes = r;
    });
  flushMicrotasks();
  assertEqual(workerCompatRes && workerCompatRes.ok, true, "worker も同じ YAML を保存許可するべき");
});

test("sidepanel: リアルタイム診断でエラー時は保存/適用ブロック・警告のみは許可しエディタ診断とサマリーを更新する", () => {
  const sentMessages = [];
  const validYaml = [
    'version: "1.0"',
    "pages:",
    '  - name: "初期ページ"',
    '    url_pattern: "http://*/area"',
    "    rulesets:",
    '      - name: "基本"',
    "        rules:",
    '          - selector: "a"',
  ].join("\n");

  const env = createSidepanelEnv(jsyaml, sentMessages, { ok: true, count: 1, warnings: [] }, {
    tabUrl: "http://localhost/area",
    storageData: { annotationsYaml: validYaml },
  });
  flushMicrotasks();

  // 1) 未知キーを含むエラー YAML -> 200ms 後に自動保存ブロック・apply 無効・エディタ診断・サマリー反映
  const errorYaml = [
    'version: "1.0"',
    "pages:",
    '  - name: "初期ページ"',
    '    url_pattern: "http://*/area"',
    "    rouned: true",
    "    rulesets:",
    '      - name: "基本"',
    "        rules:",
    '          - selector: "a"',
    "            pading: 4",
  ].join("\n");
  env.elements["yaml-input"].value = errorYaml;
  env.elements["yaml-input"].dispatchEvent("input");
  env.runTimers();
  flushMicrotasks();

  assertEqual(env.storageData.annotationsYaml, validYaml, "エラー時は直前の正常保存を上書きしないべき");
  assertEqual(env.sidepanel.canAutoSave(), false, "診断エラー時は自動保存禁止であるべき");
  assertEqual(env.sidepanel.canApply(), false, "診断エラー時は描画適用禁止であるべき");
  assertEqual(env.elements["apply-btn"].disabled, true, "診断エラー時は描画適用ボタンが無効化されるべき");
  assertEqual(env.sidepanel.getStateSnapshot().isEditorReadOnly, false, "診断エラー時もエディタ自体は編集可能であるべき");

  const editorDiags = env.sidepanel.getEditorAdapter().getDiagnostics();
  assertEqual(editorDiags.length, 2, "2件の未知キー診断がエディタへ渡されるべき");
  assertEqual(
    env.elements["diagnostics-summary"].className.includes("visible has-error"),
    true,
    "下部サマリーがエラー状態で表示されるべき"
  );
  assertEqual(env.elements["diagnostics-summary"].dataset.errorCount, "2", "エラー件数 2 が表示されるべき");

  // Ctrl+Enter も診断エラー時はブロックされる
  env.elements["yaml-input"].dispatchEvent("keydown", {
    ctrlKey: true,
    key: "Enter",
    preventDefault: () => {},
  });
  flushMicrotasks();
  assertEqual(sentMessages.length, 0, "診断エラー時は Ctrl+Enter でも描画適用しないべき");

  // 2) 警告のみの YAML（不正セレクタ + 有効ルール 1 件）-> 保存・適用を許可しつつ警告診断を表示
  const warningOnlyYaml = [
    'version: "1.0"',
    "pages:",
    '  - name: "初期ページ"',
    '    url_pattern: "http://*/area"',
    "    rulesets:",
    '      - name: "基本"',
    "        rules:",
    '          - selector: "a,"',
    '          - selector: "button"',
    '            color: "invalid-color"',
  ].join("\n");
  env.elements["yaml-input"].value = warningOnlyYaml;
  env.elements["yaml-input"].dispatchEvent("input");
  env.runTimers();
  flushMicrotasks();

  assertEqual(
    env.storageData.annotationsYaml,
    warningOnlyYaml,
    "警告のみの YAML は自動保存されるべき"
  );
  assertEqual(env.sidepanel.canAutoSave(), true, "警告のみなら自動保存許可であるべき");
  assertEqual(env.sidepanel.canApply(), true, "警告のみなら描画適用許可であるべき");
  assertEqual(env.elements["apply-btn"].disabled, false, "警告のみなら描画適用ボタンは有効であるべき");
  assertEqual(
    env.elements["diagnostics-summary"].className.includes("visible warning-only"),
    true,
    "警告のみサマリーが表示されるべき"
  );
  assertEqual(env.elements["diagnostics-summary"].dataset.warningCount, "2", "警告件数 2 が表示されるべき");

  // 警告のみなら描画適用も成功する
  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  assertEqual(sentMessages.length, 1, "警告のみの YAML は描画適用できるべき");
});

test("editor: CodeMirror バンドルが @codemirror/lint の setDiagnostics と空文書 [0,0] 診断を保持できる", () => {
  const { api: editorBundle } = loadEditorBundleInSandbox();
  const { EditorState, Compartment, setDiagnostics, forEachDiagnostic, diagnosticCount } =
    editorBundle._internals;

  const { baseExtensions } = editorBundle.createCodeMirrorExtensions({
    isDark: false,
    readOnly: false,
    readOnlyCompartment: new Compartment(),
    themeCompartment: new Compartment(),
    historyCompartment: new Compartment(),
  });

  // 非空文書での error + warning 診断反映
  let state = EditorState.create({
    doc: 'version: "1.0"\nunknownKey: 1\n',
    extensions: baseExtensions,
  });
  state = state.update(
    setDiagnostics(state, [
      { from: 15, to: 25, severity: "error", message: "未定義キー" },
      { from: 0, to: 7, severity: "warning", message: "テスト警告" },
    ])
  ).state;
  assertEqual(diagnosticCount(state), 2, "CodeMirror state に 2 件の診断が登録されるべき");
  const collected = [];
  forEachDiagnostic(state, (d) => collected.push({ from: d.from, to: d.to, severity: d.severity }));
  assertDeepEqual(
    collected,
    [
      { from: 0, to: 7, severity: "warning" },
      { from: 15, to: 25, severity: "error" },
    ],
    "登録された診断範囲と重大度が一致するべき"
  );

  // 空文書 [0, 0] point diagnostic
  let emptyState = EditorState.create({ doc: "", extensions: baseExtensions });
  emptyState = emptyState.update(
    setDiagnostics(emptyState, [{ from: 0, to: 0, severity: "error", message: "YAMLを入力してください。" }])
  ).state;
  assertEqual(diagnosticCount(emptyState), 1, "空文書でも [0,0] point diagnostic が保持されるべき");
});

test("architecture: config.js / sidepanel.js の分離モジュールが sidepanel.html・background.js で正しい順序かつ MV3 CSP 準拠で読み込まれる", () => {
  const sidepanelHtml = readTextFile("sidepanel.html");
  const backgroundSrc = readTextFile("background.js");

  const expectedSidepanelOrder = [
    "lib/validation.bundle.js",
    "src/storage-utils.js",
    ...CONFIG_MODULE_PATHS,
    "config.js",
    "lib/sidepanel-editor.bundle.js",
    ...SIDEPANEL_MODULE_PATHS,
    "sidepanel.js",
  ];
  let prevIdx = -1;
  for (const relPath of expectedSidepanelOrder) {
    const tag = `<script src="${relPath}"></script>`;
    const idx = sidepanelHtml.indexOf(tag);
    assertEqual(idx >= 0, true, `sidepanel.html に ${tag} が含まれるべき`);
    assertEqual(
      idx > prevIdx,
      true,
      `sidepanel.html で ${relPath} は依存先より後ろに読み込まれるべき`
    );
    prevIdx = idx;
  }

  const expectedBgOrder = [
    "lib/validation.bundle.js",
    "src/storage-utils.js",
    ...CONFIG_MODULE_PATHS,
    "config.js",
  ];
  let prevBgIdx = -1;
  for (const relPath of expectedBgOrder) {
    const call = `importScripts("${relPath}")`;
    const idx = backgroundSrc.indexOf(call);
    assertEqual(idx >= 0, true, `background.js に ${call} が含まれるべき`);
    assertEqual(
      idx > prevBgIdx,
      true,
      `background.js で ${relPath} は依存先より後ろに importScripts されるべき`
    );
    prevBgIdx = idx;
  }

  const allModuleFiles = [
    "src/storage-utils.js",
    ...CONFIG_MODULE_PATHS,
    "config.js",
    ...SIDEPANEL_MODULE_PATHS,
    "sidepanel.js",
    "background.js",
  ];
  for (const relPath of allModuleFiles) {
    const src = readTextFile(relPath);
    assertEqual(/\beval\s*\(/.test(src), false, `${relPath} に eval() を含まないべき`);
    assertEqual(/\bnew\s+Function\s*\(/.test(src), false, `${relPath} に new Function() を含まないべき`);
  }
});

test("modules: src/config/* および src/sidepanel/* の分離モジュールを単体インスタンス化・検証できる", () => {
  // 1) src/config/yaml-ast.js & src/config/url-matching.js の単体利用
  const modWin = {};
  new Function("window", readTextFile("src/config/yaml-ast.js"))(modWin);
  new Function("window", readTextFile("src/config/url-matching.js"))(modWin);
  const yamlAst = modWin.__webpageAnnotatorYamlAst;
  const urlMatching = modWin.__webpageAnnotatorUrlMatching;

  assertEqual(
    yamlAst.buildJsonPointer(["pages", 0, "a/b", "c~d"]),
    "/pages/0/a~1b/c~0d",
    "JSON Pointer のエスケープが正しく行われるべき"
  );
  assertDeepEqual(
    yamlAst.decodeJsonPointer("/pages/0/a~1b/c~0d"),
    ["pages", "0", "a/b", "c~d"],
    "JSON Pointer のデコードが正しく行われるべき"
  );
  assertDeepEqual(
    urlMatching.getUrlMatchCandidates("https://example.com/area"),
    ["https://example.com/area", "https://example.com/area/"],
    "末尾スラッシュ候補が生成されるべき"
  );
  assertEqual(urlMatching.isCatchAllPattern("*", "wildcard"), true, "wildcard catch-all 判定");
  assertEqual(urlMatching.isCatchAllPattern(".*", "wildcard"), false, "wildcard では .* は catch-all でない");

  // 2) src/sidepanel/state.js の状態判定と操作ロック
  const spWin = {};
  new Function("window", readTextFile("src/sidepanel/state.js"))(spWin);
  const stateStore = spWin.__webpageAnnotatorSidepanelState.createSidepanelState({
    initialGeneration: "initial",
  });
  assertEqual(stateStore.isEditingAllowed(), false, "初期 loading 状態では編集不可");
  stateStore.state.storageState = spWin.__webpageAnnotatorSidepanelState.STORAGE_STATE_READY;
  assertEqual(stateStore.isEditingAllowed(), true, "ready 状態では編集可");
  let syncCalls = 0;
  const token1 = stateStore.beginOperation(() => {
    syncCalls += 1;
  });
  assertEqual(token1 !== null, true, "最初の操作ロックを取得できるべき");
  assertEqual(stateStore.beginOperation(() => {}), null, "多重操作ロックは拒否されるべき");
  assertEqual(stateStore.canApply(), false, "操作中 (isBusy) は適用不可");
  stateStore.endOperation(token1, () => {
    syncCalls += 1;
  });
  assertEqual(stateStore.state.isBusy, false, "ロック解除後に isBusy が false に戻るべき");
  assertEqual(syncCalls, 2, "ロック取得・解放時に syncControlStates が呼ばれるべき");

  // 3) src/sidepanel/storage-broker-client.js の自己更新追跡と fail-closed フォールバック
  new Function("window", readTextFile("src/storage-utils.js"))(spWin);
  new Function("window", readTextFile("src/sidepanel/storage-broker-client.js"))(spWin);
  const brokerClient = spWin.__webpageAnnotatorStorageBrokerClient.createStorageBrokerClient({
    chromeApi: {
      storage: { local: { get: async () => ({}) } },
      runtime: {},
    },
    storageApi: spWin.__webpageAnnotatorStorage,
    configApi: { DEFAULT_YAML: MULTI_PAGE_YAML, parseAndValidateConfig: () => ({}) },
    getExternalStorageChangeSeq: () => 0,
    panelInstanceId: "unit-panel",
  });
  const mutId = brokerClient.createMutationId();
  assertEqual(mutId, "mut-unit-panel-1", "mutationId が連番採番されるべき");
  let fallbackRes = null;
  brokerClient
    .sendStorageRequest({
      type: "STORAGE_UPDATE_YAML",
      yaml: MULTI_PAGE_YAML,
      expectedGeneration: "initial",
      expectedRevision: 0,
    })
    .then((res) => {
      fallbackRes = res;
    });
  flushMicrotasks();
  assertEqual(fallbackRes && fallbackRes.ok, false, "ブローカー不在時の更新は fail-closed で拒否されるべき");
  assertEqual(fallbackRes && fallbackRes.code, "STORAGE_ERROR", "fail-closed 時は STORAGE_ERROR を返すべき");

  // 4) src/sidepanel/tab-controller.js のエラー整形とナビゲーション世代管理
  new Function("window", readTextFile("src/sidepanel/tab-controller.js"))(spWin);
  const tabController = spWin.__webpageAnnotatorTabController.createTabController({
    chromeApi: {},
    storageApi: spWin.__webpageAnnotatorStorage,
    stateStore,
    ui: { updateSelectionUi: () => {}, showError: () => {}, showStatus: () => {}, showWarning: () => {} },
  });
  assertEqual(tabController.getTabNavGeneration(42), 0, "未登録タブのナビゲーション世代は 0");
  assertEqual(tabController.bumpTabNavGeneration(42, "https://example.com/", "doc-1"), 1, "世代がインクリメントされるべき");
  assertEqual(
    tabController.formatTabError(new Error("Cannot access a chrome:// URL")).includes("保護されたページ"),
    true,
    "chrome:// アクセスエラーをユーザー向け日本語メッセージへ整形するべき"
  );
});

let passed = 0;
let failed = 0;

for (const { name, fn } of tests) {
  try {
    fn();
    print(`PASS: ${name}`);
    passed += 1;
  } catch (error) {
    printerr(`FAIL: ${name}\n  ${error && error.message ? error.message : String(error)}`);
    failed += 1;
  }
}

print(`\nSummary: ${passed} passed, ${failed} failed (total ${tests.length})`);
if (failed > 0) {
  imports.system.exit(1);
}
