import { describe, expect, it } from "vitest";
import { activate, closeTab, moveTab, newTab, parseSession, reopenTab, type Session } from "./session";
import { resolveShortcuts } from "./commands";

const initial = (): Session => ({
  version: 1, tabs: [{ id: "one", name: "Untitled 1", content: "unsaved", cursor: 3 }],
  activeId: "one", mru: ["one"], closed: [], nextNumber: 2,
});

describe("workspace", () => {
  it("keeps closed unsaved documents and restores the most recently closed tab", () => {
    let session = newTab(initial(), "two");
    session = activate(session, "one");
    session = closeTab(session, "one");
    expect(session.activeId).toBe("two");
    expect(session.closed[0].content).toBe("unsaved");
    session = reopenTab(session);
    expect(session.activeId).toBe("one");
    expect(parseSession(JSON.stringify(session))).toEqual(session);
  });

  it("reorders tabs without changing the active document", () => {
    const session = newTab(initial(), "two");
    const moved = moveTab(session, "two", "one");
    expect(moved.tabs.map((tab) => tab.id)).toEqual(["two", "one"]);
    expect(moved.activeId).toBe("two");
  });

  it("rejects inconsistent recovery data instead of resetting it", () => {
    const session = { ...initial(), mru: ["missing"] };
    expect(() => parseSession(JSON.stringify(session))).toThrow("Inconsistent");
  });

  it("rejects unknown editor modes without overwriting recovery data", () => {
    const session = initial();
    const corrupted = { ...session, tabs: [{ ...session.tabs[0], mode: "unknown" }] };
    expect(() => parseSession(JSON.stringify(corrupted))).toThrow("Invalid");
  });

  it("preserves valid rich selections and rejects invalid ones", () => {
    const session = initial();
    const rich = { ...session, tabs: [{ ...session.tabs[0], mode: "rich", richSelection: { anchor: 2, head: 5 } }] };
    expect(parseSession(JSON.stringify(rich)).tabs[0].richSelection).toEqual({ anchor: 2, head: 5 });
    const invalid = { ...rich, tabs: [{ ...rich.tabs[0], richSelection: { anchor: -1, head: 2 } }] };
    expect(() => parseSession(JSON.stringify(invalid))).toThrow("Invalid");
  });

  it("keeps legacy shortcuts that occupy new formatting defaults", () => {
    const shortcuts = resolveShortcuts({ newTab: "Ctrl+B", open: "Ctrl+I", closeTab: "Ctrl+E" });
    expect(shortcuts.newTab).toBe("Ctrl+B");
    expect(shortcuts.open).toBe("Ctrl+I");
    expect(shortcuts.closeTab).toBe("Ctrl+E");
    expect(new Set(Object.values(shortcuts)).size).toBe(Object.keys(shortcuts).length);
    const session = { ...initial(), shortcuts: { newTab: "Ctrl+B", open: "Ctrl+I", closeTab: "Ctrl+E" } };
    expect(parseSession(JSON.stringify(session))).toEqual(session);
  });

  it("preserves an existing toggle shortcut binding when adding the toggle command", () => {
    const shortcuts = resolveShortcuts({ open: "Ctrl+Shift+U" });
    expect(shortcuts.open).toBe("Ctrl+Shift+U");
    expect(shortcuts.insertToggle).not.toBe(shortcuts.open);
    expect(new Set(Object.values(shortcuts)).size).toBe(Object.keys(shortcuts).length);
  });
});
