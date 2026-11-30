# 単一YAMLによる複数ページ・複数ルールセット管理 設計書

## 概要

従来の「URL ごとの個別 YAML 保存 + 単一 `rules` 配列」構成を廃止し、**1 つの YAML 定義で全ページの複数ルールセット（`rulesets`）を統合管理する**仕様へ全面刷新する。

### 目的

1 つの URL に対して用途に応じた複数のアノテーション定義（例: 画面構成説明・操作手順説明・操作結果説明）を登録し、サイドパネルから素早く切り替えて描画できるようにする。

### 主な変更点

- **単一 YAML 管理**: `chrome.storage.local` に全ページ共通の YAML を 1 つだけ保存する（旧 URL 別キー・旧ルート直下 `rules:` 形式は非互換・新形式専用とする）。
- **スキーマバージョニング**: ルートに必須の `version` フィールド（現行 `"1.0"`）を導入し、将来のフォーマット変更に備える。
- **階層構造（`pages` → `rulesets` → `rules`）**: ページ定義ごとに `url_pattern`（正規表現）と複数の名前付き `rulesets` を持たせ、オプション（`startNumber` / `numberingMode` / `rounded`）は `page` をデフォルトとしつつ `ruleset` で個別上書き可能とする。
- **サイドパネル UI 拡張**: 現在一致しているページパターン名、選択中のルールセット名、ルールセット選択ドロップダウンを追加する。
- **ルールセット切替時の即時再描画**: ドロップダウンでルールセットを切り替えると、現在のアノテーションをクリアして新しいルールセットのアノテーションを描画する。
- **URL ごとの直前選択ルールセット記録**: URL 単位で直前に選択したルールセット名を記録し、次回訪問時に復元する。該当ルールセットが削除されていた場合は先頭のルールセットへフォールバックする。

---

## YAML 設定仕様

### 設定例

```yaml
version: "1.0"
pages:
  - name: "area定義一覧ページ"
    url_pattern: "http://.*/area"
    startNumber: 5
    numberingMode: "perRule"
    rounded: true
    rulesets:
      - name: "画面構成説明"
        rules:
          - selector: "#ContentWrapper form > fieldset > span > button"
            color: "#FF3B30"
            padding: 5
            text: "あああああ"
          - selector: "img"
            color: "#00AA99"
            padding: 5
            prefix: "img-"
      - name: "操作手順説明"
        startNumber: 1
        numberingMode: "global"
        rules:
          - selector: "form button"
            color: "#00AA99"
            padding: 5
            prefix: "手順-"
```

### ルート項目

| キー | 必須 | 型 | デフォルト値 | 説明 |
| --- | --- | --- | --- | --- |
| `version` | 必須 | 文字列（推奨）または数値 `1` | なし | スキーマバージョン。推奨表記は `"1.0"`。YAML でクォートなし `1.0` が数値化された `1` も `"1.0"` として受理する |
| `pages` | 必須 | 配列 | なし | ページ定義の配列（1 件以上必須） |

### ページ項目（`pages[]`）

| キー | 必須 | 型 | デフォルト値 | 説明 |
| --- | --- | --- | --- | --- |
| `name` | 必須 | 文字列 | なし | ページパターンの表示名（前後空白除去後に 1 文字以上必須） |
| `url_pattern` | 必須 | 文字列 | なし | 対象 URL を判定する JavaScript 正規表現パターン（前後空白除去後に 1 文字以上、かつ `new RegExp()` で有効であること） |
| `startNumber` | 任意 | 整数 | `1` | ページ内の既定開始番号（0 以上の安全な整数） |
| `numberingMode` | 任意 | 文字列 | `"global"` | ページ内の既定採番方式（`"global"` または `"perRule"`） |
| `rounded` | 任意 | 真偽値 | `false` | ページ内の既定角丸設定（`true` / `false`） |
| `rulesets` | 必須 | 配列 | なし | ルールセット定義の配列（1 件以上必須） |

### ルールセット項目（`pages[].rulesets[]`）

| キー | 必須 | 型 | デフォルト値 | 説明 |
| --- | --- | --- | --- | --- |
| `name` | 必須 | 文字列 | なし | ルールセットの表示名（前後空白除去後に 1 文字以上、同一 `page` 内で一意） |
| `startNumber` | 任意 | 整数 | 親 `page` の値 | 開始番号の個別上書き（未指定 / `null` 時は親 `page` を継承） |
| `numberingMode` | 任意 | 文字列 | 親 `page` の値 | 採番方式の個別上書き（未指定 / `null` 時は親 `page` を継承） |
| `rounded` | 任意 | 真偽値 | 親 `page` の値 | 角丸設定の個別上書き（未指定 / `null` 時は親 `page` を継承） |
| `rules` | 必須 | 配列 | なし | 描画ルールの配列（有効なルールが 1 件以上必須） |

