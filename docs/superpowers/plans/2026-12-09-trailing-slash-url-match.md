# Trailing Slash URL Match Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Issue #13 の URL 照合で、クエリを持たない URL の単一末尾 `/` の有無だけを wildcard / regex の双方で完全一致として扱う。

**Architecture:** `config.js` の `findMatchingPage` は、ハッシュ除去済み URL と必要な場合だけ生成した末尾 `/` 追加・削除候補を、既存ページ順で評価する。既存の pattern コンパイルと正規表現文字列は変更せず、テストで query・連続 `//`・スキーム差・ハッシュ・後続パスの非回帰を固定し、README へ仕様を追記する。

**Tech Stack:** JavaScript (Chrome Extension MV3), `gjs tests/run-tests.js`, GitHub CLI (`gh`)

---

## File Map

- Modify: `tests/run-tests.js`
  - `findMatchingPage` の末尾 `/` 同一視と除外条件を回帰テストする。
- Modify: `config.js`
  - 照合対象 URL の代替候補を生成し、ページ順を保って完全一致する。
- Modify: `README.md`
  - クエリのない URL だけ単一末尾 `/` を同一視する仕様と除外条件を記載する。

## Preconditions

- [ ] 作業ブランチが `feat/issue-13-trailing-slash-url-match` であることを確認する。
- [ ] Issue #13 が `OPEN` であることを `gh issue view 13 --repo toge/webpage-annotator` で確認する。
- [ ] `git fetch origin && git rebase origin/main` を実行し、`git log --oneline origin/main..HEAD` に Issue #13 関連コミットだけがあることを確認する。
- [ ] 既存の未追跡 plan ファイルをステージ・コミットしない。

### Task 1: 末尾スラッシュ照合の失敗テストを追加する

**Files:**
- Modify: `tests/run-tests.js`（`config: wildcard and regex both full-match normalized URL` の直後）

- [ ] **Step 1: wildcard / regex の root・path・除外条件テストを追加する**

既存の `config: wildcard and regex both full-match normalized URL` の終了直後へ次の test を追加する。

```javascript
test("config: single trailing slash is optional without query for wildcard and regex", () => {
  const { config } = createConfigEnv(jsyaml);
  const parsePage = (patternType, pattern, pageName = "末尾スラッシュ") =>
    config.parseAndValidateConfig(
      [
        'version: "1.0"',
        "pages:",
        `  - name: "${pageName}"`,
        `    url_pattern_type: "${patternType}"`,
        `    url_pattern: "${pattern}"`,
        "    rulesets:",
        '      - name: "rs"',
        "        rules:",
        '          - selector: "a"',
      ].join("\n")
    ).pages;

  const cases = [
    ["wildcard", "https://example.com", "https://example.com/", true],
    ["wildcard", "https://example.com/", "https://example.com", true],
    ["wildcard", "https://example.com/path", "https://example.com/path/", true],
    ["wildcard", "https://example.com/path/", "https://example.com/path", true],
    ["regex", "https://example\\\\.com", "https://example.com/", true],
    ["regex", "https://example\\\\.com/", "https://example.com", true],
    ["regex", "https://example\\\\.com/path", "https://example.com/path/", true],
    ["regex", "https://example\\\\.com/path/", "https://example.com/path", true],
    ["wildcard", "https://example.com/path", "http://example.com/path/", false],
    ["wildcard", "https://example.com/path", "https://example.com/path/?page=1", false],
    ["wildcard", "https://example.com/path?page=1", "https://example.com/path/?page=1", false],
    ["regex", "https://example\\\\.com/path\\\\?page=1", "https://example.com/path/?page=1", false],
    ["wildcard", "https://example.com/path/", "https://example.com/path//", false],
    ["wildcard", "https://example.com/path//", "https://example.com/path/", false],
    ["wildcard", "https://example.com/path", "https://example.com/path/more", false],
    ["wildcard", "https://example.com/path", "https://example.com/path/#section", true],
  ];

  for (const [patternType, pattern, url, shouldMatch] of cases) {
    const pages = parsePage(patternType, pattern);
    assertEqual(
      config.findMatchingPage(pages, url) !== null,
      shouldMatch,
      `${patternType} pattern '${pattern}' と URL '${url}' の末尾スラッシュ判定が不正`
    );
  }
});
```

- [ ] **Step 2: ページ先頭優先を失敗する前提でテストする**

同じ test 内の最後に、末尾 `/` の代替候補によって後方ページへ飛ばないことを固定する。

```javascript
  const orderedPages = config.parseAndValidateConfig(
    [
      'version: "1.0"',
      "pages:",
      '  - name: "先頭ページ"',
      '    url_pattern: "https://example.com/ordered"',
      "    rulesets:",
      '      - name: "first"',
      "        rules:",
      '          - selector: "a"',
      '  - name: "後続ページ"',
      '    url_pattern: "https://example.com/ordered/"',
      "    rulesets:",
      '      - name: "second"',
      "        rules:",
      '          - selector: "b"',
    ].join("\n")
  ).pages;
  assertEqual(
    config.findMatchingPage(orderedPages, "https://example.com/ordered/").name,
    "先頭ページ",
    "YAML の先頭にあるページの末尾スラッシュ代替候補が後続ページより優先されるべき"
  );
```

- [ ] **Step 3: 失敗を確認する**

Run: `gjs tests/run-tests.js`

Expected: 新規 test の正の末尾スラッシュケースが FAIL する。query・`//`・後続パスなどの既存完全一致ケースは FAIL を起こさない。

- [ ] **Step 4: RED テストだけをコミットする**

