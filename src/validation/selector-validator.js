import selectorParser from "postcss-selector-parser";

export const MAX_SELECTOR_LENGTH = 4096;
export const MAX_SELECTOR_NESTING_DEPTH = 32;

const ALLOWED_COMBINATORS = new Set([" ", ">", "+", "~"]);

const NON_FUNCTIONAL_PSEUDO_CLASSES = new Set([
  "active",
  "any-link",
  "autofill",
  "blank",
  "buffering",
  "checked",
  "closed",
  "default",
  "defined",
  "disabled",
  "empty",
  "enabled",
  "first-child",
  "first-of-type",
  "focus",
  "focus-visible",
  "focus-within",
  "fullscreen",
  "future",
  "hover",
  "in-range",
  "indeterminate",
  "invalid",
  "last-child",
  "last-of-type",
  "link",
  "local-link",
  "modal",
  "muted",
  "only-child",
  "only-of-type",
  "open",
  "optional",
  "out-of-range",
  "past",
  "paused",
  "picture-in-picture",
  "placeholder-shown",
  "playing",
  "popover-open",
  "read-only",
  "read-write",
  "required",
  "root",
  "scope",
  "seeking",
  "stalled",
  "target",
  "target-within",
  "user-invalid",
  "user-valid",
  "valid",
  "visited",
  "volume-locked",
  "-webkit-autofill",
  "-webkit-any-link",
  "-webkit-full-screen",
]);

const FUNCTIONAL_SELECTOR_LIST_PSEUDOS = new Set(["is", "where", "not", "has"]);
const NTH_OF_SELECTOR_PSEUDOS = new Set(["nth-child", "nth-last-child"]);
const NTH_ONLY_PSEUDOS = new Set(["nth-of-type", "nth-last-of-type"]);
const OTHER_FUNCTIONAL_PSEUDOS = new Set(["lang", "dir", "state"]);

const SINGLE_COLON_LEGACY_PSEUDO_ELEMENTS = new Set([
  "before",
  "after",
  "first-line",
  "first-letter",
]);

const NON_FUNCTIONAL_PSEUDO_ELEMENTS = new Set([
  "after",
  "backdrop",
  "before",
  "cue",
  "file-selector-button",
  "first-letter",
  "first-line",
  "marker",
  "placeholder",
  "selection",
  "target-text",
]);

const FUNCTIONAL_PSEUDO_ELEMENTS = new Set(["part", "slotted", "cue"]);

const ALLOWED_ATTR_OPERATORS = new Set(["=", "~=", "|=", "^=", "$=", "*="]);
const AN_PLUS_B_PATTERN =
  /^(?:odd|even|[+-]?\d+|[+-]?\d*n(?:\s*[+-]\s*\d+)?)$/i;
const IDENT_START_ESCAPE_OR_CHAR = /^(?:\\(?:[0-9a-fA-F]{1,6}\s?|[^\r\n\f0-9a-fA-F])|[a-zA-Z_\u00A0-\uFFFF]|--|-?(?:[a-zA-Z_\u00A0-\uFFFF]|\\))/;
const LANG_RANGE_PATTERN = /^(?:\*|[a-zA-Z0-9*]+(?:-[a-zA-Z0-9*]+)*)$/;

