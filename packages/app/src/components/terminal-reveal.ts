export interface TerminalRevealPosition {
  viewportY: number
  viewportRow: number
}

export function terminalRevealPosition(
  absoluteRow: number,
  bufferLength: number,
  viewportRows: number,
): TerminalRevealPosition {
  const rows = Math.max(1, Math.floor(viewportRows))
  const scrollback = Math.max(0, Math.floor(bufferLength) - rows)
  const row = Math.max(0, Math.min(Math.floor(absoluteRow), Math.max(0, Math.floor(bufferLength) - 1)))
  const center = Math.floor(rows / 2)
  const viewportY = Math.max(0, Math.min(scrollback, scrollback + center - row))
  const viewportRow = Math.max(0, Math.min(rows - 1, row - scrollback + viewportY))
  return { viewportY, viewportRow }
}