```bash
git add tests/run-tests.js
git commit -m "test: cover optional trailing slash URL matches"
```

### Task 2: 末尾スラッシュ候補による照合を実装する

**Files:**
- Modify: `config.js` (`normalizeUrlKey` / `findMatchingPage` 付近)

- [ ] **Step 1: 候補生成ヘルパーを追加する**

`normalizeUrlKey` の直後に次を追加する。

```javascript
  const getUrlMatchCandidates = (url) => {
    if (url.includes("?") || url.endsWith("//")) {
      return [url];
    }
    const alternateUrl = url.endsWith("/") ? url.slice(0, -1) : `${url}/`;
    return [url, alternateUrl];
  };
```

- [ ] **Step 2: `findMatchingPage` を候補ごとではなくページ順で照合する**

既存の `for` と `test` を次へ置き換える。

```javascript
  const findMatchingPage = (pages, url) => {
    if (!Array.isArray(pages)) {
      return null;
    }
    const targetUrl = normalizeUrlKey(url);
    if (!targetUrl) {
      return null;
    }
    const targetUrls = getUrlMatchCandidates(targetUrl);
    for (const page of pages) {
      if (
        page &&
        page.urlRegex instanceof RegExp &&
        targetUrls.some((candidate) => page.urlRegex.test(candidate))
      ) {
        return page;
      }
    }
    return null;
  };
```

候補を page ループの外でまとめるが、候補ループを page ループの外側にはしない。これにより YAML の先頭ページが後続ページより優先される。

- [ ] **Step 3: helper と実装をテスト前に確認する**

確認観点:

- `http` / `https` の正規表現は変化しない。
- `?` を含む URL は `[url]` だけになる。
- `//` で終わる URL は `[url]` だけになる。
- `#` は `normalizeUrlKey` で除去してから候補生成する。

- [ ] **Step 4: 全テストを実行する**

Run: `gjs tests/run-tests.js`

Expected: `Summary: ... 0 failed`。新規 root / path / pattern 側 / URL 側 / wildcard / regex / hash / query / `//` / 後続 path / ページ順序がすべて通る。

- [ ] **Step 5: 実装をコミットする**

```bash
git add config.js
git commit -m "feat: match URLs with optional trailing slash"
```

### Task 3: README の照合仕様を更新する

**Files:**
- Modify: `README.md`（`url_pattern` / `url_pattern_type` の「ハッシュ除外 URL に対する完全一致」項目）

- [ ] **Step 1: 末尾 `/` の同一視と非対象を追記する**

既存の「ハッシュ除外 URL に対する完全一致」の項目へ、次の意味が失われない文章を追加する。

```markdown
  - **単一の末尾 `/` の有無を無視**: クエリ文字列を持たない URL では、URLまたは `url_pattern` のいずれかにある単一の末尾 `/` の有無を wildcard / regex の双方で同一視します（例: `https://example.com/path` と `https://example.com/path/`）。`http` / `https`、末尾以外のパス、クエリ文字列は引き続き完全一致です。クエリ付き URL（`/path?page=1` と `/path/?page=1`）や、末尾 `//` はこの扱いの対象外です。
```

- [ ] **Step 2: 最終テストを実行する**

Run: `gjs tests/run-tests.js`

Expected: `Summary: ... 0 failed`

- [ ] **Step 3: 文書をコミットする**

```bash
git add README.md
git commit -m "docs: document optional trailing slash URL matching"
```

### Task 4: GitHubへ公開して PR を作成する

**Files:**
- None

- [ ] **Step 1: 差分と作業ツリーを確認する**

```bash
git --no-pager diff origin/main...HEAD
git --no-pager status --short
```

Expected: `origin/main` を基準としたブランチ差分に対象の設計書・計画書・テスト・実装・README だけが含まれ、過去 Issue 用の設計コミットや既存未追跡 plan ファイルは含まれない。

- [ ] **Step 2: ブランチをpushする**

```bash
git push -u origin feat/issue-13-trailing-slash-url-match
```

- [ ] **Step 3: PRを作成する**

```bash
gh pr create --repo toge/webpage-annotator \
  --base main \
  --head feat/issue-13-trailing-slash-url-match \
  --title "feat: URLパターンで単一の末尾スラッシュ有無を許容する" \
  --body $'## Summary\n- wildcard / regex の URL 完全一致で単一の末尾 `/` 有無を同一視\n- クエリ付き URL と末尾 `//` は従来どおり区別\n- README と回帰テストを更新\n\n## Testing\n- `gjs tests/run-tests.js`\n\nCloses #13'
```

- [ ] **Step 4: PR表示内容とCI状態を確認する**

```bash
gh pr view --repo toge/webpage-annotator --json number,url,title,state,baseRefName,headRefName,body,statusCheckRollup
```

Expected: `main` 宛の `OPEN` PR、本文に `Closes #13`、CI が存在すれば成功または進行中、URL をユーザーへ報告する。

## Final Verification Checklist

- [ ] `url_pattern` と照合 URL の両方向で単一末尾 `/` が任意
- [ ] wildcard / regex の双方へ適用
- [ ] `http` / `https` は区別
- [ ] クエリ付き URL の `/path` / `/path/` は不一致
- [ ] 末尾 `//` は単一 `/` と同一視しない
- [ ] hash を除去後に照合する既存仕様を維持
- [ ] YAML の先頭ページ優先を維持
- [ ] `gjs tests/run-tests.js` が 0 failed
- [ ] PRが Issue #13 を `Closes #13` で参照
- [ ] PRを自動マージしない
