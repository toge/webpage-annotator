import {
  defaultKeymap,
  history,
  historyKeymap,
  indentLess,
  indentMore,
  indentWithTab,
  insertNewlineAndIndent,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from "@codemirror/commands";
import { yaml } from "@codemirror/lang-yaml";
import { diagnosticCount, forEachDiagnostic, lintGutter, setDiagnostics } from "@codemirror/lint";
import {
  HighlightStyle,
  indentUnit,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import { Compartment, EditorState, Prec, RangeSetBuilder, Transaction } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import {
  createYamlEditorAdapter as createAdapter,
  dispatchExternalValue,
  externalUpdateAnnotation,
} from "./yaml-editor-adapter.js";

const YAML_NULL_REGEX = /^(?:null|Null|NULL|~)$/;
const YAML_BOOL_REGEX = /^(?:true|True|TRUE|false|False|FALSE)$/;
const YAML_NUMBER_REGEX =
  /^(?:[-+]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?|[-+]?\.[0-9]+(?:[eE][-+]?[0-9]+)?|0o[0-7]+|0x[0-9a-fA-F]+|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;

const yamlScalarMarks = {
  null: Decoration.mark({ class: "cm-yaml-null" }),
  bool: Decoration.mark({ class: "cm-yaml-bool" }),
  number: Decoration.mark({ class: "cm-yaml-number" }),
};

export function classifyYamlScalar(rawText) {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed) {
    return null;
  }
  if (YAML_NULL_REGEX.test(trimmed)) {
    return "null";
  }
  if (YAML_BOOL_REGEX.test(trimmed)) {
    return "bool";
  }
  if (YAML_NUMBER_REGEX.test(trimmed)) {
    return "number";
  }
  return null;
}

function buildYamlScalarDecorations(view) {
  const builder = new RangeSetBuilder();
  const tree = syntaxTree(view.state);
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter(node) {
        if (node.name !== "Literal") {
          return;
        }
        const parent = node.node.parent;
        if (parent && parent.name === "Key") {
          return;
        }
        const raw = view.state.doc.sliceString(node.from, node.to);
        const kind = classifyYamlScalar(raw);
        if (kind && yamlScalarMarks[kind]) {
          builder.add(node.from, node.to, yamlScalarMarks[kind]);
        }
      },
    });
  }
  return builder.finish();
}

const yamlScalarHighlighter = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = buildYamlScalarDecorations(view);
    }

    update(update) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = buildYamlScalarDecorations(update.view);
      }
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
  }
);

const lightHighlightStyle = HighlightStyle.define([
  { tag: [tags.definition(tags.propertyName), tags.propertyName], color: "#0550ae", fontWeight: "600" },
  { tag: [tags.string, tags.special(tags.string)], color: "#116329" },
  { tag: tags.content, color: "#1f2328" },
  { tag: [tags.lineComment, tags.comment], color: "#57606a", fontStyle: "italic" },
  { tag: [tags.separator, tags.punctuation], color: "#cf222e", fontWeight: "600" },
  { tag: [tags.squareBracket, tags.brace], color: "#24292f", fontWeight: "600" },
  { tag: [tags.keyword, tags.meta], color: "#8250df" },
  { tag: [tags.labelName, tags.typeName, tags.attributeValue], color: "#953800" },
  { tag: tags.number, color: "#953800" },
  { tag: tags.bool, color: "#8250df", fontWeight: "600" },
  { tag: tags.null, color: "#cf222e", fontStyle: "italic" },
]);

const darkHighlightStyle = HighlightStyle.define([
  { tag: [tags.definition(tags.propertyName), tags.propertyName], color: "#79c0ff", fontWeight: "600" },
  { tag: [tags.string, tags.special(tags.string)], color: "#7ee787" },
  { tag: tags.content, color: "#e6edf3" },
  { tag: [tags.lineComment, tags.comment], color: "#8b949e", fontStyle: "italic" },
  { tag: [tags.separator, tags.punctuation], color: "#f2cc60", fontWeight: "600" },
  { tag: [tags.squareBracket, tags.brace], color: "#e6edf3", fontWeight: "600" },
  { tag: [tags.keyword, tags.meta], color: "#d2a8ff" },
  { tag: [tags.labelName, tags.typeName, tags.attributeValue], color: "#ffa657" },
  { tag: tags.number, color: "#ffa657" },
  { tag: tags.bool, color: "#d2a8ff", fontWeight: "600" },
  { tag: tags.null, color: "#ff7b72", fontStyle: "italic" },
]);

const lightEditorTheme = EditorView.theme(
  {
    "&": {
      backgroundColor: "#f6f8fa",
      color: "#1f2328",
      height: "100%",
      fontSize: "12px",
    },
    ".cm-scroller": {
      fontFamily:
        'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
      lineHeight: "1.5",
      overflow: "auto",
    },
    ".cm-content": {
      caretColor: "#1f2328",
      padding: "8px 0",
    },
    ".cm-line": {
      padding: "0 10px 0 8px",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: "#1f2328",
    },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
      {
        backgroundColor: "rgba(0, 122, 255, 0.2)",
      },
    ".cm-gutters": {
      backgroundColor: "#eef1f5",
      color: "#656d76",
      borderRight: "1px solid #d0d7de",
      userSelect: "none",
    },
    ".cm-lineNumbers .cm-gutterElement": {
      padding: "0 8px 0 10px",
      minWidth: "32px",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(0, 122, 255, 0.06)",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "rgba(0, 122, 255, 0.12)",
      color: "#1f2328",
    },
    ".cm-yaml-number": {
      color: "#953800",
    },
    ".cm-yaml-bool": {
      color: "#8250df",
      fontWeight: "600",
    },
    ".cm-yaml-null": {
      color: "#cf222e",
      fontStyle: "italic",
    },
    ".cm-gutter-lint": {
      width: "16px",
    },
    ".cm-tooltip-lint": {
      backgroundColor: "#ffffff",
      color: "#1f2328",
      border: "1px solid #d0d7de",
      borderRadius: "6px",
      fontSize: "12px",
    },
    ".cm-diagnostic-error": {
      borderLeft: "3px solid #cf1322",
    },
    ".cm-diagnostic-warning": {
      borderLeft: "3px solid #ad6800",
    },
  },
  { dark: false }
);

