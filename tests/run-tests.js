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

  dispatchEvent(type, event = {}) {
    const handlers = this._listeners.get(type) || [];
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

const createConfigEnv = (jsyaml) => {
  const mockWindow = { jsyaml };
  const mockDocument = {
    createDocumentFragment: () => new MockDocumentFragment(),
    createElement: (tag) => new MockElement(tag),
  };
  const mockCSS = {
    supports: (_prop, value) => /^#[0-9a-fA-F]{3,6}$/.test(value) || value === "red" || value === "blue",
  };

  const source = readTextFile("config.js");
  const fn = new Function("window", "document", "CSS", source);
  fn(mockWindow, mockDocument, mockCSS);

  return {
    window: mockWindow,
    config: mockWindow.__webpageAnnotatorConfig,
  };
};

const createSidepanelEnv = (
  jsyaml,
  sentMessages = [],
  tabResponse = { ok: true, count: 2, warnings: [] },
  options = {}
) => {
  const elements = {
    "yaml-input": new MockElement("textarea", { id: "yaml-input", connected: true }),
    "apply-btn": new MockElement("button", { id: "apply-btn", connected: true }),
    "clear-btn": new MockElement("button", { id: "clear-btn", connected: true }),
    "status-message": new MockElement("div", { id: "status-message", connected: true }),
    "error-message": new MockElement("div", { id: "error-message", connected: true }),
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

  const storageData = { ...(options.storageData || {}) };
  const storageSets = options.storageSets || [];
  const storageGetGate = options.storageGetGate;
  const storageSetGate = options.storageSetGate;
  let activeTabUrl = options.tabUrl || "https://example.com/";
  let activeTabId = options.tabId || 101;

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
  };

  const mockChrome = {
    storage: {
      local: {
        get: async (keys) => {
          if (storageGetGate) {
            await storageGetGate(keys);
          }
          const result = {};
          for (const key of keys) {
            if (Object.prototype.hasOwnProperty.call(storageData, key)) {
              result[key] = storageData[key];
            }
          }
          return result;
        },
        set: async (items) => {
          if (options.storageSetError) {
            throw new Error(options.storageSetError);
          }
          if (storageSetGate) {
            await storageSetGate(items);
          }
          Object.assign(storageData, items);
          storageSets.push(items);
        },
      },
    },
    tabs: {
      query: async () => {
        if (options.tabQueryError) {
          throw new Error(options.tabQueryError);
        }
        return [{ id: activeTabId, url: activeTabUrl }];
      },
      sendMessage: async (tabId, message) => {
        sentMessages.push({ tabId, message });
        return typeof tabResponse === "function" ? tabResponse(tabId, message) : tabResponse;
      },
      onActivated: tabEvents.onActivated,
      onUpdated: tabEvents.onUpdated,
    },
    scripting: {
      executeScript: async () => [],
    },
  };

  const source = readTextFile("sidepanel.js");
  const fn = new Function("window", "document", "CSS", "chrome", source);
  fn(mockWindow, mockDocument, mockCSS, mockChrome);

  return {
    window: mockWindow,
    elements,
    storageData,
    storageSets,
    tabEvents,
    setTabUrl: (url, id = activeTabId) => {
      activeTabUrl = url;
      activeTabId = id;
    },
    runTimers,
    sidepanel: mockWindow.__webpageAnnotatorSidepanel,
  };
};

const createContentEnv = (pageElements = []) => {
  const body = new MockElement("body", { connected: true });
  for (const el of pageElements) {
    body.appendChild(el);
  }

  let messageListener = null;

  const mockWindow = {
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
        'version: "1.0"\npages:\n  - name: "一覧"\n    url_pattern: "[unclosed"\n    rulesets:\n      - name: "rs"\n        rules:\n          - selector: "a"\n'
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

test("config: findMatchingPage は正規表現の部分一致で評価し複数一致時は先頭ページを優先する", () => {
  const { config } = createConfigEnv(jsyaml);
  const parsed = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "area詳細"',
      '    url_pattern: "http://.*/area\\\\?mode=detail"',
      "    rulesets:",
      '      - name: "詳細"',
      "        rules:",
      '          - selector: "h1"',
      '  - name: "area共通"',
      '    url_pattern: "http://.*/area"',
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
  assertEqual(commonMatch && commonMatch.name, "area共通", "部分一致で2番目のページにマッチするべき");

  assertEqual(
    config.findMatchingPage(parsed.pages, "https://other.example.com/home"),
    null,
    "未一致時は null を返すべき"
  );
  assertEqual(config.findMatchingPage(parsed.pages, ""), null, "空URL時は null を返すべき");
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

// --- sidepanel.js: parseAndValidateYaml ---

test("sidepanel: startNumber 未指定時はデフォルト値 1 を返す", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  const result = sidepanel.parseAndValidateYaml('rules:\n  - selector: "a"\n');
  assertEqual(result.startNumber, 1, "startNumber は 1 であるべき");
  assertEqual(sidepanel.DEFAULT_START_NUMBER, 1, "DEFAULT_START_NUMBER が公開されるべき");
  assertEqual(result.warnings.length, 0, "警告は 0 件であるべき");
});

test("sidepanel: startNumber が null（値なし）のときはデフォルト値 1 を返す", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  const result = sidepanel.parseAndValidateYaml('startNumber:\nrules:\n  - selector: "a"\n');
  assertEqual(result.startNumber, 1, "startNumber: null は 1 になるべき");
  assertEqual(result.warnings.length, 0, "警告は 0 件であるべき");
});

test("sidepanel: startNumber: 0 を許容する", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  const result = sidepanel.parseAndValidateYaml('startNumber: 0\nrules:\n  - selector: "a"\n');
  assertEqual(result.startNumber, 0, "startNumber は 0 であるべき");
});

test("sidepanel: startNumber: 10 を許容する", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  const result = sidepanel.parseAndValidateYaml('startNumber: 10\nrules:\n  - selector: "a"\n');
  assertEqual(result.startNumber, 10, "startNumber は 10 であるべき");
});

test("sidepanel: startNumber に Number.MAX_SAFE_INTEGER を許容する", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  const result = sidepanel.parseAndValidateYaml(
    `startNumber: ${Number.MAX_SAFE_INTEGER}\nrules:\n  - selector: "a"\n`
  );
  assertEqual(result.startNumber, Number.MAX_SAFE_INTEGER, "MAX_SAFE_INTEGER が許容されるべき");
});

