/**
 * CodeMirror 6 wrapper. Loaded lazily so the library, library search, and
 * project opening stay fast; the editor bundle is a separate Vite chunk.
 */
import { EditorState, Compartment } from "@codemirror/state";
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  rectangularSelection,
  dropCursor,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab, undo, redo } from "@codemirror/commands";
import { searchKeymap, highlightSelectionMatches, openSearchPanel } from "@codemirror/search";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting, defaultHighlightStyle, indentUnit } from "@codemirror/language";
import { closeBrackets, closeBracketsKeymap, autocompletion } from "@codemirror/autocomplete";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { javascript } from "@codemirror/lang-javascript";

export const EDITOR_THEME = EditorView.theme(
  {
    "&": { color: "#e6e8f0", backgroundColor: "#12141b", height: "100%", fontSize: "var(--cs-editor-font-size, 12.5px)" },
    ".cm-content": { caretColor: "#a78bfa", fontFamily: "var(--cs-mono)", padding: "8px 0" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "#a78bfa" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "rgba(124, 92, 255, 0.32)" },
    ".cm-gutters": { backgroundColor: "#0e1016", color: "#5f667c", border: "none", borderRight: "1px solid #242838" },
    ".cm-activeLine": { backgroundColor: "rgba(124, 92, 255, 0.08)" },
    ".cm-activeLineGutter": { backgroundColor: "rgba(124, 92, 255, 0.12)", color: "#b9bfd4" },
    ".cm-matchingBracket": { backgroundColor: "rgba(124, 92, 255, 0.28)", outline: "1px solid #7c5cff" },
    ".cm-selectionMatch": { backgroundColor: "rgba(92, 200, 255, 0.16)" },
    ".cm-tooltip": { backgroundColor: "#1b1f2c", border: "1px solid #343a50", color: "#e6e8f0" },
    ".cm-panels": { backgroundColor: "#171a24", color: "#e6e8f0", border: "1px solid #2a2f42" },
    ".cm-searchMatch": { backgroundColor: "rgba(255, 196, 61, 0.25)" },
    ".cm-searchMatch-selected": { backgroundColor: "rgba(255, 196, 61, 0.48)" },
    ".cm-foldPlaceholder": { backgroundColor: "#262b3d", border: "none", color: "#c4b5fd" },
    ".tok-comment": { color: "#7d86a3" },
    ".tok-keyword": { color: "#c4a7ff" },
    ".tok-string": { color: "#9be3b5" },
    ".tok-number": { color: "#ffc46b" },
    ".tok-propertyName": { color: "#8fd3ff" },
    ".tok-attributeName": { color: "#c4a7ff" },
    ".tok-tagName": { color: "#ff9ecb" },
    ".tok-operator": { color: "#cbd2e6" },
  },
  { dark: true },
);

export function createStudioEditor({ parent, doc = "", language = "html", readOnly = false, fontSize = 13, onChange, onCursor, onSave }) {
  const languageCompartment = new Compartment();
  const readOnlyCompartment = new Compartment();
  const fontCompartment = new Compartment();
  let applying = false;

  const languageExtension = (lang) => {
    if (lang === "css") return css();
    if (lang === "js") return javascript();
    return html({ matchClosingTags: true, autoCloseTags: true });
  };

  const themeFont = EditorView.theme({ "&": { fontSize: `${fontSize}px` } });
  const state = EditorState.create({
    doc,
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      drawSelection(),
      dropCursor(),
      rectangularSelection(),
      foldGutter({ openText: "▾", closedText: "▸" }),
      bracketMatching(),
      closeBrackets(),
      autocompletion({ activateOnTyping: false }),
      highlightSelectionMatches(),
      history(),
      indentOnInput(),
      indentUnit.of("  "),
      EditorState.tabSize.of(2),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      EDITOR_THEME,
      fontCompartment.of(themeFont),
      languageCompartment.of(languageExtension(language)),
      readOnlyCompartment.of(EditorState.readOnly.of(readOnly)),
      keymap.of([
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        indentWithTab,
        {
          key: "Mod-s",
          preventDefault: true,
          run: () => {
            onSave?.();
            return true;
          },
        },
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !applying) onChange?.(update.state.doc.toString());
        if (update.selectionSet || update.docChanged) {
          const head = update.state.selection.main.head;
          const line = update.state.doc.lineAt(head);
          onCursor?.({ line: line.number, column: head - line.from + 1, selected: update.state.selection.main.to - update.state.selection.main.from });
        }
      }),
      EditorView.contentAttributes.of({ "aria-label": "Code editor", spellcheck: "false" }),
    ],
  });
  applying = true;
  const view = new EditorView({ state, parent });
  applying = false;

  return {
    view,
    getValue: () => view.state.doc.toString(),
    setValue(text, options = {}) {
      if (view.state.doc.toString() === text) return;
      applying = true;
      try {
        const transaction = { changes: { from: 0, to: view.state.doc.length, insert: text } };
        if (options.preserveCursor) {
          const anchor = Math.min(view.state.selection.main.anchor, text.length);
          transaction.selection = { anchor, head: Math.min(view.state.selection.main.head, text.length) };
        }
        view.dispatch(transaction);
      } finally {
        applying = false;
      }
    },
    setLanguage(lang) {
      view.dispatch({ effects: languageCompartment.reconfigure(languageExtension(lang)) });
    },
    setReadOnly(value) {
      view.dispatch({ effects: readOnlyCompartment.reconfigure(EditorState.readOnly.of(Boolean(value))) });
    },
    setFontSize(size) {
      view.dispatch({ effects: fontCompartment.reconfigure(EditorView.theme({ "&": { fontSize: `${size}px` } })) });
    },
    focus() {
      view.focus();
    },
    undo() {
      undo(view);
    },
    redo() {
      redo(view);
    },
    find() {
      openSearchPanel(view);
    },
    format() {
      return formatCode(view.state.doc.toString(), language);
    },
    getCursor() {
      const head = view.state.selection.main.head;
      const line = view.state.doc.lineAt(head);
      return { line: line.number, column: head - line.from + 1 };
    },
    getViewState() {
      const selection = view.state.selection.main;
      return { anchor: selection.anchor, head: selection.head, scrollTop: view.scrollDOM.scrollTop };
    },
    setViewState(state) {
      const length = view.state.doc.length;
      const anchor = Math.max(0, Math.min(length, state?.anchor ?? 0));
      const head = Math.max(0, Math.min(length, state?.head ?? anchor));
      view.dispatch({ selection: { anchor, head } });
      requestAnimationFrame(() => {
        if (state?.scrollTop) view.scrollDOM.scrollTop = state.scrollTop;
      });
    },
    destroy() {
      view.destroy();
    },
  };
}

/** Conservative formatting: trims trailing spaces and expands tabs without rewriting code semantics. */
export function formatCode(text, language) {
  let output = text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\t/g, "  ");
  if (language === "css" || language === "html") {
    const lines = output.split("\n").map((line) => line.replace(/\s+$/, ""));
    output = lines.join("\n").replace(/\n{3,}/g, "\n\n");
  }
  return `${output.replace(/\s+$/, "")}\n`;
}
