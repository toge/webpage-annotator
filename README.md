# Webpage Annotator

YAML 形式で指定した CSS セレクタに一致する DOM 要素へ、枠線と連番バッジをオーバーレイ描画する Google Chrome 拡張機能（Manifest V3）です。

## 主な機能

- **単一 YAML での複数ページ・複数ルールセット管理**: 全ページ共通の 1 つの YAML 定義（`version` / `pages` / `rulesets` / `rules`）を `chrome.storage.local` に自動保存し、URL パターン（`wildcard` デフォルト / `regex` 選択可）ごとに複数の用途別アノテーション（画面構成説明・操作手順説明・操作結果説明など）を管理できます。
- **複数ウィンドウ同期・競合保護**: `background.js` での更新直列化とリビジョン確認、`chrome.storage.onChanged` によるリアルタイム同期により、複数ウィンドウでサイドパネルを開いていても設定やルールセット選択のサイレント上書きを防ぎます。
- **旧設定からの移行・エクスポート対応**: 旧バージョンの URL 単位キー（`yamlConfig` / `yamlConfig:*`）が保存されている場合、起動時に移行確認バナーを表示し、新形式への自動移行または JSON バックアップのエクスポートを明示的に選択できます。
- **ストレージ読込失敗時の誤上書き防止**: 保存済み設定の読み込みに失敗した場合は、既定値で上書きしてしまわないよう編集・適用をロックし、「再読み込み」または確認付きの「既定値で初期化」を要求します。
- **サイドパネルでのルールセット切替**: 現在表示中の URL に一致するページパターン名・選択中ルールセット名を表示し、ドロップダウンからルールセットを切り替えると、既存のアノテーションをクリアして新しいルールセットのアノテーションへ即座に切り替えます。
- **URL ごとの直前選択ルールセット記録**: URL 単位（ハッシュ `#` 以降を除く）で直前に選択したルールセット名を記録し、次回同じ URL を開いた際に復元します。該当ルールセットが削除されていた場合は、先頭のルールセットへ自動的にフォールバックします。
- **CodeMirror 6 ベースの YAML コードエディタとリアルタイム診断**: サイドパネルのエディタで YAML シンタックスハイライト（キー・文字列・数値・真偽値・`null`・コメント・リスト記号 `-`）、行番号表示、`Tab` / `Shift+Tab` によるスペース 2 文字単位のインデント／アンインデント（単一行・複数行選択対応）、`Enter` 改行時のオートインデント維持に加え、`schema.json` に基づくリアルタイムバリデーション（波線下線・ガターアイコン・ホバー詳細・エディタ下の行番号付き診断サマリー）を利用できます。
- **ショートカットキー対応**: エディタ内で `Ctrl+Enter`（macOS は `Cmd+Enter`）を押して描画を適用できます。
- **スクロール・リサイズ追従**: ウィンドウのリサイズやスクロール（ネストされたスクロールコンテナを含む）に合わせてオーバーレイ位置をリアルタイムに追従します。
- **重複・非表示要素の自動除外**:
  - 複数のルールに重複して一致する要素は、先頭に記述されたルールを優先して 1 回のみ描画します。
  - `display: none` の要素や、描画サイズが 0（幅または高さが 0 以下）の要素は自動的にスキップします。
- **バッジ位置の自動調整**: 連番バッジは通常、枠線の左上外側に表示されます。要素が画面上端に近く外側へはみ出す場合は、自動的に枠線の左上内側へ配置を切り替えます。
- **非破壊オーバーレイ**: オーバーレイには `pointer-events: none` を設定しているため、ページ本来のレイアウトやクリック操作を妨げません。
- **ライト / ダークモード対応**: サイドパネル UI および YAML コードエディタの配色はブラウザ・OS の配色設定（`prefers-color-scheme`）に自動で追従します。

## 動作要件

- Google Chrome 114 以降（Manifest V3 および Side Panel API 対応ブラウザ）

