# Issue #1-#5 実装設計

**作成日:** 2026-12-07
**対象:** #1, #2, #3, #4, #5
**方針:** 5 Issue を個別 PR として実装し、依存順に統合する。

## 目的

Webpage Annotator に次の機能を追加する。

- ルールセット単位のバッジ文字サイズ指定
- wildcard / regex を選べる URL パターン
- ハッシュを除いた完全 URL 照合
- CodeMirror 6 ベースの YAML エディタ
- JSON Schema と位置付き YAML AST によるリアルタイム診断

各 Issue の受け入れ条件と既存動作を保ったまま、レビュー可能な単位に分離する。

## スコープと PR 運用

変更は Issue ごとに1つの PR とする。全ブランチは `main` を直接のベースにし、native PR stack は使わない。

実装順とマージ順は次のとおり。

1. #4、#1、#2 は並行着手する。
2. ready for review として提出・マージする順序は #4 → #1 → #2 とする。
3. #2 が `main` に入った後、#3 を `main` から作成する。
4. #4、#1、#2、#3 が `main` に入った後、#5 を `main` から作成する。

後続 PR は、先行 PR のマージ後に最新 `main` へリベースして検証し直す。こちらから PR をマージすることはせず、依存 PR は本文に明記する。

## 共通アーキテクチャ

### 設定と描画の責務

`config.js` は YAML のパース、バリデーション、継承解決、URL 照合の正本として維持する。`sidepanel.js` は保存・競合・UI 状態を管理し、解決済みルールセットを `content.js` へ送る。`content.js` はメッセージ境界で必要な値を再検証して描画する。

既存の `parseAndValidateConfig` API は、#5 追加後も呼び出し元互換のラッパーとして残す。新たに複数診断を返す API を追加し、これをサイドパネルが利用する。

### エディタ境界

#4 で薄い `YamlEditorAdapter` を導入し、次の操作だけを公開する。

- `getValue`
- `setValue(value, { emit: false })`
- `setReadOnly`
- `setDiagnostics`
- `subscribe`

保存、複数ウィンドウ競合、移行、再読込、適用処理の状態機械は `sidepanel.js` に残す。adapter は DOM/CodeMirror 固有の処理だけを担当する。

テスト環境では textarea adapter を注入できる。本番で CodeMirror bundle の読込に失敗した場合は、古い textarea UI へ黙ってフォールバックせず、編集を無効化して明示エラーを表示する。

### build と生成物

`package.json`、`package-lock.json`、`scripts/` の build スクリプトを追加する。esbuild で Manifest V3 CSP 互換のローカル IIFE bundle を生成し、成果物も `lib/` にコミットする。

#4 の editor bundle と #5 の validation bundle は別 entry point とし、独立に再生成できるようにする。runtime では CDN、`eval`、`new Function` を使わない。

## Issue #4: CodeMirror 6 エディタ

CodeMirror 6 に `@codemirror/lang-yaml` を組み込む。追加機能は次のとおり。

- YAML シンタックスハイライト
- ライト / ダークテーマの自動追従
- 行番号
- `Tab` / `Shift+Tab` による2スペース単位のインデント / アンインデント
- 複数行の一括インデント
- 改行時のオートインデント
- `Ctrl+Enter` / `Cmd+Enter` による描画適用
- readonly と編集ロック状態の表示

外部ストレージ更新、移行、再読込による `setValue` は保存イベントを再発火させない。ユーザー編集だけが200msの保存・検証デバウンスへ入る。

## Issue #1: バッジ文字サイズ

`pages[].fontSize` と `pages[].rulesets[].fontSize` を追加する。未指定または `null` は `ruleset → page → 11` の順で継承する。許容値は1以上の安全な整数だけとし、不正値はエラーにする。

11px を基準に全寸法を比例スケーリングする。

```text
height   = round(fontSize * 18 / 11)
minWidth = height
paddingX = round(fontSize * 5 / 11)
```

整数への丸めには `Math.round` を使う。既定11pxでは現行の `height: 18px`、`min-width: 18px`、`padding: 0 5px` を完全に維持する。上端クリップ判定には計算済みバッジ高さを使い、`BADGE_HEIGHT = 18` の固定判定を廃止する。

解決済み `fontSize` は sidepanel から `APPLY_ANNOTATIONS` へ渡し、content script で再検証する。

## Issue #2: wildcard / regex URL パターン

`pages[].url_pattern_type` を追加し、未指定または `null` は `"wildcard"` とする。許容値は `"wildcard"` と `"regex"` のみ。

wildcard は `*` のみを特殊文字として扱い、`.*` 相当へ展開する。その他の正規表現メタ文字はすべてリテラルへエスケープする。大文字小文字は区別する。

regex は従来どおり JavaScript の正規表現構文としてコンパイルする。不正な構文や不正な type はページ名付きエラーにする。

省略時の既定値変更は、Issue 記載どおり破壊的変更として扱う。保存済み `annotationsYaml` も未指定なら wildcard と解釈し、自動的に旧 regex と推定して変換しない。README に `url_pattern_type: "regex"` の追記方法を記載する。

`DEFAULT_YAML` は `"*"` を使う。旧 `yamlConfig*` からの移行処理は、生成する正規表現ページに `url_pattern_type: "regex"` を明示する。catch-all 判定は `"*"` と移行済み regex の両方を扱う。

## Issue #3: URL 完全一致

照合対象は `normalizeUrlKey` が返すハッシュ除外 URL とし、スキーム、ホスト、ポート、パス、クエリを含む。

