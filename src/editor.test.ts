import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";

describe("Markdown source text", () => {
  it("preserves mixed line endings while editing", () => {
    const state = EditorState.create({
      doc: "first\r\nsecond\nthird\r",
      extensions: [EditorState.lineSeparator.of("\n")],
    });
    const edited = state.update({ changes: { from: 0, insert: "# " } }).state;
    expect(edited.sliceDoc()).toBe("# first\r\nsecond\nthird\r");
  });
});
