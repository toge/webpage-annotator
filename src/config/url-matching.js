"use strict";

(() => {
  const URL_PATTERN_TYPE_WILDCARD = "wildcard";
  const URL_PATTERN_TYPE_REGEX = "regex";
  const DEFAULT_URL_PATTERN_TYPE = URL_PATTERN_TYPE_WILDCARD;
  const VALID_URL_PATTERN_TYPES = new Set([URL_PATTERN_TYPE_WILDCARD, URL_PATTERN_TYPE_REGEX]);

  const isCatchAllPattern = (pattern, patternType = DEFAULT_URL_PATTERN_TYPE) => {
    if (typeof pattern !== "string") {
      return false;
    }
    const trimmed = pattern.trim();
    const resolvedType =
      patternType === undefined || patternType === null ? DEFAULT_URL_PATTERN_TYPE : patternType;
    if (resolvedType === URL_PATTERN_TYPE_WILDCARD) {
      return /^\*+$/.test(trimmed);
    }
    if (resolvedType === URL_PATTERN_TYPE_REGEX) {
      return trimmed === ".*" || trimmed === "^.*$" || trimmed === "^.*";
    }
    return false;
  };

  const escapeRegExp = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const wildcardToRegExpSource = (pattern) =>
    String(pattern)
      .split("*")
      .map((segment) => escapeRegExp(segment))
      .join(".*");

  const resolveUrlPatternType = (rawValue, label) => {
    if (rawValue === undefined || rawValue === null) {
      return DEFAULT_URL_PATTERN_TYPE;
    }
    if (typeof rawValue !== "string" || !VALID_URL_PATTERN_TYPES.has(rawValue)) {
      throw new Error(
        `${label}: 'url_pattern_type' は "${URL_PATTERN_TYPE_WILDCARD}" または "${URL_PATTERN_TYPE_REGEX}" で指定してください。`
      );
    }
    return rawValue;
  };

  const compileUrlPattern = (urlPattern, urlPatternType, pageLabel) => {
    if (urlPatternType === URL_PATTERN_TYPE_WILDCARD) {
      return new RegExp(`^(?:${wildcardToRegExpSource(urlPattern)})$`);
    }
    try {
      new RegExp(urlPattern);
      return new RegExp(`^(?:${urlPattern})$`);
    } catch (regexError) {
      throw new Error(`${pageLabel}: 'url_pattern' の正規表現が不正です (${regexError.message})。`);
    }
  };

  const normalizeUrlKey = (url) => {
    if (typeof url !== "string" || !url) {
      return null;
    }
    const normalized = url.split("#")[0];
    return normalized || null;
  };

  const getUrlMatchCandidates = (url) => {
    if (url.includes("?") || url.endsWith("//")) {
      return [url];
    }
    const alternateUrl = url.endsWith("/") ? url.slice(0, -1) : `${url}/`;
    return [url, alternateUrl];
  };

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

  const resolveSelectedRuleset = (page, savedRulesetName) => {
    if (!page || !Array.isArray(page.rulesets) || page.rulesets.length === 0) {
      return null;
    }
    if (typeof savedRulesetName === "string" && savedRulesetName) {
      const matched = page.rulesets.find((rs) => rs.name === savedRulesetName);
      if (matched) {
        return matched;
      }
    }
    return page.rulesets[0];
  };

  const exported = {
    URL_PATTERN_TYPE_WILDCARD,
    URL_PATTERN_TYPE_REGEX,
    DEFAULT_URL_PATTERN_TYPE,
    VALID_URL_PATTERN_TYPES,
    isCatchAllPattern,
    escapeRegExp,
    wildcardToRegExpSource,
    resolveUrlPatternType,
    compileUrlPattern,
    normalizeUrlKey,
    getUrlMatchCandidates,
    findMatchingPage,
    resolveSelectedRuleset,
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
    scope.__webpageAnnotatorUrlMatching = exported;
  }
})();