const invalidYamlCases = [
  ["負数 (-1)", "startNumber: -1"],
  ["小数 (1.5)", "startNumber: 1.5"],
  ["数字文字列 (\"10\")", 'startNumber: "10"'],
  ["空文字列 (\"\")", 'startNumber: ""'],
  ["文字列 (\"abc\")", 'startNumber: "abc"'],
  ["真偽値 (true)", "startNumber: true"],
  ["真偽値 (false)", "startNumber: false"],
  ["配列 ([1])", "startNumber: [1]"],
  ["オブジェクト ({})", "startNumber: {}"],
  ["NaN (.nan)", "startNumber: .nan"],
  ["Infinity (.inf)", "startNumber: .inf"],
  ["安全な整数範囲外 (MAX_SAFE_INTEGER + 1)", "startNumber: 9007199254740992"],
];

for (const [label, line] of invalidYamlCases) {
  test(`sidepanel: 不正な startNumber (${label}) はエラーで中断する`, () => {
    const { sidepanel } = createSidepanelEnv(jsyaml);
    assertThrows(
      () => sidepanel.parseAndValidateYaml(`${line}\nrules:\n  - selector: "a"\n`),
      "'startNumber' は 0 以上の整数で指定してください。",
      `不正値 (${label}) はエラーを投げるべき`
    );
  });
}

test("sidepanel: numberingMode 未指定時はデフォルト値 'global' を返す", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  const result = sidepanel.parseAndValidateYaml('rules:\n  - selector: "a"\n');
  assertEqual(result.numberingMode, "global", "numberingMode は 'global' であるべき");
  assertEqual(sidepanel.DEFAULT_NUMBERING_MODE, "global", "DEFAULT_NUMBERING_MODE が公開されるべき");
  assertEqual(result.warnings.length, 0, "警告は 0 件であるべき");
});

test("sidepanel: numberingMode が null（値なし）のときはデフォルト値 'global' を返す", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  const result = sidepanel.parseAndValidateYaml('numberingMode:\nrules:\n  - selector: "a"\n');
  assertEqual(result.numberingMode, "global", "numberingMode: null は 'global' になるべき");
  assertEqual(result.warnings.length, 0, "警告は 0 件であるべき");
});

test("sidepanel: numberingMode: 'global' を許容する", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  const result = sidepanel.parseAndValidateYaml('numberingMode: "global"\nrules:\n  - selector: "a"\n');
  assertEqual(result.numberingMode, "global", "numberingMode は 'global' であるべき");
});

test("sidepanel: numberingMode: 'perRule' を許容する", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  const result = sidepanel.parseAndValidateYaml('numberingMode: "perRule"\nrules:\n  - selector: "a"\n');
  assertEqual(result.numberingMode, "perRule", "numberingMode は 'perRule' であるべき");
});