### ルール項目（`pages[].rulesets[].rules[]`）

現行仕様をそのまま維持する。

| キー | 必須 | 型 | デフォルト値 | 説明 |
| --- | --- | --- | --- | --- |
| `selector` | 必須 | 文字列 | なし | 描画対象を指定する CSS セレクタ |
| `color` | 任意 | 文字列 | `"#FF3B30"` | 枠線とバッジ背景の色（有効な CSS カラー） |
| `padding` | 任意 | 数値 | `0` | 対象要素の外側へ広げる余白（px、0 以上の有限数） |
| `prefix` | 任意 | 文字列 | `""` | 連番の前に付与する接頭辞（前後空白を保持、`text` 指定時は未使用） |
| `suffix` | 任意 | 文字列 | `""` | 連番の後ろに付与する接尾辞（前後空白を保持、`text` 指定時は未使用） |
| `text` | 任意 | 文字列 | `null` | 採番の代わりに表示する固定テキスト（1 文字以上で優先・前後空白保持、`""` / `null` / 未指定は `null` に正規化） |

### バリデーション規則

#### 即時エラー（処理を中断）

エラーメッセージには該当箇所（`ページ "<name>"` / `ページ #N`、`ルールセット "<name>"` / `ルールセット #M`、`ルール #K`）を明示する。

1. `js-yaml` 未ロード、空入力、YAML 構文エラー、ルートがプレーンオブジェクトでない場合。
2. `version` が `"1.0"` および数値 `1` 以外（未指定・`null`・`"2.0"`・`2`・真偽値など）の場合:
   - `'version' には "1.0" を指定してください。`
3. `pages` が配列でない場合 / 要素数 0 の場合:
   - `'pages' は配列で指定してください。`
   - `'pages' には 1 件以上のページ定義を指定してください。`
4. 各 `page` エントリがオブジェクトでない場合、`name` が非文字列またはトリム後空の場合、`url_pattern` が非文字列・トリム後空・不正な正規表現の場合。
5. `page` または `ruleset` の `startNumber` / `numberingMode` / `rounded` が規定の型・値域に違反する場合。
6. `page.rulesets` が配列でない場合 / 要素数 0 の場合。
7. 各 `ruleset` エントリがオブジェクトでない場合、`name` が非文字列またはトリム後空の場合、**同一 `page` 内で `name`（トリム後）が重複**している場合:
   - `${pageLabel}: ルールセット名 "${rulesetName}" が重複しています。`
8. `ruleset.rules` が配列でない場合、各ルールの `prefix` / `suffix` / `text` が文字列以外の場合、`ruleset` 内の有効ルールが 0 件の場合。

#### 警告（スキップ / デフォルト適用）

- 個別ルールがオブジェクトでない、`selector` が未指定・空・不正な CSS セレクタの場合は警告を記録してスキップする。
- 不正な `color` / `padding` は警告を記録してデフォルト値（`"#FF3B30"` / `0`）を使用する。
- 警告は `ruleset` ごとに `warnings` 配列として保持し、描画時には適用対象の `ruleset.warnings` のみを表示する（別ページや別ルールセットの警告を混入させない）。

### 初期サンプル YAML（`DEFAULT_YAML`）

新規利用時・未保存時のデフォルト値は、`http://`・`https://`・`file://`（`test.html`）のいずれでもすぐ動作確認できる汎用パターンとし、複数ルールセットおよび `ruleset` 単位オプション上書きの例を含む。

```yaml
version: "1.0"
pages:
  - name: "サンプルページ"
    url_pattern: ".*"
    startNumber: 1
    numberingMode: "global"
    rounded: false
    rulesets:
      - name: "画面構成説明"
        rules:
          - selector: "a"
            color: "#FF3B30"
            padding: 2
          - selector: "button, input[type='submit']"
            color: "#007AFF"
            padding: 4
      - name: "操作手順説明"
        numberingMode: "perRule"
        rules:
          - selector: "button, input[type='submit']"
            color: "#00AA99"
            padding: 4
            prefix: "手順-"
```

---

## URL マッチング・選択状態の永続化・ストレージ設計

### `chrome.storage.local` のキー設計

旧バージョンのキー（`yamlConfig` および `yamlConfig:<url>`）とは分離し、以下の 2 キーを使用する。旧キーが残存していても読み込まない。

