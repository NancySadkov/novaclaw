export * as MuteSpeech from "./mute-speech"

import { Stream } from "effect"
import { LLMEvent } from "@novaclaw/llm"
import { MUTED_PART_PREFIX } from "../notice"

interface Unsaid {
  readonly open: string | undefined
  readonly parts: number
  readonly felt: boolean
}

const START: Unsaid = { open: undefined, parts: 0, felt: false }

const closed = (state: Unsaid): readonly LLMEvent[] =>
  state.open === undefined ? [] : [LLMEvent.reasoningEnd({ id: state.open })]

export const unsaid = <E, R>(stream: Stream.Stream<LLMEvent, E, R>, feeling: string): Stream.Stream<LLMEvent, E, R> =>
  stream.pipe(
    Stream.mapAccum(
      () => START,
      (state, event): readonly [Unsaid, ReadonlyArray<LLMEvent>] => {
        if (LLMEvent.is.textStart(event) || LLMEvent.is.textEnd(event)) return [state, []]
        if (!LLMEvent.is.textDelta(event)) return [{ ...state, open: undefined }, [...closed(state), event]]
        if (event.text === "") return [state, []]
        const id = state.open ?? `${MUTED_PART_PREFIX}${state.parts}`
        const out: LLMEvent[] = []
        if (state.open === undefined) out.push(LLMEvent.reasoningStart({ id }))
        if (!state.felt) out.push(LLMEvent.reasoningDelta({ id, text: `${feeling}\n\n` }))
        out.push(LLMEvent.reasoningDelta({ id, text: event.text }))
        return [{ open: id, parts: state.open === undefined ? state.parts + 1 : state.parts, felt: true }, out]
      },
      { onHalt: closed },
    ),
  )