const invalidNumberingModeYamlCases = [
  ["空文字列 (\"\")", 'numberingMode: ""'],
  ["大文字違い (\"Global\")", 'numberingMode: "Global"'],
  ["小文字違い (\"perrule\")", 'numberingMode: "perrule"'],
  ["ハイフン区切り (\"per-rule\")", 'numberingMode: "per-rule"'],
  ["前後空白あり (\" perRule \")", 'numberingMode: " perRule "'],
  ["未知の文字列 (\"rule\")", 'numberingMode: "rule"'],
  ["数値 (1)", "numberingMode: 1"],
  ["真偽値 (true)", "numberingMode: true"],
  ["真偽値 (false)", "numberingMode: false"],
  ["配列 ([\"global\"])", 'numberingMode: ["global"]'],
  ["オブジェクト ({})", "numberingMode: {}"],
];

for (const [label, line] of invalidNumberingModeYamlCases) {
  test(`sidepanel: 不正な numberingMode (${label}) はエラーで中断する`, () => {
    const { sidepanel } = createSidepanelEnv(jsyaml);
    assertThrows(
      () => sidepanel.parseAndValidateYaml(`${line}\nrules:\n  - selector: "a"\n`),
      '\'numberingMode\' は "global" または "perRule" で指定してください。',
      `不正値 (${label}) はエラーを投げるべき`
    );
  });
}

test("sidepanel: prefix / suffix 未指定時および null 時は空文字 '' を返す", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  assertEqual(sidepanel.DEFAULT_PREFIX, "", "DEFAULT_PREFIX が公開されるべき");
  assertEqual(sidepanel.DEFAULT_SUFFIX, "", "DEFAULT_SUFFIX が公開されるべき");

  const result = sidepanel.parseAndValidateYaml(
    [
      "rules:",
      '  - selector: "a"',
      '  - selector: "button"',
      "    prefix:",
      "    suffix:",
    ].join("\n")
  );
  assertEqual(result.rules[0].prefix, "", "未指定の prefix は '' であるべき");
  assertEqual(result.rules[0].suffix, "", "未指定の suffix は '' であるべき");
  assertEqual(result.rules[1].prefix, "", "null の prefix は '' であるべき");
  assertEqual(result.rules[1].suffix, "", "null の suffix は '' であるべき");
  assertEqual(result.warnings.length, 0, "警告は 0 件であるべき");
});

test("sidepanel: prefix / suffix の文字列は前後空白・日本語・記号を含めそのまま保持される", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  const result = sidepanel.parseAndValidateYaml(
    [
      "rules:",
      '  - selector: "a"',
      '    prefix: " L- "',
      '    suffix: " 件"',
      '  - selector: "button"',
      '    prefix: ""',
      '    suffix: "#"',
    ].join("\n")
  );
  assertEqual(result.rules[0].prefix, " L- ", "prefix の前後空白が保持されるべき");
  assertEqual(result.rules[0].suffix, " 件", "suffix の前後空白と日本語が保持されるべき");
  assertEqual(result.rules[1].prefix, "", "空文字 prefix が保持されるべき");
  assertEqual(result.rules[1].suffix, "#", "記号 suffix が保持されるべき");
});

const invalidPrefixSuffixCases = [
  ["数値 (123)", "123"],
  ["真偽値 (true)", "true"],
  ["真偽値 (false)", "false"],
  ["配列 ([\"a\"])", '["a"]'],
  ["オブジェクト ({})", "{}"],
];

for (const field of ["prefix", "suffix"]) {
  for (const [label, yamlValue] of invalidPrefixSuffixCases) {
    test(`sidepanel: 不正な ${field} (${label}) はルール番号付きエラーで中断する`, () => {
      const { sidepanel } = createSidepanelEnv(jsyaml);
      const yamlText = [
        "rules:",
        '  - selector: "a"',
        '  - selector: "button"',
        `    ${field}: ${yamlValue}`,
      ].join("\n");
      assertThrows(
        () => sidepanel.parseAndValidateYaml(yamlText),
        `ルール #2: '${field}' は文字列で指定してください。`,
        `不正な ${field} (${label}) はエラーを投げるべき`
      );
    });
  }
}

test("sidepanel: rounded 未指定時はデフォルト値 false を返す", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  const result = sidepanel.parseAndValidateYaml('rules:\n  - selector: "a"\n');
  assertEqual(result.rounded, false, "rounded は false であるべき");
  assertEqual(sidepanel.DEFAULT_ROUNDED, false, "DEFAULT_ROUNDED が公開されるべき");
  assertEqual(result.warnings.length, 0, "警告は 0 件であるべき");
});

