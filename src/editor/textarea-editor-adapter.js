"use strict";

(() => {
  const applyReadOnlyState = (element, readOnly) => {
    if (!element) {
      return;
    }
    const flag = Boolean(readOnly);
    element.disabled = flag;
    if (typeof element.setAttribute === "function") {
      element.setAttribute("aria-readonly", flag ? "true" : "false");
      element.setAttribute("data-readonly", flag ? "true" : "false");
    }
    if (element.dataset) {
      element.dataset.readonly = flag ? "true" : "false";
    }
    if (element.classList && typeof element.classList.toggle === "function") {
      element.classList.toggle("is-readonly", flag);
    }
  };

  const createTextareaEditorAdapter = ({
    container,
    initialValue = "",
    readOnly = false,
    onApplyShortcut = null,
    matchMedia = typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia.bind(window)
      : null,
  } = {}) => {
    if (!container) {
      throw new Error("エディタコンテナ要素が見つかりません。");
    }

    const subscribers = new Set();
    let currentReadOnly = Boolean(readOnly);
    let currentDiagnostics = [];
    let destroyed = false;

    const mediaQuery =
      typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
    let isDarkTheme = Boolean(mediaQuery && mediaQuery.matches);

    const notifySubscribers = (nextValue) => {
      for (const listener of [...subscribers]) {
        listener(nextValue);
      }
    };

    const handleInput = () => {
      if (destroyed) {
        return;
      }
      const nextValue = typeof container.value === "string" ? container.value : "";
      notifySubscribers(nextValue);
    };

    const handleKeydown = (event) => {
      if (destroyed || !event) {
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        if (typeof event.preventDefault === "function") {
          event.preventDefault();
        }
        if (typeof onApplyShortcut === "function") {
          onApplyShortcut();
        }
      }
    };

    const handleThemeChange = (event) => {
      if (destroyed) {
        return;
      }
      isDarkTheme = Boolean(event && event.matches);
    };

    container.value = String(initialValue ?? "");
    applyReadOnlyState(container, currentReadOnly);

    if (typeof container.addEventListener === "function") {
      container.addEventListener("input", handleInput);
      container.addEventListener("keydown", handleKeydown);
    }

    let detachMediaListener = null;
    if (mediaQuery) {
      if (typeof mediaQuery.addEventListener === "function") {
        mediaQuery.addEventListener("change", handleThemeChange);
        detachMediaListener = () => mediaQuery.removeEventListener("change", handleThemeChange);
      } else if (typeof mediaQuery.addListener === "function") {
        mediaQuery.addListener(handleThemeChange);
        detachMediaListener = () => mediaQuery.removeListener(handleThemeChange);
      }
    }

    return {
      getValue() {
        return typeof container.value === "string" ? container.value : "";
      },

      setValue(value, { emit = false } = {}) {
        if (destroyed) {
          return;
        }
        const nextValue = String(value ?? "");
        container.value = nextValue;
        if (emit) {
          notifySubscribers(nextValue);
        }
      },

      setReadOnly(nextReadOnly) {
        if (destroyed) {
          return;
        }
        currentReadOnly = Boolean(nextReadOnly);
        applyReadOnlyState(container, currentReadOnly);
      },

      setDiagnostics(diagnostics = []) {
        if (destroyed) {
          return;
        }
        const textLength = typeof container.value === "string" ? container.value.length : 0;
        currentDiagnostics = Array.isArray(diagnostics)
          ? diagnostics.map((diag) => {
              const rawFrom = Number.isFinite(diag && diag.from) ? diag.from : 0;
              const rawTo = Number.isFinite(diag && diag.to) ? diag.to : rawFrom;
              const from = Math.max(0, Math.min(rawFrom, textLength));
              const to = Math.max(from, Math.min(rawTo, textLength));
              return {
                from,
                to,
                line: diag && Number.isFinite(diag.line) ? diag.line : 1,
                col: diag && Number.isFinite(diag.col) ? diag.col : 1,
                severity: diag && diag.severity === "warning" ? "warning" : "error",
                message: String((diag && diag.message) || ""),
                instancePath: (diag && diag.instancePath) || "",
                source: (diag && diag.source) || "schema",
              };
            })
          : [];
      },

      getDiagnostics() {
        return currentDiagnostics.slice();
      },

      subscribe(onUserEdit) {
        if (typeof onUserEdit !== "function") {
          return () => {};
        }
        subscribers.add(onUserEdit);
        return () => {
          subscribers.delete(onUserEdit);
        };
      },

      focus() {
        if (destroyed || currentReadOnly) {
          return;
        }
        if (typeof container.focus === "function") {
          container.focus();
        }
      },

      destroy() {
        if (destroyed) {
          return;
        }
        destroyed = true;
        if (typeof container.removeEventListener === "function") {
          container.removeEventListener("input", handleInput);
          container.removeEventListener("keydown", handleKeydown);
        }
        if (detachMediaListener) {
          detachMediaListener();
          detachMediaListener = null;
        }
        subscribers.clear();
      },

      getStateInfo() {
        return {
          isDarkTheme,
          readOnly: currentReadOnly,
          lineNumbers: false,
          indentUnit: "  ",
        };
      },
    };
  };

  if (typeof window !== "undefined") {
    window.__webpageAnnotatorEditor = {
      createYamlEditorAdapter: createTextareaEditorAdapter,
      createTextareaEditorAdapter,
    };
  }
})();