## インストール方法

1. このリポジトリをクローンまたはダウンロードします。
   ```bash
   git clone https://github.com/toge/webpage-annotator.git
   ```
2. Google Chrome のアドレスバーに `chrome://extensions` と入力して拡張機能ページを開きます。
3. 右上の **「デベロッパー モード」** をオンにします。
4. 左上に表示される **「パッケージ化されていない拡張機能を読み込む」** をクリックし、本リポジトリのルートディレクトリ（`manifest.json` が含まれるフォルダ）を選択します。

## 使い方

1. ツールバーの **Webpage Annotator** アイコンをクリックしてサイドパネルを開きます。
2. **「YAML設定」** エディタに `version` と `pages`（各ページの `url_pattern` および複数の `rulesets`）を記述します（初回起動時はサンプル設定が入力されています）。
3. 現在のタブ URL に一致する **ページパターン** と **選択中ルール** がサイドパネル上部に表示されます。
4. **「描画適用」** ボタンをクリックするか、エディタ内で `Ctrl+Enter`（macOS は `Cmd+Enter`）を押すと、選択中のルールセットに従ってアクティブなタブへ枠線とバッジが描画されます。
5. サイドパネル上部の **「ルールセット選択」** ドロップダウンを切り替えると、現在のオーバーレイをクリアして選択したルールセットのオーバーレイへ即座に切り替わり、その URL での直前選択として記憶されます。
6. オーバーレイを消去したい場合は **「クリア」** ボタンをクリックします。

## YAML 設定仕様

ルートに `version` と `pages` 配列を持つオブジェクト形式で記述します。

### 設定例

```yaml
version: "1.0"
pages:
  - name: "area定義一覧ページ"
    url_pattern: "http://*/area" # url_pattern_type 省略時は wildcard（* のみが任意文字列に一致）
    startNumber: 5 # 省略時は 1 から採番（ruleset 側で個別上書き可）
    numberingMode: "perRule" # "global"（省略時）または "perRule"（ruleset 側で個別上書き可）
    rounded: true # true: 角丸枠 / false（省略時）: 直角枠（ruleset 側で個別上書き可）
    fontSize: 12 # バッジ文字サイズ（px、1以上の安全な整数。省略時は 11、ruleset 側で個別上書き可）
    rulesets:
      - name: "画面構成説明"
        rules:
          - selector: "#ContentWrapper form > fieldset > span > button"
            color: "#FF3B30"
            padding: 5
            text: "あああああ" # 採番の代わりに固定テキストを表示（採番カウンタは進めない）
          - selector: "img"
            color: "#00AA99"
            padding: 5
            prefix: "img-"
      - name: "操作手順説明"
        startNumber: 1
        numberingMode: "global"
        fontSize: 18 # 親 page の fontSize を個別上書き
        rules:
          - selector: "form button"
            color: "#00AA99"
            padding: 5
            prefix: "手順-"
  - name: "正規表現で指定するページ"
    url_pattern_type: "regex" # 明示指定時のみ JavaScript 正規表現として解釈
    url_pattern: "https://example\\.com/(area|zone)/[0-9]+"
    rulesets:
      - name: "共通"
        rules:
          - selector: "button"
```

### ルート項目

| キー | 必須 | 型 | デフォルト値 | 説明 |
| --- | --- | --- | --- | --- |
| `version` | 必須 | 文字列（推奨）または数値 `1` | なし | スキーマバージョン（推奨表記 `"1.0"`。YAML のクォートなし `1.0` も `"1.0"` として受理） |
| `pages` | 必須 | 配列 | なし | ページ定義の配列（1 件以上必須） |

### ページ項目（`pages[]`）

