import CodeBlock from "@tiptap/extension-code-block";
import { EditorState, Compartment } from "@codemirror/state";
import { EditorView, keymap, type ViewUpdate } from "@codemirror/view";
import { defaultKeymap } from "@codemirror/commands";
import { HighlightStyle, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { tags } from "@lezer/highlight";
import { Selection, TextSelection } from "@tiptap/pm/state";
import { undo, redo } from "@tiptap/pm/history";
import { exitCode } from "@tiptap/pm/commands";
import { unsupportedClipboardContent, unsupportedTransferContent } from "./clipboard";

const codeHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword], color: "var(--code-keyword)" },
  { tag: [tags.name, tags.variableName, tags.propertyName], color: "var(--code-name)" },
  { tag: [tags.string, tags.regexp], color: "var(--code-string)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--code-number)" },
  { tag: [tags.comment, tags.meta], color: "var(--code-comment)" },
]);

export function detectCodeLanguage(text: string): string | null {
  if (/^\s*(?:from\s+\w+\s+import\s+|import\s+\w+|def\s+\w+\s*\(|class\s+\w+.*:|print\s*\()/m.test(text)) return "python";
  if (/^\s*(?:const|let|var|function|export)\s+\w+|=>/m.test(text)) return "javascript";
  if (/^\s*(?:SELECT|INSERT INTO|UPDATE|CREATE TABLE)\b/im.test(text)) return "sql";
  if (/^\s*<(?:!doctype\s+html|html|div|span|p)(?:\s|>)/im.test(text)) return "html";
  if (/^\s*(?:GET|POST|PUT|PATCH|DELETE)\s+https?:\/\//m.test(text)) return "http";
  return null;
}

export const RichCodeBlock = CodeBlock.extend<{
  onSyncError: (reason: unknown) => void;
  onPasteError: (message: string) => void;
}>({
  addOptions() {
    return { ...this.parent?.(), onSyncError: (reason) => { throw reason; }, onPasteError: (message) => { throw new Error(message); } };
  },
  addNodeView() {
    return ({ node: initialNode, editor, getPos }) => {
      let node = initialNode;
      let syncing = false;
      let destroyed = false;
      let languageVersion = 0;
      let loadedLanguage: string | null = null;
      const dom = document.createElement("div");
      dom.className = "rich-code-block";
      const language = document.createElement("input");
      language.setAttribute("aria-label", "Code block language");
      language.placeholder = "Language";
      language.value = node.attrs.language ?? "";
      const suggestions = document.createElement("datalist");
      suggestions.id = `languages-${crypto.randomUUID()}`;
      language.setAttribute("list", suggestions.id);
      for (const name of ["python", "javascript", "typescript", "html", "css", "sql", "json", "http", "rust", "bash"]) {
        const option = document.createElement("option");
        option.value = name;
        suggestions.append(option);
      }
      const copy = document.createElement("button");
      copy.type = "button";
      copy.textContent = "Copy";
      copy.setAttribute("aria-label", "Copy code block");
      const message = document.createElement("span");
      message.className = "code-language-message";
      message.setAttribute("role", "status");
      const host = document.createElement("div");
      dom.append(language, suggestions, copy, message, host);
      const languageCompartment = new Compartment();
      const editable = new Compartment();

      function escapeCode(direction: -1 | 1, line: boolean) {
        const range = code.state.selection.main;
        if (!range.empty) return false;
        const edge = line ? code.state.doc.lineAt(range.head) : range;
        if (direction < 0 ? edge.from > 0 : edge.to < code.state.doc.length) return false;
        const pos = getPos();
        if (pos === undefined) { thisError(new Error("The code block position is unavailable.")); return true; }
        const target = direction < 0 ? pos : pos + node.nodeSize;
        const selection = Selection.near(editor.state.doc.resolve(target), direction);
        editor.view.dispatch(editor.state.tr.setSelection(selection).scrollIntoView());
        editor.view.focus();
        return true;
      }

      function forward(update: ViewUpdate) {
        if (update.docChanged && !node.attrs.language) void setLanguage("");
        if (syncing || !code.hasFocus || (!update.docChanged && !update.selectionSet)) return;
        const pos = getPos();
        if (pos === undefined) { thisError(new Error("The code block position is unavailable; copy its text before closing.")); return; }
        try {
          let offset = pos + 1;
          const transaction = editor.state.tr;
          update.changes.iterChanges((from, to, newFrom, newTo, text) => {
            if (text.length) transaction.replaceWith(offset + from, offset + to, editor.schema.text(text.toString()));
            else transaction.delete(offset + from, offset + to);
            offset += (newTo - newFrom) - (to - from);
          });
          const selection = update.state.selection.main;
          transaction.setSelection(TextSelection.create(transaction.doc, pos + 1 + selection.anchor, pos + 1 + selection.head));
          editor.view.dispatch(transaction);
        } catch (reason) { thisError(reason); }
      }

      const thisError = this.options.onSyncError;
      const code = new EditorView({
        parent: host,
        state: EditorState.create({
          doc: node.textContent,
          extensions: [
            editable.of(EditorView.editable.of(editor.isEditable)),
            EditorState.changeFilter.of(() => syncing || editor.isEditable),
            EditorView.domEventHandlers({
              drop: (event) => {
                if (!unsupportedTransferContent(event.dataTransfer)) return false;
                event.preventDefault();
                this.options.onPasteError("Rich mode cannot drop images, attachments, or embedded objects. No content was changed.");
                return true;
              },
              paste: (event) => {
                if (!unsupportedClipboardContent(event)) return false;
                event.preventDefault();
                this.options.onPasteError("Rich mode cannot paste images, attachments, or embedded objects. No content was changed.");
                return true;
              },
            }),
            EditorView.contentAttributes.of({ "aria-label": "Code block", spellcheck: "false" }),
            languageCompartment.of([]),
            syntaxHighlighting(codeHighlight),
            keymap.of([
              { key: "ArrowLeft", run: () => escapeCode(-1, false) },
              { key: "ArrowRight", run: () => escapeCode(1, false) },
              { key: "ArrowUp", run: () => escapeCode(-1, true) },
              { key: "ArrowDown", run: () => escapeCode(1, true) },
              { key: "Ctrl-Enter", run: () => { const result = exitCode(editor.state, editor.view.dispatch); if (result) editor.view.focus(); return result; } },
              { key: "Mod-z", run: () => undo(editor.state, editor.view.dispatch) },
              { key: "Mod-Shift-z", run: () => redo(editor.state, editor.view.dispatch) },
              { key: "Ctrl-y", run: () => redo(editor.state, editor.view.dispatch) },
              ...defaultKeymap,
            ]),
            EditorView.updateListener.of(forward),
          ],
        }),
      });

      async function setLanguage(name: string) {
        const detected = name ? null : detectCodeLanguage(code.state.doc.toString());
        const effective = name || detected || "";
        language.placeholder = detected ? `Suggested: ${detected}` : "Language";
        if (effective === loadedLanguage) return;
        loadedLanguage = effective;
        const version = ++languageVersion;
        const description = effective ? LanguageDescription.matchLanguageName(languages, effective, true) : null;
        if (!description) {
          code.dispatch({ effects: languageCompartment.reconfigure([]) });
          message.textContent = effective ? "Language unavailable; plain text editing." : "";
          return;
        }
        try {
          const support = await description.load();
          if (destroyed || version !== languageVersion) return;
          code.dispatch({ effects: languageCompartment.reconfigure(support) });
          message.textContent = "";
        } catch (reason) {
          if (!destroyed && version === languageVersion) {
            loadedLanguage = null;
            message.textContent = `Could not load language: ${String(reason)}`;
          }
        }
      }

      function syncEditable() {
        language.disabled = !editor.isEditable;
        code.dispatch({ effects: editable.reconfigure(EditorView.editable.of(editor.isEditable)) });
      }
      editor.on("update", syncEditable);
      syncEditable();
      void setLanguage(language.value);
      language.addEventListener("change", () => {
        const value = language.value.trim();
        if (value && !/^[a-zA-Z0-9_+#.-]+$/.test(value)) {
          message.textContent = "Use letters, numbers, +, #, underscore, dot or hyphen.";
          return;
        }
        const pos = getPos();
        if (pos === undefined) { thisError(new Error("The code block position is unavailable.")); return; }
        try { editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, language: value || null })); }
        catch (reason) { thisError(reason); }
      });
      copy.addEventListener("click", () => {
        void navigator.clipboard.writeText(code.state.doc.toString()).then(
          () => { message.textContent = "Copied."; },
          (reason: unknown) => { message.textContent = `Could not copy: ${String(reason)}`; },
        );
      });

      return {
        dom,
        update(next) {
          if (next.type !== node.type) return false;
          node = next;
          if (document.activeElement !== language) language.value = node.attrs.language ?? "";
          void setLanguage(node.attrs.language ?? "");
          const text = node.textContent;
          if (code.state.doc.toString() !== text) {
            syncing = true;
            code.dispatch({ changes: { from: 0, to: code.state.doc.length, insert: text } });
            syncing = false;
          }
          return true;
        },
        setSelection(anchor, head) {
          syncing = true;
          code.dispatch({ selection: { anchor, head } });
          syncing = false;
          code.focus();
        },
        stopEvent() { return true; },
        ignoreMutation() { return true; },
        destroy() { destroyed = true; editor.off("update", syncEditable); code.destroy(); },
      };
    };
  },
});
