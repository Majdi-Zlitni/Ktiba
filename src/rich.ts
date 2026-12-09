import { MarkdownManager } from "@tiptap/markdown";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import Strike from "@tiptap/extension-strike";
import Bold from "@tiptap/extension-bold";
import Italic from "@tiptap/extension-italic";
import Code from "@tiptap/extension-code";
import Link from "@tiptap/extension-link";
import Paragraph from "@tiptap/extension-paragraph";
import StarterKit from "@tiptap/starter-kit";
import { Extension, type Editor } from "@tiptap/core";
import { Fragment, Slice, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Mapping } from "@tiptap/pm/transform";
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { isHistoryTransaction, redoDepth, undoDepth } from "@tiptap/pm/history";
import type { JSONContent } from "@tiptap/core";
import { RichCodeBlock } from "./RichCodeBlock";
import { RichToggle, RichToggleSummary } from "./RichToggle";
import { createRichImage, localImagePath } from "./RichImage";

const RichLink = Link.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      bare: { default: false, rendered: false },
    };
  },
  parseMarkdown(token, helpers) {
    return helpers.applyMark("link", helpers.parseInline(token.tokens || []), {
      href: token.href,
      title: token.title || null,
      bare: typeof token.raw === "string" && /^https?:\/\//i.test(token.raw) && token.raw === token.text && token.raw === token.href,
    });
  },
  renderMarkdown(node, helpers, context) {
    const text = helpers.renderChildren(node);
    const href = node.attrs?.href ?? "";
    const title = node.attrs?.title ?? "";
    if (node.attrs?.bare && !title && context.meta?.markText === href) return text;
    return title ? `[${text}](${href} "${title}")` : `[${text}](${href})`;
  },
});

const RichParagraph = Paragraph.extend({
  parseMarkdown(token, helpers) {
    if (token.tokens?.length === 1 && token.tokens[0].type === "image") {
      return helpers.createNode("paragraph", {}, helpers.parseInline(token.tokens));
    }
    return this.parent!(token, helpers);
  },
});

const TwoHyphenDivider = Extension.create({
  name: "twoHyphenDivider",
  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { selection } = this.editor.state;
        const { $from, empty } = selection;
        if (!empty || $from.parent.type.name !== "paragraph" || $from.parent.textContent !== "--"
          || $from.parentOffset !== 2) return false;
        const divider = this.editor.schema.nodes.horizontalRule.create();
        this.editor.view.dispatch(this.editor.state.tr.replaceWith($from.before(), $from.after(), divider).scrollIntoView());
        return true;
      },
    };
  },
});

export function createRichExtensions(
  onSyncError: (reason: unknown) => void = (reason) => { throw reason; },
  onPasteError: (message: string) => void = (message) => { throw new Error(message); },
  documentPath: () => string | undefined = () => undefined,
) {
  return [
    StarterKit.configure({ link: false, trailingNode: false, strike: false, bold: false, italic: false, code: false, underline: false, codeBlock: false, paragraph: false }),
    RichParagraph,
    RichLink.configure({ openOnClick: false }),
    Bold.extend({ addKeyboardShortcuts() { return {}; } }),
    Italic.extend({ addKeyboardShortcuts() { return {}; } }),
    Code.extend({ addKeyboardShortcuts() { return {}; } }),
    Strike.extend({ addKeyboardShortcuts() { return {}; } }),
    RichCodeBlock.configure({ onSyncError, onPasteError }),
    RichToggle, RichToggleSummary, createRichImage(documentPath),
    TwoHyphenDivider,
    Table, TableRow, TableCell, TableHeader, TaskList, TaskItem,
  ];
}

export const richExtensions = createRichExtensions();

const manager = new MarkdownManager({ extensions: richExtensions, markedOptions: { gfm: true } });

function walkRichTokens(tokens: Parameters<typeof manager.instance.walkTokens>[0], visit: Parameters<typeof manager.instance.walkTokens>[1]) {
  manager.instance.walkTokens(tokens, (token) => {
    visit(token);
    if (token.type === "toggle" && Array.isArray(token.tokens)) walkRichTokens(token.tokens, visit);
  });
}

export function trailingLineEndings(source: string) {
  return source.match(/(?:\r?\n)+$/)?.[0] ?? "";
}