test("sidepanel: rounded が null（値なし）のときはデフォルト値 false を返す", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  const result = sidepanel.parseAndValidateYaml('rounded:\nrules:\n  - selector: "a"\n');
  assertEqual(result.rounded, false, "rounded: null は false になるべき");
  assertEqual(result.warnings.length, 0, "警告は 0 件であるべき");
});

test("sidepanel: rounded: true を許容する", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  const result = sidepanel.parseAndValidateYaml('rounded: true\nrules:\n  - selector: "a"\n');
  assertEqual(result.rounded, true, "rounded は true であるべき");
});

test("sidepanel: rounded: false を許容する", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  const result = sidepanel.parseAndValidateYaml('rounded: false\nrules:\n  - selector: "a"\n');
  assertEqual(result.rounded, false, "rounded は false であるべき");
});

const invalidRoundedYamlCases = [
  ["文字列 (\"true\")", 'rounded: "true"'],
  ["文字列 (\"false\")", 'rounded: "false"'],
  ["空文字列 (\"\")", 'rounded: ""'],
  ["文字列 (yes)", "rounded: yes"],
  ["文字列 (no)", "rounded: no"],
  ["数値 (1)", "rounded: 1"],
  ["数値 (0)", "rounded: 0"],
  ["配列 ([true])", "rounded: [true]"],
  ["オブジェクト ({})", "rounded: {}"],
];

for (const [label, line] of invalidRoundedYamlCases) {
  test(`sidepanel: 不正な rounded (${label}) はエラーで中断する`, () => {
    const { sidepanel } = createSidepanelEnv(jsyaml);
    assertThrows(
      () => sidepanel.parseAndValidateYaml(`${line}\nrules:\n  - selector: "a"\n`),
      "'rounded' は真偽値（true または false）で指定してください。",
      `不正値 (${label}) はエラーを投げるべき`
    );
  });
}

test("sidepanel: text 未指定・null・空文字 '' はいずれも null に正規化される", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  assertEqual(sidepanel.DEFAULT_TEXT, null, "DEFAULT_TEXT は null が公開されるべき");

  const result = sidepanel.parseAndValidateYaml(
    [
      "rules:",
      '  - selector: "a"',
      '  - selector: "button"',
      "    text:",
      '  - selector: "input"',
      '    text: ""',
    ].join("\n")
  );
  assertEqual(result.rules[0].text, null, "未指定の text は null であるべき");
  assertEqual(result.rules[1].text, null, "null の text は null であるべき");
  assertEqual(result.rules[2].text, null, "空文字の text は null であるべき");
  assertEqual(result.warnings.length, 0, "警告は 0 件であるべき");
});

test("sidepanel: text の 1 文字以上の文字列は前後空白・空白のみ・日本語・記号を含めそのまま保持される", () => {
  const { sidepanel } = createSidepanelEnv(jsyaml);
  const result = sidepanel.parseAndValidateYaml(
    [
      "rules:",
      '  - selector: "a"',
      '    text: " NOTE "',
      '  - selector: "button"',
      '    text: "重要!"',
      '  - selector: "input"',
      '    text: " "',
    ].join("\n")
  );
  assertEqual(result.rules[0].text, " NOTE ", "text の前後空白が保持されるべき");
  assertEqual(result.rules[1].text, "重要!", "日本語と記号の text が保持されるべき");
  assertEqual(result.rules[2].text, " ", "空白のみの text もトリムされず保持されるべき");
});

const invalidTextCases = [
  ["数値 (123)", "123"],
  ["真偽値 (true)", "true"],
  ["真偽値 (false)", "false"],
  ["配列 ([\"a\"])", '["a"]'],
  ["オブジェクト ({})", "{}"],
];

for (const [label, yamlValue] of invalidTextCases) {
  test(`sidepanel: 不正な text (${label}) はルール番号付きエラーで中断する`, () => {
    const { sidepanel } = createSidepanelEnv(jsyaml);
    const yamlText = [
      "rules:",
      '  - selector: "a"',
      '  - selector: "button"',
      `    text: ${yamlValue}`,
    ].join("\n");
    assertThrows(
      () => sidepanel.parseAndValidateYaml(yamlText),
      "ルール #2: 'text' は文字列で指定してください。",
      `不正な text (${label}) はエラーを投げるべき`
    );
  });
}

// --- sidepanel.js: URL別のYAML保存・復元 ---