const darkEditorTheme = EditorView.theme(
  {
    "&": {
      backgroundColor: "#0d1117",
      color: "#e6edf3",
      height: "100%",
      fontSize: "12px",
    },
    ".cm-scroller": {
      fontFamily:
        'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
      lineHeight: "1.5",
      overflow: "auto",
    },
    ".cm-content": {
      caretColor: "#e6edf3",
      padding: "8px 0",
    },
    ".cm-line": {
      padding: "0 10px 0 8px",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: "#e6edf3",
    },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
      {
        backgroundColor: "rgba(47, 129, 247, 0.35)",
      },
    ".cm-gutters": {
      backgroundColor: "#161b22",
      color: "#8b949e",
      borderRight: "1px solid #30363d",
      userSelect: "none",
    },
    ".cm-lineNumbers .cm-gutterElement": {
      padding: "0 8px 0 10px",
      minWidth: "32px",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(47, 129, 247, 0.12)",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "rgba(47, 129, 247, 0.2)",
      color: "#e6edf3",
    },
    ".cm-yaml-number": {
      color: "#ffa657",
    },
    ".cm-yaml-bool": {
      color: "#d2a8ff",
      fontWeight: "600",
    },
    ".cm-yaml-null": {
      color: "#ff7b72",
      fontStyle: "italic",
    },
    ".cm-gutter-lint": {
      width: "16px",
    },
    ".cm-tooltip-lint": {
      backgroundColor: "#161b22",
      color: "#e6edf3",
      border: "1px solid #30363d",
      borderRadius: "6px",
      fontSize: "12px",
    },
    ".cm-diagnostic-error": {
      borderLeft: "3px solid #ff7b72",
    },
    ".cm-diagnostic-warning": {
      borderLeft: "3px solid #e3b341",
    },
  },
  { dark: true }
);

export function getThemeExtension(isDark) {
  return isDark
    ? [darkEditorTheme, syntaxHighlighting(darkHighlightStyle)]
    : [lightEditorTheme, syntaxHighlighting(lightHighlightStyle)];
}

export function getHistoryExtension() {
  return history();
}

export function createCodeMirrorExtensions({
  isDark = false,
  readOnly = false,
  readOnlyCompartment,
  themeCompartment,
  historyCompartment = new Compartment(),
  onApplyShortcut,
  onDocChanged,
}) {
  const applyShortcutBindings = [
    {
      key: "Mod-Enter",
      preventDefault: true,
      run: () => (typeof onApplyShortcut === "function" ? onApplyShortcut() : true),
    },
    {
      key: "Ctrl-Enter",
      preventDefault: true,
      run: () => (typeof onApplyShortcut === "function" ? onApplyShortcut() : true),
    },
  ];

  const baseExtensions = [
    yaml(),
    lintGutter(),
    lineNumbers(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    drawSelection(),
    historyCompartment.of(getHistoryExtension()),
    indentUnit.of("  "),
    EditorState.tabSize.of(2),
    yamlScalarHighlighter,
    EditorView.contentAttributes.of({
      "aria-labelledby": "yaml-editor-label",
      spellcheck: "false",
      autocomplete: "off",
      autocorrect: "off",
      autocapitalize: "off",
    }),
    themeCompartment.of(getThemeExtension(Boolean(isDark))),
    readOnlyCompartment.of([
      EditorState.readOnly.of(Boolean(readOnly)),
      EditorView.editable.of(!readOnly),
    ]),
    Prec.highest(keymap.of(applyShortcutBindings)),
    keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
    EditorView.updateListener.of((update) => {
      if (typeof onDocChanged === "function") {
        onDocChanged(update);
      }
    }),
  ];

  return {
    baseExtensions,
    getThemeExtension,
    getHistoryExtension,
    applyDiagnostics: (view, diagnostics) => {
      view.dispatch(setDiagnostics(view.state, diagnostics));
    },
  };
}

export function createYamlEditorAdapter(options = {}) {
  return createAdapter({
    ...options,
    createExtensions: createCodeMirrorExtensions,
  });
}

if (typeof window !== "undefined") {
  window.__webpageAnnotatorEditor = {
    createYamlEditorAdapter,
    classifyYamlScalar,
    createCodeMirrorExtensions,
    getThemeExtension,
    getHistoryExtension,
    _internals: {
      EditorState,
      Compartment,
      Transaction,
      EditorView,
      keymap,
      indentUnit,
      syntaxTree,
      indentMore,
      indentLess,
      insertNewlineAndIndent,
      history,
      undo,
      redo,
      undoDepth,
      redoDepth,
      externalUpdateAnnotation,
      dispatchExternalValue,
      lintGutter,
      setDiagnostics,
      forEachDiagnostic,
      diagnosticCount,
    },
  };
}