function assertNoEmbeddedHtml(source: string) {
  const tokens = manager.instance.lexer(source);
  let containsHtml = false;
  walkRichTokens(tokens, (token) => { if (token.type === "html") containsHtml = true; });
  if (containsHtml) {
    throw new Error("Rich mode does not support embedded HTML. Your source has not changed.");
  }
}

type SourceBlock = { raw: string; separator: string };
type PreservedSource = { prefix: string; blocks: SourceBlock[] };

function preservedSource(source: string, document: JSONContent): PreservedSource {
  const tokens = manager.instance.lexer(source);
  const allowed = new Set(["space", "paragraph", "text", "escape", "strong", "em", "del", "codespan", "br",
    "link", "image", "heading", "list", "list_item", "taskList", "taskItem", "code", "blockquote", "hr", "table", "toggle"]);
  let unsupported = false;
  walkRichTokens(tokens, (token) => { if (!allowed.has(token.type)) unsupported = true; });
  if (unsupported || tokens.map((token) => token.raw).join("") !== source) {
    throw new Error("Rich mode cannot preserve this Markdown exactly. Stay in source mode to avoid changing it.");
  }
  const rawBlocks: SourceBlock[] = [];
  let prefix = "";
  for (const token of tokens) {
    if (token.type === "space") {
      if (rawBlocks.length) rawBlocks[rawBlocks.length - 1].separator += token.raw;
      else prefix += token.raw;
      continue;
    }
    const raw = token.raw.replace(/\n+$/, "");
    const separator = token.raw.slice(raw.length);
    rawBlocks.push({ raw, separator });
  }
  const nodes = document.content ?? [];
  const empty = (index: number) => nodes[index]?.type === "paragraph" && !nodes[index].content?.length;
  const blocks: SourceBlock[] = [];
  let realIndex = 0;
  for (let index = 0; index < nodes.length; index++) {
    if (empty(index)) {
      blocks.push({ raw: "", separator: index < nodes.length - 1 ? "\n\n" : "" });
      continue;
    }
    const block = rawBlocks[realIndex++];
    const parsed = block && manager.parse(block.raw).content;
    if (!block || parsed?.length !== 1 || JSON.stringify(parsed[0]) !== JSON.stringify(nodes[index])) {
      throw new Error("Rich mode cannot preserve this Markdown exactly. Stay in source mode to avoid changing it.");
    }
    let followingEmpty = 0;
    while (empty(index + followingEmpty + 1)) followingEmpty++;
    const extra = Math.max(0, followingEmpty - (index + followingEmpty === nodes.length - 1 ? 1 : 0));
    const removed = "\n\n".repeat(extra);
    if (!block.separator.endsWith(removed)) throw new Error("Rich mode cannot preserve this Markdown exactly. Stay in source mode to avoid changing it.");
    blocks.push({ raw: block.raw, separator: removed ? block.separator.slice(0, -removed.length) : block.separator });
  }
  const firstReal = nodes.findIndex((_, index) => !empty(index));
  const leading = "\n\n".repeat(firstReal < 0 ? Math.max(0, nodes.length - 1) : firstReal);
  if (!prefix.endsWith(leading) || realIndex !== rawBlocks.length) {
    throw new Error("Rich mode cannot preserve this Markdown exactly. Stay in source mode to avoid changing it.");
  }
  if (leading) prefix = prefix.slice(0, -leading.length);
  return { prefix, blocks };
}

export function parseRichSource(source: string) {
  assertNoEmbeddedHtml(source);
  const lineEnding = source.includes("\r\n") && !/(^|[^\r])\n|\r(?!\n)/.test(source) ? "\r\n" : "\n";
  const normalized = lineEnding === "\r\n" ? source.replace(/\r\n/g, "\n") : source;
  let parsed = manager.parse(normalized);
  let serialized = manager.serialize(parsed);
  const normalizedSuffix = serialized === normalized ? "" : trailingLineEndings(normalized);
  if (normalizedSuffix && serialized + normalizedSuffix !== normalized) {
    parsed = manager.parse(normalized.slice(0, -normalizedSuffix.length));
    serialized = manager.serialize(parsed);
  }
  const suffix = normalizedSuffix.replace(/\n/g, lineEnding);
  const exact = (serialized + normalizedSuffix).replace(/\n/g, lineEnding) === source;
  const body = normalizedSuffix ? normalized.slice(0, -normalizedSuffix.length) : normalized;
  let preserved: PreservedSource | undefined;
  try {
    preserved = preservedSource(body, parsed);
  } catch (reason) {
    if (!exact) throw reason;
  }
  return { document: parsed, suffix, lineEnding, preserved, exact };
}

