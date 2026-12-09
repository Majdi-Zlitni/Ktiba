// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import exactLesson from "./fixtures/ai103-lesson-exact.md?raw";
import contributing from "../CONTRIBUTING.md?raw";
import readme from "../README.md?raw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { version } from "../package.json";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  onCloseRequested: vi.fn(),
  destroy: vi.fn(),
  close: vi.fn(),
  takeRequests: vi.fn(),
  listen: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: (command: string, args?: unknown) =>
  command === "take_open_requests" ? mocks.takeRequests() : mocks.invoke(command, args),
  convertFileSrc: (path: string) => `asset://${path}`,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: mocks.onCloseRequested, destroy: mocks.destroy, close: mocks.close }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));

import { App } from "./App";
import { RichEditor, type RichTiptapEditor } from "./RichEditor";
import { insertRichSnippet, normalizeRichSource, parseLosslessMarkdown } from "./rich";
import type { Session } from "./session";

const session: Session = {
  version: 1, tabs: [{ id: "initial", name: "Untitled 1", content: "restored", cursor: 0 }],
  activeId: "initial", mru: ["initial"], closed: [], nextNumber: 2,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.onCloseRequested.mockResolvedValue(vi.fn());
  mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
    ? Promise.resolve({ content: JSON.stringify(session), revision: 1 })
    : Promise.resolve(2));
  mocks.destroy.mockResolvedValue(undefined);
  mocks.close.mockResolvedValue(undefined);
  mocks.takeRequests.mockResolvedValue([]);
  mocks.listen.mockResolvedValue(vi.fn());
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 400));
});

