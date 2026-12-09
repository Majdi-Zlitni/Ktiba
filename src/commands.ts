export const defaultShortcuts = {
  newTab: "Ctrl+T",
  closeTab: "Ctrl+W",
  reopenTab: "Ctrl+Shift+T",
  open: "Ctrl+O",
  save: "Ctrl+S",
  saveAs: "Ctrl+Shift+S",
  cycleNext: "Ctrl+Tab",
  cyclePrevious: "Ctrl+Shift+Tab",
  moveLeft: "Ctrl+Shift+PageUp",
  moveRight: "Ctrl+Shift+PageDown",
  bold: "Ctrl+B",
  italic: "Ctrl+I",
  inlineCode: "Ctrl+E",
  strike: "Ctrl+Shift+X",
  insertToggle: "Ctrl+Shift+U",
  palette: "Ctrl+Shift+P",
} as const;

export type CommandId = keyof typeof defaultShortcuts;
export type Shortcuts = Record<CommandId, string>;
export const commandLabels: Record<CommandId, string> = {
  newTab: "New tab",
  closeTab: "Close tab",
  reopenTab: "Reopen closed tab",
  open: "Open file",
  save: "Save file",
  saveAs: "Save file as",
  cycleNext: "Next recent tab",
  cyclePrevious: "Previous recent tab",
  moveLeft: "Move tab left",
  moveRight: "Move tab right",
  bold: "Toggle bold",
  italic: "Toggle italic",
  inlineCode: "Toggle inline code",
  strike: "Toggle strikethrough",
  insertToggle: "Insert toggle",
  palette: "Open command palette",
};

const ids = Object.keys(defaultShortcuts) as CommandId[];
const reserved = new Set(["Ctrl+A", "Ctrl+C", "Ctrl+V", "Ctrl+X", "Ctrl+Z", "Ctrl+Y", "Ctrl+Shift+Z", "Ctrl+Shift+V"]);

export function shortcutFromEvent(event: Pick<KeyboardEvent, "ctrlKey" | "shiftKey" | "altKey" | "metaKey" | "key">): string | null {
  if (!event.ctrlKey || event.altKey || event.metaKey) return null;
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
  if (!/^[A-Z]$/.test(key) && !["Tab", "PageUp", "PageDown"].includes(key)) return null;
  const shortcut = `Ctrl+${event.shiftKey ? "Shift+" : ""}${key}`;
  return reserved.has(shortcut) ? null : shortcut;
}

export function resolveShortcuts(value: unknown): Shortcuts {
  if (value === undefined) return { ...defaultShortcuts };
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid shortcut settings.");
  const shortcuts: Shortcuts = { ...defaultShortcuts };
  for (const [id, binding] of Object.entries(value)) {
    if (!ids.includes(id as CommandId) || typeof binding !== "string"
      || !/^Ctrl\+(Shift\+)?([A-Z]|Tab|PageUp|PageDown)$/.test(binding) || reserved.has(binding)) {
      throw new Error("Invalid or reserved shortcut.");
    }
    shortcuts[id as CommandId] = binding;
  }
  for (const id of ["bold", "italic", "inlineCode", "insertToggle"] as const) {
    if (Object.hasOwn(value, id) || !ids.some((other) => other !== id && shortcuts[other] === shortcuts[id])) continue;
    const candidates = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").flatMap((key) => [`Ctrl+Shift+${key}`, `Ctrl+${key}`]);
    const available = candidates.find((candidate) => !reserved.has(candidate) && !Object.values(shortcuts).includes(candidate));
    if (!available) throw new Error("No shortcut is available for a new formatting command.");
    shortcuts[id] = available;
  }
  if (new Set(Object.values(shortcuts)).size !== ids.length) throw new Error("That shortcut is already assigned.");
  return shortcuts;
}