test("sidepanel: 開いたときアクティブタブのURL（クエリ・ハッシュ除く）に対応するYAMLを復元する", () => {
  const perUrlYaml = 'rules:\n  - selector: "h1"\n';
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabUrl: "https://example.com/page?q=1#section",
    storageData: {
      "yamlConfig:https://example.com/page": perUrlYaml,
      yamlConfig: 'rules:\n  - selector: "legacy"\n',
    },
  });
  flushMicrotasks();
  assertEqual(
    env.elements["yaml-input"].value,
    perUrlYaml,
    "URL別のYAMLが復元されるべき"
  );
});

test("sidepanel: タブ切替で切替先URLのYAMLを復元する", () => {
  const aYaml = 'rules:\n  - selector: "h1"\n';
  const bYaml = 'rules:\n  - selector: "p"\n';
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabUrl: "https://example.com/a",
    storageData: {
      "yamlConfig:https://example.com/a": aYaml,
      "yamlConfig:https://example.com/b": bYaml,
    },
  });
  flushMicrotasks();
  assertEqual(env.elements["yaml-input"].value, aYaml, "切替前URLのYAMLが復元されるべき");

  env.setTabUrl("https://example.com/b");
  env.tabEvents.onActivated.fire({ tabId: 101, windowId: 1 });
  flushMicrotasks();
  assertEqual(env.elements["yaml-input"].value, bYaml, "切替先URLのYAMLが復元されるべき");
});

test("sidepanel: ハッシュのみのURL変更では表示中のYAMLを読み直さない", () => {
  const aYaml = 'rules:\n  - selector: "h1"\n';
  const changedYaml = 'rules:\n  - selector: "p"\n';
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabUrl: "https://example.com/a",
    storageData: { "yamlConfig:https://example.com/a": aYaml },
  });
  flushMicrotasks();

  env.storageData["yamlConfig:https://example.com/a"] = changedYaml;
  env.setTabUrl("https://example.com/a#section");
  env.tabEvents.onUpdated.fire(101, { url: "https://example.com/a#section" }, {});
  flushMicrotasks();
  assertEqual(
    env.elements["yaml-input"].value,
    aYaml,
    "保存キーが同じなら読み直さないべき"
  );
});

test("sidepanel: タブ切替時に切替前のタブの保留中入力を保存する", () => {
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabUrl: "https://example.com/a",
  });
  flushMicrotasks();

  const typed = 'rules:\n  - selector: "h1"\n';
  env.elements["yaml-input"].value = typed;
  env.elements["yaml-input"].dispatchEvent("input");
  assertEqual(env.storageSets.length, 0, "200ms 経過までは保存されないべき");

  env.setTabUrl("https://example.com/b");
  env.tabEvents.onActivated.fire({ tabId: 101, windowId: 1 });
  flushMicrotasks();
  assertDeepEqual(
    env.storageSets,
    [{ "yamlConfig:https://example.com/a": typed }],
    "切替前のタブのキーへ保留分が保存されるべき"
  );
});

test("sidepanel: 遅れて完了した復元が新しいURLの表示を上書きしない", () => {
  const aYaml = 'rules:\n  - selector: "h1"\n';
  const bYaml = 'rules:\n  - selector: "p"\n';
  let releaseB = () => {};
  let gateB = false;
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabUrl: "https://example.com/a",
    storageData: {
      "yamlConfig:https://example.com/a": aYaml,
      "yamlConfig:https://example.com/b": bYaml,
    },
    storageGetGate: async (keys) => {
      if (gateB && keys[0] === "yamlConfig:https://example.com/b") {
        await new Promise((resolve) => {
          releaseB = resolve;
        });
      }
    },
  });
  flushMicrotasks();
  assertEqual(env.elements["yaml-input"].value, aYaml, "初期表示はAのYAMLであるべき");

  // B の復元を保留したまま A に戻る
  gateB = true;
  env.setTabUrl("https://example.com/b");
  env.tabEvents.onActivated.fire({ tabId: 101, windowId: 1 });
  flushMicrotasks();
  env.setTabUrl("https://example.com/a");
  env.tabEvents.onActivated.fire({ tabId: 101, windowId: 1 });
  flushMicrotasks();

  releaseB();
  flushMicrotasks();
  assertEqual(
    env.elements["yaml-input"].value,
    aYaml,
    "遅れて完了したBの復元で表示を上書きしないべき"
  );

  const typed = 'rules:\n  - selector: "h1"\n';
  env.elements["yaml-input"].value = typed;
  env.elements["yaml-input"].dispatchEvent("input");
  env.runTimers();
  flushMicrotasks();
  assertDeepEqual(
    env.storageSets,
    [{ "yamlConfig:https://example.com/a": typed }],
    "現在のURL（A）のキーに保存されるべき"
  );
});

