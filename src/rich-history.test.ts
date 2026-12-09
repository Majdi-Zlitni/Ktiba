// @vitest-environment jsdom
import { getSchema } from "@tiptap/core";
import { closeHistory, history, redo, redoDepth, undo, undoDepth } from "@tiptap/pm/history";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import { parseRichSource, richExtensions, RichSourcePreserver } from "./rich";

function harness(initial: string, depth = 3) {
  const parsed = parseRichSource(initial);
  const schema = getSchema(richExtensions);
  let state = EditorState.create({
    doc: schema.nodeFromJSON(parsed.document),
    plugins: [history({ depth, newGroupDelay: 500 })],
  });
  let source = initial;
  const preserver = new RichSourcePreserver(parsed.lineEnding, parsed.suffix, source, state);
  const retained = preserver as unknown as { snapshots: string[]; removed: unknown[]; removedSize: number };
  const apply = (transaction: Transaction) => {
    const result = state.applyTransaction(transaction);
    state = result.state;
    source = preserver.serialize(state, result.transactions);
  };
  return {
    get state() { return state; },
    get source() { return source; },
    retained,
    apply,
    undo() { return undo(state, apply); },
    redo() { return redo(state, apply); },
  };
}

describe("bounded rich source history", () => {
  it("keeps one snapshot per grouped history event across hundreds of edits", () => {
    const initial = "alpha_value\n\nother\n";
    const h = harness(initial);
    for (let i = 0; i < 400; i++) h.apply(h.state.tr.insertText("x", 1 + i).setTime(10000 + i));
    const changed = h.source;
    expect(undoDepth(h.state)).toBe(1);
    expect(h.retained.snapshots).toHaveLength(2);
    expect(h.retained.removed).toHaveLength(0);
    expect(h.undo()).toBe(true);
    expect(h.source).toBe(initial);
    expect(h.redo()).toBe(true);
    expect(h.source).toBe(changed);
  });

  it("discards snapshots when ProseMirror truncates history and restores every remaining event", () => {
    const h = harness("alpha_value\n\nother\n");
    const versions = [h.source];
    for (let i = 0; i < 150; i++) {
      h.apply(closeHistory(h.state.tr.insertText("x", 1).setTime(10000 + i * 1000)));
      versions.push(h.source);
      expect(h.retained.snapshots.length).toBe(undoDepth(h.state) + redoDepth(h.state) + 1);
    }
    const retainedEvents = undoDepth(h.state);
    expect(retainedEvents).toBeLessThan(24);
    for (let i = 1; i <= retainedEvents; i++) {
      expect(h.undo()).toBe(true);
      expect(h.source).toBe(versions[versions.length - 1 - i]);
    }
    for (let i = retainedEvents - 1; i >= 0; i--) {
      expect(h.redo()).toBe(true);
      expect(h.source).toBe(versions[versions.length - 1 - i]);
    }
    expect(h.undo()).toBe(true);
    const beforeBranch = h.source;
    h.apply(closeHistory(h.state.tr.insertText("y", 1)));
    const branch = h.source;
    expect(redoDepth(h.state)).toBe(0);
    expect(h.retained.snapshots.length).toBe(undoDepth(h.state) + 1);
    expect(h.undo()).toBe(true);
    expect(h.source).toBe(beforeBranch);
    expect(h.redo()).toBe(true);
    expect(h.source).toBe(branch);
  });

  it("bounds deleted blocks and rejects an edit that could restore evicted spelling", () => {
    const initial = Array.from({ length: 130 }, (_, i) => `block_${i}`).concat("anchor_value").join("\n\n") + "\n";
    const h = harness(initial);
    const first = h.state.doc.child(0);
    for (let i = 0; i < 130; i++) {
      h.apply(closeHistory(h.state.tr.delete(0, h.state.doc.child(0).nodeSize)));
    }
    expect(h.source).toBe("anchor_value\n");
    expect(h.retained.removed.length).toBeLessThanOrEqual(128);
    expect(h.retained.removedSize).toBeLessThanOrEqual(1024 * 1024);
    expect(() => h.apply(closeHistory(h.state.tr.insert(0, first)))).toThrow("evicted source block");
    expect(h.source).toBe("anchor_value\n");
    expect(h.state.doc.textContent).toBe("block_0anchor_value");
  });

  it("rejects an untracked change after undo rather than losing redo source", () => {
    const h = harness("alpha_value\n\nother\n");
    h.apply(closeHistory(h.state.tr.insertText("x", 1)));
    expect(h.undo()).toBe(true);
    expect(() => h.apply(h.state.tr.insertText("y", 1).setMeta("addToHistory", false)))
      .toThrow("could not preserve this history change");
    expect(h.source).toBe("alpha_value\n\nother\n");
    expect(h.state.doc.textContent).toBe("yalpha_valueother");
  });

  it("evicts an oversized removed block instead of retaining its content", () => {
    const initial = `${"x".repeat(530000)}\n\nanchor_value\n`;
    const h = harness(initial);
    const first = h.state.doc.child(0);
    h.apply(closeHistory(h.state.tr.delete(0, first.nodeSize)));
    expect(h.retained.removedSize).toBeLessThanOrEqual(1024 * 1024);
    expect(h.retained.removed).toHaveLength(0);
    expect(() => h.apply(closeHistory(h.state.tr.insert(0, first)))).toThrow("evicted source block");
    expect(h.source).toBe("anchor_value\n");
  });
});
