export type EditorMode = "markdown" | "plain" | "rich";
export type RichSelection = { anchor: number; head: number };
export type Tab = { id: string; name: string; content: string; cursor: number; richSelection?: RichSelection; mode?: EditorMode; file?: { path: string; savedContent: string } };
export type Snippet = { id: string; name: string; content: string };
export type Session = {
  version: 1;
  tabs: Tab[];
  activeId: string;
  mru: string[];
  closed: Tab[];
  nextNumber: number;
  theme?: "light" | "dark";
  shortcuts?: Partial<Record<CommandId, string>>;
  snippets?: Snippet[];
};

function isTab(value: unknown): value is Tab {
  if (!value || typeof value !== "object") return false;
  const tab = value as Record<string, unknown>;
  const file = tab.file;
  const fileValid = file === undefined || (file !== null && typeof file === "object"
    && typeof (file as Record<string, unknown>).path === "string"
    && typeof (file as Record<string, unknown>).savedContent === "string");
  const selection = tab.richSelection;
  const selectionValid = selection === undefined || (selection !== null && typeof selection === "object"
    && Number.isSafeInteger((selection as RichSelection).anchor) && (selection as RichSelection).anchor >= 0
    && Number.isSafeInteger((selection as RichSelection).head) && (selection as RichSelection).head >= 0);
  return fileValid && selectionValid && (tab.mode === undefined || tab.mode === "markdown" || tab.mode === "plain" || tab.mode === "rich")
    && typeof tab.id === "string" && tab.id.length > 0
    && typeof tab.name === "string" && typeof tab.content === "string"
    && Number.isSafeInteger(tab.cursor) && (tab.cursor as number) >= 0
    && (tab.cursor as number) <= tab.content.length;
}

export function parseSession(text: string): Session {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object") throw new Error("Invalid recovery workspace.");
  const item = value as Record<string, unknown>;
  if ((item.theme !== undefined && item.theme !== "light" && item.theme !== "dark")
    || item.version !== 1 || !Array.isArray(item.tabs) || item.tabs.length === 0
    || !item.tabs.every(isTab) || !Array.isArray(item.closed) || !item.closed.every(isTab)
    || typeof item.activeId !== "string" || !Array.isArray(item.mru)
    || !item.mru.every((id) => typeof id === "string")
    || !Number.isSafeInteger(item.nextNumber) || (item.nextNumber as number) < 1) {
    throw new Error("Invalid or unsupported recovery workspace.");
  }
  resolveShortcuts(item.shortcuts);
  if (item.snippets !== undefined) {
    if (!Array.isArray(item.snippets) || !item.snippets.every((snippet: unknown) =>
      snippet !== null && typeof snippet === "object"
      && typeof (snippet as Snippet).id === "string" && (snippet as Snippet).id.length > 0
      && typeof (snippet as Snippet).name === "string" && (snippet as Snippet).name.trim().length > 0
      && typeof (snippet as Snippet).content === "string" && (snippet as Snippet).content.length > 0)
      || new Set(item.snippets.map((snippet: Snippet) => snippet.id)).size !== item.snippets.length) {
      throw new Error("Invalid snippet settings.");
    }
  }
  const ids = item.tabs.map((tab: Tab) => tab.id);
  const allIds = [...ids, ...item.closed.map((tab: Tab) => tab.id)];
  if (new Set(allIds).size !== allIds.length || !ids.includes(item.activeId)
    || item.mru.length !== ids.length || new Set(item.mru).size !== ids.length
    || item.mru.some((id) => !ids.includes(id))) {
    throw new Error("Inconsistent recovery workspace; no changes were made.");
  }
  return item as Session;
}

export function activate(session: Session, id: string): Session {
  if (!session.tabs.some((tab) => tab.id === id)) return session;
  return { ...session, activeId: id, mru: [id, ...session.mru.filter((item) => item !== id)] };
}

export function newTab(session: Session, id: string): Session {
  const tab = { id, name: `Untitled ${session.nextNumber}`, content: "", cursor: 0 };
  return activate({ ...session, tabs: [...session.tabs, tab], mru: [...session.mru, id], nextNumber: session.nextNumber + 1 }, id);
}

export function closeTab(session: Session, id: string): Session {
  const tab = session.tabs.find((item) => item.id === id);
  if (!tab || session.tabs.length === 1) return session;
  const tabs = session.tabs.filter((item) => item.id !== id);
  const mru = session.mru.filter((item) => item !== id);
  return { ...session, tabs, mru, activeId: session.activeId === id ? mru[0] : session.activeId, closed: [tab, ...session.closed] };
}

export function reopenTab(session: Session): Session {
  if (session.closed.length === 0) return session;
  const [tab, ...closed] = session.closed;
  return activate({ ...session, tabs: [...session.tabs, tab], mru: [...session.mru, tab.id], closed }, tab.id);
}

export function mergeRecoveryTabs(local: Session, remote: Session, makeId: () => string): Session {
  const existing = new Map([...local.tabs, ...local.closed].map((tab) => [tab.id, tab]));
  const imported = new Map<string, Tab>();
  const mapTab = (tab: Tab) => {
    const match = existing.get(tab.id);
    if (match && JSON.stringify(match) === JSON.stringify(tab)) return null;
    const copy = { ...tab, id: match ? makeId() : tab.id };
    existing.set(copy.id, copy);
    imported.set(tab.id, copy);
    return copy;
  };
  const tabs = remote.tabs.map(mapTab).filter((tab): tab is Tab => tab !== null);
  const closed = remote.closed.map(mapTab).filter((tab): tab is Tab => tab !== null);
  const snippets = [...(local.snippets ?? [])];
  for (const snippet of remote.snippets ?? []) {
    if (snippets.some((item) => item.id === snippet.id && JSON.stringify(item) === JSON.stringify(snippet))) continue;
    let name = snippet.name;
    let number = 2;
    while (snippets.some((item) => item.name.toLowerCase() === name.toLowerCase())) name = `${snippet.name} (${number++})`;
    snippets.push({ ...snippet, name, id: snippets.some((item) => item.id === snippet.id) ? makeId() : snippet.id });
  }
  return {
    ...local,
    tabs: [...local.tabs, ...tabs],
    closed: [...local.closed, ...closed],
    mru: [...local.mru, ...remote.mru.map((id) => imported.get(id)?.id).filter((id): id is string => !!id)],
    nextNumber: Math.max(local.nextNumber, remote.nextNumber),
    ...(snippets.length ? { snippets } : {}),
  };
}

export function moveTab(session: Session, source: string, target: string): Session {
  const from = session.tabs.findIndex((tab) => tab.id === source);
  const to = session.tabs.findIndex((tab) => tab.id === target);
  if (from < 0 || to < 0 || from === to) return session;
  const tabs = [...session.tabs];
  const [tab] = tabs.splice(from, 1);
  tabs.splice(to, 0, tab);
  return { ...session, tabs };
}
import { resolveShortcuts, type CommandId } from "./commands";