function checkLexicalStructure(raw) {
  let depth = 0;
  let quote = null;
  let escaped = false;
  let bracketStack = [];
  let seenNonWsSinceComma = false;
  let hasComma = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (escaped) {
      escaped = false;
      seenNonWsSinceComma = true;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      seenNonWsSinceComma = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      seenNonWsSinceComma = true;
      continue;
    }
    if (ch === "/" && raw[i + 1] === "*") {
      const endIdx = raw.indexOf("*/", i + 2);
      if (endIdx === -1) {
        return "CSSセレクタ内のコメントが閉じられていません";
      }
      i = endIdx + 1;
      continue;
    }
    if (ch === "(" || ch === "[") {
      depth += 1;
      if (depth > MAX_SELECTOR_NESTING_DEPTH) {
        return `CSSセレクタのネスト深度が上限 (${MAX_SELECTOR_NESTING_DEPTH}) を超えています`;
      }
      bracketStack.push(ch === "(" ? ")" : "]");
      seenNonWsSinceComma = true;
      continue;
    }
    if (ch === ")" || ch === "]") {
      const expected = bracketStack.pop();
      if (expected !== ch) {
        return `CSSセレクタの括弧 "${ch}" が対応していません`;
      }
      depth -= 1;
      seenNonWsSinceComma = true;
      continue;
    }
    if (ch === "," && depth === 0) {
      if (!seenNonWsSinceComma) {
        return "CSSセレクタに先頭・連続したカンマが含まれています";
      }
      hasComma = true;
      seenNonWsSinceComma = false;
      continue;
    }
    if (!/\s/.test(ch)) {
      seenNonWsSinceComma = true;
    }
  }

  if (escaped) {
    return "CSSセレクタの末尾に未完了のエスケープがあります";
  }
  if (quote) {
    return "CSSセレクタ内の文字列クォートが閉じられていません";
  }
  if (bracketStack.length > 0) {
    return "CSSセレクタの括弧が閉じられていません";
  }
  if (hasComma && !seenNonWsSinceComma) {
    return "CSSセレクタの末尾に不要なカンマがあります";
  }
  return null;
}

function isValidCssIdent(value) {
  if (typeof value !== "string" || !value) {
    return false;
  }
  return IDENT_START_ESCAPE_OR_CHAR.test(value);
}

function extractRawFunctionalArg(pseudoNode) {
  const full = pseudoNode.toString();
  const openIdx = full.indexOf("(");
  const closeIdx = full.lastIndexOf(")");
  if (openIdx === -1 || closeIdx <= openIdx) {
    return null;
  }
  return full.slice(openIdx + 1, closeIdx);
}

function validateNthArgument(rawArg, allowOfSelector, context) {
  const trimmed = rawArg.trim();
  if (!trimmed) {
    return "nth 疑似クラスの引数が空です";
  }
  const ofMatch = trimmed.match(/^(.*?)\s+of\s+([\s\S]+)$/i);
  if (ofMatch) {
    if (!allowOfSelector) {
      return "'of <selector>' 構文はこの疑似クラスでは使用できません";
    }
    const expr = ofMatch[1].trim();
    const ofSelector = ofMatch[2].trim();
    if (!AN_PLUS_B_PATTERN.test(expr)) {
      return `不正な An+B 式 "${expr}" です`;
    }
    const subResult = validateSelectorInternal(ofSelector, {
      depth: context.depth + 1,
      inHas: context.inHas,
      allowRelative: false,
      inFunctionalNoPseudoElement: true,
    });
    if (!subResult.valid) {
      return subResult.error;
    }
    return null;
  }
  if (!AN_PLUS_B_PATTERN.test(trimmed)) {
    return `不正な An+B 式 "${trimmed}" です`;
  }
  return null;
}

