# 単一YAMLによる複数ページ・複数ルールセット管理 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** URL ごとの個別 YAML 保存を廃止し、バージョン付き単一 YAML（`version` / `pages` / `rulesets` / `rules`）とサイドパネル上のルールセット切替 UI・URL 別直前選択ルールセット記録を実装する。

**Architecture:** Chrome API 非依存の純粋ロジックモジュール `config.js`（YAML パース・バリデーション・継承解決・URL マッチング・選択ルールセット解決）を新設し、`sidepanel.js` はストレージ管理（`annotationsYaml` / `selectedRulesets`）・UI 同期・タブ監視・タブ通信に専念する。描画エンジン `content.js` のメッセージ契約（`APPLY_ANNOTATIONS` / `CLEAR_ANNOTATIONS`）は変更せず再利用する。

**Tech Stack:** Chrome Extension Manifest V3、バニラ JavaScript、js-yaml (`lib/js-yaml.min.js`)、GJS (`gjs tests/run-tests.js`)

## Global Constraints

- 設計書: `docs/superpowers/specs/2026-11-30-multi-page-rulesets-design.md`
- ビルドツールを導入せず、`sidepanel.html` から `<script src="lib/js-yaml.min.js"></script>` → `<script src="config.js"></script>` → `<script src="sidepanel.js"></script>` の順で読み込む。
- 旧形式 YAML（ルート直下 `rules:`）および旧ストレージキー（`yamlConfig` / `yamlConfig:<url>`）の互換サポートは行わない。
- ルートの `version` は必須（`"1.0"` または YAML 数値 `1` を `"1.0"` として受理）。
- `url_pattern` は `new RegExp(urlPattern).test(fullUrl)`（部分一致）で判定し、複数一致時は YAML 先頭の `page` を優先する。
- 直前選択ルールセットの記録キーは `url.split("#")[0]`（ハッシュのみ除外）。削除時フォールバック時はストレージを上書きしない。
- `content.js` は変更しない。
- 全タスクで TDD（Red → Green → Refactor）および `gjs tests/run-tests.js` 全件パスを徹底する。

---

### Task 1: `config.js`（新 YAML パース・バリデーション・マッチング・解決ロジック）の実装

**Files:**
- Create: `config.js`
- Modify: `tests/run-tests.js`

**Interfaces:**
- Consumes: `window.jsyaml.load`, `document.createDocumentFragment`, `CSS.supports`
- Produces (`window.__webpageAnnotatorConfig`):
  - 定数: `SUPPORTED_VERSION`, `DEFAULT_COLOR`, `DEFAULT_PADDING`, `DEFAULT_START_NUMBER`, `DEFAULT_PREFIX`, `DEFAULT_SUFFIX`, `DEFAULT_TEXT`, `NUMBERING_MODE_GLOBAL`, `NUMBERING_MODE_PER_RULE`, `DEFAULT_NUMBERING_MODE`, `DEFAULT_ROUNDED`, `DEFAULT_YAML`
  - `parseAndValidateConfig(yamlText)` → `{ version: "1.0", pages: PageConfig[] }`
  - `normalizeUrlKey(url)` → `string | null`
  - `findMatchingPage(pages, url)` → `PageConfig | null`
  - `resolveSelectedRuleset(page, savedRulesetName)` → `RulesetConfig | null`

- [ ] **Step 1: `tests/run-tests.js` に `config.js` 単体テスト（`createConfigEnv` および全検証ケース）を追加する**
  - `version`（`"1.0"`, `1.0`, 未指定, `null`, `"2.0"`, `2`, 真偽値等）
  - `pages` / `rulesets` / `rules` バリデーション（必須チェック、正規表現検証、同一ページ内ルールセット名重複、別ページ同名許可）
  - `startNumber` / `numberingMode` / `rounded` の `page` → `ruleset` 継承および不正値エラー
  - `ruleset` 単位の警告分離・`prefix` / `suffix` / `text` 検証
  - `normalizeUrlKey` / `findMatchingPage` / `resolveSelectedRuleset` / `DEFAULT_YAML` のパース検証
- [ ] **Step 2: テストを実行し、`config.js` 未作成により失敗（RED）することを確認する**
  - Run: `gjs tests/run-tests.js`
  - Expected: FAIL（`config.js` 読み込み失敗）
