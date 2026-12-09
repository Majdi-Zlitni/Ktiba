import { Node } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

export const RichToggleSummary = Node.create({
  name: "toggleSummary",
  priority: 1000,
  content: "inline*",
  defining: true,
  parseHTML() { return [{ tag: "summary" }]; },
  renderHTML() { return ["summary", 0]; },
  renderMarkdown(node, helpers) { return helpers.renderChildren(node); },
  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { state, view } = this.editor;
        const { $from, $to } = state.selection;
        if ($from.parent.type.name !== "toggleSummary" || !$from.sameParent($to)) return false;
        const position = $from.after() + 1;
        view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(position))).scrollIntoView());
        return true;
      },
    };
  },
});

export const RichToggle = Node.create({
  name: "toggle",
  group: "block",
  content: "toggleSummary block+",
  defining: true,
  parseHTML() { return [{ tag: "details" }]; },
  renderHTML() { return ["details", { open: "" }, 0]; },
  addNodeView() {
    return () => {
      const dom = document.createElement("details");
      dom.open = true;
      return {
        dom,
        contentDOM: dom,
        ignoreMutation: (mutation) => mutation.type === "attributes" && mutation.target === dom && mutation.attributeName === "open",
      };
    };
  },
  parseMarkdown(token, helpers) {
    const body = helpers.parseChildren(token.bodyTokens ?? []);
    return helpers.createNode("toggle", {}, [
      helpers.createNode("toggleSummary", {}, helpers.parseInline(token.summaryTokens ?? [])),
      ...(body.length ? body : [helpers.createNode("paragraph")]),
    ]);
  },
  renderMarkdown(node, helpers) {
    const [summary, ...body] = node.content ?? [];
    return `<details>\n<summary>${summary ? helpers.renderChildren(summary) : ""}</summary>\n\n${helpers.renderChildren(body, "\n\n")}\n\n</details>`;
  },
  markdownTokenizer: {
    name: "toggle",
    level: "block",
    start(src) {
      const index = src.search(/\n<details>\r?\n<summary>/);
      return index < 0 ? -1 : index + 1;
    },
    tokenize(src, _tokens, lexer) {
      const match = /^<details>\n<summary>([^\n]*?)<\/summary>\n\n([\s\S]*?)\n\n<\/details>(?=\n|$)/.exec(src);
      if (!match) return;
      const summaryTokens = lexer.inlineTokens(match[1]);
      const bodyTokens = lexer.blockTokens(match[2]);
      return { type: "toggle", raw: match[0], summaryTokens, bodyTokens, tokens: [...summaryTokens, ...bodyTokens] };
    },
  },
});
