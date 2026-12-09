# 末尾スラッシュを許容する URL パターン照合 設計

## 背景

Issue #13。

現在の `url_pattern` は、ハッシュを除いたフル URL に対して完全一致する。したがって、表示 URL が `https://example.com/` で `url_pattern` が `https://example.com` の場合、末尾の `/` だけが異なるため一致しない。

## 目標

- クエリ文字列を持たない URL では、単一の末尾 `/` の有無を同一視する。
- root URL と通常のパス末尾の双方で同じ規則を適用する。
- `url_pattern_type` が `"wildcard"` と `"regex"` のどちらでも同じ規則を適用する。
- pattern 側と照合対象側のどちらに末尾 `/` があっても一致する。
- 既存のページ先頭優先、ハッシュ除外、スキーム・ホスト・クエリ・パスへの完全一致を維持する。

## 非目標

- `http` と `https` を同一視しない。
- クエリ文字列を持つ URL のパス末尾スラッシュを同一視しない。
- `//` のような連続する末尾スラッシュを単一の末尾スラッシュとして扱わない。
- 正規表現パターン文字列そのものを書き換えない。
- URL のホスト名、大文字小文字、デフォルトポートなどを新たに正規化しない。

## 採用方針

`normalizeUrlKey(url)` から得た照合対象 URL はそのまま最初の候補とする。クエリを持たず、末尾がちょうど 1 個の `/` なら、その `/` を除いた候補を追加する。末尾が `/` でなければ、`/` を加えた候補を追加する。`//` で終わる URL には代替候補を作らない。

`findMatchingPage` は各ページについて、コンパイル済みの wildcard / regex 正規表現を候補順に適用する。元の URL だけでなく代替候補も完全一致すれば、そのページを返す。既存のページ配列の走査順は変えない。

この方式は pattern 文字列や正規表現ソースを変更しないため、正規表現の `^`、`$`、選択、文字クラス、エスケープなどを壊さない。pattern 側・URL 側のどちらに `/` がある場合も、照合対象候補の追加だけで対称に処理できる。

## 照合例

| 表示 URL | `url_pattern` | 結果 |
| --- | --- | --- |
| `https://example.com/` | `https://example.com` | 一致 |
| `https://example.com` | `https://example.com/` | 一致 |
| `https://example.com/path/` | `https://example.com/path` | 一致 |
| `https://example.com/path` | `https://example.com/path/` | 一致 |
| `http://example.com/` | `https://example.com` | 不一致 |
| `https://example.com/path/?page=1` | `https://example.com/path?page=1` | 不一致 |
| `https://example.com/path//` | `https://example.com/path/` | 不一致 |
| `https://example.com/path/#section` | `https://example.com/path` | 一致 |

## 実装境界

### `config.js`

`findMatchingPage` 付近に、正規化済み URL から代替候補を返す小さなヘルパーを追加する。既存の `compileUrlPattern` と `normalizeUrlKey` の責務・仕様は維持する。

候補生成規則:

1. `?` を含む場合は元 URL だけを返す。
2. `//` で終わる場合は元 URL だけを返す。
3. 文字列末尾が `/` なら、その `/` を 1 個除いた URL を追加する。
4. 文字列末尾が `/` でなければ、その URL に `/` を 1 個加える。

正規表現の状態は持たないため、同一 RegExp に対する複数候補の判定も安全である。

### `tests/run-tests.js`

既存の URL 照合テスト群に次のケースを追加する。

- root URL と通常パスの末尾 `/` 有無
- wildcard と regex の両照合方式
- pattern 側に `/` がある場合と URL 側に `/` がある場合
- スキーム差、query 付き URL、連続 `//`、後続パスは不一致
- hash は除去後に末尾 `/` の判定を行う
- 複数ページでの先頭一致順序

### `README.md`

`url_pattern` の仕様に、ハッシュ除外 URL への完全一致を維持しつつ、クエリのない URL だけ単一の末尾 `/` の有無を無視することを追記する。クエリ付き URL と連続スラッシュを無視しないことも明記する。

## エラー処理

既存の入力検証と正規表現コンパイルエラー処理を変更しない。候補生成は文字列を入力とする純粋処理で、新しいエラー条件やフォールバックは導入しない。

## 検証

- `gjs tests/run-tests.js`
- Issue #13 の受け入れ条件と README 記述の照合

## GitHub 運用

1. 作成済みの Issue #13 を要件の正として使用する。
2. 最新の `main` から `feat/issue-13-trailing-slash-url-match` で作業する。
3. 失敗テスト、実装、文書を論理的なコミット単位に分ける。
4. 全テストを通して `main` 宛の PR を作成し、PR 本文に `Closes #13` を記載する。
5. PR の自動マージは行わず、レビュー後のマージは人間が行う。