- [ ] **Step 3: `config.js` を実装する**
  - IIFE 内で定数・検証ヘルパー・`parseAndValidateConfig`・`normalizeUrlKey`・`findMatchingPage`・`resolveSelectedRuleset` を定義し、`window.__webpageAnnotatorConfig` に公開する。
- [ ] **Step 4: テストを実行し、`config.js` 単体テストが全件パス（GREEN）することを確認する**
  - Run: `gjs tests/run-tests.js`
  - Expected: PASS
- [ ] **Step 5: コミットする**
  - `git add config.js tests/run-tests.js && git commit -m "複数ページ・複数ルールセット設定モジュール（config.js）を追加"`

---

### Task 2: `sidepanel.html` UI 拡張および `sidepanel.js` の全面刷新

**Files:**
- Modify: `sidepanel.html`
- Modify: `sidepanel.js`
- Modify: `tests/run-tests.js`

**Interfaces:**
- Consumes: `window.__webpageAnnotatorConfig`, `chrome.storage.local`, `chrome.tabs`, `chrome.scripting`
- Produces:
  - DOM 要素: `#current-page-name`, `#current-ruleset-name`, `#ruleset-select`
  - `window.__webpageAnnotatorSidepanel`（テスト用参照）

- [ ] **Step 1: `sidepanel.html` に `.selection-panel`（`#current-page-name` / `#current-ruleset-name` / `#ruleset-select`）と `<script src="config.js"></script>` を追加する**
- [ ] **Step 2: `tests/run-tests.js` の `MockElement` と `createSidepanelEnv` を新 UI / `config.js` 読み込み対応に拡張し、旧 `sidepanel.js` テストおよび結合テストを新仕様のテストへ置き換える（`content.js` テストは変更しない）**
  - 起動時の単一 YAML 復元・`DEFAULT_YAML` フォールバック・URL 別直前選択復元・削除時先頭フォールバック
  - タブ切替 / URL 更新時のページ名・選択中ルールセット名・ドロップダウン同期および非同期競合防止
  - YAML 編集時（200ms デバウンス）の単一保存・リアルタイム候補更新・構文エラー表示と自動回復
  - ドロップダウン切替時の `selectedRulesets` 保存・表示更新・即座の `APPLY_ANNOTATIONS` 送信（`content.js` 結合で既存オーバーレイがクリアされて新しいルールセットへ切り替わることまで検証）
  - 描画適用ボタン / `Ctrl+Enter` / クリアボタン / 保留保存フラッシュ / 未一致エラー / 保存失敗エラー / ルールセット固有警告表示
- [ ] **Step 3: テストを実行し、旧 `sidepanel.js` が新仕様テストで失敗（RED）することを確認する**
  - Run: `gjs tests/run-tests.js`
  - Expected: FAIL
- [ ] **Step 4: `sidepanel.js` を新仕様で実装する**
  - 単一キー `annotationsYaml` と `selectedRulesets` の保存・復元（`saveChain` で直列化）
  - `syncFromActiveTab` / `syncConfigFromText` / `updateSelectionUi` / `handleRulesetChange` / `handleApply` / `handleClear`
  - `setBusy` による通信中の操作ロックと完了後の適切な再有効化
- [ ] **Step 5: テストを実行し、全テスト（`config` / `sidepanel` / `content` / `integration`）がパス（GREEN）することを確認する**
  - Run: `gjs tests/run-tests.js`
  - Expected: 0 failed
- [ ] **Step 6: コミットする**
  - `git add sidepanel.html sidepanel.js tests/run-tests.js && git commit -m "サイドパネルを単一YAML・複数ルールセット切替仕様へ刷新"`

---

### Task 3: `README.md` の更新と最終検証

**Files:**
- Modify: `README.md`

- [ ] **Step 1: `README.md` を新仕様（単一 YAML 保存、`version` / `pages` / `rulesets` / `rules`、オプション継承、サイドパネルのページ名・ルールセット切替 UI、URL 別直前選択記録、`config.js` ファイル構成）へ全面更新する**
- [ ] **Step 2: 最終検証を実行する**
  - Run: `gjs tests/run-tests.js`
  - `sidepanel.html` の要素 ID と `sidepanel.js` の `getElementById` 参照が完全一致すること、`content.js` が未変更であることを確認する。
- [ ] **Step 3: コミットする**
  - `git add README.md && git commit -m "README.md を複数ページ・複数ルールセット仕様へ更新"`