| キー | 型 | 用途 |
| --- | --- | --- |
| `annotationsYaml` | `string` | 全ページ共通の単一 YAML テキスト |
| `selectedRulesets` | `Record<string, string>` | URL キーごとの直前選択ルールセット名マップ |

### URL マッチング仕様

- アクティブタブのフル URL（`tab.url`）に対し、`pages` 配列の先頭から順に `page.urlRegex.test(url)`（正規表現の部分一致）で評価し、最初に一致した `page` を採用する。
- 複数の `pages` に一致する場合は、YAML 上で先に記述された `page` を優先する。
- どの `page` にも一致しない場合、または `tab.url` が未取得・空文字の場合は未一致（`null`）とする。

### 直前選択ルールセットの記録と復元

- **URL キーの正規化**: `normalizeUrlKey(url)` はハッシュ（`#` 以降）を除去した URL（`url.split("#")[0]`）を返す。クエリ文字列は保持し、`url_pattern` のフル URL マッチングと整合させる。URL が空または非文字列の場合は `null` を返す。
- **選択ルールセットの決定（`resolveSelectedRuleset(page, savedName)`）**:
  1. `page` が `null` の場合は `null` を返す。
  2. `savedName` が文字列であり、`page.rulesets` 内に `rs.name === savedName` を満たす要素が存在する場合は、そのルールセットを返す。
  3. 未記録、または該当ルールセットが削除・リネームされて存在しない場合は、`page.rulesets[0]`（先頭）を返す。
- **保存ポリシー**:
  - ユーザーがドロップダウンで明示的にルールセットを変更したタイミングで、`selectedRulesets[urlKey] = selectedRulesetName` をインメモリ状態と `chrome.storage.local` へ保存する。
  - フォールバックで先頭ルールセットが選ばれただけの段階では `selectedRulesets` を上書きしない（YAML 編集途中に一時的に名前を書き換えて元に戻した場合でも、元の選択を復元できるようにするため）。削除されたままなら次回も先頭ルールセットが選ばれる。

---

## サイドパネル UI・イベントフロー設計

### UI 構造（`sidepanel.html`）

ヘッダと YAML エディタの間に、適用対象とルールセット選択を表示するパネル（`.selection-panel`）を追加する。

```text
+--------------------------------------------------+
| Webpage Annotator                                |
| YAMLで指定したCSSセレクタに枠線と連番バッジを描画します |
+--------------------------------------------------+
| ページパターン : area定義一覧ページ                 |
| 選択中ルール   : 画面構成説明                      |
| ルールセット   : [ 画面構成説明              ▼ ]  |
+--------------------------------------------------+
| YAML設定                          Ctrl+Enterで適用 |
| +----------------------------------------------+ |
| | version: "1.0"                               | |
| | pages:                                       | |
| |   ...                                        | |
| +----------------------------------------------+ |
| [ 描画適用 ]                      [ クリア ]      |
| [ ステータス / 警告 / エラーメッセージエリア ]       |
+--------------------------------------------------+
```

| 要素 ID | タグ | 表示内容 |
| --- | --- | --- |
| `#current-page-name` | `<span>` | 一致した `page.name`。未一致時は `一致するページなし`、YAML エラー時は `YAMLエラー` |
| `#current-ruleset-name` | `<span>` | 現在選択中の `ruleset.name`。未一致・YAML エラー時は `—` |
| `#ruleset-select` | `<select>` | 一致した `page.rulesets` の各 `name` を `<option>` として表示。未一致時は無効化して `一致するページなし`、YAML エラー時は無効化して `YAMLエラー` を表示 |

ライト / ダークモードは既存の CSS カスタムプロパティ（`--surface`, `--border`, `--text`, `--muted`, `--primary`）を用いて統一する。

### 操作・イベントごとの挙動

1. **サイドパネル起動時（初期化）**:
   - `chrome.storage.local.get(["annotationsYaml", "selectedRulesets"])` で単一 YAML と URL 別選択マップを読み込む。
   - `annotationsYaml` が未保存なら `DEFAULT_YAML` をエディタへ設定する。`selectedRulesets` がオブジェクトでない場合は `{}` で初期化する。
   - アクティブタブの URL を取得し、YAML のパース・ページマッチング・選択ルールセット解決を行い、UI（`#current-page-name`・`#current-ruleset-name`・`#ruleset-select`）を更新する。画面への自動描画は行わない。
