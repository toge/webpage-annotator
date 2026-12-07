import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { yaml } from "@codemirror/lang-yaml";

if (typeof window !== "undefined") {
  window.__webpageAnnotatorEditor = {
    EditorState,
    EditorView,
    yaml,
  };
}
