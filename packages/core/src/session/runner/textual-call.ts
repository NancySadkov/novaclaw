export * as TextualCall from "./textual-call"


export type Tell = "fenced-tool" | "fenced-json-call" | "tool-tag" | "repeated-block" | "promised-tool"

export interface TextualCall {
  readonly tell: Tell
  readonly detail: string
}

export const REPEAT_MIN_CHARS = 180

const fences = (text: string): Array<{ lang: string; body: string }> => {
  const out: Array<{ lang: string; body: string }> = []
  const block = /```([A-Za-z0-9_-]*)\s*\n([\s\S]*?)```/g
  let match: RegExpExecArray | null
  while ((match = block.exec(text))) out.push({ lang: (match[1] ?? "").toLowerCase(), body: match[2] ?? "" })
  return out
}

const repeatedBlock = (text: string): string | undefined => {
  const seen = new Set<string>()
  for (const raw of text.split(/\n\s*\n/)) {
    const para = raw.trim()
    if (para.length < REPEAT_MIN_CHARS) continue
    if (seen.has(para)) return para
    seen.add(para)
  }
  return undefined
}

const promisedTool = (text: string): string | undefined => {
  const english =
    /\b(?:I(?:'|’)?ll|I\s+will|I(?:'|’)?m\s+going\s+to|let\s+me)\s+(?:now\s+)?(?:start\s+by\s+|begin\s+by\s+|proceed\s+to\s+)?(?:call(?:ing)?|invok(?:e|ing)|us(?:e|ing)|run(?:ning)?|execut(?:e|ing)|apply(?:ing)?|writ(?:e|ing)|read(?:ing)?|creat(?:e|ing)|edit(?:ing)?|defin(?:e|ing))\b/i.exec(
      text,
    )
  if (english) return english[0]
  return /(?:^|\s)(?:сейчас\s+)?(?:я\s+)?(?:вызову|использую|запущу|выполню|начну\s+с)(?:[\s,.!?]|$)/i
    .exec(text)?.[0]
    ?.trim()
}

export const detect = (text: string, toolNames: ReadonlyArray<string>): TextualCall | undefined => {
  if (!text.trim()) return undefined
  const allowed = new Set(toolNames.map((name) => name.toLowerCase()))

  for (const fence of fences(text)) {
    if (fence.lang && allowed.has(fence.lang) && fence.body.trim())
      return { tell: "fenced-tool", detail: `fenced \`${fence.lang}\` block` }
    if (fence.lang === "json" || fence.lang === "") {
      const body = fence.body.trim()
      if (body.startsWith("{") && /"name"\s*:/.test(body)) {
        const named = /"name"\s*:\s*"([^"]{1,64})"/.exec(body)
        return { tell: "fenced-json-call", detail: `json call object${named ? ` for "${named[1]}"` : ""}` }
      }
    }
  }

  const tag = /<\/?(tool_call|thinking|think|function_call)\b/i.exec(text)
  if (tag) return { tell: "tool-tag", detail: `literal <${tag[1]}> tag in the reply` }

  const repeat = repeatedBlock(text)
  if (repeat) return { tell: "repeated-block", detail: `repeated ${repeat.length}-char block` }

  const promise = promisedTool(text)
  if (promise) return { tell: "promised-tool", detail: `unfulfilled action promise "${promise}"` }

  return undefined
}

export const recoveryMessage = (found: TextualCall): string =>
  `Your last turn ended without calling any tool, but it ${
    found.tell === "promised-tool"
      ? `announced one you were about to make (${found.detail}). Saying you will call a tool does not call it`
      : `contained what looks like a tool call written as text (${found.detail}). Writing a call as markdown or as a tag does NOT run it`
  } — nothing happened, and the task is still untouched.\n\n` +
  `Issue the call properly now, using the real tool-call mechanism, one step at a time. Use only the tools ` +
  `you actually have; do not invent a tool or wrap a call in a code fence.\n\n` +
  `If that block was only an illustration and the work really is finished, say so explicitly and give your ` +
  `final summary instead.`