| キー | 必須 | 型 | デフォルト値 | 説明 |
| --- | --- | --- | --- | --- |
| `name` | 必須 | 文字列 | なし | サイドパネルに表示するページパターン名（空でない文字列） |
| `url_pattern` | 必須 | 文字列 | なし | 現在のタブのハッシュ（`#` 以降）を除いたフル URL（スキーム・ホスト・ポート・パス・クエリ）と**完全一致**で照合するパターン（`url_pattern_type` に従って解釈。複数一致時は先頭ページ優先） |
| `url_pattern_type` | 任意 | 文字列 | `"wildcard"` | `url_pattern` の照合方式（`"wildcard"` または `"regex"`。未指定・`null` 時は `"wildcard"`） |
| `startNumber` | 任意 | 整数 | `1` | ページ内の既定開始番号（`0` 以上の安全な整数） |
| `numberingMode` | 任意 | 文字列 | `"global"` | ページ内の既定採番方式（`"global"`: 全体採番、`"perRule"`: ルールごとに採番） |
| `rounded` | 任意 | 真偽値 | `false` | ページ内の既定枠線角丸設定（`true`: 角丸、`false`: 直角） |
| `fontSize` | 任意 | 整数 | `11` | ページ内の既定バッジ文字サイズ（単位: px、`1` 以上の安全な整数。描画時の実効上限は `256px`） |
| `rulesets` | 必須 | 配列 | なし | 名前付きルールセットの配列（1 件以上必須） |

### ルールセット項目（`pages[].rulesets[]`）

| キー | 必須 | 型 | デフォルト値 | 説明 |
| --- | --- | --- | --- | --- |
| `name` | 必須 | 文字列 | なし | ドロップダウンに表示するルールセット名（空でない文字列、同一ページ内で一意） |
| `startNumber` | 任意 | 整数 | 親 `page` の値 | 開始番号の個別上書き（未指定 / `null` 時は親 `page` の値を継承） |
| `numberingMode` | 任意 | 文字列 | 親 `page` の値 | 採番方式の個別上書き（未指定 / `null` 時は親 `page` の値を継承） |
| `rounded` | 任意 | 真偽値 | 親 `page` の値 | 角丸設定の個別上書き（未指定 / `null` 時は親 `page` の値を継承） |
| `fontSize` | 任意 | 整数 | 親 `page` の値 | バッジ文字サイズの個別上書き（`1` 以上の安全な整数。未指定 / `null` 時は親 `page` の値を継承） |
| `rules` | 必須 | 配列 | なし | 描画ルールの配列（有効なルールが 1 件以上必須） |

### ルール項目（`pages[].rulesets[].rules[]`）

| キー | 必須 | 型 | デフォルト値 | 説明 |
| --- | --- | --- | --- | --- |
| `selector` | 必須 | 文字列 | なし | 描画対象を指定する CSS セレクタ |
| `color` | 任意 | 文字列 | `"#FF3B30"` | 枠線とバッジ背景の色（HEX、RGB、色名など有効な CSS カラー） |
| `padding` | 任意 | 数値 | `0` | 対象要素の外側へ広げる余白（単位: px、0 以上の数値） |
| `prefix` | 任意 | 文字列 | `""` | 連番の前に付与する接頭辞（前後空白を保持、`text` 指定時は未使用） |
| `suffix` | 任意 | 文字列 | `""` | 連番の後ろに付与する接尾辞（前後空白を保持、`text` 指定時は未使用） |
| `text` | 任意 | 文字列 | なし（`null`） | 採番の代わりに表示する固定テキスト（1 文字以上の文字列指定時に優先・前後空白を保持。未指定・`null`・空文字列 `""` は採番を行い、有効時は採番カウンタを増やさない） |

### バリデーションとエラー時の挙動

