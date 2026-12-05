export * as LeakedMarkup from "./leaked-markup"

import { Stream } from "effect"
import { LLMEvent } from "@novaclaw/llm"

export const OPEN = "<tool_call>"
export const CLOSE = "</tool_call>"

const partialTail = (text: string, marker: string): number => {
  for (let length = Math.min(marker.length - 1, text.length); length > 0; length--)
    if (marker.startsWith(text.slice(text.length - length))) return length
  return 0
}

export interface Filter {
  readonly feed: (text: string) => string
  readonly end: () => string
}

export type Replace = (markup: string) => string | undefined

export const scrub = <E, R>(stream: Stream.Stream<LLMEvent, E, R>, replace?: Replace): Stream.Stream<LLMEvent, E, R> => {
  const open = new Map<string, Filter>()
  const flushed = (id: string): LLMEvent[] => {
    const text = open.get(id)?.end() ?? ""
    open.delete(id)
    return text === "" ? [] : [LLMEvent.textDelta({ id, text })]
  }
  return stream.pipe(
    Stream.flatMap((event): Stream.Stream<LLMEvent> => {
      if (LLMEvent.is.textDelta(event)) {
        const known = open.get(event.id) ?? filter(replace)
        open.set(event.id, known)
        const text = known.feed(event.text)
        return text === "" ? Stream.empty : Stream.make(LLMEvent.textDelta({ id: event.id, text }))
      }
      if (LLMEvent.is.textEnd(event)) return Stream.fromIterable([...flushed(event.id), event])
      if (LLMEvent.is.stepFinish(event) || LLMEvent.is.finish(event))
        return Stream.fromIterable([...[...open.keys()].flatMap(flushed), event])
      return Stream.make(event)
    }),
  )
}

export const filter = (replace?: Replace): Filter => {
  let held = ""
  let inside = false
  let markup = ""
  return {
    feed: (text) => {
      let rest = held + text
      held = ""
      let shown = ""
      while (rest !== "") {
        if (inside) {
          const close = rest.indexOf(CLOSE)
          if (close < 0) {
            const partial = partialTail(rest, CLOSE)
            markup += rest.slice(0, rest.length - partial)
            held = rest.slice(rest.length - partial)
            return shown
          }
          shown += replace?.(markup + rest.slice(0, close)) ?? ""
          markup = ""
          rest = rest.slice(close + CLOSE.length)
          inside = false
          continue
        }
        const open = rest.indexOf(OPEN)
        if (open >= 0) {
          shown += rest.slice(0, open).replace(/[ \t]+$/, "")
          rest = rest.slice(open + OPEN.length)
          inside = true
          continue
        }
        const partial = partialTail(rest, OPEN)
        shown += rest.slice(0, rest.length - partial)
        held = rest.slice(rest.length - partial)
        return shown
      }
      return shown
    },
    end: () => {
      const tail = inside ? "" : held
      held = ""
      inside = false
      markup = ""
      return tail
    },
  }
}
