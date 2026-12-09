import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { Markdown } from "@tiptap/markdown";
import { TextSelection } from "@tiptap/pm/state";
import { invoke } from "@tauri-apps/api/core";
import { createRichExtensions, insertRichMarkdown, parseRichSource, richDocumentMatches, RichSourcePreserver } from "./rich";
import type { RichSelection } from "./session";
import { imageTransferHasOtherContent, transferFiles, unsupportedClipboardContent, unsupportedTransferContent } from "./clipboard";
import "./rich.css";

export type RichTiptapEditor = NonNullable<ReturnType<typeof useEditor>>;

type Props = {
  content: string;
  documentPath?: string;
  readOnly: boolean;
  onChange: (content: string) => void;
  onError: (reason: unknown) => void;
  onEditor: (editor: RichTiptapEditor | null) => void;
  initialSelection?: RichSelection;
  onSelection?: (selection: RichSelection) => void;
  onPasteError?: (message: string) => void;
};

export function RichEditor({ content, documentPath, readOnly, onChange, onError, onEditor, initialSelection, onSelection, onPasteError }: Props) {
  const [initial] = useState(() => {
    const parsed = parseRichSource(content);
    if (!parsed.document.content?.length) {
      parsed.document = { ...parsed.document, content: [{ type: "paragraph" }] };
    }
    return parsed;
  });
  const onChangeRef = useRef(onChange);
  const onErrorRef = useRef(onError);
  const onSelectionRef = useRef(onSelection);
  const onPasteErrorRef = useRef(onPasteError);
  const suffix = useRef(initial.suffix);
  const preserver = useRef<RichSourcePreserver | null>(null);
  const serialize = (current: RichTiptapEditor) => {
    const markdown = current.getMarkdown();
    if (initial.lineEnding === "\r\n" && markdown.includes("\r")) {
      throw new Error("The rich editor cannot preserve mixed line endings.");
    }
    return markdown.replace(/\n/g, initial.lineEnding) + suffix.current;
  };
  const validated = useRef(false);
  const syncFailed = useRef(false);
  const readOnlyRef = useRef(readOnly);
  const documentPathRef = useRef(documentPath);
  const [ready, setReady] = useState(false);
  const [blockMenu, setBlockMenu] = useState(false);
  const [pendingBlock, setPendingBlock] = useState("");
  const pendingBlockRef = useRef<{ type: string; prefix: string } | null>(null);
  onChangeRef.current = onChange;
  onErrorRef.current = onError;
  onSelectionRef.current = onSelection;
  onPasteErrorRef.current = onPasteError;
  readOnlyRef.current = readOnly;
  documentPathRef.current = documentPath;
  const reportPasteError = (message: string) => {
    if (onPasteErrorRef.current) onPasteErrorRef.current(message);
    else onErrorRef.current(new Error(message));
  };
  const [extensions] = useState(() => createRichExtensions((reason) => {
    syncFailed.current = true;
    onErrorRef.current(reason);
    queueMicrotask(() => { if (editor && !editor.isDestroyed) editor.setEditable(false); });
  }, reportPasteError, () => documentPathRef.current));
  const handleImage = (view: RichTiptapEditor["view"], transfer: DataTransfer, position?: number) => {
    const { files, valid } = transferFiles(transfer);
    if (!valid || files.length !== 1) {
      reportPasteError("Insert one image at a time; no content was changed.");
      return;
    }
    const file = files[0];
    if (file.size === 0 || file.size > 10 * 1024 * 1024) {
      reportPasteError("The image must be nonempty and no larger than 10 MiB; no content was changed.");
      return;
    }
    if (imageTransferHasOtherContent(transfer)) {
      reportPasteError("The transfer contains an image and other content. Paste them separately; no content was changed.");
      return;
    }
    const originalDoc = view.state.doc;
    const originalSelection = view.state.selection;
    const path = documentPathRef.current;
    const read = new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error ?? new Error("Could not read the image."));
      reader.onload = () => reader.result instanceof ArrayBuffer ? resolve(reader.result) : reject(new Error("Could not read the image."));
      reader.readAsArrayBuffer(file);
    });
    void read.then((buffer) => invoke<string>("store_image", {
      data: Array.from(new Uint8Array(buffer)), documentPath: path ?? null,
    })).then((relative) => {
      if (view.isDestroyed || readOnlyRef.current || !view.state.doc.eq(originalDoc)
        || !view.state.selection.eq(originalSelection) || documentPathRef.current !== path) {
        reportPasteError(`Image saved as ${relative} in ${path ?? "app data"}, but the document changed before insertion. Paste it again.`);
        return;
      }
      let transaction = view.state.tr;
      if (position !== undefined) transaction = transaction.setSelection(TextSelection.near(transaction.doc.resolve(position)));
      const image = view.state.schema.nodes.image.create({ src: relative, alt: file.name || "Image" });
      view.dispatch(transaction.replaceSelectionWith(image).scrollIntoView());
    }).catch((reason: unknown) => reportPasteError(`Could not insert image: ${String(reason)}. No content was changed.`));
  };
  const onEditorRef = useRef(onEditor);
  onEditorRef.current = onEditor;
  const editor = useEditor({
    extensions: [...extensions, Markdown.configure({ markedOptions: { gfm: true } })],
    content: initial.document,
    editable: false,
    enableContentCheck: true,
    editorProps: {
      attributes: { "aria-label": "Rich document", role: "textbox", "aria-multiline": "true" },
      handleKeyDown: (view, event) => {
        const { $from, empty } = view.state.selection;
        if (event.key === "Escape" && pendingBlockRef.current) {
          pendingBlockRef.current = null;
          setPendingBlock("");
          return true;
        }
        if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && empty
          && $from.parent.type.name === "paragraph" && $from.parent.content.size === 0) {
          event.preventDefault();
          setBlockMenu(true);
          return true;
        }
        return false;
      },
      handleTextInput: (view, from, to, text) => {
        const { $from, empty } = view.state.selection;
        let pending = pendingBlockRef.current;
        if (!pending && text === " " && empty && from === to && $from.parent.type.name === "paragraph"
          && $from.parentOffset === $from.parent.content.size) {
          const prefix = $from.parent.textContent;
          const heading = /^(#{1,6})$/.exec(prefix);
          const type = heading ? `heading${heading[1].length}` : prefix === "-" ? "bullet"
            : prefix === "1." ? "ordered" : prefix === "[]" ? "task" : prefix === ">" ? "quote" : prefix === ">>" ? "toggle"
              : prefix === "```" ? "code" : "";
          if (type) {
            pendingBlockRef.current = { type, prefix: `${prefix} ` };
            setPendingBlock(type);
            view.dispatch(view.state.tr.insertText(" ", from, to));
            return true;
          }
        }
        if (!pending) return false;
        const { type, prefix } = pending;
        pendingBlockRef.current = null;
        setPendingBlock("");
        if (!empty || from !== to || $from.parent.type.name !== "paragraph" || $from.parent.textContent !== prefix
          || $from.parentOffset !== prefix.length || !text || text.includes("\n")) return false;
        const nodes = view.state.schema.nodes;
        const content = view.state.schema.text(text);
        const paragraph = nodes.paragraph.create(null, content);
        const block = type.startsWith("heading")
          ? nodes.heading.create({ level: Number(type.slice(7)) }, content)
          : type === "bullet" ? nodes.bulletList.create(null, nodes.listItem.create(null, paragraph))
            : type === "ordered" ? nodes.orderedList.create(null, nodes.listItem.create(null, paragraph))
              : type === "task" ? nodes.taskList.create(null, nodes.taskItem.create({ checked: false }, paragraph))
                : type === "code" ? nodes.codeBlock.create(null, content)
                  : type === "toggle" ? nodes.toggle.create(null, [nodes.toggleSummary.create(null, content), nodes.paragraph.create()])
                    : nodes.blockquote.create(null, paragraph);
        const transaction = view.state.tr.replaceWith($from.before(), $from.after(), block);
        if (type === "toggle") {
          transaction.setSelection(TextSelection.create(transaction.doc, $from.before() + 2 + text.length));
        }
        view.dispatch(transaction.scrollIntoView());
        return true;
      },
      handleDOMEvents: {
        drop: (_view, event) => {
          if (!event.dataTransfer || !unsupportedTransferContent(event.dataTransfer)) return false;
          event.preventDefault();
          if (!transferFiles(event.dataTransfer).hasFiles) {
            reportPasteError("Rich mode cannot drop embedded objects. No content was changed.");
          } else {
            const target = _view.posAtCoords({ left: event.clientX, top: event.clientY });
            if (!target) reportPasteError("Could not locate the drop position. No content was changed.");
            else handleImage(_view, event.dataTransfer, target.pos);
          }
          return true;
        },
        paste: (_view, event) => {
          if (unsupportedClipboardContent(event)) {
            event.preventDefault();
            if (event.clipboardData && transferFiles(event.clipboardData).hasFiles) handleImage(_view, event.clipboardData);
            else reportPasteError("Rich mode cannot paste embedded objects. No content was changed.");
            return true;
          }
          const clipboard = event.clipboardData;
          if (!clipboard || !Array.from(clipboard.types).includes("text/markdown")) return false;
          event.preventDefault();
          try {
            if (!editor) throw new Error("The rich editor is not ready.");
            insertRichMarkdown(editor, clipboard.getData("text/markdown"));
          } catch (reason) { reportPasteError(`Could not paste Markdown: ${String(reason)}. No content was changed.`); }
          return true;
        },
      },
    },
    onContentError: ({ error }) => onErrorRef.current(error),
    onCreate: ({ editor: current }) => {
      onEditorRef.current(current);
      try {
        if (initial.preserved) {
          preserver.current = new RichSourcePreserver(initial.lineEnding, initial.suffix, content, current.state);
        } else if (serialize(current) !== content || !richDocumentMatches(current.state.doc, initial.document)) {
          throw new Error("The rich editor could not preserve this document exactly.");
        }
        if (initialSelection) {
          const doc = current.state.doc;
          const anchor = Math.min(initialSelection.anchor, doc.content.size);
          const head = Math.min(initialSelection.head, doc.content.size);
          const selection = TextSelection.between(doc.resolve(anchor), doc.resolve(head));
          current.view.dispatch(current.state.tr.setSelection(selection));
        }
        validated.current = true;
        current.setEditable(!readOnlyRef.current);
        setReady(true);
      } catch (reason) { onErrorRef.current(reason); }
    },
    onDestroy: () => onEditorRef.current(null),
    onTransaction: ({ editor: current, transaction, appendedTransactions }) => {
      if (!validated.current || syncFailed.current || ![transaction, ...appendedTransactions].some((tr) => tr.docChanged)) return;
      try {
        const markdown = preserver.current
          ? preserver.current.serialize(current.state, [transaction, ...appendedTransactions])
          : serialize(current);
        if (!preserver.current && !richDocumentMatches(current.state.doc, parseRichSource(markdown).document)) {
          throw new Error("The rich editor could not preserve this edit.");
        }
        onChangeRef.current(markdown);
        const { anchor, head } = current.state.selection;
        onSelectionRef.current?.({ anchor, head });
      }
      catch (reason) {
        syncFailed.current = true;
        current.setEditable(false);
        onErrorRef.current(reason);
      }
    },
    onSelectionUpdate: ({ editor: current, transaction }) => {
      if (!validated.current || syncFailed.current || !transaction.before.eq(current.state.doc)) return;
      const { anchor, head } = current.state.selection;
      onSelectionRef.current?.({ anchor, head });
    },
  });
  useEffect(() => { if (validated.current) editor?.setEditable(!readOnly && !syncFailed.current); }, [editor, readOnly]);
  function prepareBlock(type: string) {
    pendingBlockRef.current = { type, prefix: "" };
    setPendingBlock(type);
    setBlockMenu(false);
    editor?.commands.focus();
  }
  return <div className="rich-editor">
    <div className="rich-toolbar" aria-label="Text formatting">
      <button disabled={!editor || !ready || readOnly} onClick={() => editor?.chain().focus().toggleBold().run()}>Bold</button>
      <button disabled={!editor || !ready || readOnly} onClick={() => editor?.chain().focus().toggleItalic().run()}>Italic</button>
      <button disabled={!editor || !ready || readOnly} onClick={() => editor?.chain().focus().toggleStrike().run()}>Strikethrough</button>
      <button disabled={!editor || !ready || readOnly} onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}>Heading</button>
      <select aria-label="Heading level" value="" disabled={!editor || !ready || readOnly} onChange={(event) => {
        const level = Number(event.target.value);
        if (level >= 1 && level <= 6) editor?.chain().focus().toggleHeading({ level: level as 1 | 2 | 3 | 4 | 5 | 6 }).run();
      }}>
        <option value="">Heading level</option>
        {[1, 2, 3, 4, 5, 6].map((level) => <option key={level} value={level}>Heading {level}</option>)}
      </select>
      <button disabled={!editor || !ready || readOnly} onClick={() => editor?.chain().focus().toggleBulletList().run()}>List</button>
      <button disabled={!editor || !ready || readOnly} onClick={() => editor?.chain().focus().toggleCodeBlock().run()}>Code block</button>
    </div>
    {blockMenu && <div className="rich-block-menu" role="menu" aria-label="Insert block" onKeyDown={(event) => {
      if (event.key === "Escape") { setBlockMenu(false); editor?.chain().focus().insertContent("/").run(); }
    }}>
      {[1, 2, 3, 4, 5, 6].map((level) => <button autoFocus={level === 1} role="menuitem" key={level} onClick={() => {
        prepareBlock(`heading${level}`);
      }}>Heading {level}</button>)}
      <button role="menuitem" onClick={() => prepareBlock("bullet")}>Bulleted list</button>
      <button role="menuitem" onClick={() => prepareBlock("ordered")}>Numbered list</button>
      <button role="menuitem" onClick={() => prepareBlock("task")}>Task list</button>
      <button role="menuitem" onClick={() => prepareBlock("quote")}>Quote</button>
      <button role="menuitem" onClick={() => prepareBlock("toggle")}>Toggle</button>
      <button role="menuitem" onClick={() => { setBlockMenu(false); editor?.chain().focus().toggleCodeBlock().run(); }}>Code block</button>
    </div>}
    {pendingBlock && <div role="status" className="pending-block">Type to create the block, or press Escape to cancel.</div>}
    <EditorContent editor={editor} className="rich-content" />
  </div>;
}
