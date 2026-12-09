// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarkdownEditor } from "./MarkdownEditor";

afterEach(cleanup);

describe("Markdown editor", () => {
  it("reports edits without normalizing existing line endings", () => {
    const onChange = vi.fn();
    const { getByRole } = render(<MarkdownEditor initialContent={"a\r\nb\nc"} readOnly={false} onChange={onChange} />);
    const content = getByRole("textbox", { name: "Scratch document" });
    const view = EditorView.findFromDOM(content);
    expect(view).not.toBeNull();
    act(() => { view!.dispatch({ changes: { from: 0, insert: "# " } }); });
    expect(onChange).toHaveBeenLastCalledWith("# a\r\nb\nc", 0);
  });

  it("parses fenced JavaScript as JavaScript while preserving source text", async () => {
    await languages.find((language) => language.name === "JavaScript")!.load();
    const source = "```javascript\nconst answer = 42;\n```";
    const { getByRole } = render(<MarkdownEditor initialContent={source} readOnly={false} onChange={vi.fn()} />);
    const view = EditorView.findFromDOM(getByRole("textbox", { name: "Scratch document" }))!;
    expect(syntaxTree(view.state).resolveInner(source.indexOf("answer"), 1).name).toBe("VariableDefinition");
    expect(view.state.sliceDoc()).toBe(source);
  });

  it("switches highlighting theme without replacing the editor or changing its content", () => {
    const source = "# Heading\n\nText";
    const { getByRole, rerender } = render(<MarkdownEditor initialContent={source} theme="dark" readOnly={false} onChange={vi.fn()} />);
    const view = EditorView.findFromDOM(getByRole("textbox", { name: "Scratch document" }))!;
    act(() => { view.dispatch({ selection: { anchor: 4 } }); });
    rerender(<MarkdownEditor initialContent={source} theme="light" readOnly={false} onChange={vi.fn()} />);
    expect(EditorView.findFromDOM(getByRole("textbox", { name: "Scratch document" }))).toBe(view);
    expect(view.state.sliceDoc()).toBe(source);
    expect(view.state.selection.main.head).toBe(4);
  });
});
