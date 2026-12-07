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

#5 の validation bundle は window と service worker の双方で使える worker-safe IIFE とする。`sidepanel.html` は `config.js` より前に読み込み、`background.js` は `importScripts()` で同じbundleを読み込む。sidepanel と background の双方がYAMLを再検証する信頼境界は維持し、パース結果のキャッシュは各実行コンテキスト内に限定する。

validation bundle に `postcss-selector-parser` を含め、window / service worker 共通の同期selector validatorを提供する。selectorは最大4,096文字、ネスト深度は最大32として検査し、AST構文に加えて Chrome 114 以降で有効なselector機能のdeterministic semantic checkを行う。末尾・連続カンマ、空selector list、未サポートpseudo / pseudo-element、誤ったfunctional pseudo引数などを同じvalidatorでwarningとして返し、その結果をsidepanel / background双方の有効ルール件数と保存判定に使う。

sidepanelでは共有validatorの後にDOM `querySelector` も実行するが、DOM結果は共有predicateとの互換テストだけに使う。共有validatorが有効と判定したselectorをChrome DOMが拒否した場合は、保存をworkerと異なる判定へ分岐させず、ユーザーへ互換性warningを表示すると同時にテストを失敗させてルール更新を促す。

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

外部ストレージ更新、移行、再読込による `setValue` は保存イベントを再発火させない。権威ある外部値への置換時は履歴をリセットして、以前のeditor内容をUndoで復活させない。ユーザー編集だけが200msの保存・検証デバウンスへ入る。

READMEにCodeMirror機能、ローカルbundle再生成手順、CSP方針、更新後のファイル構成を追記する。

## Issue #1: バッジ文字サイズ

`pages[].fontSize` と `pages[].rulesets[].fontSize` を追加する。未指定または `null` は `ruleset → page → 11` の順で継承する。許容値は1以上の安全な整数だけとし、不正値はエラーにする。

設定値 `fontSize` は1以上の安全な整数をすべて受理する。描画前に `effectiveFontSize = Math.min(fontSize, 256)` とし、これを基準に全寸法を比例スケーリングする。256pxを超える入力では設定値を保持するが、CSSへ渡す値は256pxへクランプする。

256px超の入力も保存・適用可能とし、content scriptは適用結果に警告を1件含める。sidepanelはこの警告を既存のwarning領域へ表示し、エラーや適用中断にはしない。

11px を基準に全寸法を比例スケーリングする。

```text
height   = round(effectiveFontSize * 18 / 11)
minWidth = height
paddingX = round(effectiveFontSize * 5 / 11)
```

整数への丸めには `Math.round` を使う。既定11pxでは現行の `height: 18px`、`min-width: 18px`、`padding: 0 5px` を完全に維持する。上端クリップ判定には計算済みバッジ高さを使い、`BADGE_HEIGHT = 18` の固定判定を廃止する。

解決済み `fontSize` は sidepanel から `APPLY_ANNOTATIONS` へ渡し、content script で再検証する。計算済みバッジ高さは各 `trackedAnnotations` item に保持する。

上端がviewport外にある場合は、バッジを枠の内側へ置くだけでは表示位置が保証されない。内側配置時はviewportとの交差部分から相対topを計算し、バッジがviewport内に収まらない場合は非表示にする。ボックスが再び見える位置へ戻ったら `display` を復元する。

READMEの設定例、page/ruleset項目表、バリデーション、256px実効上限と警告を更新する。

## Issue #2: wildcard / regex URL パターン

`pages[].url_pattern_type` を追加し、未指定または `null` は `"wildcard"` とする。許容値は `"wildcard"` と `"regex"` のみ。

wildcard は `*` のみを特殊文字として扱い、`.*` 相当へ展開する。その他の正規表現メタ文字はすべてリテラルへエスケープする。大文字小文字は区別する。

regex は従来どおり JavaScript の正規表現構文としてコンパイルする。不正な構文や不正な type はページ名付きエラーにする。

省略時の既定値変更は、Issue 記載どおり破壊的変更として扱う。保存済み `annotationsYaml` も未指定なら wildcard と解釈し、自動的に旧 regex と推定して変換しない。README に `url_pattern_type: "regex"` の追記方法を記載する。

`DEFAULT_YAML` は `"*"` を使う。旧 `yamlConfig*` からの移行処理は、生成する正規表現ページに `url_pattern_type: "regex"` を明示する。

catch-all 判定は pattern 文字列だけでなく type も参照する。wildcardでは `*` だけを1文字以上含むパターン（`*`、`**` など）をcatch-allとみなし、regexでは `.*`、`^.*$`、`^.*` など既存のcatch-all構文だけを認定する。type省略の `url_pattern: ".*"` はwildcardとして扱い、catch-allではない。

