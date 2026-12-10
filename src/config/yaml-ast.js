"use strict";

(() => {
  const escapeJsonPointerSegment = (segment) =>
    String(segment).replace(/~/g, "~0").replace(/\//g, "~1");

  const decodeJsonPointer = (pointer) => {
    if (typeof pointer !== "string" || pointer === "" || pointer === "/") {
      return [];
    }
    return pointer
      .replace(/^\//, "")
      .split("/")
      .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  };

  const buildJsonPointer = (segments) =>
    segments.length === 0 ? "" : `/${segments.map(escapeJsonPointerSegment).join("/")}`;

  const getNodeRangePair = (node) => {
    if (!node || !Array.isArray(node.range) || node.range.length < 2) {
      return null;
    }
    const start = node.range[0];
    const end = node.range[1];
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      return null;
    }
    return [start, end];
  };

  const getPairRange = (pair) => {
    if (!pair) {
      return null;
    }
    const keyRange = getNodeRangePair(pair.key);
    const valRange = getNodeRangePair(pair.value);
    if (keyRange && valRange) {
      return [keyRange[0], Math.max(keyRange[1], valRange[1])];
    }
    return keyRange || valRange || null;
  };

  const getLineCol = (lineCounter, offset, yamlText) => {
    if (lineCounter && typeof lineCounter.linePos === "function") {
      try {
        const clamped = Math.max(0, Math.min(offset, yamlText.length));
        const pos = lineCounter.linePos(clamped);
        if (pos && Number.isFinite(pos.line) && Number.isFinite(pos.col)) {
          return { line: pos.line, col: pos.col };
        }
      } catch (_err) {
        // fall through to manual computation
      }
    }
    let line = 1;
    let col = 1;
    const limit = Math.max(0, Math.min(offset, yamlText.length));
    for (let i = 0; i < limit; i += 1) {
      if (yamlText[i] === "\n") {
        line += 1;
        col = 1;
      } else {
        col += 1;
      }
    }
    return { line, col };
  };

  const normalizeRange = (rawRange, yamlText, lineCounter, { allowEmptyPoint = false } = {}) => {
    const length = typeof yamlText === "string" ? yamlText.length : 0;
    if (length === 0) {
      return { from: 0, to: 0, line: 1, col: 1 };
    }
    let from = 0;
    let to = Math.min(1, length);
    if (Array.isArray(rawRange) && rawRange.length >= 2) {
      const rawStart = Number.isFinite(rawRange[0]) ? rawRange[0] : 0;
      const rawEnd = Number.isFinite(rawRange[1]) ? rawRange[1] : rawStart;
      from = Math.max(0, Math.min(rawStart, length));
      to = Math.max(from, Math.min(rawEnd, length));
    }
    if (!allowEmptyPoint && to <= from) {
      if (from < length) {
        to = from + 1;
      } else {
        from = Math.max(0, length - 1);
        to = length;
      }
    }
    const { line, col } = getLineCol(lineCounter, from, yamlText);
    return { from, to, line, col };
  };

  const findPairInMap = (mapNode, key, doc, yamlApi, visited = new Set()) => {
    if (!mapNode || !yamlApi.isMap(mapNode) || !Array.isArray(mapNode.items)) {
      return null;
    }
    if (visited.has(mapNode)) {
      return null;
    }
    visited.add(mapNode);

    const mergePairs = [];
    for (const pair of mapNode.items) {
      if (!yamlApi.isPair(pair)) {
        continue;
      }
      const keyVal = yamlApi.isScalar(pair.key) ? String(pair.key.value) : null;
      if (keyVal === "<<") {
        mergePairs.push(pair);
        continue;
      }
      if (keyVal === key) {
        return { pair, viaMerge: false, aliasNode: null };
      }
    }

    // Search merged maps (<<: *anchor or <<: [*a, *b])
    for (const mergePair of mergePairs) {
      const val = mergePair.value;
      const candidates = yamlApi.isSeq(val) ? val.items : [val];
      for (const candidate of candidates) {
        let target = candidate;
        let aliasNode = null;
        if (yamlApi.isAlias(candidate) && typeof candidate.resolve === "function") {
          aliasNode = candidate;
          target = candidate.resolve(doc);
        }
        if (yamlApi.isMap(target)) {
          const found = findPairInMap(target, key, doc, yamlApi, visited);
          if (found) {
            return {
              pair: found.pair,
              viaMerge: true,
              aliasNode: found.aliasNode || aliasNode || mergePair.key,
            };
          }
        }
      }
    }
    return null;
  };

  const resolveAstTarget = (doc, instancePath, yamlApi) => {
    if (!doc || !doc.contents) {
      return {
        node: null,
        pair: null,
        parentNode: null,
        aliasNode: null,
      };
    }

    const tokens = decodeJsonPointer(instancePath);
    let current = doc.contents;
    let parentNode = null;
    let currentPair = null;
    let aliasNode = null;

    const unwrapAlias = (node) => {
      let cur = node;
      let seenAlias = null;
      let guard = 0;
      while (cur && yamlApi.isAlias(cur) && typeof cur.resolve === "function" && guard < 32) {
        if (!seenAlias) {
          seenAlias = cur;
        }
        cur = cur.resolve(doc);
        guard += 1;
      }
      return { resolved: cur, alias: seenAlias };
    };

    for (const token of tokens) {
      const { resolved, alias } = unwrapAlias(current);
      if (alias && !aliasNode) {
        aliasNode = alias;
      }
      parentNode = resolved || current;
      currentPair = null;

      if (yamlApi.isMap(resolved)) {
        const found = findPairInMap(resolved, token, doc, yamlApi);
        if (!found) {
          return {
            node: null,
            pair: null,
            parentNode: resolved,
            aliasNode: aliasNode || null,
          };
        }
        currentPair = found.pair;
        if (found.aliasNode) {
          aliasNode = found.aliasNode;
        }
        current = found.pair.value;
      } else if (yamlApi.isSeq(resolved) && Array.isArray(resolved.items)) {
        const index = Number(token);
        if (!Number.isInteger(index) || index < 0 || index >= resolved.items.length) {
          return {
            node: null,
            pair: null,
            parentNode: resolved,
            aliasNode: aliasNode || null,
          };
        }
        current = resolved.items[index];
      } else {
        return {
          node: null,
          pair: null,
          parentNode: resolved || parentNode,
          aliasNode: aliasNode || null,
        };
      }
    }

    const finalUnwrap = unwrapAlias(current);
    return {
      node: current,
      resolvedNode: finalUnwrap.resolved,
      pair: currentPair,
      parentNode,
      aliasNode: finalUnwrap.alias || aliasNode,
    };
  };

  const resolveRangeForPointer = (
    doc,
    instancePath,
    yamlText,
    lineCounter,
    yamlApi,
    { mode = "value" } = {}
  ) => {
    const target = resolveAstTarget(doc, instancePath, yamlApi);
    const docRange = doc && doc.contents ? getNodeRangePair(doc.contents) : null;
    const parentRange = getNodeRangePair(target.parentNode);

    const pickNonEmpty = (range) =>
      range && Number.isFinite(range[0]) && Number.isFinite(range[1]) && range[1] > range[0]
        ? range
        : null;

    let chosen = null;
    if (mode === "key") {
      chosen =
        pickNonEmpty(target.pair ? getNodeRangePair(target.pair.key) : null) ||
        pickNonEmpty(getPairRange(target.pair)) ||
        pickNonEmpty(getNodeRangePair(target.aliasNode)) ||
        pickNonEmpty(parentRange) ||
        pickNonEmpty(docRange);
    } else if (mode === "parent") {
      chosen =
        pickNonEmpty(getNodeRangePair(target.node)) ||
        pickNonEmpty(getPairRange(target.pair)) ||
        pickNonEmpty(parentRange) ||
        pickNonEmpty(getNodeRangePair(target.aliasNode)) ||
        pickNonEmpty(docRange);
    } else if (mode === "pair") {
      chosen =
        pickNonEmpty(getPairRange(target.pair)) ||
        pickNonEmpty(getNodeRangePair(target.node)) ||
        pickNonEmpty(getNodeRangePair(target.aliasNode)) ||
        pickNonEmpty(parentRange) ||
        pickNonEmpty(docRange);
    } else {
      // mode === "value" (default)
      chosen =
        pickNonEmpty(getNodeRangePair(target.node)) ||
        pickNonEmpty(getNodeRangePair(target.resolvedNode)) ||
        pickNonEmpty(getPairRange(target.pair)) ||
        pickNonEmpty(getNodeRangePair(target.aliasNode)) ||
        pickNonEmpty(parentRange) ||
        pickNonEmpty(docRange);
    }

    return normalizeRange(chosen, yamlText, lineCounter);
  };

  const exported = {
    escapeJsonPointerSegment,
    decodeJsonPointer,
    buildJsonPointer,
    getNodeRangePair,
    getPairRange,
    getLineCol,
    normalizeRange,
    findPairInMap,
    resolveAstTarget,
    resolveRangeForPointer,
  };

  const getScope = () => {
    if (
      typeof globalThis !== "undefined" &&
      typeof self !== "undefined" &&
      globalThis === self &&
      (typeof window === "undefined" || window !== globalThis)
    ) {
      return globalThis;
    }
    if (typeof window !== "undefined" && window) {
      return window;
    }
    if (typeof globalThis !== "undefined" && globalThis) {
      return globalThis;
    }
    if (typeof self !== "undefined" && self) {
      return self;
    }
    return null;
  };

  const scope = getScope();
  if (scope) {
    scope.__webpageAnnotatorYamlAst = exported;
  }
})();