- **JSON Schema 正本（`schema.json`）と複数診断の同時検出**:
  - リポジトリルートの [`schema.json`](schema.json) を設定仕様の正本とし、ビルド時に Ajv の standalone validator を生成してローカルバンドル（`lib/validation.bundle.js`）へ同梱しています。
  - YAML 編集後 200ms のデバウンスで **① YAML 構文（`yaml` パッケージの AST / `LineCounter`）② JSON Schema ③ 意味検証（正規表現構文・ルールセット名重複・共有 CSS セレクタ検証・不正色 / `padding`・有効ルール 0 件）** を一括実行し、最初の 1 件で打ち切らず複数のエラー・警告を行・列位置付きで同時に収集します。
  - 各オブジェクト階層（ルート・`pages[]`・`rulesets[]`・`rules[]` オブジェクト）に `additionalProperties: false` を設定しているため、`pading` や `rouned` のような **スキーマ未定義のキー（タイポ等）はエラーとして検出** され、該当キーへ下線表示されます。
  - エディタ内には `@codemirror/lint` によるエラー／警告のインライン下線・左端ガターマーカー・ホバーツールチップを表示し、エディタ下部のサマリー領域にも件数および `行:列` 付きの一覧を表示します（空文書の場合は `[0, 0]` のポイント診断としてガター・サマリーへ表示）。
  - **保存・描画適用制御**: 1 件以上の `error` がある間は自動保存および描画適用をブロックし、直前に正常保存されたストレージ値を保護します。`warning` のみの場合は保存・描画適用を許可します。
  - **Service Worker とサイドパネル双方の独立検証**: `background.js`（Service Worker）と `sidepanel.js` の双方が同一の worker-safe バンドル（`lib/validation.bundle.js`、共有 CSS セレクタ検証含む）を使って独立に再検証を行うため、保存判定が一致します。
- YAML の構文エラー（重複キー・複数ドキュメント・過剰な alias 展開含む）、`version` が `"1.0"`（または数値 `1`）以外の場合、`pages` / `rulesets` / `rules` の必須・型違反、スキーマ未定義キー、`url_pattern_type` の不正な型・値（`"wildcard"` / `"regex"` 以外）、`url_pattern_type: "regex"` 指定時の不正な正規表現、同一ページ内でのルールセット名重複、`startNumber` / `numberingMode` / `rounded` / `fontSize` / `prefix` / `suffix` / `text` の不正な型・値、または有効ルール 0 件の場合はエラーとして処理を中断します。
- `url_pattern` / `url_pattern_type` の詳細仕様と破壊的変更:
  - **ハッシュ除外 URL に対する完全一致**: 照合対象は現在のタブ URL からハッシュ（`#` 以降）を除いた URL（スキーム・ホスト・ポート・パス・クエリを含む）であり、パターン全体が先頭から末尾まで一致する場合のみマッチします（内部的に `^(?:<compiled pattern>)$` でアンカー化されます）。ハッシュのみ異なる URL（例: `/area#a` と `/area#b`）は同一 URL として一致し、後続パス（`/area/detail`）・異なるクエリ（`?page=2`）・別 URL のクエリ値内への部分出現（`?next=https://example.com/area`）には誤マッチしません。
  - **単一の末尾 `/` の有無を無視**: クエリ文字列を持たない URL では、URLまたは `url_pattern` のいずれかにある単一の末尾 `/` の有無を wildcard / regex の双方で同一視します（例: `https://example.com/path` と `https://example.com/path/`）。`http` / `https`、末尾以外のパス、クエリ文字列は引き続き完全一致です。クエリ付き URL（`/path?page=1` と `/path/?page=1`）や、末尾 `//` はこの扱いの対象外です。
  - **`"wildcard"`（既定値 / 未指定・`null` 時）**: `*` のみを特殊文字として扱い、`/` を含む 0 文字以上の任意文字列（正規表現の `.*` 相当）に一致します。`.` や `?` を含むその他の正規表現メタ文字（`. ? + ^ $ ( ) [ ] { } | \`）はすべてリテラル文字として自動エスケープされ、大文字・小文字を区別します。全 URL 一致には `url_pattern: "*"` を使用してください。
  - **`"regex"`**: `url_pattern` を JavaScript の正規表現構文として解釈し、全体を非キャプチャグループ付きで完全一致アンカー化します（`https://a\.example/.*|https://b\.example/.*` のような選択構文や `^...$` 付きパターンでも全体一致として機能します）。全 URL 一致には `url_pattern_type: "regex"` と `url_pattern: ".*"` を指定してください。
  - **破壊的変更（部分一致・旧正規表現既定からの移行）**:
    - 従来の部分一致からハッシュ除外 URL への完全一致へ変更されました（スキーマ `version` は `"1.0"` のまま維持します）。たとえば `http://*/area` は `/area/detail` や `/area?page=1` に一致しなくなるため、前方一致や配下ページを含めたい場合は `http://*/area*`（wildcard）や `http://.*/area.*`（`url_pattern_type: "regex"`）のように明示的に書き換えてください。
    - `url_pattern_type` 省略時のデフォルトは従来の正規表現から `"wildcard"` へ変更されました。保存済みの `annotationsYaml` についても未指定時は `"wildcard"` として解釈され、自動的に旧正規表現へ変換は行いません。既存の正規表現設定をそのまま使う場合は該当ページへ `url_pattern_type: "regex"` を追記するか、ワイルドカード表記へ書き換えてください。
    - 旧形式（`yamlConfig*`）からの自動移行で生成される URL 固有ページは、移行元 URL からハッシュを除いてエスケープしたパターンに `url_pattern_type: "regex"` を明示出力します（完全一致アンカーは共通処理で付与されます）。共通旧設定（`yamlConfig`）は `url_pattern_type: "regex"`・`url_pattern: ".*"` として生成されます。