regex と wildcard の双方を、`^(?:<compiled pattern>)$` 相当で完全一致へラップする。選択構文や既存の `^...$` を含むパターンも非キャプチャグループで全体アンカー化する。

スキーマ `version` は `"1.0"` のまま維持する。後続パス、異なるクエリ、別URL内への部分出現は一致させず、ハッシュだけが異なる URL は一致させる。

## Issue #5: JSON Schema とリアルタイム診断

### YAML パーサ

#5 で `js-yaml` から `yaml` パッケージへ統一し、値とAST/CST範囲を同じパース結果から取得する。diagnostic と実際の保存・適用が異なるパーサを通る構成にはしない。

移行時の YAML 出力も同じパッケージへ移し、生成後に再診断する。

### JSON Schema

`schema.json` を設定仕様の正本とする。ルート、ページ、ルールセット、ルールの必須キー、型、値域、列挙値、未知キーを定義し、各オブジェクト階層で `additionalProperties: false` を指定する。

Ajv で `allErrors: true` の standalone validator を build 時に生成し、実行時の動的コード生成なしで `lib/` の validation bundle に同梱する。`schema.json` と runtime validator の二重実装は行わない。

### 診断モデル

各診断は次の情報を持つ。

- `severity: "error" | "warning"`
- `from` / `to` の文字オフセット
- 行・列
- メッセージ
- 必要に応じて JSON Pointer / source kind

YAML 構文、JSON Schema、意味検証の結果を1回の編集診断へまとめ、最初の1件で打ち切らない。

### 意味検証と重大度

次を `error` とする。

- regex URL の構文エラー
- 同一ページ内の ruleset 名重複
- 有効ルール0件
- 必須キー、型、値域、enum、未知キーの違反

次を `warning` とし、現行の fallback / skip を維持する。

- 非オブジェクトの rule
- 空または不正な CSS selector
- 不正な color
- 不正な padding

JSON Schema 由来エラーのうち、rule selector/color/padding の既定動作に対応するパスだけは診断パイプラインで warning へ再分類する。

必須キー欠落のように対象ノードがない診断は親オブジェクト範囲へ割り当てる。AST 上の範囲取得に失敗しても診断の `from` / `to` を必ず持たせる。

### UI と保存制御

CodeMirror lint extension を利用して、インライン下線、行番号横のガター、hover tooltip を表示する。エディタ下の summary に行番号付き一覧と件数を表示する。

変更後200msで診断する。同じ入力に対する schema / AST / 意味検証はキャッシュし、保存イベントと lint イベントで二重パースしない。

- 1件以上の `error`: 自動保存と描画適用をブロック
- `warning` のみ: 保存と描画適用を許可

## データフロー

1. adapter がユーザー編集を通知する。
2. 200ms後に位置付き YAML パース、JSON Schema 検証、意味検証を1回実行する。
3. 診断を CodeMirror と summary へ反映する。
4. `error` がなければ既存のストレージ経路で保存する。`warning` は保存を妨げない。
5. 適用時は保留中の保存・検証をflushし、最新の競合状態を確認して解決済みルールセットを content script へ送る。
6. URL 照合は `normalizeUrlKey` 後の完全一致を使う。
7. content script は `fontSize` などのメッセージ値を再検証して、動的寸法を計算・描画する。
8. 外部ストレージ更新と再読込は `emit: false` でeditorへ反映し、自動保存ループを発生させない。

## エラー処理原則

- 保存済み設定の読込失敗時は、既存の再読み込み / 確認付き初期化フローを維持する。
- 空欄や不正YAMLへの編集中のエラーは、最後に正常保存された storage 値を上書きしない。
- storage 競合・失敗を成功表示に変換しない。
- CodeMirror bundle 欠落時は編集無効と明示エラーにする。
- content script で不正なメッセージ値を受け取った場合は描画を開始しない。

## テスト

各 PR では対象機能のテストを先に追加し、その後に実装する。最終的に既存の `gjs tests/run-tests.js` を全件通過させる。

### Issue 別の重点

- **#4:** adapter のget/set/read-only/subscribe、外部setValueによる非再保存、Ctrl/Cmd+Enter、Tab/Shift+Tab、複数行、ロックと競合の回帰
- **#1:** page / ruleset 継承、不正値、11px時の互換寸法、比例寸法、clip判定、sidepanel→content連携
- **#2:** wildcardの0文字以上、`*`、リテラルメタ文字、大小文字区別、regex、不正type、DEFAULT_YAML、旧設定移行
- **#3:** 後続パス/クエリ/部分出現の非一致、ハッシュ同一視、alternation、既存anchor、移行pattern
- **#5:** 未知キー、複数診断、位置範囲、warning-only保存、error保存/適用block、意味検証、生成validator

### build とブラウザ確認

`npm run build` を実行し、コミット済み成果物と再生成結果が一致することを検査する。生成物に runtime `eval` / `new Function` が含まれないことも検査する。

PR作成前に実 Chromium で unpacked extension を読み込み、次を smoke test する。

- CodeMirror の表示、行番号、light / dark テーマ
- インデント / Ctrl+Enter
- lint 波線、gutter、tooltip、summary
- bundle / schema / YAML parser 読込
- console に CSP 違反がないこと

Playwright 等の新しい恒久E2E依存は追加しない。

## 非目標

- 5 Issue の統合ブランチ1本化
- native PR stack
- schema `version` の変更
- #2 の破壊的変更を隠す自動regex推定
- `eval` または remote script に依存する editor / validator
- PR の自動マージ