2. **タブ切替 / URL 更新時（`tabs.onActivated` / `tabs.onUpdated`）**:
   - `tabs.onActivated`、または `tabs.onUpdated`（`changeInfo.url` 存在時）に現在アクティブタブを再取得し、URL が変化していれば現在パース済みの設定で再マッチングして UI を更新する（競合防止のため `syncSeq` シーケンス番号で古い非同期結果を破棄する）。
   - 画面への自動描画は行わない。
3. **YAML 編集時（`#yaml-input` の `input` イベント）**:
   - 200ms デバウンスで `annotationsYaml` へ直列保存（`saveChain`）する。
   - 同時に最新 YAML をパースし、成功時は `currentConfig` を更新して現在 URL と再マッチング・UI 更新を行い、直前の YAML パースエラー表示があればクリアする。
   - パース失敗時は `currentConfig = null` として UI をエラー状態（ドロップダウン無効化）にし、`#error-message` にエラーメッセージを表示する。
   - 編集のみでは画面への自動描画を行わない。
4. **ドロップダウン変更時（`#ruleset-select` の `change` イベント）**:
   - 保留中の YAML 保存があればフラッシュし、最新 YAML をパース・再マッチングする。パースエラーや未一致となった場合は UI を更新してエラー表示し、描画を中断する。
   - 選択された `ruleset.name` が一致ページ内に存在しない場合（直前の YAML 編集で削除された場合）は先頭ルールセットへフォールバックする。
   - 有効な `urlKey` があれば `selectedRulesets[urlKey] = ruleset.name` を保存する。
   - `#current-ruleset-name` を更新し、即座にアクティブタブへ `APPLY_ANNOTATIONS` メッセージを送信する（`content.js` の `applyAnnotations()` は先頭で `clearAnnotations()` を実行するため、既存アノテーションのクリアと新しいルールセットの描画が 1 リクエストで切り替わる）。
   - 描画成功時は `${ruleset.name} を適用しました（${response.count} 件の要素にオーバーレイを描画）。` をステータス表示し、`ruleset.warnings` および `response.warnings` があれば警告表示する。
5. **「描画適用」ボタン / `Ctrl+Enter`（macOS は `Cmd+Enter`）**:
   - 保留中の YAML 保存をフラッシュして即時保存し、最新 YAML をパースする。パースエラー時はエラー表示して中断する。
   - アクティブタブを取得し、現在 URL でページマッチングおよび選択ルールセット解決を行い UI を最新化する。
   - 一致するページがない場合は `現在のURLに一致するページ定義がありません。` をエラー表示して中断する。
   - 選択中ルールセットの `rules`・解決済み `startNumber`・`numberingMode`・`rounded` で `APPLY_ANNOTATIONS` を送信し、描画成功時はドロップダウン変更時と同一形式のステータスおよび警告を表示する。
6. **「クリア」ボタン**:
   - 現行どおりアクティブタブへ `CLEAR_ANNOTATIONS` を送信し、オーバーレイをクリアする。

### ボタン・コントロールの無効化制御

- 描画・クリアの通信中（`busy === true`）は `#apply-btn`・`#clear-btn`・`#ruleset-select` を一時的に `disabled` にする。
- 通信完了後、`#apply-btn` と `#clear-btn` は再度有効化する（未一致や YAML エラー時に押下された場合でも最新 YAML の検証・エラー通知を行えるようにする）。`#ruleset-select` は「一致した `page` があり、かつ YAML が有効」な場合のみ有効化する。

---

## モジュール構成とインターフェース

### 1. 新規 `config.js`（Chrome API 非依存の純粋ロジック層）

`sidepanel.html` にて `lib/js-yaml.min.js` の直後、`sidepanel.js` の直前に読み込む。`window.__webpageAnnotatorConfig` として以下を公開する。

- **定数**:
  - `SUPPORTED_VERSION = "1.0"`
  - `DEFAULT_COLOR = "#FF3B30"`
  - `DEFAULT_PADDING = 0`
  - `DEFAULT_START_NUMBER = 1`
  - `DEFAULT_PREFIX = ""`
  - `DEFAULT_SUFFIX = ""`
  - `DEFAULT_TEXT = null`
  - `NUMBERING_MODE_GLOBAL = "global"`
  - `NUMBERING_MODE_PER_RULE = "perRule"`
  - `DEFAULT_NUMBERING_MODE = "global"`
  - `DEFAULT_ROUNDED = false`
  - `DEFAULT_YAML`