- `fontSize` は `1` 以上の安全な整数（px 単位）のみを受理します（文字列・小数・`0` 以下・真偽値・配列・オブジェクト・安全整数上限超はエラー）。未指定または `null` の場合は `ruleset` → `page` → 既定値 `11` の順で継承します。
- バッジの高さ・最小幅・左右余白および画面上端での内側 / 外側配置判定は `fontSize` に連動して自動調整されます（既定 `11` 指定時は従来どおり `height: 18px`、`min-width: 18px`、`padding: 0 5px` を維持します）。`256` を超える有効な整数が指定された場合も設定の保存・描画適用はブロックせず、入力値を保持したまま描画時は実効 `256px` へクランプし、警告領域に実効 `256px` で描画した旨の警告を 1 件表示します。
- `prefix` / `suffix` / `text` などの必須型検証は `selector` 検証より先に実行されるため、不正な `selector` を含むルールであっても型違反は見逃されずエラーとなります。
- 個別ルール内の不正な CSS セレクタやオブジェクトでないエントリは警告を記録してスキップし、残りの有効なルールを適用します。
- `color` は文字列のみ、`padding` は 0 以上の有限数値のみを受理します（配列・真偽値・数値文字列などの暗黙変換は行いません）。型不正・不正な色・負数が指定された場合は、警告を記録したうえでデフォルト値（`#FF3B30` / `0`）を使用します。
- 警告はルールセット単位で管理され、エラー領域とは分離された警告領域に適用対象ルールセット固有の警告のみが表示されます。ストレージ保存に失敗した場合は描画適用を中断し、エラー表示を維持します。

## 旧バージョン設定（`yamlConfig*`）からの移行

本バージョンでは、従来の URL 単位の個別 YAML 保存（`yamlConfig` / `yamlConfig:<URL>`）から、単一 YAML（`annotationsYaml`）＋ URL 別選択ルールセット（`selectedRulesets`）へストレージスキーマを変更しています。

旧バージョンの設定が `chrome.storage.local` に存在し、新形式の設定が未保存の状態でサイドパネルを開くと、既定値で上書きせずに **移行確認バナー** を表示します。

