export * as AffectIntrospect from "./introspect"

export const SOURCE = "introspection"
export const CHUNK_CHARS = 800
export const MAX_CHUNK_CHARS = 2_400

const SENTENCE_END = /[.!?…]["')\]]*\s/g

export class Chunker {
  private buffer = ""

  push(text: string): string | undefined {
    this.buffer += text
    if (this.buffer.length < CHUNK_CHARS) return undefined
    let cut = -1
    SENTENCE_END.lastIndex = 0
    for (let match = SENTENCE_END.exec(this.buffer); match !== null; match = SENTENCE_END.exec(this.buffer)) {
      const end = match.index + match[0].length
      if (end >= CHUNK_CHARS) {
        cut = end
        break
      }
    }
    if (cut < 0 && this.buffer.length < MAX_CHUNK_CHARS) return undefined
    const end = cut < 0 ? this.buffer.length : cut
    const chunk = this.buffer.slice(0, end).trim()
    this.buffer = this.buffer.slice(end)
    return chunk === "" ? undefined : chunk
  }

  flush(): string | undefined {
    const rest = this.buffer.trim()
    this.buffer = ""
    return rest.length >= CHUNK_CHARS / 4 ? rest : undefined
  }
}
