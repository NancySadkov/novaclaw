export * as ReadGuidance from "./read-guidance"

export const LARGE_READ_LINES = 1500
export const LARGE_READ_BYTES = 24 * 1024

export interface ReadStats {
  readonly truncated: boolean
  readonly offset: number
  readonly lines: number
  readonly bytes: number
  readonly next?: number
  readonly size?: number
  readonly through?: number
}

export function amount(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function progress(size: number, through: number): string {
  const percent = size === 0 ? 100 : Math.min(100, Math.floor((through / size) * 100))
  return `This page ends ${percent}% of the way into the ${amount(size)} file; ${amount(Math.max(0, size - through))} remain after it.`
}

export function guidance(stats: ReadStats): string | undefined {
  const last = stats.offset + Math.max(stats.lines, 1) - 1
  if (stats.truncated) {
    const resume = stats.next ?? last + 1
    return (
      `You received lines ${stats.offset}-${last}; the file continues after them. ` +
      (stats.size === undefined || stats.through === undefined ? "" : `${progress(stats.size, stats.through)} `) +
      `This is a PARTIAL view: do not review, summarize, or conclude anything about what you have not seen. ` +
      `Continue from offset ${resume} (pass it as \`offset\`) and work in chunks: read a range, handle it, then read the next. ` +
      `To answer a question about the whole file at once, such as a count or a search, ` +
      `a script run through the shell or the js tool reads all of it in one step.`
    )
  }
  if (stats.offset > 1)
    return (
      `Lines ${stats.offset}-${last} are the END of the file: nothing comes after line ${last}` +
      (stats.size === undefined ? "." : ` of this ${amount(stats.size)} file.`) +
      ` You have now reached the end; there is no next page to read.`
    )
  if (stats.lines >= LARGE_READ_LINES || stats.bytes >= LARGE_READ_BYTES) {
    return (
      `This is a large read (${stats.lines} lines, ~${Math.round(stats.bytes / 1024)} KB) and may take a ` +
      `significant part of your context. If you only need part of it, re-read specific ranges with ` +
      `\`offset\`/\`limit\` instead of keeping the whole file in context.`
    )
  }
  return undefined
}

export function forText(input: {
  text: string
  truncated: boolean
  offset: number
  next?: number
  size?: number
  through?: number
}): string | undefined {
  return guidance({
    truncated: input.truncated,
    offset: input.offset,
    lines: input.text.length === 0 ? 0 : input.text.split("\n").length,
    bytes: Buffer.byteLength(input.text, "utf8"),
    ...(input.next === undefined ? {} : { next: input.next }),
    ...(input.size === undefined ? {} : { size: input.size }),
    ...(input.through === undefined ? {} : { through: input.through }),
  })
}