1. **旧設定をエクスポート**: 既存の `yamlConfig*` 生データを JSON ファイル（`webpage-annotator-legacy-backup.json`）としてバックアップ保存できます。
2. **新形式へ自動移行**: 既存の URL ごとの設定および共通設定を、新形式の `version: "1.0"` / `pages` / `rulesets` 構造へ自動変換して保存します（変換できないエントリがある場合は警告で通知し、元の旧キーは削除せず保持します）。
3. **移行せず既定値で開始**: 自動移行を行わず既定テンプレートで開始します（この場合も元の旧キーは削除せず保持します）。

## 動作確認用ページ

リポジトリ内の [`test.html`](test.html) を使って、以下の動作を確認できます。

- 画面上端付近の要素におけるバッジの内側配置切り替え
- 複数ルールに重複マッチする要素の 1 回描画
- `display: none`・親要素が非表示・幅 0・高さ 0 要素のスキップ
- ウィンドウリサイズ時の右寄せ要素への追従

> **Note:** `test.html` を `file://` URL で直接開いて確認する場合は、`chrome://extensions` から Webpage Annotator の **「詳細」** を開き、**「ファイルの URL へのアクセスを許可する」** を有効にしてください。

## 使用している権限

| 権限 | 用途 |
| --- | --- |
| `sidePanel` | サイドパネル UI の表示およびツールバーアイコンクリックでの開閉 |
| `activeTab` | 現在アクティブなタブの取得 |
| `scripting` | 対象タブへのオーバーレイ描画スクリプト（`content.js`）の動的注入 |
| `storage` | 単一 YAML 設定および URL 別直前選択ルールセットのローカル保存・復元（`chrome.storage.local`） |
| `webNavigation` | メインフレームのページ遷移・再読み込みを検知し、古いタブへの適用/クリアを防止 |
| `<all_urls>` | 任意の Web ページ上へのオーバーレイ描画 |

## 制限事項

- `chrome://` ページや Chrome ウェブストアなど、Chrome のセキュリティ仕様によりスクリプト注入が禁止されているページでは動作しません。

## 開発・ビルド・テスト手順

ビルド済みバンドル（`lib/sidepanel-editor.bundle.js` および `lib/validation.bundle.js`）はリポジトリにコミットされているため、拡張機能をそのまま読み込んで利用する場合はビルド不要です。エディタ関連のソースコード（`src/editor/`）、バリデーション関連ソース（`src/validation/`）、または `schema.json` を変更した場合は、以下の手順でローカルバンドルを再生成してください。

### ローカルバンドルの再生成

```bash
npm install
npm run build
# 個別ビルドも可能:
# npm run build:editor
# npm run build:validation
```

- `scripts/build-sidepanel-editor.mjs` が `esbuild` を用いて `src/editor/codemirror-editor.js` を単一の IIFE バンドル `lib/sidepanel-editor.bundle.js` へ出力します。
- `scripts/build-validation.mjs` が `schema.json` から Ajv の standalone validator を生成し、`yaml` パッケージおよび `postcss-selector-parser` ベースの共有 CSS セレクタ検証と合わせて worker-safe IIFE バンドル `lib/validation.bundle.js` へ出力します。
- 生成物 `lib/sidepanel-editor.bundle.js` および `lib/validation.bundle.js` はコミット管理対象です（`npm run build && git diff --exit-code -- lib/sidepanel-editor.bundle.js lib/validation.bundle.js` で再生成差分が残らないことを確認してください）。
- **Manifest V3 CSP 方針**: 外部 CDN からの読み込み、インラインスクリプト、`eval` / `new Function`、および `eval` 系 sourcemap は一切使用せず、ローカルスクリプトのみで完結する構成を維持しています（両ビルドスクリプトとも `eval()` / `new Function()` 混入チェックを自動実行します）。

### 自動テストの実行

```bash
gjs tests/run-tests.js
# または npm test
```

## ファイル構成