test("sidepanel: 保存に失敗したらエラーメッセージを表示する", () => {
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabUrl: "https://example.com/a",
    storageSetError: "QUOTA_BYTES quota exceeded",
  });
  flushMicrotasks();

  env.elements["yaml-input"].value = 'rules:\n  - selector: "h1"\n';
  env.elements["yaml-input"].dispatchEvent("input");
  env.runTimers();
  flushMicrotasks();

  const errorBox = env.elements["error-message"];
  assertEqual(
    errorBox.className.includes("visible"),
    true,
    "保存失敗時はエラーメッセージが表示されるべき"
  );
  assertEqual(
    errorBox.textContent.includes("保存できませんでした"),
    true,
    "保存失敗の内容が表示されるべき"
  );
});

test("sidepanel: 入力したYAMLはURLごとのキーに保存され、URL別設定が無いときのみ旧グローバル設定を復元する", () => {
  const legacyYaml = 'rules:\n  - selector: "legacy"\n';
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabUrl: "https://example.com/other",
    storageData: { yamlConfig: legacyYaml },
  });
  flushMicrotasks();
  assertEqual(
    env.elements["yaml-input"].value,
    legacyYaml,
    "URL別設定が無い場合は旧グローバル設定が復元されるべき"
  );

  const typed = 'rules:\n  - selector: "p"\n';
  env.elements["yaml-input"].value = typed;
  env.elements["yaml-input"].dispatchEvent("input");
  env.runTimers();
  flushMicrotasks();

  assertDeepEqual(
    env.storageSets,
    [{ "yamlConfig:https://example.com/other": typed }],
    "URLごとのキーに保存されるべき"
  );
});

test("sidepanel: タブ切替で保留中入力を保存完了してから元URLの設定を復元する", () => {
  const oldYaml = 'rules:\n  - selector: "old"\n';
  const bYaml = 'rules:\n  - selector: "b"\n';
  const typed = 'rules:\n  - selector: "new"\n';
  let releaseSave = () => {};
  let shouldBlock = false;
  const env = createSidepanelEnv(jsyaml, [], undefined, {
    tabId: 1,
    tabUrl: "https://example.com/a",
    storageData: {
      "yamlConfig:https://example.com/a": oldYaml,
      "yamlConfig:https://example.com/b": bYaml,
    },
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

  env.elements["yaml-input"].value = typed;
  env.elements["yaml-input"].dispatchEvent("input");
  shouldBlock = true;
  env.setTabUrl("https://example.com/b", 2);
  env.tabEvents.onActivated.fire({ tabId: 2, windowId: 1 });
  flushMicrotasks();
  env.setTabUrl("https://example.com/a", 1);
  env.tabEvents.onActivated.fire({ tabId: 1, windowId: 1 });
  flushMicrotasks();

  releaseSave();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    env.elements["yaml-input"].value,
    typed,
    "保存完了後に元URLへ戻った場合は最新の入力を復元するべき"
  );
});

test("sidepanel: 適用中にタブを切り替えても操作開始時のタブへ描画する", () => {
  let releaseSave = () => {};
  let shouldBlock = false;
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "https://example.com/a",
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

  env.elements["yaml-input"].value = 'rules:\n  - selector: ".from-a"\n';
  shouldBlock = true;
  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  env.setTabUrl("https://example.com/b", 2);
  env.tabEvents.onActivated.fire({ tabId: 2, windowId: 1 });
  flushMicrotasks();
  releaseSave();
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(sentMessages.length, 1, "描画メッセージは1回送信されるべき");
  assertEqual(sentMessages[0].tabId, 1, "適用開始時のタブIDへ送信されるべき");
  assertEqual(
    sentMessages[0].message.rules[0].selector,
    ".from-a",
    "適用開始時のYAMLが送信されるべき"
  );
});

test("sidepanel: タブ取得に失敗しても不正なYAMLはYAML検証エラーとして表示する", () => {
  const sentMessages = [];
  const env = createSidepanelEnv(jsyaml, sentMessages, undefined, {
    tabId: 1,
    tabUrl: "https://example.com/a",
    tabQueryError: "tab query failed",
  });
  flushMicrotasks();

  env.elements["yaml-input"].value = "not-rules: true";
  env.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();
  flushMicrotasks();

  assertEqual(
    env.elements["error-message"].textContent,
    "'rules' は配列で指定してください。",
    "YAML検証エラーを優先して表示するべき"
  );
  assertEqual(sentMessages.length, 0, "描画メッセージは送信されないべき");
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

// --- 結合テスト: sidepanel.js -> content.js ---

test("integration: sidepanel の描画適用から content の onMessage 経由で startNumber が反映される", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
  ];
  const contentEnv = createContentEnv(elements);
  const sentMessages = [];
  const sidepanelEnv = createSidepanelEnv(jsyaml, sentMessages, (_tabId, message) =>
    contentEnv.dispatchMessage(message)
  );

  sidepanelEnv.elements["yaml-input"].value = [
    "startNumber: 5",
    "rules:",
    '  - selector: "a"',
    '    color: "#FF3B30"',
  ].join("\n");

  sidepanelEnv.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  assertEqual(sentMessages.length, 1, "メッセージが1回送信されるべき");
  assertEqual(sentMessages[0].message.type, "APPLY_ANNOTATIONS", "APPLY_ANNOTATIONS が送信されるべき");
  assertEqual(sentMessages[0].message.startNumber, 5, "startNumber: 5 が送信されるべき");

  const container = contentEnv.document.getElementById("__webpage-annotator-overlay-root");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["5", "6"],
    "content.js で 5, 6 が描画されるべき"
  );
  assertEqual(
    sidepanelEnv.elements["status-message"].textContent,
    "2 件の要素にオーバーレイを描画しました。",
    "ステータスメッセージが正しく表示されるべき"
  );
});

