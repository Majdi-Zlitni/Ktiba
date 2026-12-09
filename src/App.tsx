import { useEffect, useRef, useState } from "react";
import { version } from "../package.json";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import type { EditorView } from "@codemirror/view";
import { MarkdownEditor } from "./MarkdownEditor";
import { RichEditor, type RichTiptapEditor } from "./RichEditor";
import { insertRichSnippet, insertRichToggle, localImagesInMarkdown, normalizeRichSource, parseLosslessMarkdown } from "./rich";
import { commandLabels, resolveShortcuts, shortcutFromEvent, type CommandId } from "./commands";
import { RecoveryWriter, type SaveStatus } from "./persistence";
import { activate, closeTab, mergeRecoveryTabs, moveTab, newTab, parseSession, reopenTab, type Session, type Tab } from "./session";
import "./style.css";

type Document = { content: string; revision: number };

function restoreRichModes(value: Session) {
  const affected: string[] = [];
  const restore = (item: Tab): Tab => {
    if (item.mode !== "rich") return item;
    try {
      parseLosslessMarkdown(item.content);
      return item;
    } catch {
      affected.push(item.name);
      const { richSelection: _, ...rest } = item;
      return { ...rest, mode: "markdown" };
    }
  };
  const session = { ...value, tabs: value.tabs.map(restore), closed: value.closed.map(restore) };
  const warning = affected.length
    ? `Restored ${affected.length} ${affected.length === 1 ? "tab" : "tabs"} in Markdown source because Rich text cannot preserve their exact Markdown: ${affected.join(", ")}. Their text was not changed.`
    : "";
  return { session: affected.length ? session : value, warning };
}

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [closing, setClosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [error, setError] = useState("");
  const [fileError, setFileError] = useState("");
  const [normalizedCopy, setNormalizedCopy] = useState<{ id: string; source: string; content: string } | null>(null);
  const [richError, setRichError] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [quitWarning, setQuitWarning] = useState("");
  const [quitError, setQuitError] = useState("");
  const [dialog, setDialog] = useState<"palette" | "shortcuts" | "snippets" | null>(null);
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<CommandId | null>(null);
  const [shortcutError, setShortcutError] = useState("");
  const [snippetName, setSnippetName] = useState("");
  const [snippetContent, setSnippetContent] = useState("");
  const [snippetError, setSnippetError] = useState("");
  const [deleteSnippet, setDeleteSnippet] = useState<string | null>(null);
  const writer = useRef<RecoveryWriter | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const closingRef = useRef(false);
  const busyRef = useRef(false);
  const richErrorRef = useRef(false);
  const confirmDiscardRef = useRef(false);
  const quitWarningRef = useRef(false);
  const closingLastTabRef = useRef<string | null>(null);
  const dialogRef = useRef<typeof dialog>(null);
  const snippetDraftRef = useRef(false);
  snippetDraftRef.current = Boolean(snippetName || snippetContent);
  const richEditor = useRef<RichTiptapEditor | null>(null);
  const sourceEditor = useRef<EditorView | null>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const cycle = useRef<{ ids: string[]; index: number } | null>(null);
  const dragging = useRef<string | null>(null);
  const fileMenu = useRef<HTMLDetailsElement>(null);
  const viewMenu = useRef<HTMLDetailsElement>(null);

  function showDialog(next: "palette" | "shortcuts" | "snippets") {
    const active = document.activeElement;
    previousFocus.current = active instanceof HTMLElement && viewMenu.current?.contains(active)
      ? viewMenu.current.querySelector("summary")
      : active instanceof HTMLElement ? active : null;
    dialogRef.current = next;
    setDialog(next);
    setQuery("");
    setRecording(null);
    setShortcutError("");
    setSnippetError("");
    setSnippetName("");
    setSnippetContent("");
    setDeleteSnippet(null);
  }

  function dismissDialog() {
    if (dialogRef.current === "snippets" && (snippetName || snippetContent)) {
      setSnippetError("Save the snippet or clear its fields before closing.");
      return false;
    }
    dialogRef.current = null;
    setDialog(null);
    setRecording(null);
    previousFocus.current?.focus();
    return true;
  }

  function windowAction(action: Promise<void>) {
    void action.catch((reason: unknown) => setError(`Window action failed: ${String(reason)}`));
  }

  function update(transform: (current: Session) => Session) {
    if (!sessionRef.current || closingRef.current || richErrorRef.current) return;
    const next = transform(sessionRef.current);
    if (next === sessionRef.current) return;
    sessionRef.current = next;
    setSession(next);
    writer.current?.update(JSON.stringify(next));
  }

  async function runFileAction(action: () => Promise<void>) {
    if (busyRef.current || closingRef.current || richErrorRef.current || !sessionRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try { await action(); }
    catch (reason) { setNormalizedCopy(null); setFileError(String(reason)); }
    finally { busyRef.current = false; setBusy(false); }
  }

  function openDocument(file: { path: string; content: string }) {
    const existing = sessionRef.current?.tabs.find((item) => item.file?.path.toLowerCase() === file.path.toLowerCase());
    if (existing) { update((state) => activate(state, existing.id)); return; }
    const id = crypto.randomUUID();
    const name = file.path.split(/[\\/]/).pop() || file.path;
    const mode = /\.txt$/i.test(name) ? "plain" : "markdown";
    update((state) => activate({
      ...state,
      tabs: [...state.tabs, { id, name, content: file.content, cursor: 0, mode, file: { path: file.path, savedContent: file.content } }],
      mru: [...state.mru, id],
    }, id));
  }

  async function openFile() {
    await runFileAction(async () => {
      const file = await invoke<{ path: string; content: string } | null>("open_file");
      if (!file) return;
      openDocument(file);
      setFileError("");
    });
  }

  async function saveFile(saveAs: boolean) {
    await runFileAction(async () => {
      const current = sessionRef.current;
      const item = current?.tabs.find((tab) => tab.id === current.activeId);
      if (!item) return;
      let path = item.file?.path;
      if (saveAs || !item.file) {
        path = (await invoke<string | null>("save_document_as", {
          content: item.content,
          documentPath: item.file?.path ?? null,
          images: localImagesInMarkdown(item.content),
        })) ?? undefined;
        if (!path) return;
      } else {
        await invoke("save_existing_file", { path: item.file.path, expected: item.file.savedContent, content: item.content });
      }

      if (!path) throw new Error("No file path was returned.");
      const savedPath = path;
      update((state) => ({
        ...state,
        tabs: state.tabs.map((tab) => tab.id === item.id ? {
          ...tab, name: savedPath.split(/[\\/]/).pop() || savedPath,
          file: { path: savedPath, savedContent: item.content },
        } : tab),
      }));
      setFileError("");
    });
  }

  async function exportWorkspace() {
    await runFileAction(async () => {
      if (!sessionRef.current) return;
      const path = await invoke<string | null>("save_new_file", { content: JSON.stringify(sessionRef.current) });
      if (path) setFileError(`Workspace exported to ${path}. Keep this file as a backup until the merge is verified.`);
    });
  }

  async function mergeWorkspace() {
    await runFileAction(async () => {
      const file = await invoke<{ path: string; content: string } | null>("open_file");
      if (!file) return;
      const { session: incoming, warning } = restoreRichModes(parseSession(file.content));
      const ids = new Map([...incoming.tabs, ...incoming.closed].map((item) => [item.id, crypto.randomUUID()]));
      update((state) => ({
        ...state,
        tabs: [...state.tabs, ...incoming.tabs.map((item) => ({ ...item, id: ids.get(item.id)! }))],
        closed: [...state.closed, ...incoming.closed.map((item) => ({ ...item, id: ids.get(item.id)! }))],
        mru: [...state.mru, ...incoming.mru.map((id) => ids.get(id)!)],
      }));
      setFileError(`Workspace tabs merged. Settings and snippets remain from this window; keep the export as a backup.${warning ? ` ${warning}` : ""}`);
    });
  }

  function closeDocument(id: string) {
    const current = sessionRef.current;
    if (!current || busyRef.current || closingRef.current || richErrorRef.current) return;
    if (current.tabs.length > 1) {
      update((state) => closeTab(state, id));
      return;
    }
    if (current.activeId !== id) return;
    closingLastTabRef.current = id;
    update((state) => closeTab(newTab(state, crypto.randomUUID()), id));
    windowAction(getCurrentWindow().close());
  }

  function warnQuit(message: string) {
    quitWarningRef.current = true;
    setQuitError("");
    setQuitWarning(message);
  }

  async function quitWithoutRecovery(copy: boolean) {
    try {
      if (copy) {
        const current = sessionRef.current;
        const active = closingLastTabRef.current
          ? current?.closed.find((item) => item.id === closingLastTabRef.current)
          : current?.tabs.find((item) => item.id === current.activeId);
        const content = richErrorRef.current ? richEditor.current?.getText() : active?.content;
        if (content === undefined) throw new Error("The active document is unavailable.");
        await navigator.clipboard.writeText(content);
      }
      await getCurrentWindow().destroy();
    } catch (reason) {
      setQuitError(`Could not ${copy ? "copy and quit" : "quit"}: ${String(reason)}`);
    }
  }

  async function mergeRecovery() {
    if (busyRef.current || richErrorRef.current || !sessionRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      try { await writer.current?.flush(); } catch { /* The failed snapshot remains in sessionRef. */ }
      const document = await invoke<Document>("load_workspace");
      const { session: remote, warning } = restoreRichModes(parseSession(document.content));
      let local = sessionRef.current;
      if (closingLastTabRef.current) local = reopenTab(local);
      const merged = mergeRecoveryTabs(local, remote, () => crypto.randomUUID());
      const next = new RecoveryWriter(document.content, document.revision,
        (text, revision) => invoke<number>("save_workspace", { content: text, revision }),
        (status, message) => { setStatus(status); setError(message ?? ""); });
      writer.current = next;
      sessionRef.current = merged;
      setSession(merged);
      next.update(JSON.stringify(merged));
      await next.flush();
      closingLastTabRef.current = null;
      quitWarningRef.current = false;
      setQuitWarning("");
      setFileError(`Recovery tabs and snippets merged. This window's theme and shortcuts were kept.${warning ? ` ${warning}` : ""}`);
    } catch (reason) { setQuitError(`Could not merge recovery: ${String(reason)}. Your current tabs remain open.`); }
    finally { busyRef.current = false; setBusy(false); }
  }

  function runCommand(command: CommandId) {
    if (!sessionRef.current || busyRef.current || closingRef.current || richErrorRef.current) return;
    if (command === "cycleNext" || command === "cyclePrevious") {
      if (!cycle.current) cycle.current = { ids: [...sessionRef.current.mru], index: 0 };
      const current = cycle.current;
      current.index = (current.index + (command === "cyclePrevious" ? -1 : 1) + current.ids.length) % current.ids.length;
      update((state) => activate(state, current.ids[current.index]));
    } else if (command === "newTab") update((state) => newTab(state, crypto.randomUUID()));
    else if (command === "reopenTab") update(reopenTab);
    else if (command === "closeTab") closeDocument(sessionRef.current.activeId);
    else if (command === "open") void openFile();
    else if (command === "save" || command === "saveAs") void saveFile(command === "saveAs");
    else if (command === "moveLeft" || command === "moveRight") {
      update((state) => {
        const index = state.tabs.findIndex((item) => item.id === state.activeId);
        const target = state.tabs[index + (command === "moveLeft" ? -1 : 1)];
        return target ? moveTab(state, state.activeId, target.id) : state;
      });
    } else if (command === "bold") richEditor.current?.chain().focus().toggleBold().run();
    else if (command === "italic") richEditor.current?.chain().focus().toggleItalic().run();
    else if (command === "inlineCode") richEditor.current?.chain().focus().toggleCode().run();
    else if (command === "strike") richEditor.current?.chain().focus().toggleStrike().run();
    else if (command === "insertToggle" && richEditor.current) {
      try { insertRichToggle(richEditor.current); setFileError(""); }
      catch (reason) { setFileError(String(reason)); }
    }
    else if (command === "palette") showDialog("palette");
  }

  const runCommandRef = useRef(runCommand);
  runCommandRef.current = runCommand;

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    let stopRequests: (() => void) | undefined;
    let requestTimer: ReturnType<typeof setTimeout> | undefined;
    let readingRequests = false;
    let requestsAgain = false;
    let pendingFiles: { path: string; content: string }[] = [];
    async function readRequests() {
      if (!active) return;
      if (readingRequests) { requestsAgain = true; return; }
      if (busyRef.current || closingRef.current || richErrorRef.current || !sessionRef.current) {
        requestTimer = setTimeout(() => { void readRequests(); }, 500);
        return;
      }
      readingRequests = true;
      try {
        const results = await invoke<({ Ok: { path: string; content: string } } | { Err: string })[]>("take_open_requests");
        const failures: string[] = [];
        for (const result of results) {
          if ("Ok" in result) pendingFiles.push(result.Ok);
          else failures.push(result.Err);
        }
        if (failures.length) setFileError(`Could not open requested file: ${failures.join("; ")}`);
        if (active && !busyRef.current && !closingRef.current && !richErrorRef.current) {
          for (const file of pendingFiles) openDocument(file);
          pendingFiles = [];
        } else if (active) requestTimer = setTimeout(() => { void readRequests(); }, 500);
      } catch (reason) { if (active) setFileError(`Could not receive open requests: ${String(reason)}`); }
      finally {
        readingRequests = false;
        if (requestsAgain && active) { requestsAgain = false; void readRequests(); }
      }
    }
    void (async () => {
      try {
        const stop = await getCurrentWindow().onCloseRequested(async (event) => {
          event.preventDefault();
          if (busyRef.current) { warnQuit("A file operation is still in progress. Quitting may interrupt it."); return; }
          if (richErrorRef.current) { warnQuit("Rich text could not be saved to recovery. Copying saves only the active document as plain text; formatting may be lost."); return; }
          if (dialogRef.current === "snippets" && snippetDraftRef.current) { warnQuit("The unsaved snippet draft will be lost if you quit."); return; }
          if (closingRef.current) return;
          closingRef.current = true;
          setClosing(true);
          try {
            await writer.current?.flush();
            await getCurrentWindow().destroy();
          } catch (reason) {
            setError(`Could not close safely: ${String(reason)}`);
            setClosing(false);
            closingRef.current = false;
            warnQuit(`Recovery could not be saved: ${String(reason)}. Other unsaved tabs may also be lost.`);
          }
        });
        if (!active) { stop(); return; }
        unlisten = stop;
        const document = await invoke<Document>("load_workspace");
        const { session: loaded, warning } = restoreRichModes(parseSession(document.content));
        if (!active) return;
        writer.current = new RecoveryWriter(document.content, document.revision,
          (text, revision) => invoke<number>("save_workspace", { content: text, revision }),
          (next, message) => { setStatus(next); setError(message ?? ""); });
        sessionRef.current = loaded;
        setSession(loaded);
        if (warning) {
          setFileError(warning);
          writer.current.update(JSON.stringify(loaded));
        }
        const stopOpenRequests = await listen("open-requests", () => { void readRequests(); });
        if (!active) { stopOpenRequests(); return; }
        stopRequests = stopOpenRequests;
        void readRequests();
      } catch (reason) {
        if (active) setError(`Could not initialize recovery: ${String(reason)}`);
      }
    })();
    return () => { active = false; unlisten?.(); stopRequests?.(); if (requestTimer) clearTimeout(requestTimer); };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (confirmDiscardRef.current) {
        if (event.key === "Escape") {
          event.preventDefault();
          confirmDiscardRef.current = false;
          setConfirmDiscard(false);
        }
        return;
      }
      if (!sessionRef.current || busyRef.current || closingRef.current || richErrorRef.current || dialogRef.current || quitWarningRef.current) return;
      const shortcut = shortcutFromEvent(event);
      if (!shortcut) return;
      const command = (Object.entries(resolveShortcuts(sessionRef.current.shortcuts)) as [CommandId, string][])
        .find(([, binding]) => binding === shortcut)?.[0];
      if (!command || (["bold", "italic", "inlineCode", "strike", "insertToggle"].includes(command) && !richEditor.current)) return;
      event.preventDefault();
      event.stopPropagation();
      runCommandRef.current(command);
    }
    function onKeyUp(event: KeyboardEvent) {
      if (event.key === "Control") cycle.current = null;
    }
    function onBlur() { cycle.current = null; }
    function preventFileDrop(event: DragEvent) {
      if (event.dataTransfer?.types?.includes("Files")) event.preventDefault();
    }
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    window.addEventListener("dragover", preventFileDrop);
    window.addEventListener("drop", preventFileDrop);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("dragover", preventFileDrop);
      window.removeEventListener("drop", preventFileDrop);
    };
  }, []);

  const tab = session?.tabs.find((item) => item.id === session.activeId);
  const paletteCommands = (Object.keys(commandLabels) as CommandId[]).filter((id) =>
    id !== "palette" && (!["bold", "italic", "inlineCode", "strike", "insertToggle"].includes(id) || tab?.mode === "rich")
    && commandLabels[id].toLowerCase().includes(query.toLowerCase()));
  return (
    <main data-theme={session?.theme ?? "dark"} onPointerDownCapture={(event) => {
      for (const menu of [fileMenu.current, viewMenu.current]) {
        if (menu && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
      }
    }}>
      <div className="titlebar" data-tauri-drag-region="deep">
        <nav className="tabs" aria-label="Documents">
          {session?.tabs.map((item) => <div className={`tab ${item.id === session.activeId ? "active" : ""}`}
            key={item.id}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => { event.preventDefault(); if (dragging.current) update((state) => moveTab(state, dragging.current!, item.id)); dragging.current = null; }}
            onDragEnd={() => { dragging.current = null; }}>
            <button draggable={!closing && !busy} onDragStart={(event) => {
              dragging.current = item.id;
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", item.id);
            }} disabled={busy || closing} aria-current={item.id === session.activeId ? "page" : undefined} onClick={() => update((state) => activate(state, item.id))}>{item.name}{item.file && item.content !== item.file.savedContent ? " •" : ""}</button>
            <button aria-label={`Close ${item.name}`} disabled={busy || closing} onClick={() => closeDocument(item.id)}>×</button>
          </div>)}
          <button className="new-tab" aria-label="New tab" disabled={!session || busy || closing} onClick={() => update((state) => newTab(state, crypto.randomUUID()))}>+</button>
        </nav>
        <div className="titlebar-drag" data-tauri-drag-region />
        <div className="window-controls">
          <button aria-label="Minimize" onClick={() => windowAction(getCurrentWindow().minimize())}>─</button>
          <button aria-label="Maximize or restore" onClick={() => windowAction(getCurrentWindow().toggleMaximize())}>□</button>
          <button className="window-close" aria-label="Close window" onClick={() => windowAction(getCurrentWindow().close())}>×</button>
        </div>
      </div>
      {(["North", "South", "East", "West", "NorthEast", "NorthWest", "SouthEast", "SouthWest"] as const).map((direction) =>
        <div key={direction} aria-hidden="true" className={`resize resize-${direction.toLowerCase()}`}
          onMouseDown={(event) => { if (event.button === 0) windowAction(getCurrentWindow().startResizeDragging(direction)); }} />)}
      {error && <div className="error" role="alert">
        <span>{error}</span>
        {session && status === "error" && <button onClick={() => { void writer.current?.retry().catch(() => {}); }}>Retry recovery</button>}
      </div>}
      {fileError && <div className="error" role="alert"><span>{fileError}</span>
        {normalizedCopy && tab?.id === normalizedCopy.id && tab.content === normalizedCopy.source && <button onClick={() => {
          const copy = normalizedCopy;
          const id = crypto.randomUUID();
          update((state) => {
            const original = state.tabs.find((item) => item.id === copy.id);
            if (!original || state.activeId !== copy.id || original.content !== copy.source) return state;
            return activate({
              ...state,
              tabs: [...state.tabs, { id, name: `${original.name} (rich copy)`, content: copy.content, cursor: 0, mode: "rich" }],
              mru: [...state.mru, id],
            }, id);
          });
          setNormalizedCopy(null);
          setFileError("");
        }}>Open normalized rich copy</button>}
        <button onClick={() => { setFileError(""); setNormalizedCopy(null); }}>Dismiss</button>
      </div>}
      {richError && <div className="error" role="alert">{richError}</div>}
      {session && <div className="actions">
        <details ref={fileMenu} className="file-menu"><summary>File</summary><div onClick={(event) => {
          if (event.target instanceof HTMLButtonElement) event.currentTarget.parentElement?.removeAttribute("open");
        }}>
          <button disabled={busy || closing} onClick={() => { void openFile(); }}>Open</button>
          <button disabled={busy || closing} onClick={() => { void saveFile(false); }}>Save</button>
          <button disabled={busy || closing} onClick={() => { void saveFile(true); }}>Save As</button>
          <button disabled={busy || closing || richErrorRef.current} onClick={() => { void exportWorkspace(); }}>Export workspace for merge</button>
          <button disabled={busy || closing || richErrorRef.current} onClick={() => { void mergeWorkspace(); }}>Merge workspace from file</button>
          <button disabled={busy || closing || session.closed.length === 0} onClick={() => update(reopenTab)}>Reopen closed</button>
          <button disabled={busy || closing || richErrorRef.current || session.closed.length === 0} onClick={() => {
            confirmDiscardRef.current = true;
            setConfirmDiscard(true);
          }}>Discard closed tabs…</button>
        </div></details>
        <details ref={viewMenu} className="file-menu"><summary>View</summary><div onClick={(event) => {
          if (event.target instanceof HTMLButtonElement) event.currentTarget.parentElement?.removeAttribute("open");
        }}>
          <button disabled={busy || closing} onClick={() => update((state) => ({
            ...state, tabs: state.tabs.map((item) => item.id === state.activeId ? { ...item, mode: "markdown" } : item),
          }))}>Markdown source</button>
          <button disabled={busy || closing} onClick={() => update((state) => ({
            ...state, tabs: state.tabs.map((item) => item.id === state.activeId ? { ...item, mode: "plain" } : item),
          }))}>Plain text</button>
          <button disabled={busy || closing || richErrorRef.current} onClick={() => {
            const active = sessionRef.current?.tabs.find((item) => item.id === sessionRef.current?.activeId);
            if (!active) return;
            setNormalizedCopy(null);
            try {
              parseLosslessMarkdown(active.content);
              update((state) => ({ ...state, tabs: state.tabs.map((item) => item.id === state.activeId ? { ...item, mode: "rich" } : item) }));
              setFileError("");
            } catch (reason) {
              try {
                const normalized = normalizeRichSource(active.content);
                setNormalizedCopy({ id: active.id, source: active.content, content: normalized });
                setFileError(`${String(reason)} You can open a normalized rich copy; the original stays unchanged.`);
              } catch (copyReason) { setFileError(`${String(reason)} Normalized copy unavailable: ${String(copyReason)}`); }
            }
          }}>Rich text</button>
          <button disabled={busy || closing} onClick={() => update((state) => ({ ...state, theme: "light" }))}>Light theme</button>
          <button disabled={busy || closing} onClick={() => update((state) => ({ ...state, theme: "dark" }))}>Dark theme</button>
          <button disabled={busy || closing || richErrorRef.current} onClick={() => showDialog("palette")}>Commands</button>
          <button disabled={busy || closing || richErrorRef.current} onClick={() => showDialog("shortcuts")}>Keyboard shortcuts</button>
          <button disabled={busy || closing || richErrorRef.current} onClick={() => showDialog("snippets")}>Snippets</button>
          <span>Ktiba {version}</span>
        </div></details>
        <span>{tab?.file?.path ?? "Unsaved scratch document"}</span>
      </div>}
      {tab && tab.mode !== "rich" && <MarkdownEditor key={tab.id} initialContent={tab.content} initialCursor={tab.cursor} mode={tab.mode ?? "markdown"} theme={session?.theme ?? "dark"} readOnly={closing || busy}
        onEditor={(editor) => { sourceEditor.current = editor; }}
        onChange={(content, cursor) => update((state) => ({
          ...state, tabs: state.tabs.map((item) => item.id === tab.id ? {
            ...item, content, cursor, richSelection: item.content === content ? item.richSelection : undefined,
          } : item),
        }))} />}
      {tab?.mode === "rich" && <RichEditor key={`${tab.id}:${tab.file?.path ?? ""}`} content={tab.content} documentPath={tab.file?.path} readOnly={closing || busy} initialSelection={tab.richSelection}
        onEditor={(editor) => { richEditor.current = editor; }}
        onPasteError={(message) => { setNormalizedCopy(null); setFileError(message); }}
        onSelection={(selection) => update((state) => {
          const item = state.tabs.find((entry) => entry.id === tab.id);
          if (!item || (item.richSelection?.anchor === selection.anchor && item.richSelection.head === selection.head)) return state;
          return { ...state, tabs: state.tabs.map((entry) => entry.id === tab.id ? { ...entry, richSelection: selection } : entry) };
        })}
        onChange={(content) => {
          richErrorRef.current = false;
          setRichError("");
          update((state) => ({ ...state, tabs: state.tabs.map((item) => item.id === tab.id ? { ...item, content, cursor: Math.min(item.cursor, content.length) } : item) }));
        }}
        onError={(reason) => { richErrorRef.current = true; setRichError(`Rich text could not be saved to recovery: ${String(reason)}. Copy your text before closing.`); }} />}
      {quitWarning && <div className="dialog-backdrop">
        <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="quit-title" aria-describedby="quit-description">
          <h2 id="quit-title">Quit without recovery?</h2>
          <p id="quit-description">{quitWarning} Copying includes only the active tab and replaces the clipboard.</p>
          {quitError && <p role="alert">{quitError}</p>}
          <div className="dialog-actions">
            <button autoFocus onClick={() => {
              if (closingLastTabRef.current) update(reopenTab);
              closingLastTabRef.current = null;
              quitWarningRef.current = false;
              setQuitWarning("");
            }}>Cancel</button>
            {!richError && <button disabled={busy} onClick={() => { void mergeRecovery(); }}>Merge recovery tabs</button>}
            <button onClick={() => { void quitWithoutRecovery(true); }}>Copy active text and quit</button>
            <button onClick={() => { void quitWithoutRecovery(false); }}>Quit without saving recovery</button>
          </div>
        </div>
      </div>}
      {confirmDiscard && <div className="dialog-backdrop">
        <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="discard-title" aria-describedby="discard-description" onKeyDown={(event) => {
          if (event.key !== "Tab") return;
          const buttons = event.currentTarget.querySelectorAll("button");
          const first = buttons[0];
          const last = buttons[buttons.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }}>
          <h2 id="discard-title">Discard closed tabs?</h2>
          <p id="discard-description">Closed tabs and their unsaved changes will no longer be recoverable. Files on disk are not deleted.</p>
          <div className="dialog-actions">
            <button autoFocus onClick={() => { confirmDiscardRef.current = false; setConfirmDiscard(false); }}>Cancel</button>
            <button onClick={() => {
              update((state) => ({ ...state, closed: [] }));
              confirmDiscardRef.current = false;
              setConfirmDiscard(false);
            }}>Discard closed tabs</button>
          </div>
        </div>
      </div>}
      {dialog && session && <div className="dialog-backdrop">
        <div className="dialog command-dialog" role="dialog" aria-modal="true" aria-labelledby="command-title" onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); dismissDialog(); return; }
          if (event.key !== "Tab") return;
          const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("input, textarea, button:not(:disabled)")];
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }}>
          <h2 id="command-title">{dialog === "palette" ? "Commands" : dialog === "shortcuts" ? "Keyboard shortcuts" : "Snippets"}</h2>
          {dialog === "palette" ? <>
            <input autoFocus aria-label="Search commands" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
              if (event.key === "Enter" && paletteCommands[0]) {
                event.preventDefault();
                dismissDialog();
                runCommand(paletteCommands[0]);
                cycle.current = null;
              }
            }} />
            <div className="command-list">
              {paletteCommands.map((id) =>
                <button key={id} onClick={() => {
                  dismissDialog();
                  runCommand(id);
                  cycle.current = null;
                }}>{commandLabels[id]} <span>{resolveShortcuts(session.shortcuts)[id]}</span></button>)}
            </div>
          </> : dialog === "shortcuts" ? <>
            <p>Choose a command, then press a Ctrl shortcut. Common editing shortcuts are reserved.</p>
            {shortcutError && <p role="alert">{shortcutError}</p>}
            <div className="command-list">
              {(Object.keys(commandLabels) as CommandId[]).map((id) =>
                <button key={id} aria-label={`Change ${commandLabels[id]} shortcut, ${recording === id ? "press shortcut" : resolveShortcuts(session.shortcuts)[id]}`} onClick={() => { setRecording(id); setShortcutError(""); }}
                  onKeyDown={(event) => {
                    if (recording !== id) return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (event.key === "Escape") { setRecording(null); return; }
                    const binding = shortcutFromEvent(event.nativeEvent);
                    if (!binding) { setShortcutError("Use Ctrl with a letter, Tab, Page Up or Page Down; reserved editing shortcuts are not available."); return; }
                    try {
                      const defaults = resolveShortcuts(session.shortcuts);
                      const shortcuts = { ...session.shortcuts, bold: defaults.bold, italic: defaults.italic, inlineCode: defaults.inlineCode, [id]: binding };
                      resolveShortcuts(shortcuts);
                      update((state) => ({ ...state, shortcuts }));
                      setRecording(null);
                      setShortcutError("");
                    } catch (reason) { setShortcutError(String(reason)); }
                  }}>{commandLabels[id]} <span>{recording === id ? "Press shortcut…" : resolveShortcuts(session.shortcuts)[id]}</span></button>)}
            </div>
            <button onClick={() => { update((state) => ({ ...state, shortcuts: undefined })); setRecording(null); setShortcutError(""); }}>Reset shortcuts</button>
          </> : <>
            <p>Save reusable text locally. Snippet line endings use LF. In rich mode, snippets insert as plain text within one paragraph or code block.</p>
            {snippetError && <p role="alert">{snippetError}</p>}
            <label>Snippet name <input autoFocus value={snippetName} onChange={(event) => setSnippetName(event.target.value)} /></label>
            <label>Snippet text <textarea value={snippetContent} onChange={(event) => setSnippetContent(event.target.value)} /></label>
            <button onClick={() => {
              const name = snippetName.trim();
              if (!name || !snippetContent) { setSnippetError("Enter a name and snippet text."); return; }
              if ((sessionRef.current?.snippets ?? []).some((snippet) => snippet.name.toLowerCase() === name.toLowerCase())) {
                setSnippetError("A snippet with that name already exists."); return;
              }
              update((state) => ({ ...state, snippets: [...(state.snippets ?? []), { id: crypto.randomUUID(), name, content: snippetContent }] }));
              setSnippetName("");
              setSnippetContent("");
              setSnippetError("");
            }}>Save snippet</button>
            <div className="snippet-list">
              {(session.snippets ?? []).map((snippet) => <div key={snippet.id}>
                <span>{snippet.name}</span>
                <button aria-label={`Insert ${snippet.name}`} onClick={() => {
                  if (snippetName || snippetContent) { setSnippetError("Save the snippet or clear its fields before inserting."); return; }
                  if (tab?.mode === "rich") {
                    const editor = richEditor.current;
                    if (!editor) { setSnippetError("The rich editor is unavailable."); return; }
                    try {
                      insertRichSnippet(editor, snippet.content);
                      dismissDialog();
                      editor.commands.focus();
                    } catch (reason) { setSnippetError(`Could not insert snippet: ${String(reason)}`); }
                  } else {
                    const editor = sourceEditor.current;
                    if (!editor) { setSnippetError("The source editor is unavailable."); return; }
                    editor.dispatch(editor.state.replaceSelection(snippet.content));
                    dismissDialog();
                    editor.focus();
                  }
                }}>Insert</button>
                {deleteSnippet === snippet.id ? <>
                  <button aria-label={`Confirm delete ${snippet.name}`} onClick={() => { update((state) => ({ ...state, snippets: (state.snippets ?? []).filter((item) => item.id !== snippet.id) })); setDeleteSnippet(null); }}>Confirm delete</button>
                  <button autoFocus onClick={() => setDeleteSnippet(null)}>Cancel delete</button>
                </> : <button aria-label={`Delete ${snippet.name}`} onClick={() => setDeleteSnippet(snippet.id)}>Delete</button>}
              </div>)}
            </div>
          </>}
          <div className="dialog-actions"><button onClick={dismissDialog}>Close</button></div>
        </div>
      </div>}
      <footer><span>{tab?.mode === "rich" ? "Rich text (limited)" : tab?.mode === "plain" ? "Plain text" : "Markdown source"}</span><span className={`status ${status}`} role="status">
        {!session ? (error ? "Recovery unavailable" : "Opening…") : status === "saved" ? "Recovered locally" : status === "saving" ? "Saving recovery…" : "Recovery failed"}
      </span></footer>
    </main>
  );
}