```text
.
├── manifest.json                         # Chrome 拡張機能マニフェスト（Manifest V3）
├── schema.json                           # Webpage Annotator YAML 設定の JSON Schema 正本
├── package.json                          # CodeMirror 6 / yaml / Ajv / esbuild 依存定義とビルド・テストスクリプト
├── package-lock.json                     # npm 依存ロックファイル
├── background.js                         # サイドパネル制御およびストレージ更新直列化・独立再検証 Service Worker
├── sidepanel.html                        # サイドパネル UI の HTML / CSS（CodeMirror コンテナ・診断サマリー配置）
├── config.js                             # 設定・診断・URL 照合・旧設定移行の公開ファサード（src/config/* を統合）
├── sidepanel.js                          # サイドパネルのエントリポイント・操作ワークフロー制御（src/sidepanel/* を統合）
├── content.js                            # オーバーレイ（枠線・連番バッジ）描画・位置追従・クリア処理
├── scripts/
│   ├── build-sidepanel-editor.mjs        # esbuild によるエディタローカルバンドル生成スクリプト
│   └── build-validation.mjs              # Ajv standalone + YAML + セレクタ検証のローカルバンドル生成スクリプト
├── src/
│   ├── storage-utils.js                  # storage key/正規化/legacy 抽出など background・sidepanel・config 共通ユーティリティ
│   ├── config/
│   │   ├── yaml-ast.js                   # JSON Pointer / YAML AST の行・列・範囲解決ユーティリティ
│   │   ├── url-matching.js               # wildcard / regex URL パターン照合・正規化・ルールセット解決
│   │   ├── schema-diagnostics.js         # JSON Schema (Ajv) エラーの日本語化・診断マッピング
│   │   ├── diagnostics.js                # YAML 構文・スキーマ・意味検証・色検証・診断キャッシュ
│   │   └── legacy-migration.js           # 旧形式（yamlConfig*）のエクスポート・新形式への自動移行
│   ├── sidepanel/
│   │   ├── state.js                      # サイドパネル状態管理・編集/適用可否判定・操作ロック
│   │   ├── ui.js                         # DOM 操作・バナー表示・診断サマリー描画・エディタ初期化
│   │   ├── storage-broker-client.js      # background ブローカー通信・直列化キュー・自己更新追跡・fail-closed フォールバック
│   │   ├── tab-controller.js             # アクティブタブ取得・遷移/再読み込み検知・content.js 注入と通信
│   │   ├── storage-sync.js               # YAML/選択状態保存・競合検出・デバウンス保存・storage.onChanged 同期
│   │   └── recovery-migration-actions.js # 読込リカバリ・旧設定移行/エクスポート・競合解決のユーザー操作ハンドラ
│   ├── editor/
│   │   ├── codemirror-editor.js          # CodeMirror 6 構成（YAML ハイライト・lint・テーマ・キーマップ）とバンドルエントリ
│   │   ├── yaml-editor-adapter.js        # 本番用 YamlEditorAdapter 実装
│   │   └── textarea-editor-adapter.js    # 非ブラウザ / gjs テスト用エディタアダプタ実装
│   └── validation/
│       ├── selector-validator.js         # window / Service Worker 共通の同期 CSS セレクタ検証器
│       └── validation-bundle-entry.js    # worker-safe バリデーションバンドルのエントリポイント
├── lib/
│   ├── js-yaml.min.js                    # 旧パーサ互換テスト参照用
│   ├── sidepanel-editor.bundle.js        # CodeMirror 6 + lint + YAML 言語モードのローカルバンドル（コミット管理対象）
│   └── validation.bundle.js              # Ajv standalone + yaml + セレクタ検証のローカルバンドル（コミット管理対象）
├── tests/
│   └── run-tests.js                      # 自動テストスイート（gjs）
└── test.html                             # 動作確認用サンプルページ
```

## ライセンス

このプロジェクトは [MIT License](LICENSE) のもとで公開されています。
