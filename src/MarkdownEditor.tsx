import { useEffect, useRef } from "react";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { defaultHighlightStyle, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { tags } from "@lezer/highlight";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { EditorMode } from "./session";
import "./editor.css";

type Props = {
  initialContent: string;
  initialCursor?: number;
  mode?: EditorMode;
  theme?: "light" | "dark";
  readOnly: boolean;
  onChange: (content: string, cursor: number) => void;
  onEditor?: (editor: EditorView | null) => void;
};

const darkHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword], color: "#c792ea" },
  { tag: [tags.name, tags.variableName, tags.propertyName], color: "#d6deeb" },
  { tag: [tags.definition(tags.variableName), tags.definition(tags.propertyName), tags.link, tags.url], color: "#82aaff" },
  { tag: [tags.string, tags.regexp], color: "#c3e88d" },
  { tag: [tags.number, tags.bool, tags.null], color: "#f78c6c" },
  { tag: [tags.comment, tags.meta], color: "#a6b0bd" },
  { tag: tags.heading, color: "#89ddff", fontWeight: "bold" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strong, fontWeight: "bold" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
]);

function markdownExtensions(mode: EditorMode, theme: "light" | "dark") {
  return mode === "markdown" ? [markdown({ codeLanguages: languages }), syntaxHighlighting(theme === "dark" ? darkHighlight : defaultHighlightStyle)] : [];
}

export function MarkdownEditor({ initialContent, initialCursor = 0, mode = "markdown", theme = "dark", readOnly, onChange, onEditor }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onEditorRef = useRef(onEditor);
  const editable = useRef(new Compartment());
  const language = useRef(new Compartment());
  const initial = useRef({ content: initialContent, cursor: initialCursor, mode, theme });
  onChangeRef.current = onChange;
  onEditorRef.current = onEditor;

  useEffect(() => {
    if (!host.current) return;
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: initial.current.content,
        selection: { anchor: initial.current.cursor },
        extensions: [
          EditorState.lineSeparator.of("\n"),
          editable.current.of(EditorState.readOnly.of(false)),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          language.current.of(markdownExtensions(initial.current.mode, initial.current.theme)),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": "Scratch document", spellcheck: "false" }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged || update.selectionSet) onChangeRef.current(update.state.sliceDoc(), update.state.selection.main.head);
          }),
        ],
      }),
    });
    view.current = editor;
    onEditorRef.current?.(editor);
    return () => { view.current = null; onEditorRef.current?.(null); editor.destroy(); };
  }, []);

  useEffect(() => {
    view.current?.dispatch({ effects: editable.current.reconfigure(EditorState.readOnly.of(readOnly)) });
  }, [readOnly]);

  useEffect(() => {
    view.current?.dispatch({ effects: language.current.reconfigure(markdownExtensions(mode, theme)) });
  }, [mode, theme]);

  return <div ref={host} className="editor" />;
}