function validatePseudoNode(node, context) {
  const rawName = String(node.value || "");
  const isDoubleColon = rawName.startsWith("::");
  const name = rawName.replace(/^:+/, "").toLowerCase();
  const hasParens = node.toString().includes("(");

  if (!name) {
    return `空の疑似クラス／疑似要素 "${rawName}" です`;
  }

  if (isDoubleColon) {
    if (context.inFunctionalNoPseudoElement) {
      return `疑似要素 "${rawName}" はこの関数型疑似クラス内では使用できません`;
    }
    if (hasParens) {
      if (!FUNCTIONAL_PSEUDO_ELEMENTS.has(name)) {
        return `未サポートまたは引数不可の疑似要素 "${rawName}(...)" です`;
      }
      const rawArg = extractRawFunctionalArg(node);
      if (rawArg === null || !rawArg.trim()) {
        return `疑似要素 "${rawName}()" の引数が空です`;
      }
      if (name === "slotted") {
        const subResult = validateSelectorInternal(rawArg, {
          depth: context.depth + 1,
          inHas: context.inHas,
          allowRelative: false,
          inFunctionalNoPseudoElement: true,
        });
        if (!subResult.valid) {
          return subResult.error;
        }
      }
      return null;
    }
    if (!NON_FUNCTIONAL_PSEUDO_ELEMENTS.has(name)) {
      return `未サポートの疑似要素 "${rawName}" です`;
    }
    return null;
  }

  // Single colon: legacy pseudo-elements
  if (SINGLE_COLON_LEGACY_PSEUDO_ELEMENTS.has(name)) {
    if (hasParens) {
      return `疑似要素 "${rawName}" には引数を指定できません`;
    }
    if (context.inFunctionalNoPseudoElement) {
      return `疑似要素 "${rawName}" はこの関数型疑似クラス内では使用できません`;
    }
    return null;
  }

  if (hasParens) {
    const rawArg = extractRawFunctionalArg(node);
    if (rawArg === null || !rawArg.trim()) {
      return `関数型疑似クラス "${rawName}()" の引数が空です`;
    }

    if (FUNCTIONAL_SELECTOR_LIST_PSEUDOS.has(name)) {
      if (name === "has" && context.inHas) {
        return ":has() の内部に :has() をネストすることはできません";
      }
      const subResult = validateSelectorInternal(rawArg, {
        depth: context.depth + 1,
        inHas: context.inHas || name === "has",
        allowRelative: name === "has",
        inFunctionalNoPseudoElement: true,
      });
      if (!subResult.valid) {
        return subResult.error;
      }
      return null;
    }

    if (NTH_OF_SELECTOR_PSEUDOS.has(name)) {
      return validateNthArgument(rawArg, true, context);
    }

    if (NTH_ONLY_PSEUDOS.has(name)) {
      return validateNthArgument(rawArg, false, context);
    }

    if (OTHER_FUNCTIONAL_PSEUDOS.has(name)) {
      const trimmed = rawArg.trim();
      if (name === "dir") {
        if (trimmed !== "ltr" && trimmed !== "rtl") {
          return `:dir() には "ltr" または "rtl" を指定してください`;
        }
        return null;
      }
      if (name === "lang") {
        const items = trimmed.split(",").map((part) => part.trim());
        if (items.some((part) => !part)) {
          return ":lang() に空の言語指定が含まれています";
        }
        for (const item of items) {
          const unquoted =
            (item.startsWith('"') && item.endsWith('"')) ||
            (item.startsWith("'") && item.endsWith("'"))
              ? item.slice(1, -1)
              : item;
          if (!unquoted || !LANG_RANGE_PATTERN.test(unquoted)) {
            return `:lang() の引数 "${item}" が不正です`;
          }
        }
        return null;
      }
      if (name === "state") {
        if (!isValidCssIdent(trimmed)) {
          return `:state() の引数 "${trimmed}" が不正です`;
        }
        return null;
      }
    }

    if (NON_FUNCTIONAL_PSEUDO_CLASSES.has(name)) {
      return `疑似クラス "${rawName}" には引数を指定できません`;
    }
    return `未サポートの疑似クラス "${rawName}()" です`;
  }

  // Non-functional single-colon pseudo-class
  if (
    FUNCTIONAL_SELECTOR_LIST_PSEUDOS.has(name) ||
    NTH_OF_SELECTOR_PSEUDOS.has(name) ||
    NTH_ONLY_PSEUDOS.has(name) ||
    OTHER_FUNCTIONAL_PSEUDOS.has(name)
  ) {
    return `関数型疑似クラス "${rawName}" には括弧付き引数が必要です`;
  }
  if (!NON_FUNCTIONAL_PSEUDO_CLASSES.has(name)) {
    return `未サポートの疑似クラス "${rawName}" です`;
  }
  return null;
}