- **関数**:
  - `parseAndValidateConfig(yamlText)`:
    - 戻り値:
      ```js
      {
        version: "1.0",
        pages: [
          {
            name: string,
            urlPattern: string,
            urlRegex: RegExp,
            startNumber: number,
            numberingMode: "global" | "perRule",
            rounded: boolean,
            rulesets: [
              {
                name: string,
                startNumber: number,
                numberingMode: "global" | "perRule",
                rounded: boolean,
                rules: Array<{ selector, color, padding, prefix, suffix, text }>,
                warnings: string[],
              }
            ],
          }
        ],
      }
      ```
  - `normalizeUrlKey(url)` → `string | null`
  - `findMatchingPage(pages, url)` → `page | null`
  - `resolveSelectedRuleset(page, savedRulesetName)` → `ruleset | null`

### 2. `sidepanel.js`

- `window.__webpageAnnotatorConfig` を参照し、ストレージ管理・状態同期・DOM 更新・タブ通信を担当する。
- テスト用に `window.__webpageAnnotatorSidepanel` へ主要関数・定数を公開する。

### 3. `content.js`

- **変更なし**。既存の `APPLY_ANNOTATIONS`（冒頭で `clearAnnotations()` を実行したうえで新規描画）および `CLEAR_ANNOTATIONS` メッセージ仕様をそのまま利用する。

### 4. `README.md`

- 主な機能・使い方・YAML 設定仕様（`version` / `pages` / `rulesets` / `rules` と継承規則）・バリデーション規則・ファイル構成（`config.js` 追加）を新仕様に合わせて全面更新する。

---

## テスト・検証計画

既存の `tests/run-tests.js`（`gjs` 上で実行）を更新・拡充し、テスト駆動開発（Red → Green）で検証する。

### 1. `config.js` 単体テスト

- `version`: `"1.0"` および数値 `1`（`version: 1.0`）の受理、未指定・`null`・`"2.0"`・`2`・真偽値・配列等のエラー。
- `pages`: 非配列・空配列・非オブジェクト、`name` 未指定/空/非文字列、`url_pattern` 未指定/空/非文字列/不正な正規表現のエラー。
- `rulesets`: 非配列・空配列・非オブジェクト、`name` 未指定/空/非文字列、**同一 `page` 内での `name` 重複エラー**、別 `page` 間での同名ルールセット許可。
- オプション継承: `startNumber` / `numberingMode` / `rounded` について、全体デフォルト → `page` 指定 → `ruleset` 上書き、および `ruleset` 側が `null`/未指定時の親 `page` 継承、不正値の型エラー。
- `rules`: 既存ルール項目（`selector`, `color`, `padding`, `prefix`, `suffix`, `text`）のバリデーション・警告スキップ・`ruleset` 単位の警告分離・有効ルール 0 件エラー。
- `findMatchingPage`: 正規表現の部分一致、複数マッチ時の YAML 先頭優先、未一致時 `null`、URL 未指定時 `null`。
- `normalizeUrlKey`: ハッシュ除去、クエリ保持、空/非文字列時 `null`。
- `resolveSelectedRuleset`: 記録済み名への一致、未記録時の先頭選択、削除/リネーム時の先頭フォールバック、`page === null` 時 `null`。

### 2. `sidepanel.js` 結合テスト

- **起動・復元**: `annotationsYaml` と `selectedRulesets` を読み込み、現在タブの URL に対応するページ名・直前選択ルールセット名・ドロップダウン候補を復元する（自動描画はしない）。未保存時は `DEFAULT_YAML` を表示する。
- **削除時フォールバック**: 記録済みルールセット名が YAML から削除されていた場合、先頭のルールセットが選択表示される。
- **タブ切替 / URL 更新**: 別 URL のタブへ切り替えると、その URL に一致するページ名・記録済みルールセット（なければ先頭）へ UI が切り替わる。一致するページがない URL では未一致表示・ドロップダウン無効化となる。古い非同期同期が最新タブ表示を上書きしない。
- **YAML 編集**: 200ms デバウンスで `annotationsYaml` へ単一保存され、同時にドロップダウン候補・ページ名・選択状態が更新される。構文エラー時はエラー表示＋ドロップダウン無効化、修正時は自動回復する。
- **ドロップダウン切替**: ルールセットを切り替えると、`selectedRulesets[urlKey]` が保存され、`#current-ruleset-name` が更新され、即座にアクティブタブへ `APPLY_ANNOTATIONS` が送信される（選択したルールセットの `rules` と継承済みオプションが送られる）。
- **描画適用 / `Ctrl+Enter` / クリア**: 保留保存のフラッシュ、未一致時のエラー通知、ルールセット固有の警告表示、クリア送信。

### 3. `content.js` 既存テスト

- 既存の描画エンジン・位置計算・重複除外・採番・`text`・`rounded`・クリア関連の全テストケースがそのままパスすることを確認する。