READMEのURLパターン設定例、仕様表、既存regex設定の修正方法、破壊的変更を更新する。

## Issue #3: URL 完全一致

照合対象は `normalizeUrlKey` が返すハッシュ除外 URL とし、スキーム、ホスト、ポート、パス、クエリを含む。

regex と wildcard の双方を、`^(?:<compiled pattern>)$` 相当で完全一致へラップする。選択構文や既存の `^...$` を含むパターンも非キャプチャグループで全体アンカー化する。

スキーマ `version` は `"1.0"` のまま維持する。後続パス、異なるクエリ、別URL内への部分出現は一致させず、ハッシュだけが異なる URL は一致させる。

旧設定移行でURL固有ページを生成するときは、先に移行元URLからハッシュを除き、エスケープ済みURLへ `url_pattern_type: "regex"` を付ける。完全一致のアンカーは共通関数が付与するため、追加の `(?:[?#].*)?` は生成しない。共通旧設定は `"regex"` の `".*"` とする。

READMEにハッシュ除外URLへの完全一致、部分一致からの破壊的変更、`*` や `.*` を使った書き換え例を追記する。

## Issue #5: JSON Schema とリアルタイム診断

### YAML パーサ

#5 で `js-yaml` から `yaml` パッケージへ統一し、値とAST/CST範囲を同じパース結果から取得する。diagnostic と実際の保存・適用が異なるパーサを通る構成にはしない。

単一文書を `parseDocument` で読み、`LineCounter`、`prettyErrors: true`、YAML 1.2、`merge: true`、`customTags: ["timestamp"]` を使用する。timestamp と merge key の既存解釈、重複キーの拒否、単一文書制約を維持し、alias展開は有限の `maxAliasCount`（初期値100）に制限する。`doc.errors` はすべて `error` として処理し、複数文書もエラーにする。`doc.warnings` はwarningとして収集する。`toJS()` はエラー確認後にだけ呼び出す。

移行時の YAML 出力も同じパッケージへ移し、生成後に再診断する。既存のanchor、merge key、timestamp、duplicate key、複数文書、malformed YAMLを差分fixtureとして用い、`js-yaml`との受理結果を移行前後で比較する。

### JSON Schema

`schema.json` を設定仕様の正本とする。ルート、ページ、ルールセット、ルールの必須キー、型、値域、列挙値、未知キーを定義し、各オブジェクト階層で `additionalProperties: false` を指定する。

Ajv で `allErrors: true` の standalone validator を build 時に生成し、実行時の動的コード生成なしで `lib/` の validation bundle に同梱する。`schema.json` と runtime validator の二重実装は行わない。

Ajvのcoercion、default挿入は無効にする。schemaは次の現行互換を明示する。

- `version` は文字列 `"1.0"` と数値 `1` の双方を受理する。
- `startNumber`、`numberingMode`、`rounded`、`fontSize`、`url_pattern_type`、`prefix`、`suffix`、`text`、`color`、`padding` は指定時の `null` に既定 / 継承を適用する。
- `startNumber` は0以上、`fontSize` は1以上とし、双方の最大値を `9007199254740991` とする。
- `padding` は現行どおり有限の0以上の数値だけが有効だが、不正値はwarningへ分類して0へフォールバックする。
- 空・型不正・オブジェクトでない `rules[]` entry、空 / 型不正 / 構文不正のselector、不正color・paddingはschemaで保存全体を拒否せず、意味検証でwarningまたはルール0件時のerrorにする。
- 上記warning対象を除く型・値域違反はschema errorとする。
- `additionalProperties: false` はobjectに適用し、ruleのnon-object entryという既存warning互換ブランチは別に許容する。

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

JSON Schema 由来エラーのうち、rule selector/color/padding の既定動作に対応するパスだけは診断パイプラインでwarningへ再分類する。

必須キー欠落のように対象ノードがない診断は親オブジェクト範囲へ割り当てる。AST 上の範囲取得に失敗しても診断の `from` / `to` を必ず持たせる。

位置mappingはAjv keywordごとに固定する。

- `additionalProperties`: `instancePath` に `params.additionalProperty` をJSON Pointer escapingして追加し、値ではなく未知のkey tokenを下線にする。
- `required`: 欠落したkeyは存在しないため親objectの範囲を使う。
- `type`、`enum`、`minimum`、`maximum`: 該当するvalue tokenを使う。
- `minLength`、`maxLength`、`pattern`: 文字列valueを使い、空文字はkeyを含むscalar pairの範囲へfallbackする。
- `minItems`、`maxItems`: 対象arrayの範囲を使う。
- `const`: 対象valueを使う。
- `anyOf` / `oneOf`: 入力pathに対応するvalueを親範囲として使い、子errorとの重複を排除してユーザー向けmessageを1件へ集約する。
- 未定義keyword: `instancePath` のvalue token、なければ親object、document、先頭1文字の順でfallbackする。
- regex URL、selector、ruleset重複などの意味検証: 該当するscalarまたはname tokenを使う。
- merge / alias由来の値: 参照元anchorかalias tokenのうち現在のJSON Pointerを直接表す方を選び、schema結果と意味検証で同じpath・range・messageの診断は重複排除する。