function validateSelectorNodeList(selectorNode, context) {
  const meaningful = selectorNode.nodes.filter((node) => node.type !== "comment");
  if (meaningful.length === 0) {
    return "空のCSSセレクタが含まれています";
  }

  let prevWasCombinator = false;
  for (let i = 0; i < meaningful.length; i += 1) {
    const node = meaningful[i];
    if (node.type === "combinator") {
      const comb = node.value.trim() || " ";
      if (!ALLOWED_COMBINATORS.has(comb)) {
        return `未サポートの結合子 "${node.value}" が含まれています`;
      }
      if (i === 0) {
        if (!context.allowRelative || comb === " ") {
          return `先頭に不正な結合子 "${comb}" があります`;
        }
      }
      if (i === meaningful.length - 1) {
        return `末尾に不正な結合子 "${comb}" があります`;
      }
      if (prevWasCombinator) {
        return `連続した結合子 "${comb}" が含まれています`;
      }
      prevWasCombinator = true;
      continue;
    }

    prevWasCombinator = false;

    switch (node.type) {
      case "tag": {
        if (!isValidCssIdent(node.value)) {
          return `不正な要素セレクタ "${node.value}" です`;
        }
        break;
      }
      case "class": {
        if (!isValidCssIdent(node.value)) {
          return `不正なクラスセレクタ ".${node.value}" です`;
        }
        break;
      }
      case "id": {
        if (!isValidCssIdent(node.value)) {
          return `不正なIDセレクタ "#${node.value}" です`;
        }
        break;
      }
      case "universal":
        break;
      case "attribute": {
        if (!node.attribute || !isValidCssIdent(node.attribute)) {
          return `不正な属性名 "${node.attribute || ""}" です`;
        }
        if (node.operator !== undefined) {
          if (!ALLOWED_ATTR_OPERATORS.has(node.operator)) {
            return `不正な属性演算子 "${node.operator}" です`;
          }
          if (node.value === undefined || node.value === null) {
            return `属性セレクタ "[${node.attribute}${node.operator}]" に値がありません`;
          }
          if (!node.quoted && !isValidCssIdent(node.value)) {
            return `属性セレクタのクォートなし値 "${node.value}" が不正です`;
          }
        }
        if (node.raws && node.raws.insensitiveFlag) {
          const flag = String(node.raws.insensitiveFlag).trim().toLowerCase();
          if (flag && flag !== "i" && flag !== "s") {
            return `不正な属性フラグ "${flag}" です`;
          }
        }
        break;
      }
      case "pseudo": {
        const pseudoError = validatePseudoNode(node, context);
        if (pseudoError) {
          return pseudoError;
        }
        break;
      }
      case "nesting":
        return "ネストセレクタ '&' は単体セレクタでは使用できません";
      default:
        return `未サポートのセレクタトークン "${node.toString()}" です`;
    }
  }
  return null;
}

function validateSelectorInternal(rawSelector, context) {
  if (typeof rawSelector !== "string") {
    return { valid: false, error: "CSSセレクタは文字列で指定してください" };
  }
  const trimmed = rawSelector.trim();
  if (!trimmed) {
    return { valid: false, error: "CSSセレクタが空です" };
  }
  if (trimmed.length > MAX_SELECTOR_LENGTH) {
    return {
      valid: false,
      error: `CSSセレクタが最大文字数 (${MAX_SELECTOR_LENGTH}) を超えています`,
    };
  }
  if (context.depth > MAX_SELECTOR_NESTING_DEPTH) {
    return {
      valid: false,
      error: `CSSセレクタのネスト深度が上限 (${MAX_SELECTOR_NESTING_DEPTH}) を超えています`,
    };
  }

  const lexicalError = checkLexicalStructure(trimmed);
  if (lexicalError) {
    return { valid: false, error: lexicalError };
  }

  let root;
  try {
    root = selectorParser().astSync(trimmed);
  } catch (error) {
    return {
      valid: false,
      error: error && error.message ? error.message : String(error),
    };
  }

  if (!root || !Array.isArray(root.nodes) || root.nodes.length === 0) {
    return { valid: false, error: "空のCSSセレクタリストです" };
  }

  for (const selectorNode of root.nodes) {
    const err = validateSelectorNodeList(selectorNode, context);
    if (err) {
      return { valid: false, error: err };
    }
  }

  return { valid: true, error: null };
}

export function validateCssSelector(selector) {
  return validateSelectorInternal(selector, {
    depth: 0,
    inHas: false,
    allowRelative: false,
    inFunctionalNoPseudoElement: false,
  });
}