describe("recovery lifecycle", () => {
  it("shows the application version in the View menu", async () => {
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    expect(screen.getByText(`Ktiba ${version}`)).toBeTruthy();
  });

  it("opens startup requests after restoring unsaved tabs, with file-specific modes", async () => {
    const markdown = { path: "C:\\Notes with spaces\\école.md", content: "# Notes" };
    const text = { path: "C:\\Notes with spaces\\résumé.TXT", content: "plain text" };
    mocks.takeRequests.mockResolvedValueOnce([{ Ok: markdown }, { Ok: text }]).mockResolvedValue([]);
    render(<App />);
    await screen.findByRole("button", { name: "résumé.TXT" });
    expect(screen.getAllByText("Plain text")).toHaveLength(2);
    await waitFor(() => expect(EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!.state.sliceDoc()).toBe(text.content));
    fireEvent.click(screen.getByRole("button", { name: "école.md" }));
    expect(screen.getAllByText("Markdown source")).toHaveLength(2);
    await waitFor(() => expect(EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!.state.sliceDoc()).toBe(markdown.content));
    fireEvent.click(screen.getByRole("button", { name: "Untitled 1" }));
    await waitFor(() => expect(EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!.state.sliceDoc()).toBe("restored"));
  });

  it("restores rich tabs it cannot preserve in source mode and continues opening files", async () => {
    const rejected = "[Guide][ref]\r\n\r\n[ref]: https://example.test/guide\r\n";
    const closedRejected = "[Closed][ref]\n\n[ref]: https://example.test/closed";
    const path = "C:\\Synthetic Notes\\référence.md";
    const recovered: Session = {
      ...session,
      tabs: [
        { id: "valid", name: "Valid rich", content: "# Valid", cursor: 0, mode: "rich" },
        { id: "bad", name: "référence.md", content: rejected, cursor: 7, mode: "rich", file: { path, savedContent: "disk" } },
      ],
      activeId: "bad",
      mru: ["bad", "valid"],
      closed: [{ id: "closed", name: "Closed reference", content: closedRejected, cursor: 3, mode: "rich" }],
      nextNumber: 4,
    };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(recovered), revision: 1 }) : Promise.resolve(2));
    mocks.takeRequests.mockResolvedValueOnce([{ Ok: { path: path.toLowerCase(), content: "new disk" } }])
      .mockResolvedValue([]);
    render(<App />);
    await screen.findByText(/Restored 2 tabs in Markdown source.*référence\.md, Closed reference/);
    expect(screen.queryByText(/Could not initialize recovery/)).toBeNull();
    await waitFor(() => expect(EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!.state.sliceDoc()).toBe(rejected));
    expect(screen.getAllByText("Markdown source")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Valid rich" }));
    expect(await screen.findByRole("heading", { name: "Valid" })).toBeTruthy();
    const onRequest = mocks.listen.mock.calls.find(([event]) => event === "open-requests")![1];
    mocks.takeRequests.mockResolvedValueOnce([{ Ok: { path: "C:\\Synthetic Notes\\later.txt", content: "later" } }]);
    await act(async () => { onRequest(); });
    await waitFor(() => expect(screen.getByRole("button", { name: "later.txt" })).toBeTruthy());
    fireEvent.click(screen.getByText("File"));
    fireEvent.click(screen.getByRole("button", { name: "Reopen closed" }));
    await waitFor(() => expect(EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!.state.sliceDoc()).toBe(closedRejected));
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = JSON.parse(mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1)![1].content) as Session;
    expect(saved.tabs.map((item) => [item.id, item.mode, item.content])).toEqual([
      ["valid", "rich", "# Valid"], ["bad", "markdown", rejected], [expect.any(String), "plain", "later"],
      ["closed", "markdown", closedRejected],
    ]);
    expect(saved.tabs[1]).toMatchObject({ name: "référence.md", cursor: 7, file: { path, savedContent: "disk" } });
    expect(saved.tabs[3].cursor).toBe(3);
  });

  it("reports malformed recovery without starting the open queue", async () => {
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: "{bad", revision: 1 }) : Promise.resolve(2));
    render(<App />);
    await screen.findByText(/Could not initialize recovery/);
    expect(mocks.listen).not.toHaveBeenCalled();
    expect(mocks.takeRequests).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalledWith("save_workspace", expect.anything());
  });

  it("restores unsupported rich tabs from a merged workspace in source mode", async () => {
    const rejected = "[Merged][ref]\n\n[ref]: https://example.test/merged";
    const incoming: Session = { ...session, tabs: [{ id: "incoming", name: "Merged", content: rejected, cursor: 2, mode: "rich" }],
      activeId: "incoming", mru: ["incoming"] };
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "load_workspace") return Promise.resolve({ content: JSON.stringify(session), revision: 1 });
      if (command === "open_file") return Promise.resolve({ path: "backup.json", content: JSON.stringify(incoming) });
      return Promise.resolve(2);
    });
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("File"));
    fireEvent.click(screen.getByRole("button", { name: "Merge workspace from file" }));
    await screen.findByText(/Workspace tabs merged.*Restored 1 tab in Markdown source.*Merged/);
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = JSON.parse(mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1)![1].content) as Session;
    expect(saved.tabs[1]).toMatchObject({ name: "Merged", content: rejected, cursor: 2, mode: "markdown" });
  });

  it("handles forwarded requests and activates an existing edited tab without replacing it", async () => {
    const path = "C:\\Some Folder\\école.md";
    const existing: Session = { ...session, tabs: [...session.tabs, {
      id: "document", name: "école.md", content: "unsaved edit", cursor: 0, mode: "plain",
      file: { path, savedContent: "disk text" },
    }], mru: ["initial", "document"] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(existing), revision: 1 }) : Promise.resolve(2));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    await waitFor(() => expect(mocks.listen).toHaveBeenCalledWith("open-requests", expect.any(Function)));
    mocks.takeRequests.mockResolvedValueOnce([{ Ok: { path: "c:\\some folder\\école.md", content: "new disk content" } }]);
    const onRequest = mocks.listen.mock.calls.find(([event]) => event === "open-requests")![1];
    await act(async () => { onRequest(); });
    await waitFor(() => expect(screen.getAllByText("Plain text")).toHaveLength(2));
    expect(EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!.state.sliceDoc()).toBe("unsaved edit");
    expect(screen.getAllByRole("button", { name: /école\.md/ }).filter((button) => button.textContent?.includes("école.md"))).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Untitled 1" }));
    expect(EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!.state.sliceDoc()).toBe("restored");
  });

  it("uses plain text mode when opening a text file from the File menu", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "load_workspace") return Promise.resolve({ content: JSON.stringify(session), revision: 1 });
      if (command === "open_file") return Promise.resolve({ path: "C:\\Notes\\test.txt", content: "a *literal* note" });
      return Promise.resolve(2);
    });
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await screen.findByRole("button", { name: "test.txt" });
    expect(screen.getAllByText("Plain text")).toHaveLength(2);
    expect(EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!.state.sliceDoc()).toBe("a *literal* note");
  });

  it("reads a second forwarded request arriving while the first read is pending", async () => {
    let finishRead!: (value: { Ok: { path: string; content: string } }[]) => void;
    mocks.takeRequests.mockReturnValueOnce(new Promise((resolve) => { finishRead = resolve; }))
      .mockResolvedValueOnce([{ Ok: { path: "C:\\second.txt", content: "second" } }])
      .mockResolvedValue([]);
    render(<App />);
    await waitFor(() => expect(mocks.takeRequests).toHaveBeenCalledTimes(1));
    const onRequest = mocks.listen.mock.calls.find(([event]) => event === "open-requests")![1];
    await act(async () => {
      onRequest();
      finishRead([{ Ok: { path: "C:\\first.md", content: "first" } }]);
    });
    expect(await screen.findByRole("button", { name: "first.md" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "second.txt" })).toBeTruthy();
  });

  it("reports all queued open errors without losing successful files", async () => {
    mocks.takeRequests.mockResolvedValueOnce([
      { Err: "C:\\missing.md: not found" },
      { Ok: { path: "C:\\notes.md", content: "safe" } },
      { Err: "C:\\bad.txt: not UTF-8" },
    ]);
    render(<App />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("C:\\missing.md: not found");
    expect(alert.textContent).toContain("C:\\bad.txt: not UTF-8");
    expect(await screen.findByRole("button", { name: "notes.md" })).toBeTruthy();
  });

  it("reports a failure to retrieve forwarded open requests", async () => {
    mocks.takeRequests.mockRejectedValueOnce("queue unavailable");
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toContain("Could not receive open requests: queue unavailable");
    expect(EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!.state.sliceDoc()).toBe("restored");
  });

  it("does not enable editing if the close guard cannot be registered", async () => {
    mocks.onCloseRequested.mockRejectedValue(new Error("listener unavailable"));
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toContain("listener unavailable");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("flushes a pending edit before closing", async () => {
    render(<App />);
    const textbox = await screen.findByRole("textbox", { name: "Scratch document" });
    const view = EditorView.findFromDOM(textbox)!;
    act(() => { view.dispatch({ changes: { from: 8, insert: "!" } }); });
    const close = mocks.onCloseRequested.mock.calls[0][0];
    const event = { preventDefault: vi.fn() };
    await act(async () => { await close(event); });
    expect(event.preventDefault).toHaveBeenCalledOnce();
    const saved = mocks.invoke.mock.calls.find(([command]) => command === "save_workspace");
    expect(saved).toBeTruthy();
    expect(JSON.parse(saved![1].content).tabs[0].content).toBe("restored!");
    expect(saved![1].revision).toBe(1);
    await waitFor(() => expect(mocks.destroy).toHaveBeenCalledOnce());
    expect(mocks.invoke.mock.invocationCallOrder[1]).toBeLessThan(mocks.destroy.mock.invocationCallOrder[0]);
  });

  it("keeps the window and text available when recovery fails on close", async () => {
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(session), revision: 1 })
      : Promise.reject("disk full"));
    render(<App />);
    const textbox = await screen.findByRole("textbox", { name: "Scratch document" });
    const view = EditorView.findFromDOM(textbox)!;
    act(() => { view.dispatch({ changes: { from: 8, insert: "!" } }); });
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    expect(mocks.destroy).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("disk full");
    expect(view.state.sliceDoc()).toBe("restored!");
    expect(screen.getByRole("button", { name: "Retry recovery" })).toBeTruthy();
    expect(screen.getByRole("alertdialog").textContent).toContain("disk full");
    fireEvent.click(screen.getByRole("button", { name: "Quit without saving recovery" }));
    await waitFor(() => expect(mocks.destroy).toHaveBeenCalledOnce());
  });

  it("closes the last tab by saving it in closed tabs before closing the window", async () => {
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    expect(screen.queryByText(/Closed tabs kept for recovery/)).toBeNull();
    fireEvent.keyDown(window, { key: "w", ctrlKey: true });
    expect(mocks.close).toHaveBeenCalledOnce();
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    const workspace = JSON.parse(saved![1].content) as Session;
    expect(workspace.closed[0].content).toBe("restored");
    expect(workspace.tabs).toHaveLength(1);
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it("restores the last tab when the user cancels a failed close", async () => {
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(session), revision: 1 })
      : Promise.reject("workspace changed"));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.keyDown(window, { key: "w", ctrlKey: true });
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!.state.sliceDoc()).toBe("restored");
    expect(mocks.destroy).not.toHaveBeenCalled();
  });

  it("merges exported open and closed tabs without replacing existing documents", async () => {
    const incoming: Session = {
      ...session,
      tabs: [{ ...session.tabs[0], content: "other window" }],
      closed: [{ id: "closed", name: "Closed", content: "recover me", cursor: 0 }],
    };
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "load_workspace") return Promise.resolve({ content: JSON.stringify(session), revision: 1 });
      if (command === "open_file") return Promise.resolve({ path: "backup.txt", content: JSON.stringify(incoming) });
      return Promise.resolve(2);
    });
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("File"));
    fireEvent.click(screen.getByRole("button", { name: "Merge workspace from file" }));
    await screen.findByText(/Workspace tabs merged/);
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    const merged = JSON.parse(saved![1].content) as Session;
    expect(merged.tabs.map((item) => item.content)).toEqual(["restored", "other window"]);
    expect(merged.closed[0].content).toBe("recover me");
    expect(new Set([...merged.tabs, ...merged.closed].map((item) => item.id)).size).toBe(3);
  });

  it("merges stale recovery with local unsaved edits without overwriting the other window", async () => {
    const remote: Session = { ...session, tabs: [{ ...session.tabs[0], content: "other window" }] };
    let loads = 0;
    mocks.invoke.mockImplementation((command: string, args: { revision?: number }) => {
      if (command === "load_workspace") return Promise.resolve({
        content: JSON.stringify(loads++ ? remote : session), revision: loads === 1 ? 1 : 2,
      });
      if (command === "save_workspace" && args.revision === 1) return Promise.reject("workspace changed");
      return Promise.resolve(3);
    });
    render(<App />);
    const textbox = await screen.findByRole("textbox", { name: "Scratch document" });
    act(() => { EditorView.findFromDOM(textbox)!.dispatch({ changes: { from: 8, insert: "!" } }); });
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    fireEvent.click(screen.getByRole("button", { name: "Merge recovery tabs" }));
    await screen.findByText(/Recovery tabs and snippets merged/);
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    expect(saved![1].revision).toBe(2);
    expect((JSON.parse(saved![1].content) as Session).tabs.map((item) => item.content)).toEqual(["restored!", "other window"]);
    expect(mocks.destroy).not.toHaveBeenCalled();
  });

  it("merges stale recovery containing an unsupported rich tab in source mode", async () => {
    const rejected = "[Remote][ref]\r\n\r\n[ref]: https://example.test/remote";
    const remote: Session = { ...session, tabs: [{ ...session.tabs[0], content: "other window" }],
      closed: [{ id: "remote-closed", name: "Remote reference", content: rejected, cursor: 4, mode: "rich" }] };
    let loads = 0;
    mocks.invoke.mockImplementation((command: string, args: { revision?: number }) => {
      if (command === "load_workspace") return Promise.resolve({
        content: JSON.stringify(loads++ ? remote : session), revision: loads === 1 ? 1 : 2,
      });
      if (command === "save_workspace" && args.revision === 1) return Promise.reject("workspace changed");
      return Promise.resolve(3);
    });
    render(<App />);
    const textbox = await screen.findByRole("textbox", { name: "Scratch document" });
    act(() => { EditorView.findFromDOM(textbox)!.dispatch({ changes: { from: 8, insert: "!" } }); });
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    fireEvent.click(screen.getByRole("button", { name: "Merge recovery tabs" }));
    await screen.findByText(/Recovery tabs and snippets merged.*Restored 1 tab in Markdown source.*Remote reference/);
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    expect(saved![1].revision).toBe(2);
    expect((JSON.parse(saved![1].content) as Session).closed.at(-1)).toMatchObject({ content: rejected, cursor: 4, mode: "markdown" });
  });

      it("keeps each tab's edits when switching and reopening a closed tab", async () => {
    render(<App />);
    const first = await screen.findByRole("textbox", { name: "Scratch document" });
    const view = EditorView.findFromDOM(first)!;
    act(() => { view.dispatch({ changes: { from: 8, insert: "!" } }); });
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    fireEvent.click(screen.getByRole("button", { name: "Untitled 1" }));
    expect(EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!.state.sliceDoc()).toBe("restored!");
    fireEvent.click(screen.getByRole("button", { name: "Close Untitled 1" }));
    fireEvent.click(screen.getByText("File"));
    fireEvent.click(screen.getByRole("button", { name: "Reopen closed" }));
    expect(EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!.state.sliceDoc()).toBe("restored!");
  });

  it("only discards closed tabs after confirmation and saves the result", async () => {
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    fireEvent.click(screen.getByRole("button", { name: "Close Untitled 1" }));
    fireEvent.click(screen.getByText("File"));
    fireEvent.click(screen.getByRole("button", { name: "Discard closed tabs…" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByText("File"));
    expect(screen.getByRole("button", { name: "Reopen closed" }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Discard closed tabs…" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard closed tabs" }));
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    expect(JSON.parse(saved![1].content)).toMatchObject({ closed: [], tabs: [{ name: "Untitled 2" }] });
  });

  it("reorders a tab using drag and drop", async () => {
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const first = screen.getByRole("button", { name: "Untitled 1" });
    const second = screen.getByRole("button", { name: "Untitled 2" });
    const dataTransfer = { effectAllowed: "", setData: vi.fn() };
    fireEvent.dragStart(first, { dataTransfer });
    fireEvent.dragOver(second);
    fireEvent.drop(second, { dataTransfer });
    const buttons = screen.getByRole("navigation", { name: "Documents" }).querySelectorAll(".tab > button:first-child");
    expect([...buttons].map((button) => button.textContent)).toEqual(["Untitled 2", "Untitled 1"]);
  });

  it("switches source and plain modes without changing text or recreating the editor", async () => {
    render(<App />);
    const textbox = await screen.findByRole("textbox", { name: "Scratch document" });
    const view = EditorView.findFromDOM(textbox)!;
    act(() => { view.dispatch({ changes: { from: 0, insert: "# " } }); });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Plain text" }));
    expect(EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))).toBe(view);
    expect(view.state.sliceDoc()).toBe("# restored");
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    expect(JSON.parse(saved![1].content).tabs[0]).toMatchObject({ mode: "plain", content: "# restored" });
  });

  it("persists the selected theme without changing the document", async () => {
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Light theme" }));
    expect(document.querySelector("main")?.dataset.theme).toBe("light");
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    expect(JSON.parse(saved![1].content)).toMatchObject({ theme: "light", tabs: [{ content: "restored" }] });
  });

  it("searches commands and runs the selected result", async () => {
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
    const search = screen.getByRole("textbox", { name: "Search commands" });
    fireEvent.change(search, { target: { value: "new tab" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Untitled 2" })).toBeTruthy();
  });

  it("rejects conflicts and persists a customized shortcut", async () => {
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
    const change = screen.getByRole("button", { name: /^Change New tab shortcut/ });
    fireEvent.click(change);
    fireEvent.keyDown(change, { key: "w", ctrlKey: true });
    expect(screen.getByRole("alert").textContent).toContain("already assigned");
    fireEvent.keyDown(change, { key: "n", ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.keyDown(window, { key: "t", ctrlKey: true });
    expect(screen.queryByRole("button", { name: "Untitled 2" })).toBeNull();
    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    expect(screen.getByRole("button", { name: "Untitled 2" })).toBeTruthy();
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    expect(JSON.parse(saved![1].content).shortcuts).toMatchObject({ newTab: "Ctrl+N" });
  });

  it("saves a snippet and inserts its exact text at the source selection", async () => {
    render(<App />);
    const textbox = await screen.findByRole("textbox", { name: "Scratch document" });
    const view = EditorView.findFromDOM(textbox)!;
    act(() => { view.dispatch({ selection: { anchor: 0, head: 8 } }); });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Snippets" }));
    fireEvent.change(screen.getByLabelText("Snippet name"), { target: { value: "Sample" } });
    fireEvent.change(screen.getByLabelText("Snippet text"), { target: { value: "one\ntwo" } });
    fireEvent.click(screen.getByRole("button", { name: "Save snippet" }));
    fireEvent.change(screen.getByLabelText("Snippet name"), { target: { value: "sample" } });
    fireEvent.change(screen.getByLabelText("Snippet text"), { target: { value: "other" } });
    fireEvent.click(screen.getByRole("button", { name: "Save snippet" }));
    expect(screen.getByRole("alert").textContent).toContain("already exists");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("alert").textContent).toContain("clear its fields");
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    expect(mocks.destroy).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Snippet name"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Snippet text"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Insert Sample" }));
    expect(view.state.sliceDoc()).toBe("one\ntwo");
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    expect(JSON.parse(saved![1].content).snippets).toEqual([expect.objectContaining({ name: "Sample", content: "one\ntwo" })]);
  });

  it("inserts a saved snippet as plain text in rich mode and recovers it", async () => {
    const restored = { ...session, snippets: [{ id: "s1", name: "Sample", content: "one\ntwo" }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(restored), revision: 1 })
      : Promise.resolve(2));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Snippets" }));
    fireEvent.click(screen.getByRole("button", { name: "Insert Sample" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    expect(JSON.parse(saved![1].content).tabs[0].content).toBe("one  \ntworestored");
  });

  it("inserts a snippet into an empty rich document", async () => {
    let editor: RichTiptapEditor | null = null;
    render(<RichEditor content="" readOnly={false} onChange={vi.fn()} onError={vi.fn()}
      onEditor={(value) => { editor = value; }} />);
    await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => insertRichSnippet(editor!, "hello\nworld"));
    expect(editor!.getMarkdown()).toBe("hello  \nworld");
  });

  it("inserts multiline snippets into rich code blocks without interpreting Markdown", async () => {
    let editor: RichTiptapEditor | null = null;
    const onChange = vi.fn();
    render(<RichEditor content={"```\ncode\n```"} readOnly={false} onChange={onChange}
      onError={vi.fn()} onEditor={(value) => { editor = value; }} />);
    const code = await screen.findByRole("textbox", { name: "Code block" });
    await waitFor(() => expect(code.getAttribute("contenteditable")).toBe("true"));
    const view = EditorView.findFromDOM(code)!;
    act(() => { view.focus(); view.dispatch({ selection: { anchor: 4 } }); });
    act(() => insertRichSnippet(editor!, "\n**literal**"));
    expect(view.state.doc.toString()).toBe("code\n**literal**");
    expect(onChange).toHaveBeenLastCalledWith("```\ncode\n**literal**\n```");
  });

  it("refuses a rich snippet spanning multiple paragraphs without modifying text", async () => {
    let editor: RichTiptapEditor | null = null;
    render(<RichEditor content={"one\n\ntwo"} readOnly={false} onChange={vi.fn()}
      onError={vi.fn()} onEditor={(value) => { editor = value; }} />);
    await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => { editor!.commands.setTextSelection({ from: 2, to: 7 }); });
    expect(() => insertRichSnippet(editor!, "replacement")).toThrow("one paragraph");
    expect(editor!.getMarkdown()).toBe("one\n\ntwo");
  });

  it("dismisses the File menu when the editor is clicked", async () => {
    render(<App />);
    const textbox = await screen.findByRole("textbox", { name: "Scratch document" });
    const file = screen.getByText("File");
    const menu = file.closest("details")!;
    fireEvent.click(file);
    expect(menu.open).toBe(true);
    fireEvent.pointerDown(textbox);
    expect(menu.open).toBe(false);
  });

  it("edits a supported document in rich mode and persists the resulting Markdown", async () => {
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Heading" }));
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    expect(JSON.parse(saved![1].content).tabs[0]).toMatchObject({ mode: "rich", content: "# restored" });
  });

  it("preserves trailing line endings when editing in rich mode", async () => {
    const restored = { ...session, tabs: [{ ...session.tabs[0], content: "# restored\r\n\r\n" }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(restored), revision: 1 })
      : Promise.resolve(2));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Heading" }));
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    expect(JSON.parse(saved![1].content).tabs[0]).toMatchObject({ mode: "rich", content: "restored\r\n\r\n" });
  });

  it("edits an embedded code block and persists the language and Markdown", async () => {
    const source = "```javascript\nconst answer = 42;\n```";
    const restored = { ...session, tabs: [{ ...session.tabs[0], content: source }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(restored), revision: 1 })
      : Promise.resolve(2));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    const code = await screen.findByRole("textbox", { name: "Code block" });
    await waitFor(() => expect(code.getAttribute("contenteditable")).toBe("true"));
    const view = EditorView.findFromDOM(code)!;
    act(() => { view.focus(); view.dispatch({ changes: { from: 15, to: 17, insert: "43" } }); });
    fireEvent.keyDown(code, { key: "z", ctrlKey: true });
    expect(view.state.doc.toString()).toBe("const answer = 42;");
    fireEvent.keyDown(code, { key: "y", ctrlKey: true });
    expect(view.state.doc.toString()).toBe("const answer = 43;");
    fireEvent.change(screen.getByRole("combobox", { name: "Code block language" }), { target: { value: "python" } });
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    expect(JSON.parse(saved![1].content).tabs[0]).toMatchObject({ content: "```python\nconst answer = 43;\n```", mode: "rich" });
  });

  it("suggests a language for an unlabelled block without changing Markdown", async () => {
    const source = "```\ndef hello():\n    print('hello')\n```";
    const onChange = vi.fn();
    const onError = vi.fn();
    render(<RichEditor content={source} readOnly={false} onChange={onChange} onError={onError} onEditor={() => {}} />);
    const language = await screen.findByRole("combobox", { name: "Code block language" }) as HTMLInputElement;
    await waitFor(() => expect(language.placeholder).toBe("Suggested: python"));
    expect(language.value).toBe("");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(language, { target: { value: "javascript" } });
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith("```javascript\ndef hello():\n    print('hello')\n```"));
    expect(onError).not.toHaveBeenCalled();
  });

  it("converts two hyphens and Enter into a Markdown divider", async () => {
    let editor: RichTiptapEditor | null = null;
    const onChange = vi.fn();
    const onError = vi.fn();
    render(<RichEditor content="--" readOnly={false} onChange={onChange} onError={onError} onEditor={(value) => { editor = value; }} />);
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => { editor!.commands.setTextSelection(3); });
    fireEvent.keyDown(rich, { key: "Enter" });
    expect(onError).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith(expect.stringMatching(/^---/));
  });

  it("creates a divider after a paragraph without blocking recovery", async () => {
    let editor: RichTiptapEditor | null = null;
    const onChange = vi.fn();
    const onError = vi.fn();
    render(<RichEditor content="First" readOnly={false} onChange={onChange} onError={onError}
      onEditor={(value) => { editor = value; }} />);
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => { editor!.commands.setTextSelection(6); editor!.commands.splitBlock(); editor!.commands.insertContent("--"); });
    fireEvent.keyDown(rich, { key: "Enter" });
    expect(onError).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith("First\n\n---");
  });

  it("supports choosing every heading level and serializing it", async () => {
    let editor: RichTiptapEditor | null = null;
    const onChange = vi.fn();
    const onError = vi.fn();
    render(<RichEditor content="title" readOnly={false} onChange={onChange} onError={onError} onEditor={(value) => { editor = value; }} />);
    await screen.findByRole("textbox", { name: "Rich document" });
    const select = screen.getByRole("combobox", { name: "Heading level" });
    await waitFor(() => expect(select.hasAttribute("disabled")).toBe(false));
    for (let level = 1; level <= 6; level++) {
      act(() => { editor!.commands.setTextSelection(1); });
      fireEvent.change(select, { target: { value: String(level) } });
      expect(onChange).toHaveBeenLastCalledWith(`${"#".repeat(level)} title`);
    }
    expect(onError).not.toHaveBeenCalled();
  });

  it("opens a slash block menu and restores a literal slash on Escape", async () => {
    let editor: RichTiptapEditor | null = null;
    const onChange = vi.fn();
    const onError = vi.fn();
    render(<RichEditor content="" readOnly={false} onChange={onChange} onError={onError} onEditor={(value) => { editor = value; }} />);
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(rich, { key: "/" });
    expect(screen.getByRole("menu", { name: "Insert block" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(editor!.getText()).toBe("/");
    expect(onChange).toHaveBeenLastCalledWith("/");
    expect(onError).not.toHaveBeenCalled();
  });

  it.each(["Heading 2", "Bulleted list", "Numbered list", "Task list", "Quote", "Toggle", "Code block"])("safely creates %s from the slash menu", async (label) => {
    let editor: RichTiptapEditor | null = null;
    const onError = vi.fn();
    render(<RichEditor content="" readOnly={false} onChange={vi.fn()} onError={onError} onEditor={(value) => { editor = value; }} />);
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(rich, { key: "/" });
    fireEvent.click(screen.getByRole("menuitem", { name: label }));
    if (label !== "Code block") act(() => {
      const view = editor!.view;
      view.someProp("handleTextInput", (handler) => handler(view, 1, 1, "x", () => view.state.tr.insertText("x")));
    });
    expect(onError).not.toHaveBeenCalled();
  });

  it.each([
    ["##", "## x"], ["-", "- x"], ["1.", "1. x"], ["[]", "- [ ] x"], [">", "> x"],
    [">>", "<details>\n<summary>x</summary>\n\n\n\n</details>"],
  ])("turns the %s input shortcut into %s when content is entered", async (prefix, expected) => {
    let editor: RichTiptapEditor | null = null;
    const onChange = vi.fn();
    const onError = vi.fn();
    render(<RichEditor content="" readOnly={false} onChange={onChange} onError={onError} onEditor={(value) => { editor = value; }} />);
    await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => { editor!.commands.insertContent(prefix); });
    act(() => {
      const view = editor!.view;
      const pos = view.state.selection.from;
      view.someProp("handleTextInput", (handler) => handler(view, pos, pos, " ", () => view.state.tr.insertText(" ")));
      expect(parseLosslessMarkdown(onChange.mock.lastCall![0]).content?.[0].content?.[0].text).toBe(`${prefix} `);
      const afterSpace = view.state.selection.from;
      view.someProp("handleTextInput", (handler) => handler(view, afterSpace, afterSpace, "x", () => view.state.tr.insertText("x")));
    });
    expect(onError).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith(expected);
    act(() => { editor!.commands.insertContent("y"); });
    expect(onError).not.toHaveBeenCalled();
    expect(editor!.getText()).toContain("xy");
  });

  it("persists checking a newly created task", async () => {
    let editor: RichTiptapEditor | null = null;
    const onChange = vi.fn();
    const onError = vi.fn();
    render(<RichEditor content="" readOnly={false} onChange={onChange} onError={onError} onEditor={(value) => { editor = value; }} />);
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(rich, { key: "/" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Task list" }));
    act(() => {
      const view = editor!.view;
      view.someProp("handleTextInput", (handler) => handler(view, 1, 1, "x", () => view.state.tr.insertText("x")));
    });
    fireEvent.click(screen.getByRole("checkbox"));
    expect(onError).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith("- [x] x");
  });

  it("keeps a read-only embedded editor synchronized with document transactions", async () => {
    let editor: RichTiptapEditor | null = null;
    const props = {
      content: "```javascript\nconst x = 1;\n```",
      onChange: vi.fn(),
      onError: vi.fn(),
      onEditor: (value: RichTiptapEditor | null) => { editor = value; },
    };
    const rendered = render(<RichEditor {...props} readOnly={false} />);
    const code = await screen.findByRole("textbox", { name: "Code block" });
    await waitFor(() => expect(code.getAttribute("contenteditable")).toBe("true"));
    const view = EditorView.findFromDOM(code)!;
    rendered.rerender(<RichEditor {...props} readOnly />);
    await waitFor(() => expect(code.getAttribute("contenteditable")).toBe("false"));
    act(() => { view.dispatch({ changes: { from: 0, insert: "blocked" } }); });
    expect(view.state.doc.toString()).toBe("const x = 1;");
    act(() => { editor!.commands.insertContentAt(1, "x"); });
    expect(view.state.doc.toString()).toBe("xconst x = 1;");
    expect(props.onError).not.toHaveBeenCalled();
  });

  it("restores and reports rich selections, including after an edit", async () => {
    let editor: RichTiptapEditor | null = null;
    const onSelection = vi.fn();
    const onChange = vi.fn();
    render(<RichEditor content="restored" readOnly={false} initialSelection={{ anchor: 2, head: 4 }}
      onSelection={onSelection} onChange={onChange} onError={vi.fn()} onEditor={(value) => { editor = value; }} />);
    await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    expect(editor!.state.selection).toMatchObject({ anchor: 2, head: 4 });
    act(() => { editor!.commands.setTextSelection(5); });
    expect(onSelection).toHaveBeenLastCalledWith({ anchor: 5, head: 5 });
    act(() => { editor!.commands.insertContent("!"); });
    expect(onChange).toHaveBeenLastCalledWith("rest!ored");
    expect(onSelection).toHaveBeenLastCalledWith({ anchor: 6, head: 6 });
    expect(onChange.mock.invocationCallOrder.at(-1)).toBeLessThan(onSelection.mock.invocationCallOrder.at(-1)!);
  });

  it("preserves supported formatting when pasting HTML in rich mode", async () => {
    let editor: RichTiptapEditor | null = null;
    const onChange = vi.fn();
    const onError = vi.fn();
    render(<RichEditor content="before" readOnly={false} onChange={onChange} onError={onError}
      onEditor={(value) => { editor = value; }} />);
    await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => { editor!.commands.setTextSelection(1); });
    act(() => { editor!.view.pasteHTML("<p><strong>bold</strong></p>", new Event("paste") as ClipboardEvent); });
    expect(onError).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith("**bold**before");
  });

  it("imports supported developer HTML blocks and preserves liquid tags as text", async () => {
    let editor: RichTiptapEditor | null = null;
    const onChange = vi.fn();
    const onError = vi.fn();
    render(<RichEditor content="" readOnly={false} onChange={onChange} onError={onError}
      onEditor={(value) => { editor = value; }} />);
    await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => { editor!.view.pasteHTML(
      '<h2>Guide</h2><p>{% embed example %}</p><pre><code class="language-python">print(1)</code></pre>',
      new Event("paste") as ClipboardEvent,
    ); });
    expect(onError).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining("{% embed example %}"));
    expect(editor!.getJSON().content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "heading", attrs: expect.objectContaining({ level: 2 }) }),
      expect.objectContaining({ type: "codeBlock", attrs: expect.objectContaining({ language: "python" }) }),
    ]));
  });

  it("imports supported text/markdown clipboard content into rich text", async () => {
    let editor: RichTiptapEditor | null = null;
    const onError = vi.fn();
    const onPasteError = vi.fn();
    render(<RichEditor content="before" readOnly={false} onChange={vi.fn()} onError={onError}
      onPasteError={onPasteError} onEditor={(value) => { editor = value; }} />);
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => { editor!.commands.setTextSelection(1); });
    fireEvent.paste(rich, { clipboardData: { files: [], types: ["text/markdown"], getData: (type: string) => type === "text/markdown" ? "**bold**" : "" } });
    expect(editor!.getMarkdown()).toBe("**bold**before");
    expect(onPasteError).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("imports a Markdown block into an empty rich paragraph and rejects unsafe line endings", async () => {
    let editor: RichTiptapEditor | null = null;
    const onPasteError = vi.fn();
    render(<RichEditor content="" readOnly={false} onChange={vi.fn()} onError={vi.fn()}
      onPasteError={onPasteError} onEditor={(value) => { editor = value; }} />);
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const clipboard = (text: string) => ({ files: [], types: ["text/markdown"], getData: (type: string) => type === "text/markdown" ? text : "" });
    fireEvent.paste(rich, { clipboardData: clipboard("# Title\r\n") });
    expect(editor!.getMarkdown()).toBe("");
    expect(onPasteError).toHaveBeenCalledWith(expect.stringContaining("No content was changed"));
    fireEvent.paste(rich, { clipboardData: clipboard("First\r\n\r\nSecond") });
    expect(editor!.getMarkdown()).toBe("");
    expect(onPasteError).toHaveBeenLastCalledWith(expect.stringContaining("CRLF line endings"));
    fireEvent.paste(rich, { clipboardData: clipboard("YOUR_AZURE_OPENAI_KEY") });
    expect(editor!.getMarkdown()).toBe("");
    expect(onPasteError).toHaveBeenLastCalledWith(expect.stringContaining("source spelling"));
    fireEvent.paste(rich, { clipboardData: clipboard("# Title") });
    expect(editor!.getMarkdown()).toBe("# Title");
  });

  it("pastes a losslessly parsed GFM table into an empty rich paragraph", async () => {
    let editor: RichTiptapEditor | null = null;
    const onPasteError = vi.fn();
    render(<RichEditor content="" readOnly={false} onChange={vi.fn()} onError={vi.fn()}
      onPasteError={onPasteError} onEditor={(value) => { editor = value; }} />);
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const table = normalizeRichSource("| a | b |\n| --- | --- |\n| c | d |");
    fireEvent.paste(rich, { clipboardData: { files: [], types: ["text/markdown"], getData: (type: string) => type === "text/markdown" ? table : "" } });
    expect(editor!.getMarkdown()).toBe(table);
    expect(onPasteError).not.toHaveBeenCalled();
  });

  it("rejects HTML-only embedded images without changing the rich document", async () => {
    let editor: RichTiptapEditor | null = null;
    const onPasteError = vi.fn();
    const onError = vi.fn();
    render(<RichEditor content="before" readOnly={false} onChange={vi.fn()} onError={onError}
      onPasteError={onPasteError} onEditor={(value) => { editor = value; }} />);
    await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const html = '<p>text<img src="https://example.test/image.png"></p>';
    const rich = screen.getByRole("textbox", { name: "Rich document" });
    fireEvent.paste(rich, { clipboardData: { files: [], getData: () => html } });
    expect(editor!.getMarkdown()).toBe("before");
    expect(onPasteError).toHaveBeenCalledWith(expect.stringContaining("No content was changed"));
    expect(onError).not.toHaveBeenCalled();
  });

  it("persists a pasted image and inserts its local Markdown reference", async () => {
    let editor: RichTiptapEditor | null = null;
    const onChange = vi.fn();
    const onError = vi.fn();
    const onPasteError = vi.fn();
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "store_image") return Promise.resolve("ktiba-assets/image.png");
      if (command === "resolve_image") return Promise.resolve("C:\\data\\ktiba-assets\\image.png");
      return Promise.resolve(2);
    });
    render(<RichEditor content="" readOnly={false} onChange={onChange} onError={onError}
      onPasteError={onPasteError} onEditor={(value) => { editor = value; }} />);
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const file = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "clip.png", { type: "image/png" });
    fireEvent.paste(rich, { clipboardData: { files: [file], types: ["Files"], getData: () => "" } });
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith("![clip.png](<ktiba-assets/image.png>)"));
    expect(editor!.getJSON().content?.[0].content?.[0]).toMatchObject({ type: "image", attrs: { src: "ktiba-assets/image.png" } });
    expect(mocks.invoke).toHaveBeenCalledWith("store_image", {
      documentPath: null, data: [137, 80, 78, 71, 13, 10, 26, 10],
    });
    expect(onError).not.toHaveBeenCalled();
    expect(onPasteError).not.toHaveBeenCalled();
  });

  it.each(["clipboard item only", "browser image with matching URL metadata", "browser image with matching URI list"])("pastes %s without losing other content", async (kind) => {
    const onChange = vi.fn(), onPasteError = vi.fn();
    mocks.invoke.mockImplementation((command: string) => command === "store_image"
      ? Promise.resolve("ktiba-assets/image.png") : Promise.resolve("C:\\data\\image.png"));
    render(<RichEditor content="" readOnly={false} onChange={onChange} onError={vi.fn()}
      onPasteError={onPasteError} onEditor={vi.fn()} />);
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const file = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "clip.png", { type: "image/png" });
    const url = "https://example.test/image.png";
    const clipboardData = kind === "clipboard item only"
      ? { files: [], items: [{ kind: "file", type: "image/png", getAsFile: () => file }], types: ["Files"], getData: () => "" }
      : { files: [file], items: [{ kind: "file", type: "image/png", getAsFile: () => file }], types: ["Files", "text/html", "text/plain", "text/uri-list"],
        getData: (type: string) => type === "text/plain" || (type === "text/uri-list" && kind.includes("URI list")) ? url
          : type === "text/html" ? `<a href="${url}"><img src="${url}"></a>` : "" };
    fireEvent.paste(rich, { clipboardData });
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith("![clip.png](<ktiba-assets/image.png>)"));
    expect(onPasteError).not.toHaveBeenCalled();
  });

  it("reopens a recovered local image and keeps its source when editing another block", async () => {
    let editor: RichTiptapEditor | null = null;
    const onChange = vi.fn();
    const onError = vi.fn();
    const source = "![alt](images/a%20b.png \"title\")\n\nOther";
    mocks.invoke.mockResolvedValue("C:\\notes\\images\\a b.png");
    render(<RichEditor content={source} documentPath={"C:\\notes\\note.md"} readOnly={false}
      onChange={onChange} onError={onError} onEditor={(value) => { editor = value; }} />);
    await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("resolve_image", {
      relative: "images/a b.png", documentPath: "C:\\notes\\note.md",
    }));
    const image = document.querySelector(".rich-image img") as HTMLImageElement;
    expect(image.getAttribute("src")).toContain("asset://");
    fireEvent.load(image);
    expect(image.hidden).toBe(false);
    act(() => { editor!.commands.setTextSelection(editor!.state.doc.content.size - 1); editor!.commands.insertContent("!"); });
    expect(onChange).toHaveBeenLastCalledWith("![alt](images/a%20b.png \"title\")\n\nOther!");
    expect(onError).not.toHaveBeenCalled();
  });

  it("passes referenced local images to Save As", async () => {
    const source = "![local](images/a%20b.png)\n\n![remote](https://example.com/image.png)";
    const initial = { ...session, tabs: [{ ...session.tabs[0], content: source }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(initial), revision: 1 })
      : command === "save_document_as" ? Promise.resolve(null) : Promise.resolve(2));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.keyDown(window, { key: "S", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("save_document_as", {
      content: source, documentPath: null, images: ["images/a b.png"],
    }));
  });

  it("preserves a pasted image when saving from plain mode and returning to rich mode", async () => {
    const initial = { ...session, tabs: [{ ...session.tabs[0], content: "" }] };
    const sourcePath = "ktiba-assets/clip.png";
    const destination = "C:\\export\\note.md";
    let copied = false;
    mocks.invoke.mockImplementation((command: string, args?: { images?: string[]; documentPath?: string | null }) => {
      if (command === "load_workspace") return Promise.resolve({ content: JSON.stringify(initial), revision: 1 });
      if (command === "store_image") return Promise.resolve(sourcePath);
      if (command === "save_document_as") {
        copied = args?.images?.includes(sourcePath) ?? false;
        return Promise.resolve(destination);
      }
      if (command === "resolve_image") {
        if (args?.documentPath === destination && !copied) return Promise.reject("Image was not copied");
        return Promise.resolve("C:\\export\\ktiba-assets\\clip.png");
      }
      return Promise.resolve(2);
    });
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    fireEvent.paste(rich, { clipboardData: { files: [new File(["image"], "clip.png")], getData: () => "" } });
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("store_image", expect.anything()));
    await waitFor(() => expect(screen.getByAltText("clip.png")).toBeTruthy());
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Plain text" }));
    const plain = await screen.findByRole("textbox", { name: "Scratch document" });
    expect(EditorView.findFromDOM(plain)!.state.sliceDoc()).toBe("![clip.png](<ktiba-assets/clip.png>)");
    fireEvent.keyDown(window, { key: "S", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("save_document_as", {
      content: "![clip.png](<ktiba-assets/clip.png>)", documentPath: null, images: [sourcePath],
    }));
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("resolve_image", {
      relative: sourcePath, documentPath: destination,
    }));
    const restored = screen.getByAltText("clip.png") as HTMLImageElement;
    await waitFor(() => expect(restored.getAttribute("src")).toContain("asset://"));
    fireEvent.load(restored);
    expect(restored.hidden).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("saves ordinary plain text without requiring image assets", async () => {
    const initial = { ...session, tabs: [{ ...session.tabs[0], content: "plain text", mode: "plain" }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(initial), revision: 1 }) : Promise.resolve(null));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.keyDown(window, { key: "S", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("save_document_as", {
      content: "plain text", documentPath: null, images: [],
    }));
  });

  it("inserts a dropped image at the drop position", async () => {
    let editor: RichTiptapEditor | null = null;
    const onChange = vi.fn();
    const onError = vi.fn();
    mocks.invoke.mockImplementation((command: string) => command === "store_image"
      ? Promise.resolve("ktiba-assets/drop.png") : Promise.resolve("C:\\data\\drop.png"));
    render(<RichEditor content="before" readOnly={false} onChange={onChange} onError={onError}
      onEditor={(value) => { editor = value; }} />);
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    vi.spyOn(editor!.view, "posAtCoords").mockReturnValue({ pos: 7, inside: 0, affinity: 0 });
    fireEvent.drop(rich, { dataTransfer: { files: [new File(["image"], "drop.png")], getData: () => "" } });
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith("before![drop.png](<ktiba-assets/drop.png>)"));
    expect(onError).not.toHaveBeenCalled();
  });

  it("does not insert an image if the document changes while it is being stored", async () => {
    let editor: RichTiptapEditor | null = null;
    let finish!: (path: string) => void;
    const onPasteError = vi.fn();
    mocks.invoke.mockImplementation((command: string) => command === "store_image"
      ? new Promise<string>((resolve) => { finish = resolve; }) : Promise.resolve(2));
    render(<RichEditor content="before" readOnly={false} onChange={vi.fn()} onError={vi.fn()}
      onPasteError={onPasteError} onEditor={(value) => { editor = value; }} />);
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    fireEvent.paste(rich, { clipboardData: { files: [new File(["image"], "clip.png")], getData: () => "" } });
    await waitFor(() => expect(finish).toBeDefined());
    act(() => { editor!.commands.insertContent("changed"); });
    await act(async () => { finish("ktiba-assets/clip.png"); });
    expect(editor!.getJSON().content?.[0].content?.some((node) => node.type === "image")).toBe(false);
    expect(onPasteError).toHaveBeenCalledWith(expect.stringContaining("document changed before insertion"));
  });

  it("rejects oversized and mixed-content image transfers without storing them", async () => {
    const onPasteError = vi.fn();
    render(<RichEditor content="before" readOnly={false} onChange={vi.fn()} onError={vi.fn()}
      onPasteError={onPasteError} onEditor={vi.fn()} />);
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const file = new File(["image"], "clip.png");
    fireEvent.paste(rich, { clipboardData: { files: [file], getData: (type: string) => type === "text/plain" ? "also text" : "" } });
    fireEvent.paste(rich, { clipboardData: { files: [file], getData: (type: string) => type === "text/html" ? "<img><img>" : "" } });
    fireEvent.paste(rich, { clipboardData: { files: [new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.png")], getData: () => "" } });
    fireEvent.paste(rich, { clipboardData: { files: [], items: [{ kind: "file", getAsFile: () => null }], getData: () => "" } });
    fireEvent.paste(rich, { clipboardData: { files: [file], items: [{ kind: "file", getAsFile: () => new File(["other"], "other.png") }], getData: () => "" } });
    fireEvent.paste(rich, { clipboardData: { files: [file], getData: (type: string) => type === "text/html" ? '<img src="https://example.test/a.png">' : type === "text/plain" ? "https://example.test/other.png" : "" } });
    fireEvent.paste(rich, { clipboardData: { files: [file], getData: (type: string) => type === "text/html" ? '<img src="https://example.test/a.png"><script></script>' : "" } });
    fireEvent.paste(rich, { clipboardData: { files: [file, new File(["image"], "second.png")], getData: () => "" } });
    fireEvent.paste(rich, { clipboardData: { files: [], getData: (type: string) => type === "text/html" ? '<img src="https://example.test/a.png">' : "" } });
    fireEvent.paste(rich, { clipboardData: { files: [file], types: ["text/rtf"], getData: (type: string) => type === "text/rtf" ? "{\\rtf1 real text}" : "" } });
    expect(onPasteError).toHaveBeenCalledTimes(10);
    expect(mocks.invoke).not.toHaveBeenCalledWith("store_image", expect.anything());
  });

  it("rejects dropped images without changing the rich document", async () => {
    let editor: RichTiptapEditor | null = null;
    const onPasteError = vi.fn();
    render(<RichEditor content="before" readOnly={false} onChange={vi.fn()} onError={vi.fn()}
      onPasteError={onPasteError} onEditor={(value) => { editor = value; }} />);
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    vi.spyOn(editor!.view, "posAtCoords").mockReturnValue(null);
    fireEvent.drop(rich, { dataTransfer: { files: [new File(["image"], "image.png")], getData: () => "" } });
    expect(editor!.getMarkdown()).toBe("before");
    expect(onPasteError).toHaveBeenCalledWith(expect.stringContaining("No content was changed"));
  });

  it("rejects pasted attachments in an embedded code block", async () => {
    const onPasteError = vi.fn();
    const onChange = vi.fn();
    render(<RichEditor content={"```\ncode\n```"} readOnly={false} onChange={onChange} onError={vi.fn()}
      onPasteError={onPasteError} onEditor={vi.fn()} />);
    const code = await screen.findByRole("textbox", { name: "Code block" });
    await waitFor(() => expect(code.getAttribute("contenteditable")).toBe("true"));
    const view = EditorView.findFromDOM(code)!;
    fireEvent.paste(code, { clipboardData: { files: [new File(["image"], "image.png")], getData: () => "" } });
    expect(view.state.doc.toString()).toBe("code");
    expect(onPasteError).toHaveBeenCalledWith(expect.stringContaining("No content was changed"));
  });

  it("reports an unsupported rich paste without blocking recovery or closing", async () => {
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(session), revision: 1 })
      : command === "store_image" ? Promise.reject("Unsupported image") : Promise.resolve(2));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    fireEvent.paste(rich, { clipboardData: { files: [new File(["image"], "image.png")], getData: () => "" } });
    expect((await screen.findByRole("alert")).textContent).toContain("No content was changed");
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    expect(mocks.destroy).toHaveBeenCalledOnce();
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    expect(JSON.parse(saved![1].content).tabs[0].content).toBe("restored");
  });

  it("clears a saved rich selection when source content changes", async () => {
    const restored = { ...session, tabs: [{ ...session.tabs[0], richSelection: { anchor: 2, head: 4 } }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(restored), revision: 1 })
      : Promise.resolve(2));
    render(<App />);
    const textbox = await screen.findByRole("textbox", { name: "Scratch document" });
    const view = EditorView.findFromDOM(textbox)!;
    act(() => { view.dispatch({ changes: { from: 0, insert: "x" } }); });
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    expect(JSON.parse(saved![1].content).tabs[0]).not.toHaveProperty("richSelection");
  });

  it("flushes and restores the active rich selection after reopening", async () => {
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const editor = (rich as HTMLElement & { editor: RichTiptapEditor }).editor;
    act(() => { editor.commands.setTextSelection({ from: 2, to: 5 }); });
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    const savedContent = saved![1].content;
    expect(JSON.parse(savedContent).tabs[0].richSelection).toEqual({ anchor: 2, head: 5 });
    cleanup();
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: savedContent, revision: 2 })
      : Promise.resolve(3));
    render(<App />);
    const reopened = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const reopenedEditor = (reopened as HTMLElement & { editor: RichTiptapEditor }).editor;
    expect(reopenedEditor.state.selection).toMatchObject({ anchor: 2, head: 5 });
  });

  it("reserves Ctrl+Shift+S for Save As while editing rich text", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "load_workspace") return Promise.resolve({ content: JSON.stringify(session), revision: 1 });
      if (command === "save_document_as") return Promise.resolve(null);
      return Promise.resolve(2);
    });

    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    const editor = await screen.findByRole("textbox", { name: "Rich document" });
    fireEvent.keyDown(editor, { key: "S", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("save_document_as", {
      content: "restored", documentPath: null, images: [],
    }));
  });

  it("uses a remapped rich bold shortcut and rejects conflicts", async () => {
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const editor = (rich as HTMLElement & { editor: RichTiptapEditor }).editor;
    act(() => { editor.commands.setTextSelection({ from: 1, to: 3 }); });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
    const newTab = screen.getByRole("button", { name: /^Change New tab shortcut/ });
    fireEvent.click(newTab);
    fireEvent.keyDown(newTab, { key: "b", ctrlKey: true });
    expect(screen.getByRole("alert").textContent).toContain("already assigned");
    const bold = screen.getByRole("button", { name: /^Change Toggle bold shortcut/ });
    fireEvent.click(bold);
    fireEvent.keyDown(bold, { key: "q", ctrlKey: true, shiftKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.keyDown(rich, { key: "b", ctrlKey: true });
    expect(editor.getMarkdown()).toBe("restored");
    fireEvent.keyDown(rich, { key: "q", ctrlKey: true, shiftKey: true });
    expect(editor.getMarkdown()).toBe("**re**stored");
  });

  it("runs the default italic and inline code commands without enabling underline", async () => {
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const editor = (rich as HTMLElement & { editor: RichTiptapEditor }).editor;
    act(() => { editor.commands.setTextSelection({ from: 1, to: 3 }); });
    fireEvent.keyDown(rich, { key: "i", ctrlKey: true });
    expect(editor.getMarkdown()).toBe("*re*stored");
    fireEvent.keyDown(rich, { key: "i", ctrlKey: true });
    fireEvent.keyDown(rich, { key: "e", ctrlKey: true });
    expect(editor.getMarkdown()).toBe("`re`stored");
    fireEvent.keyDown(rich, { key: "u", ctrlKey: true });
    expect(editor.getMarkdown()).toBe("`re`stored");
  });

  it("can apply rich formatting before typing into an empty document", async () => {
    const empty = { ...session, tabs: [{ ...session.tabs[0], content: "" }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(empty), revision: 1 })
      : Promise.resolve(2));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const editor = (rich as HTMLElement & { editor: RichTiptapEditor }).editor;
    fireEvent.keyDown(rich, { key: "b", ctrlKey: true });
    act(() => { editor.commands.insertContent("bold"); });
    expect(editor.getMarkdown()).toBe("**bold**");
  });

  it("opens and edits a technical lesson in rich mode without changing its other source", async () => {
    const source = [
      "# HTTP lesson", "",
      "See https://example.com/api for details.", "",
      "1. Send `requests.get(url)`",
      "2. Read `HTTP 200`", "",
      "- First step",
      "- Second step", "",
      "Header\tValue",
      "Accept\tapplication/json", "",
    ].join("\r\n");
    const initial = { ...session, tabs: [{ ...session.tabs[0], content: source }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(initial), revision: 1 })
      : Promise.resolve(2));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const editor = (rich as HTMLElement & { editor: RichTiptapEditor }).editor;
    act(() => { editor.commands.insertContentAt(2, "!"); });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Markdown source" }));
    const sourceEditor = EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!;
    expect(sourceEditor.state.sliceDoc()).toBe(source.replace("# HTTP lesson", "# H!TTP lesson"));
  });

  it("switches the reported native lesson to rich mode and back unchanged", async () => {
    const source = [
      "# HTTP and Python lesson", "",
      "This lesson explains how a Python client calls an API. Read https://example.com/api for details.", "",
      "1. Prepare a request", "2. Send the request", "",
      "- Check the status code.", "- Parse the JSON response.", "",
      "Name\tValue\tMeaning", "GET\t200\tRequest succeeded", "POST\t201\tResource created", "",
      "Use `requests.get(url)` and inspect `response.status_code`.", "",
      "An HTTP request contains a method, a path and headers.", "",
    ].join("\n");
    const initial = { ...session, tabs: [{ ...session.tabs[0], content: source }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(initial), revision: 1 })
      : Promise.resolve(2));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Markdown source" }));
    const editor = EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!;
    expect(editor.state.sliceDoc()).toBe(source);
  });

  it.each([
    ["CONTRIBUTING.md", contributing, "\n"],
    ["CONTRIBUTING.md", contributing, "\r\n"],
    ["README.md", readme, "\n"],
    ["README.md", readme, "\r\n"],
  ])("opens and edits %s in rich mode without changing other source", async (name, text, newline) => {
    const source = text.replace(/\r\n/g, "\n").replace(/\n/g, newline);
    mocks.takeRequests.mockResolvedValueOnce([{ Ok: { path: `C:\\Test Folder\\${name}`, content: source } }]);
    render(<App />);
    await screen.findByRole("button", { name });
    await waitFor(() => expect(EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!.state.sliceDoc()).toBe(source));
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const editor = (rich as HTMLElement & { editor: RichTiptapEditor }).editor;
    act(() => { editor.commands.insertContentAt(2, "!"); });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Markdown source" }));
    const result = EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!;
    expect(result.state.sliceDoc()).toBe(source.slice(0, 3) + "!" + source.slice(3));
  });

  it.each(["LF", "CRLF"])("pastes and edits the exact AI-103 lesson with %s endings", async (ending) => {
    const source = ending === "LF" ? exactLesson.replace(/\r\n/g, "\n") : exactLesson;
    const initial = { ...session, tabs: [{ ...session.tabs[0], content: "" }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(initial), revision: 1 })
      : Promise.resolve(2));
    render(<App />);
    const textbox = await screen.findByRole("textbox", { name: "Scratch document" });
    const sourceEditor = EditorView.findFromDOM(textbox)!;
    fireEvent.paste(textbox, { clipboardData: { types: ["text/plain"], getData: () => source } });
    expect(sourceEditor.state.sliceDoc()).toBe(source);
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const editor = (rich as HTMLElement & { editor: RichTiptapEditor }).editor;
    act(() => { editor.commands.insertContentAt(11, "!"); });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Markdown source" }));
    const result = EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!;
    expect(result.state.sliceDoc()).toBe(source.replace("Absolutely.", "Absolutely!."));
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    const reopened = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const reopenedEditor = (reopened as HTMLElement & { editor: RichTiptapEditor }).editor;
    act(() => { reopenedEditor.commands.insertContentAt(1, "Note: "); });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Markdown source" }));
    const second = EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!;
    expect(second.state.sliceDoc()).toBe("Note: " + source.replace("Absolutely.", "Absolutely!."));
  });

  it("preserves block spelling across edits, insertion, deletion, moves, undo, redo and remount", async () => {
    const source = "alpha_value\n\nbeta_value\n\ncharlie_value\n";
    let saved = source;
    let editor: RichTiptapEditor | null = null;
    const onError = vi.fn();
    const mount = (content: string) => <RichEditor content={content} readOnly={false}
      onChange={(value) => { saved = value; }} onError={onError} onEditor={(value) => { editor = value; }} />;
    const rendered = render(mount(source));
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => { editor!.view.dispatch(closeHistory(editor!.state.tr.insertText("!", 12))); });
    expect(saved).toBe("alpha_value!\n\nbeta_value\n\ncharlie_value\n");
    act(() => {
      const current = editor!;
      const pos = current.state.doc.child(0).nodeSize;
      const node = current.schema.nodes.paragraph.create(null, current.schema.text("added"));
      current.view.dispatch(closeHistory(current.state.tr.insert(pos, node)));
    });
    const inserted = "alpha_value!\n\nadded\n\nbeta_value\n\ncharlie_value\n";
    expect(saved).toBe(inserted);
    act(() => { editor!.commands.undo(); });
    expect(saved).toBe("alpha_value!\n\nbeta_value\n\ncharlie_value\n");
    act(() => { editor!.commands.redo(); });
    expect(saved).toBe(inserted);
    let moved: ProseMirrorNode | undefined;
    act(() => {
      const current = editor!;
      let pos = 0;
      current.state.doc.forEach((node, offset) => { if (node.textContent === "beta_value") { moved = node; pos = offset; } });
      current.view.dispatch(closeHistory(current.state.tr.delete(pos, pos + moved!.nodeSize)));
    });
    expect(saved).toBe("alpha_value!\n\nadded\n\ncharlie_value\n");
    act(() => {
      const current = editor!;
      current.view.dispatch(closeHistory(current.state.tr.insert(0, moved!)));
    });
    expect(saved).toBe("beta_value\n\nalpha_value!\n\nadded\n\ncharlie_value\n");
    expect(onError).not.toHaveBeenCalled();
    rendered.unmount();
    render(mount(saved));
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => { editor!.commands.insertContentAt(1, "new "); });
    expect(saved).toBe("new beta_value\n\nalpha_value!\n\nadded\n\ncharlie_value\n");
    expect(onError).not.toHaveBeenCalled();
  });

  it.each(["\n", "\r\n"])("preserves an untouched GFM table when another block is edited (%j)", async (newline) => {
    const source = ["Before", "", "| a | b |", "| --- | --- |", "| c | d |", "", "After"].join(newline);
    let saved = source;
    let editor: RichTiptapEditor | null = null;
    const onError = vi.fn();
    render(<RichEditor content={source} readOnly={false} onChange={(value) => { saved = value; }}
      onError={onError} onEditor={(value) => { editor = value; }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => { editor!.commands.insertContentAt(1, "New "); });
    expect(saved).toBe(`New ${source}`);
    expect(onError).not.toHaveBeenCalled();
  });

  it("preserves surrounding blocks when editing a GFM table cell", async () => {
    const source = "alpha_value\n\n| a | b |\n| --- | --- |\n| c | d |\n\nomega_value";
    let saved = source;
    let editor: RichTiptapEditor | null = null;
    const onError = vi.fn();
    render(<RichEditor content={source} readOnly={false} onChange={(value) => { saved = value; }}
      onError={onError} onEditor={(value) => { editor = value; }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    let cellPosition = -1;
    editor!.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "c") cellPosition = position;
    });
    expect(cellPosition).toBeGreaterThan(0);
    act(() => { editor!.view.dispatch(editor!.state.tr.insertText("!", cellPosition + 1)); });
    expect(saved).toContain("c!");
    expect(saved.startsWith("alpha_value\n\n")).toBe(true);
    expect(saved.endsWith("\n\nomega_value")).toBe(true);
    expect(onError).not.toHaveBeenCalled();
  });

  it("renders a toggle and preserves surrounding source when its content changes", async () => {
    const source = "alpha_value\n\n<details>\n<summary>More</summary>\n\nExtra text\n\n</details>\n\nomega_value";
    let saved = source;
    let editor: RichTiptapEditor | null = null;
    const onError = vi.fn();
    const rendered = render(<RichEditor content={source} readOnly={false} onChange={(value) => { saved = value; }}
      onError={onError} onEditor={(value) => { editor = value; }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    expect(rendered.container.querySelector("details > summary")?.textContent).toBe("More");
    const details = rendered.container.querySelector("details")!;
    fireEvent.click(details.querySelector("summary")!);
    await waitFor(() => expect(details.open).toBe(false));
    fireEvent.click(details.querySelector("summary")!);
    await waitFor(() => expect(details.open).toBe(true));
    let position = -1;
    editor!.state.doc.descendants((node, at) => { if (node.isText && node.text === "Extra text") position = at; });
    expect(position).toBeGreaterThan(0);
    act(() => { editor!.view.dispatch(editor!.state.tr.insertText("!", position + 5)); });
    expect(saved).toBe(source.replace("Extra text", "Extra! text"));
    expect(onError).not.toHaveBeenCalled();
  });

  it("allows entering a toggle body after editing its summary", async () => {
    let editor: RichTiptapEditor | null = null;
    const onError = vi.fn();
    const onChange = vi.fn();
    render(<RichEditor content="" readOnly={false} onChange={onChange} onError={onError}
      onEditor={(value) => { editor = value; }} />);
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(rich, { key: "/" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Toggle" }));
    act(() => {
      const view = editor!.view;
      view.someProp("handleTextInput", (handler) => handler(view, 1, 1, "x", () => view.state.tr.insertText("x")));
    });
    fireEvent.keyDown(rich, { key: "Enter" });
    act(() => { editor!.commands.insertContent("body"); });
    expect(onError).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith("<details>\n<summary>x</summary>\n\nbody\n\n</details>");
  });

  it("inserts a toggle from the command palette in an empty rich paragraph", async () => {
    const initial = { ...session, tabs: [{ ...session.tabs[0], content: "" }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(initial), revision: 1 }) : Promise.resolve(2));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Commands" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Search commands" }), { target: { value: "insert toggle" } });
    fireEvent.click(screen.getByRole("button", { name: /Insert toggle/ }));
    expect(screen.getByText("Toggle", { selector: "summary" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["", "First", "First\n\nSecond"])("keeps rich editing and recovery working after Enter in %j", async (source) => {
    let saved = source;
    let editor: RichTiptapEditor | null = null;
    const onError = vi.fn();
    render(<RichEditor content={source} readOnly={false} onChange={(value) => { saved = value; }}
      onError={onError} onEditor={(value) => { editor = value; }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => {
      editor!.commands.setTextSelection(source ? 6 : 1);
      editor!.commands.splitBlock();
    });
    expect(onError).not.toHaveBeenCalled();
    expect(editor!.isEditable).toBe(true);
    act(() => { editor!.commands.insertContent("Next"); });
    expect(onError).not.toHaveBeenCalled();
    expect(saved).toBe(source === "" ? "\n\nNext" : source === "First" ? "First\n\nNext" : "First\n\nNext\n\nSecond");
  });

  it.each(["\n", "\r\n"])("preserves repeated empty paragraphs with %j endings", async (newline) => {
    let saved = `First${newline}${newline}Last`;
    let editor: RichTiptapEditor | null = null;
    const onError = vi.fn();
    render(<RichEditor content={saved} readOnly={false} onChange={(value) => { saved = value; }}
      onError={onError} onEditor={(value) => { editor = value; }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => { editor!.commands.setTextSelection(6); editor!.commands.splitBlock(); });
    act(() => { editor!.commands.splitBlock(); });
    expect(onError).not.toHaveBeenCalled();
    expect(saved).toBe(["First", "", "", "Last"].join(newline + newline));
    act(() => { editor!.commands.insertContent("New"); });
    expect(onError).not.toHaveBeenCalled();
    expect(saved).toBe(["First", "", "New", "Last"].join(newline + newline));
  });

  it.each(["\n", "\r\n"])("keeps the original ending and history after Enter with %j endings", async (newline) => {
    let saved = `First${newline}`;
    let editor: RichTiptapEditor | null = null;
    const onError = vi.fn();
    render(<RichEditor content={saved} readOnly={false} onChange={(value) => { saved = value; }}
      onError={onError} onEditor={(value) => { editor = value; }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => {
      editor!.commands.setTextSelection(6);
      editor!.view.dispatch(closeHistory(editor!.state.tr));
      editor!.commands.splitBlock();
    });
    expect(onError).not.toHaveBeenCalled();
    expect(saved).toBe(`First${newline}${newline}${newline}`);
    act(() => { editor!.commands.undo(); });
    expect(saved).toBe(`First${newline}`);
    act(() => { editor!.commands.redo(); });
    expect(saved).toBe(`First${newline}${newline}${newline}`);
    expect(onError).not.toHaveBeenCalled();
  });

  it("preserves technical identifiers when editing their original AI-103 block", async () => {
    let saved = exactLesson;
    let editor: RichTiptapEditor | null = null;
    const onError = vi.fn();
    render(<RichEditor content={saved} readOnly={false} onChange={(value) => { saved = value; }}
      onError={onError} onEditor={(value) => { editor = value; }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    let position = -1;
    editor!.state.doc.descendants((node, pos) => {
      if (position < 0 && node.isText && node.text?.includes("YOUR_AZURE_OPENAI_KEY")) {
        position = pos + node.text.indexOf("YOUR_AZURE_OPENAI_KEY") + 4;
      }
    });
    expect(position).toBeGreaterThan(0);
    act(() => { editor!.commands.insertContentAt(position, "X"); });
    expect(onError).not.toHaveBeenCalled();
    expect(saved).toBe(exactLesson.replace("YOUR_AZURE_OPENAI_KEY", "YOURX_AZURE_OPENAI_KEY"));
  });

  it.each(["\n", "\r\n"])("preserves inline-code examples when editing their paragraph (%j)", async (newline) => {
    const source = readme.replace(/\r\n/g, "\n").replace(/\n/g, newline);
    let saved = source;
    let editor: RichTiptapEditor | null = null;
    const onError = vi.fn();
    render(<RichEditor content={source} readOnly={false} onChange={(value) => { saved = value; }}
      onError={onError} onEditor={(value) => { editor = value; }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    let position = -1;
    editor!.state.doc.descendants((node, pos) => {
      if (node.isText && node.text?.includes("Toggles use a limited multiline")) {
        position = pos + node.text.indexOf("multiline") + "multi".length;
      }
    });
    expect(position).toBeGreaterThan(0);
    act(() => { editor!.commands.insertContentAt(position, "-"); });
    expect(onError).not.toHaveBeenCalled();
    expect(saved).toBe(source.replace("limited multiline", "limited multi-line"));
  });

  it("recovers the exact edited AI-103 source and continues editing in rich mode", async () => {
    const initial = { ...session, tabs: [{ ...session.tabs[0], content: exactLesson }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(initial), revision: 1 })
      : Promise.resolve(2));
    const app = render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const editor = (rich as HTMLElement & { editor: RichTiptapEditor }).editor;
    act(() => { editor.commands.insertContentAt(1, "Note: "); });
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const write = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1)!;
    const recovered = JSON.parse(write[1].content);
    expect(recovered.tabs[0].content).toBe("Note: " + exactLesson);
    expect(recovered.tabs[0].mode).toBe("rich");
    app.unmount();
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(recovered), revision: 2 })
      : Promise.resolve(3));
    render(<App />);
    const restored = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const restoredEditor = (restored as HTMLElement & { editor: RichTiptapEditor }).editor;
    act(() => { restoredEditor.commands.insertContentAt(1, "Again: "); });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Markdown source" }));
    const view = EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!;
    expect(view.state.sliceDoc()).toBe("Again: Note: " + exactLesson);
  });

  it("retains distinct spelling when equivalent formatted blocks are reordered", async () => {
    let saved = "*same*\n\n_same_\n\nanchor_value\n";
    let editor: RichTiptapEditor | null = null;
    const onError = vi.fn();
    render(<RichEditor content={saved} readOnly={false} onChange={(value) => { saved = value; }}
      onError={onError} onEditor={(value) => { editor = value; }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => {
      const current = editor!;
      const first = current.state.doc.child(0);
      const tr = current.state.tr.delete(0, first.nodeSize);
      tr.insert(tr.doc.child(0).nodeSize, first);
      current.view.dispatch(closeHistory(tr));
    });
    expect(onError).not.toHaveBeenCalled();
    expect(saved).toBe("_same_\n\n*same*\n\nanchor_value\n");
    act(() => { editor!.commands.undo(); });
    expect(saved).toBe("*same*\n\n_same_\n\nanchor_value\n");
    act(() => { editor!.commands.redo(); });
    expect(saved).toBe("_same_\n\n*same*\n\nanchor_value\n");
  });

  it("restores the end of a grouped history event on redo", async () => {
    let saved = "alpha_value\n\nother\n";
    let editor: RichTiptapEditor | null = null;
    const onError = vi.fn();
    render(<RichEditor content={saved} readOnly={false} onChange={(value) => { saved = value; }}
      onError={onError} onEditor={(value) => { editor = value; }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => {
      editor!.commands.insertContentAt(1, "x");
      editor!.commands.insertContentAt(2, "y");
    });
    expect(saved).toBe("xyalpha_value\n\nother\n");
    act(() => { editor!.commands.undo(); });
    expect(saved).toBe("alpha_value\n\nother\n");
    act(() => { editor!.commands.redo(); });
    expect(saved).toBe("xyalpha_value\n\nother\n");
    expect(onError).not.toHaveBeenCalled();
  });

  it("blocks an ambiguous restored block without discarding the visible edit", async () => {
    let saved = "*same*\n\n_same_\n\nanchor_value\n";
    let editor: RichTiptapEditor | null = null;
    const onError = vi.fn();
    render(<RichEditor content={saved} readOnly={false} onChange={(value) => { saved = value; }}
      onError={onError} onEditor={(value) => { editor = value; }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const restored = editor!.state.doc.child(0);
    act(() => { editor!.view.dispatch(closeHistory(editor!.state.tr.delete(0, restored.nodeSize))); });
    const second = editor!.state.doc.child(0);
    act(() => { editor!.view.dispatch(closeHistory(editor!.state.tr.delete(0, second.nodeSize))); });
    expect(saved).toBe("anchor_value\n");
    act(() => { editor!.view.dispatch(closeHistory(editor!.state.tr.insert(0, restored))); });
    expect(onError).toHaveBeenCalledOnce();
    expect(String(onError.mock.calls[0][0])).toContain("ambiguous");
    expect(saved).toBe("anchor_value\n");
    expect(editor!.state.doc.textContent).toBe("sameanchor_value");
    expect(editor!.isEditable).toBe(false);
  });

  it("preserves a bare URL when editing its surrounding paragraph", async () => {
    const onChange = vi.fn();
    const onError = vi.fn();
    let editor: RichTiptapEditor | null = null;
    render(<RichEditor content="See https://example.com/api." readOnly={false}
      onChange={onChange} onError={onError} onEditor={(value) => { editor = value; }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    act(() => { editor!.commands.insertContentAt(1, "Please "); });
    expect(onError).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith("Please See https://example.com/api.");
  });

  it("blocks an edit if Markdown would silently discard editor structure", async () => {
    const onChange = vi.fn();
    const onError = vi.fn();
    let editor: RichTiptapEditor | null = null;
    render(<RichEditor content="First " readOnly={false}
      onChange={onChange} onError={onError} onEditor={(value) => { editor = value; }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    onChange.mockClear();
    act(() => {
      const current = editor!;
      current.view.dispatch(current.state.tr.addMark(6, 7, current.schema.marks.bold.create()));
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledOnce();
    expect(editor!.isEditable).toBe(false);
  });

  it("preserves a legacy Ctrl+B tab binding in rich mode", async () => {
    const restored = { ...session, shortcuts: { newTab: "Ctrl+B" } };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(restored), revision: 1 })
      : Promise.resolve(2));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    const rich = await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(rich, { key: "b", ctrlKey: true });
    expect(screen.getByRole("button", { name: "Untitled 2" })).toBeTruthy();
  });

  it("refuses rich mode when it would change the original source", async () => {
    const unsupported = "First\r\n\r\nSecond\n\nThird";
    const initial = { ...session, tabs: [{ ...session.tabs[0], content: unsupported }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(initial), revision: 1 })
      : Promise.resolve(2));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    expect(screen.getByRole("alert").textContent).toContain("cannot preserve");
    const editor = EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!;
    expect(editor.state.sliceDoc()).toBe(unsupported);
  });

  it("opens a normalized rich copy while preserving the original file and source", async () => {
    const source = "First\r\n\r\nSecond\n\nThird";
    const initial = { ...session, tabs: [{ ...session.tabs[0], content: source, file: { path: "C:\\table.md", savedContent: source } }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(initial), revision: 1 })
      : Promise.resolve(2));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    fireEvent.click(screen.getByRole("button", { name: "Open normalized rich copy" }));
    await screen.findByRole("textbox", { name: "Rich document" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Heading" }).hasAttribute("disabled")).toBe(false));
    const close = mocks.onCloseRequested.mock.calls[0][0];
    await act(async () => { await close({ preventDefault: vi.fn() }); });
    const saved = mocks.invoke.mock.calls.filter(([command]) => command === "save_workspace").at(-1);
    const tabs = JSON.parse(saved![1].content).tabs;
    expect(tabs[0]).toMatchObject({ content: source, file: { path: "C:\\table.md", savedContent: source } });
    expect(tabs[1]).toMatchObject({ content: normalizeRichSource(source), mode: "rich" });
    expect(tabs[1]).not.toHaveProperty("file");
  });

  it("withdraws a normalized-copy offer when the original changes", async () => {
    const source = "First\r\n\r\nSecond\n\nThird";
    const initial = { ...session, tabs: [{ ...session.tabs[0], content: source }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(initial), revision: 1 })
      : Promise.resolve(2));
    render(<App />);
    const textbox = await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    expect(screen.getByRole("button", { name: "Open normalized rich copy" })).toBeTruthy();
    const view = EditorView.findFromDOM(textbox)!;
    act(() => { view.dispatch({ changes: { from: 0, insert: "x" } }); });
    expect(screen.queryByRole("button", { name: "Open normalized rich copy" })).toBeNull();
  });

  it("opens a Markdown image in rich mode without changing its source", async () => {
    const source = "![alt](https://example.com/image.png)";
    const initial = { ...session, tabs: [{ ...session.tabs[0], content: source }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(initial), revision: 1 })
      : Promise.resolve(2));
    render(<App />);
    await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    await screen.findByRole("textbox", { name: "Rich document" });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Markdown source" }));
    expect(EditorView.findFromDOM(screen.getByRole("textbox", { name: "Scratch document" }))!.state.sliceDoc()).toBe(source);
  });

  it("keeps the document editable when a rich conversion is rejected", async () => {
    const unsupported = "First\r\n\r\nSecond\n\nThird";
    const initial = { ...session, tabs: [{ ...session.tabs[0], content: unsupported }] };
    mocks.invoke.mockImplementation((command: string) => command === "load_workspace"
      ? Promise.resolve({ content: JSON.stringify(initial), revision: 1 })
      : Promise.resolve(2));
    render(<App />);
    const textbox = await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("View"));
    fireEvent.click(screen.getByRole("button", { name: "Rich text" }));
    const editor = EditorView.findFromDOM(textbox)!;
    act(() => { editor.dispatch({ changes: { from: editor.state.doc.length, insert: "next" } }); });
    expect(screen.getByRole("textbox", { name: "Scratch document" })).toBe(textbox);
    expect(editor.state.sliceDoc()).toBe(`${unsupported}next`);
  });

  it("uses the last saved file contents for external-change checks and retains edits on conflict", async () => {
    const fileSession: Session = {
      ...session, tabs: [{ ...session.tabs[0], content: "edited", file: { path: "C:\\note.md", savedContent: "original" } }],
    };
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "load_workspace") return Promise.resolve({ content: JSON.stringify(fileSession), revision: 1 });
      if (command === "save_existing_file") return Promise.reject("file changed outside Ktiba");
      return Promise.resolve(2);
    });
    render(<App />);
    const textbox = await screen.findByRole("textbox", { name: "Scratch document" });
    fireEvent.click(screen.getByText("File"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "file changed outside KtibaDismiss");
    expect(mocks.invoke).toHaveBeenCalledWith("save_existing_file", { path: "C:\\note.md", expected: "original", content: "edited" });
    expect(EditorView.findFromDOM(textbox)!.state.sliceDoc()).toBe("edited");
  });
});
