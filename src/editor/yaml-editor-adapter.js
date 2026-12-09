import { Annotation, Compartment, EditorState, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export const externalUpdateAnnotation = Annotation.define();

export function dispatchExternalValue(
  dispatch,
  { currentValue, nextValue, historyCompartment, getHistoryExtension }
) {
  const externalAnnotations = [
    externalUpdateAnnotation.of(true),
    Transaction.addToHistory.of(false),
  ];
  const resetSpec = {
    annotations: externalAnnotations,
    effects: historyCompartment.reconfigure([]),
  };
  if (nextValue !== currentValue) {
    resetSpec.changes = { from: 0, to: currentValue.length, insert: nextValue };
  }
  dispatch(resetSpec);
  if (typeof getHistoryExtension === "function") {
    dispatch({
      annotations: externalAnnotations,
      effects: historyCompartment.reconfigure(getHistoryExtension()),
    });
  }
}

function applyReadOnlyAttributes(container, readOnly) {
  if (!container) {
    return;
  }
  const flag = Boolean(readOnly);
  if (container.classList && typeof container.classList.toggle === "function") {
    container.classList.toggle("is-readonly", flag);
  }
  if (typeof container.setAttribute === "function") {
    container.setAttribute("aria-readonly", flag ? "true" : "false");
    container.setAttribute("data-readonly", flag ? "true" : "false");
  }
  if (container.dataset) {
    container.dataset.readonly = flag ? "true" : "false";
  }
}

export function createYamlEditorAdapter({
  container,
  initialValue = "",
  readOnly = false,
  onApplyShortcut = null,
  createExtensions,
  matchMedia = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia.bind(window)
    : null,
} = {}) {
  if (!container) {
    throw new Error("エディタコンテナ要素が見つかりません。");
  }
  if (typeof createExtensions !== "function") {
    throw new Error("createExtensions が指定されていません。");
  }

  const subscribers = new Set();
  const readOnlyCompartment = new Compartment();
  const themeCompartment = new Compartment();
  const historyCompartment = new Compartment();

  let currentReadOnly = Boolean(readOnly);
  let currentDiagnostics = [];
  let destroyed = false;

  const notifySubscribers = (nextValue) => {
    for (const listener of [...subscribers]) {
      listener(nextValue);
    }
  };

  const mediaQuery =
    typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
  let isDarkTheme = Boolean(mediaQuery && mediaQuery.matches);

  const { baseExtensions, getThemeExtension, getHistoryExtension, applyDiagnostics } = createExtensions({
    isDark: isDarkTheme,
    readOnly: currentReadOnly,
    readOnlyCompartment,
    themeCompartment,
    historyCompartment,
    onApplyShortcut: () => {
      if (destroyed) {
        return false;
      }
      if (typeof onApplyShortcut === "function") {
        onApplyShortcut();
      }
      return true;
    },
    onDocChanged: (update) => {
      if (destroyed || !update.docChanged) {
        return;
      }
      const isExternalOnly =
        update.transactions.length > 0 &&
        update.transactions.every((tr) => tr.annotation(externalUpdateAnnotation) === true);
      if (isExternalOnly) {
        return;
      }
      notifySubscribers(update.state.doc.toString());
    },
  });

  const initialText = String(initialValue ?? "");
  const state = EditorState.create({
    doc: initialText,
    extensions: baseExtensions,
  });

  const view = new EditorView({
    state,
    parent: container,
  });

  applyReadOnlyAttributes(container, currentReadOnly);

  const handleThemeChange = (event) => {
    if (destroyed) {
      return;
    }
    const nextIsDark = Boolean(event && event.matches);
    if (nextIsDark === isDarkTheme) {
      return;
    }
    isDarkTheme = nextIsDark;
    view.dispatch({
      effects: themeCompartment.reconfigure(getThemeExtension(isDarkTheme)),
    });
  };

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
      return view.state.doc.toString();
    },

    setValue(value, { emit = false } = {}) {
      if (destroyed) {
        return;
      }
      const nextValue = String(value ?? "");
      const currentValue = view.state.doc.toString();
      const hasDocChange = nextValue !== currentValue;

      if (!emit) {
        dispatchExternalValue((spec) => view.dispatch(spec), {
          currentValue,
          nextValue,
          historyCompartment,
          getHistoryExtension,
        });
        return;
      }

      if (hasDocChange) {
        view.dispatch({
          changes: { from: 0, to: currentValue.length, insert: nextValue },
          annotations: externalUpdateAnnotation.of(true),
        });
      }
      notifySubscribers(nextValue);
    },

    setReadOnly(nextReadOnly) {
      if (destroyed) {
        return;
      }
      const flag = Boolean(nextReadOnly);
      currentReadOnly = flag;
      view.dispatch({
        effects: readOnlyCompartment.reconfigure([
          EditorState.readOnly.of(flag),
          EditorView.editable.of(!flag),
        ]),
      });
      applyReadOnlyAttributes(container, flag);
    },

    setDiagnostics(diagnostics = []) {
      if (destroyed) {
        return;
      }
      const docLength = view.state.doc.length;
      const normalized = Array.isArray(diagnostics)
        ? diagnostics.map((diag) => {
            const rawFrom = Number.isFinite(diag && diag.from) ? diag.from : 0;
            const rawTo = Number.isFinite(diag && diag.to) ? diag.to : rawFrom;
            const from = Math.max(0, Math.min(rawFrom, docLength));
            const to = Math.max(from, Math.min(rawTo, docLength));
            return {
              from,
              to,
              severity: diag && diag.severity === "warning" ? "warning" : "error",
              message: String((diag && diag.message) || ""),
              source: (diag && diag.source) || "schema",
            };
          })
        : [];
      currentDiagnostics = normalized;
      if (typeof applyDiagnostics === "function") {
        applyDiagnostics(view, normalized);
      }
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
      view.focus();
    },

    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
      if (detachMediaListener) {
        detachMediaListener();
        detachMediaListener = null;
      }
      subscribers.clear();
      view.destroy();
      applyReadOnlyAttributes(container, false);
    },

    getStateInfo() {
      return {
        isDarkTheme,
        readOnly: currentReadOnly,
        lineNumbers: true,
        indentUnit: "  ",
      };
    },

    getView() {
      return view;
    },
  };
}
