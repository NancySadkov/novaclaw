type ShortcutEvent = Pick<KeyboardEvent, "altKey" | "ctrlKey" | "key" | "metaKey" | "shiftKey">

export type TerminalClipboardShortcut = "copy" | "paste"
export type TerminalWorkspaceShortcut =
  | "new"
  | "close"
  | "next"
  | "previous"
  | "move-next"
  | "move-previous"
  | "find"

export function terminalClipboardShortcut(event: ShortcutEvent): TerminalClipboardShortcut | undefined {
  const key = event.key.toLowerCase()
  if (event.altKey || event.metaKey) return
  if (event.ctrlKey && event.shiftKey && key === "c") return "copy"
  if (event.ctrlKey && !event.shiftKey && key === "insert") return "copy"
  if (event.ctrlKey && event.shiftKey && key === "v") return "paste"
  if (!event.ctrlKey && event.shiftKey && key === "insert") return "paste"
}

export function terminalWorkspaceShortcut(event: ShortcutEvent): TerminalWorkspaceShortcut | undefined {
  if (event.altKey) return
  const modifier = event.ctrlKey || event.metaKey
  if (!modifier) return
  const key = event.key.toLowerCase()
  if (event.shiftKey && key === "f") return "find"
  if (event.shiftKey && key === "t") return "new"
  if (event.shiftKey && key === "w") return "close"
  if (!event.shiftKey && key === "pagedown") return "next"
  if (!event.shiftKey && key === "pageup") return "previous"
  if (event.shiftKey && key === "pagedown") return "move-next"
  if (event.shiftKey && key === "pageup") return "move-previous"
}

export function restartTerminalCursorBlink(options: { cursorBlink: boolean }) {
  options.cursorBlink = false
  options.cursorBlink = true
}