test("integration: sidepanel の描画適用から content の onMessage 経由で numberingMode: 'perRule' が反映される", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
  ];
  const contentEnv = createContentEnv(elements);
  const sentMessages = [];
  const sidepanelEnv = createSidepanelEnv(jsyaml, sentMessages, (_tabId, message) =>
    contentEnv.dispatchMessage(message)
  );

  sidepanelEnv.elements["yaml-input"].value = [
    "startNumber: 5",
    'numberingMode: "perRule"',
    "rules:",
    '  - selector: "a"',
    '    color: "#FF3B30"',
    '  - selector: "button"',
    '    color: "#007AFF"',
  ].join("\n");

  sidepanelEnv.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  assertEqual(sentMessages.length, 1, "メッセージが1回送信されるべき");
  assertEqual(sentMessages[0].message.type, "APPLY_ANNOTATIONS", "APPLY_ANNOTATIONS が送信されるべき");
  assertEqual(sentMessages[0].message.startNumber, 5, "startNumber: 5 が送信されるべき");
  assertEqual(sentMessages[0].message.numberingMode, "perRule", "numberingMode: 'perRule' が送信されるべき");

  const container = contentEnv.document.getElementById("__webpage-annotator-overlay-root");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["5", "6", "5"],
    "content.js でルールごとに 5, 6 / 5 が描画されるべき"
  );
  assertEqual(
    sidepanelEnv.elements["status-message"].textContent,
    "3 件の要素にオーバーレイを描画しました。",
    "ステータスメッセージが合計件数 3 で表示されるべき"
  );
});

test("integration: sidepanel からルール別の prefix / suffix が content に反映される", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
  ];
  const contentEnv = createContentEnv(elements);
  const sentMessages = [];
  const sidepanelEnv = createSidepanelEnv(jsyaml, sentMessages, (_tabId, message) =>
    contentEnv.dispatchMessage(message)
  );

  sidepanelEnv.elements["yaml-input"].value = [
    "startNumber: 1",
    'numberingMode: "perRule"',
    "rules:",
    '  - selector: "a"',
    '    color: "#FF3B30"',
    '    prefix: "L-"',
    '  - selector: "button"',
    '    color: "#007AFF"',
    '    prefix: "BTN "',
    '    suffix: "件"',
  ].join("\n");

  sidepanelEnv.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  assertEqual(sentMessages.length, 1, "メッセージが1回送信されるべき");
  assertEqual(sentMessages[0].message.rules[0].prefix, "L-", "ルール1の prefix が送信されるべき");
  assertEqual(sentMessages[0].message.rules[0].suffix, "", "ルール1の suffix は '' が送信されるべき");
  assertEqual(sentMessages[0].message.rules[1].prefix, "BTN ", "ルール2の prefix が送信されるべき");
  assertEqual(sentMessages[0].message.rules[1].suffix, "件", "ルール2の suffix が送信されるべき");

  const container = contentEnv.document.getElementById("__webpage-annotator-overlay-root");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  const boxes = container.querySelectorAllByAttr("data-webpage-annotator-box");
  assertDeepEqual(
    badges.map((b) => b.textContent),
    ["L-1", "L-2", "BTN 1件"],
    "content.js でルール別の接頭辞・接尾辞付きラベルが描画されるべき"
  );
  assertDeepEqual(
    boxes.map((b) => b.getAttribute("data-webpage-annotator-box")),
    ["L-1", "L-2", "BTN 1件"],
    "box 属性もルール別のラベルと一致するべき"
  );
});