export function parseLosslessMarkdown(source: string) {
  return parseRichSource(source).document;
}

function withoutLinkSpelling(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutLinkSpelling);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "bare")
    .map(([key, child]) => [key, withoutLinkSpelling(child)]));
}

export function richDocumentMatches(doc: ProseMirrorNode, parsed: JSONContent) {
  const content = parsed.content?.length ? parsed : { ...parsed, content: [{ type: "paragraph" }] };
  return doc.type.schema.nodeFromJSON(withoutLinkSpelling(doc.toJSON()))
    .eq(doc.type.schema.nodeFromJSON(withoutLinkSpelling(content)));
}

type TrackedBlock = SourceBlock & { node: ProseMirrorNode; position: number };
const maxRemovedBlocks = 128;
const maxRemovedSize = 1024 * 1024;

function serializeBlock(node: ProseMirrorNode) {
  const normal = manager.serialize({ type: "doc", content: [node.toJSON()] });
  if (node.type.name !== "paragraph" || node.childCount !== 1 || !node.firstChild?.isText
    || node.firstChild.marks.length) return normal;
  const matches = (source: string) => {
    try { return richDocumentMatches(node.type.schema.node("doc", null, [node]), manager.parse(source)); }
    catch { return false; }
  };
  if (matches(normal)) return normal;
  const escaped = node.textContent.replace(/[\\`*_{}\[\]()#+.!<>-]/g, "\\$&")
    .replace(/ +$/, (spaces) => "&#32;".repeat(spaces.length));
  return matches(escaped) ? escaped : normal;
}

function patchPlainText(block: TrackedBlock, next: ProseMirrorNode) {
  let change: { before: string; after: string } | undefined;
  const compare = (a: unknown, b: unknown): boolean => {
    if (typeof a === "string" && typeof b === "string") return a === b;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, i) => compare(value, b[i]));
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return a === b;
    const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) return false;
    return keys.every((key) => {
      if (key === "text" && typeof left[key] === "string" && typeof right[key] === "string" && left[key] !== right[key]) {
        if (change) return false;
        change = { before: left[key], after: right[key] };
        return true;
      }
      return Object.hasOwn(right, key) && compare(left[key], right[key]);
    });
  };
  if (!compare(block.node.toJSON(), next.toJSON()) || !change) return undefined;
  const { before, after } = change;
  const index = block.raw.indexOf(before);
  if (!before || index < 0 || block.raw.indexOf(before, index + 1) >= 0) return undefined;
  return block.raw.slice(0, index) + after + block.raw.slice(index + before.length);
}

export class RichSourcePreserver {
  private blocks: TrackedBlock[] = [];
  private previous: ProseMirrorNode;
  private prefix = "";
  private readonly snapshots: string[] = [];
  private snapshotIndex = -1;
  private undoCount: number;
  private redoCount: number;
  private readonly removed: TrackedBlock[] = [];
  private removedSize = 0;
  private readonly evicted = new Uint8Array(8192);

  constructor(
    private readonly lineEnding: string,
    private readonly suffix: string,
    source: string,
    state: EditorState,
  ) {
    this.previous = state.doc;
    this.undoCount = undoDepth(state);
    this.redoCount = redoDepth(state);
    this.accept(source, state.doc);
    this.snapshots.push(source);
    this.snapshotIndex = 0;
  }

  private record(source: string, state: EditorState) {
    const depth = undoDepth(state);
    if (depth > this.undoCount + 1
      || (depth < this.undoCount && this.undoCount + 1 - depth > this.snapshotIndex)
      || (depth === this.undoCount && this.redoCount > 0 && redoDepth(state) > 0)) {
      throw new Error("The rich editor could not preserve this history change.");
    }
    // Keep only the final source for each ProseMirror history event, not each keystroke.
    this.snapshots.splice(this.snapshotIndex + 1);
    if (depth > this.undoCount) {
      this.snapshots.push(source);
    } else if (depth < this.undoCount) {
      const trimmed = this.undoCount + 1 - depth;
      this.snapshots.splice(0, trimmed);
      this.snapshots.push(source);
    } else {
      this.snapshots[this.snapshotIndex] = source;
    }
    this.snapshotIndex = this.snapshots.length - 1;
    this.undoCount = depth;
    this.redoCount = redoDepth(state);
  }

  private hashes(node: ProseMirrorNode) {
    const value = JSON.stringify(node.toJSON());
    let first = 2166136261, second = 5381;
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index);
      first = Math.imul(first ^ code, 16777619);
      second = Math.imul(second, 33) ^ code;
    }
    return [first & 65535, second & 65535];
  }

  private wasEvicted(node: ProseMirrorNode) {
    return this.hashes(node).every((hash) => (this.evicted[hash >>> 3] & (1 << (hash & 7))) !== 0);
  }

  private rememberRemoved(block: TrackedBlock) {
    this.removed.push(block);
    this.removedSize += block.raw.length + block.separator.length + block.node.nodeSize;
    while (this.removed.length > maxRemovedBlocks || this.removedSize > maxRemovedSize) {
      const evicted = this.removed.shift()!;
      this.removedSize -= evicted.raw.length + evicted.separator.length + evicted.node.nodeSize;
      // Remember possible evictions without retaining their content; false positives are rejected safely.
      for (const hash of this.hashes(evicted.node)) this.evicted[hash >>> 3] |= 1 << (hash & 7);
    }
  }

  private accept(source: string, doc: ProseMirrorNode) {
    if (!source.endsWith(this.suffix)) throw new Error("The rich editor could not preserve the original line endings.");
    const body = (this.suffix ? source.slice(0, -this.suffix.length) : source)
      .replace(/\r\n/g, "\n");
    const parsed = parseRichSource(body);
    const allEmpty = doc.childCount > 1 && Array.from({ length: doc.childCount }, (_, index) => doc.child(index))
      .every((node) => node.type.name === "paragraph" && node.content.size === 0);
    const parsedEmpty = !(parsed.document.content ?? []).some((node) => node.type !== "paragraph" || node.content?.length);
    if (!richDocumentMatches(doc, parsed.document) && !(allEmpty && parsedEmpty)) {
      throw new Error("The rich editor could not preserve this document structure.");
    }
    const preserved = preservedSource(body, parsed.document);
    const blocks: TrackedBlock[] = [];
    if (allEmpty && parsedEmpty && /^\n*$/.test(body)) {
      const generated = "\n\n".repeat(doc.childCount - 1);
      if (!preserved.prefix.endsWith(generated)) throw new Error("The rich editor could not map empty paragraphs.");
      doc.forEach((node, position, index) => blocks.push({
        raw: "", separator: index < doc.childCount - 1 ? "\n\n" : "", node, position,
      }));
      this.prefix = preserved.prefix.slice(0, -generated.length);
      this.blocks = blocks;
      this.previous = doc;
      return;
    }
    doc.forEach((node, position, index) => {
      const block = preserved.blocks[index] ?? (body === "" && doc.childCount === 1 && node.type.name === "paragraph" && node.content.size === 0
        ? { raw: "", separator: "" } : undefined);
      if (!block) throw new Error("The rich editor could not map this source.");
      blocks.push({ ...block, node, position });
    });
    this.prefix = preserved.prefix;
    this.blocks = blocks;
    this.previous = doc;
  }

  serialize(state: EditorState, transactions: readonly Transaction[]) {
    const doc = state.doc;
    if (transactions.some(isHistoryTransaction)) {
      const direction = redoDepth(state) > this.redoCount ? -1
        : undoDepth(state) > this.undoCount ? 1 : 0;
      const index = this.snapshotIndex + direction;
      if (!direction || index < 0 || index >= this.snapshots.length) {
        throw new Error("The rich editor could not restore the original source for this history step.");
      }
      const source = this.snapshots[index];
      this.accept(source, doc);
      this.snapshotIndex = index;
      this.undoCount = undoDepth(state);
      this.redoCount = redoDepth(state);
      return source;
    }
    const next: { node: ProseMirrorNode; position: number; source?: SourceBlock }[] = [];
    doc.forEach((node, position) => next.push({ node, position }));
    const mapping = new Mapping();
    const canMap = transactions.length > 0 && transactions[0].before.eq(this.previous);
    if (canMap) transactions.forEach((transaction) => mapping.appendMapping(transaction.mapping));
    const used = new Set<TrackedBlock>();
    const assign = (block: TrackedBlock, index: number) => {
      if (next[index].source || used.has(block)) return false;
      next[index].source = { raw: block.raw, separator: block.separator };
      used.add(block);
      return true;
    };
    if (canMap) {
      for (const block of this.blocks) {
        const mapped = mapping.mapResult(block.position, 1);
        const index = next.findIndex((entry) => entry.position === mapped.pos && entry.node.eq(block.node));
        if (!mapped.deleted && index >= 0) assign(block, index);
      }
    }
    next.forEach((entry, index) => {
      if (entry.source) return;
      const sameObject = this.blocks.filter((block) => !used.has(block) && block.node === entry.node);
      if (sameObject.length === 1) assign(sameObject[0], index);
    });
    next.forEach((entry, index) => {
      if (entry.source) return;
      if (this.wasEvicted(entry.node)) throw new Error("This edit may restore an evicted source block and cannot be preserved safely.");
      const matches = [...this.blocks, ...this.removed]
        .filter((block) => !used.has(block) && block.node.eq(entry.node));
      const spellings = new Set(matches.map((block) => JSON.stringify([block.raw, block.separator])));
      if (spellings.size > 1) throw new Error("This edit has ambiguous source spelling and cannot be preserved safely.");
      if (matches.length) assign(matches[0], index);
    });
    const rendered = next.map((entry) => {
      if (entry.source) return entry.source;
      let separator = "\n\n";
      let raw: string | undefined;
      if (canMap) {
        const old = this.blocks.find((block) => !used.has(block)
          && mapping.map(block.position, -1) === entry.position
          && mapping.map(block.position + block.node.nodeSize, 1) === entry.position + entry.node.nodeSize);
        if (old) {
          used.add(old);
          separator = old.separator;
          raw = patchPlainText(old, entry.node);
        }
      }
      return { raw: raw ?? serializeBlock(entry.node), separator,
        fallback: raw === undefined ? undefined : serializeBlock(entry.node) };
    });
    for (const block of this.blocks) {
      if (!used.has(block)) this.rememberRemoved(block);
    }
    const compose = (fallback: boolean) => {
      const normalized = this.prefix + rendered.map((block, index) =>
        (fallback && "fallback" in block && block.fallback !== undefined ? block.fallback : block.raw)
        + (index < rendered.length - 1 ? block.separator || "\n\n" : "")).join("");
      if (normalized.includes("\r")) throw new Error("The rich editor cannot preserve mixed line endings.");
      return normalized.replace(/\n/g, this.lineEnding) + this.suffix;
    };
    const source = compose(false);
    try {
      this.accept(source, doc);
      this.record(source, state);
      return source;
    } catch (reason) {
      if (!rendered.some((block) => "fallback" in block && block.fallback !== undefined)) throw reason;
      const fallback = compose(true);
      this.accept(fallback, doc);
      this.record(fallback, state);
      return fallback;
    }
  }
}

export function normalizeRichSource(source: string) {
  assertNoEmbeddedHtml(source);
  const tokens = manager.instance.lexer(source);
  walkRichTokens(tokens, (token) => {
    if (token.type === "image" && typeof token.href !== "string") throw new Error("Invalid Markdown image.");
  });
  const parsed = manager.parse(source);
  const normalized = manager.serialize(parsed);
  const reparsed = parseLosslessMarkdown(normalized);
  if (JSON.stringify(parsed) !== JSON.stringify(reparsed)) {
    throw new Error("A normalized copy would change the document structure.");
  }
  return normalized;
}

export function localImagesInMarkdown(source: string) {
  const paths = new Set<string>();
  walkRichTokens(manager.instance.lexer(source), (token) => {
    if (token.type !== "image") return;
    if (typeof token.href !== "string") throw new Error("Invalid Markdown image path.");
    const path = localImagePath(token.href);
    if (path !== null) paths.add(path);
  });
  return [...paths];
}

export function insertRichToggle(editor: Editor) {
  if (!editor.isEditable) throw new Error("The rich editor is not ready.");
  const { state } = editor;
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type.name !== "paragraph" || $from.parent.content.size !== 0) {
    throw new Error("Place the cursor in an empty paragraph to insert a toggle.");
  }
  const title = "Toggle";
  const node = state.schema.nodes.toggle.create(null, [
    state.schema.nodes.toggleSummary.create(null, state.schema.text(title)),
    state.schema.nodes.paragraph.create(),
  ]);
  const transaction = state.tr.replaceWith($from.before(), $from.after(), node);
  transaction.setSelection(TextSelection.create(transaction.doc, $from.before() + 2, $from.before() + 2 + title.length));
  editor.view.dispatch(transaction.scrollIntoView());
  editor.commands.focus();
}

export function insertRichSnippet(editor: Editor, content: string) {
  if (!editor.isEditable || !editor.markdown) throw new Error("The rich editor is not ready.");
  const { state } = editor;
  const { $from, $to } = state.selection;
  const emptyDocument = state.doc.childCount === 0 && state.selection.empty;
  if (!emptyDocument && (!$from.sameParent($to) || !$from.parent.inlineContent)) {
    throw new Error("Select text within one paragraph or code block to insert a snippet.");
  }
  const text = content.replace(/\r\n?/g, "\n");
  let transaction = state.tr;
  if ($from.parent.type.spec.code) {
    transaction = transaction.insertText(text);
  } else {
    const marks = state.storedMarks ?? $from.marks();
    const parts = text.split("\n");
    const nodes = parts.flatMap((part, index) => [
      ...(index ? [state.schema.nodes.hardBreak.create()] : []),
      ...(part ? [state.schema.text(part, marks)] : []),
    ]);
    const fragment = Fragment.fromArray(nodes);
    transaction = emptyDocument
      ? transaction.insert(0, state.schema.nodes.paragraph.create(null, fragment))
      : transaction.replaceSelection(new Slice(fragment, 0, 0));
  }
  const markdown = editor.markdown.serialize(transaction.doc.toJSON());
  const roundTrip = state.schema.nodeFromJSON(parseLosslessMarkdown(markdown));
  if (!roundTrip.eq(transaction.doc)) {
    throw new Error("This snippet cannot be inserted here without changing the document.");
  }
  editor.view.dispatch(transaction.scrollIntoView());
}

export function insertRichMarkdown(editor: Editor, source: string) {
  if (!editor.isEditable || !editor.markdown) throw new Error("The rich editor is not ready.");
  const parsed = parseRichSource(source);
  if (!parsed.exact) throw new Error("This Markdown's source spelling cannot be preserved here; paste in source mode.");
  if (source.includes("\r\n")) throw new Error("CRLF line endings cannot be preserved here; paste in source mode.");
  if (parsed.suffix) throw new Error("Trailing line endings cannot be preserved here; paste in source mode.");
  const { state } = editor;
  const doc = state.schema.nodeFromJSON(parsed.document);
  const { $from, $to } = state.selection;
  if (!$from.sameParent($to) || $from.parent.type.name !== "paragraph") {
    throw new Error("Paste Markdown within one paragraph, or into an empty paragraph for blocks.");
  }
  let transaction = state.tr;
  if (doc.childCount === 1 && doc.firstChild?.type.name === "paragraph") {
    transaction = transaction.replaceSelection(new Slice(doc.firstChild.content, 0, 0));
  } else if (state.selection.empty && $from.parent.content.size === 0 && doc.childCount > 0) {
    transaction = transaction.replaceWith($from.before(), $from.after(), doc.content);
  } else {
    throw new Error("Paste block Markdown into an empty paragraph.");
  }
  const serialized = editor.markdown.serialize(transaction.doc.toJSON());
  const roundTrip = state.schema.nodeFromJSON(parseLosslessMarkdown(serialized));
  if (!roundTrip.eq(transaction.doc)) throw new Error("The pasted Markdown cannot be preserved here.");
  editor.view.dispatch(transaction.scrollIntoView());
}