YAML ASTが不完全な場合も、少なくとも対象の親object、document、先頭1文字の順でfallback範囲を持たせる。非空文書では非zero-width範囲を使う。空文書だけは範囲を作れないため `[0,0]` のpoint diagnosticを例外的に許可し、inline下線なしでgutter・summary・tooltipに表示する。

### UI と保存制御

CodeMirror lint extension を利用して、インライン下線、行番号横のガター、hover tooltip を表示する。エディタ下の summary に行番号付き一覧と件数を表示する。

変更後200msで診断する。同じ入力に対する schema / AST / 意味検証はキャッシュし、保存イベントと lint イベントで二重パースしない。

- 1件以上の `error`: 自動保存と描画適用をブロック
- `warning` のみ: 保存と描画適用を許可

状態制御は次の表に統一する。

| 状態 | editor | 自動保存 | 描画適用 |
| --- | --- | --- | --- |
| storage読込中 / 読込失敗 / 移行確認中 / bundle読込失敗 | readonly | 禁止 | 禁止 |
| 適用・保存などのbusy中 | readonly | busy処理自身のみ | 禁止 |
| 外部YAML競合 | 編集可 | 禁止 | 禁止 |
| 診断errorあり | 編集可 | 禁止 | 禁止 |
| warningのみ / 正常 | 編集可 | 許可 | 許可 |

ボタン、keyboard command、UI表示は同じpredicateを使う。handler側にも再検証を残し、disabled状態だけに依存しない。

READMEに `schema.json`、未知キー・複数診断、error/warningの保存挙動、位置付きエディタ診断、workerとsidepanel双方の再検証、更新後のファイル構成を記載する。

## データフロー

1. adapter がユーザー編集を通知する。
2. 200ms後に位置付き YAML パース、JSON Schema 検証、意味検証を1回実行する。
3. 診断を CodeMirror と summary へ反映する。
4. `error` がなければ既存のストレージ経路で保存する。`warning` は保存を妨げない。
5. background service workerもvalidation bundleとconfig APIで独立再検証してからstorageを更新する。sidepanelでのキャッシュ結果を越えて信頼しない。
6. 適用時は保留中の保存・検証をflushし、最新の競合状態を確認して解決済みルールセットを content script へ送る。
7. URL 照合は `normalizeUrlKey` 後の完全一致を使う。
8. content script は `fontSize` などのメッセージ値を再検証して、動的寸法を計算・描画する。
9. 外部ストレージ更新と再読込は `emit: false` でeditorへ反映し、自動保存ループを発生させない。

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
- **#1:** page / ruleset 継承、不正値、11px時の互換寸法、比例寸法、256pxクランプ警告、viewport外box、clip境界、sidepanel→content連携
- **#2:** wildcardの0文字以上、`*`、リテラルメタ文字、大小文字区別、regex、不正type、DEFAULT_YAML、type-aware catch-all、旧設定移行
- **#3:** 後続パス/クエリ/部分出現の非一致、ハッシュ同一視、alternation、既存anchor、移行pattern
- **#5:** 未知キー、複数診断、key/value別の位置範囲、空文書`[0,0]`、CRLF・Unicode・alias・merge、warning-only保存、error保存/適用block、`startNumber`の最大値・採番overflow、意味検証、生成validator、service workerのbootstrapと全保存経路、共有selector validatorのChrome互換・末尾カンマ・未知pseudo、全selector不正のworker保存拒否、worker/sidepanel保存判定同値、parser差分互換

### build とブラウザ確認

`npm run build` を実行し、コミット済み成果物と再生成結果が一致することを検査する。生成物に runtime `eval` / `new Function` が含まれないことも検査する。

PR作成前に実 Chromium で unpacked extension を読み込み、次を smoke test する。

- CodeMirror の表示、行番号、light / dark テーマ
- インデント / Ctrl+Enter
- lint 波線、gutter、tooltip、summary
- bundle / schema / YAML parser 読込
- editor bundle失敗とstorageが読込できない場合の明示エラー
- 外部 `setValue` 後のUndoで旧内容が復活しないこと
- console に CSP 違反がないこと

Playwright 等の新しい恒久E2E依存は追加しない。

## 非目標

- 5 Issue の統合ブランチ1本化
- native PR stack
- schema `version` の変更
- #2 の破壊的変更を隠す自動regex推定
- `eval` または remote script に依存する editor / validator
- PR の自動マージ