test("integration: sidepanel の描画適用から content の onMessage 経由で rounded: true が反映される", () => {
  const elements = [
    new MockElement("a", {
      id: "a1",
      selectors: ["a"],
      rect: { left: 20, top: 40, width: 100, height: 24 },
    }),
    new MockElement("a", {
      id: "a2",
      selectors: ["a"],
      rect: { left: 20, top: 5, width: 100, height: 24 },
    }),
  ];
  const contentEnv = createContentEnv(elements);
  const sentMessages = [];
  const sidepanelEnv = createSidepanelEnv(jsyaml, sentMessages, (_tabId, message) =>
    contentEnv.dispatchMessage(message)
  );

  sidepanelEnv.elements["yaml-input"].value = [
    "rounded: true",
    "rules:",
    '  - selector: "a"',
    '    color: "#FF3B30"',
  ].join("\n");

  sidepanelEnv.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  assertEqual(sentMessages.length, 1, "メッセージが1回送信されるべき");
  assertEqual(sentMessages[0].message.type, "APPLY_ANNOTATIONS", "APPLY_ANNOTATIONS が送信されるべき");
  assertEqual(sentMessages[0].message.rounded, true, "rounded: true が送信されるべき");

  const container = contentEnv.document.getElementById("__webpage-annotator-overlay-root");
  const boxes = container.querySelectorAllByAttr("data-webpage-annotator-box");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  assertEqual(boxes[0].style.borderRadius, "0 6px 6px 6px", "外側配置の枠が角丸になるべき");
  assertEqual(badges[0].style.borderRadius, "3px 3px 0 0", "外側配置のバッジ角丸が維持されるべき");
  assertEqual(boxes[1].style.borderRadius, "6px", "内側配置の枠が4角丸になるべき");
  assertEqual(badges[1].style.borderRadius, "4px 0 3px 0", "内側配置のバッジ左上が内径 4px に揃うべき");
});

test("integration: sidepanel からルール別の text 指定が content に反映され採番カウンタを増やさない", () => {
  const elements = [
    new MockElement("a", { id: "a1", selectors: ["a"] }),
    new MockElement("a", { id: "a2", selectors: ["a"] }),
    new MockElement("button", { id: "b1", selectors: ["button"] }),
    new MockElement("input", { id: "i1", selectors: ["input"] }),
    new MockElement("span", { id: "s1", selectors: ["span"] }),
  ];
  const contentEnv = createContentEnv(elements);
  const sentMessages = [];
  const sidepanelEnv = createSidepanelEnv(jsyaml, sentMessages, (_tabId, message) =>
    contentEnv.dispatchMessage(message)
  );

  sidepanelEnv.elements["yaml-input"].value = [
    "startNumber: 1",
    'numberingMode: "global"',
    "rules:",
    '  - selector: "a"',
    '    color: "#FF3B30"',
    '  - selector: "button"',
    '    color: "#FF9500"',
    '    prefix: "IGN-"',
    '    suffix: "-IGN"',
    '    text: "重要"',
    '  - selector: "input"',
    '    color: "#007AFF"',
    '    text: ""',
    '    prefix: "IN-"',
    '  - selector: "span"',
    '    color: "#34C759"',
  ].join("\n");

  sidepanelEnv.elements["apply-btn"].dispatchEvent("click");
  flushMicrotasks();

  assertEqual(sentMessages.length, 1, "メッセージが1回送信されるべき");
  assertEqual(sentMessages[0].message.rules[0].text, null, "ルール1の text は null が送信されるべき");
  assertEqual(sentMessages[0].message.rules[1].text, "重要", "ルール2の text は '重要' が送信されるべき");
  assertEqual(sentMessages[0].message.rules[2].text, null, "ルール3の空文字 text は null が送信されるべき");

  const container = contentEnv.document.getElementById("__webpage-annotator-overlay-root");
  const badges = container.querySelectorAllByAttr("data-webpage-annotator-badge");
  const boxes = container.querySelectorAllByAttr("data-webpage-annotator-box");
  const expectedLabels = ["1", "2", "重要", "IN-3", "4"];

  assertDeepEqual(
    badges.map((b) => b.textContent),
    expectedLabels,
    "text ルールは採番せず、後続採番ルールが欠番なく連番になるべき"
  );
  assertDeepEqual(
    boxes.map((b) => b.getAttribute("data-webpage-annotator-box")),
    expectedLabels,
    "box 属性も期待するラベルと一致するべき"
  );
  assertEqual(
    sidepanelEnv.elements["status-message"].textContent,
    "5 件の要素にオーバーレイを描画しました。",
    "ステータスメッセージが総描画件数 5 で表示されるべき"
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
