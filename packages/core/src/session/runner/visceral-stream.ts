export * as VisceralStream from "./visceral-stream"

import { Effect, Stream } from "effect"
import { LLMEvent } from "@novaclaw/llm"
import { Visceral } from "../../visceral"
import { VisceralScan } from "../../visceral/scan"
import type { ReasoningBudget } from "./reasoning-budget"

export const oneWay = <E, R>(
  stream: Stream.Stream<LLMEvent, E, R>,
  viscera: Pick<ReasoningBudget.Viscera, "arity" | "run" | "writing" | "words">,
): Stream.Stream<LLMEvent, E, R> => {
  const scanners: Record<ReasoningBudget.Channel, VisceralScan.Scanner> = {
    thinking: VisceralScan.scanner(new Map([...viscera.arity, [Visceral.RESULT, 1]]), { strangers: true }),
    speaking: VisceralScan.scanner(new Map([...viscera.arity, [Visceral.RESULT, 1]]), { strangers: true }),
  }
  let textID: string | undefined
  let ended = false
  const failed: VisceralScan.Call[] = []
  let handed = false

  const scanned = (channel: ReasoningBudget.Channel, text: string) => {
    const calls: VisceralScan.Call[] = []
    let visible = ""
    let rest = text
    while (rest.length > 0) {
      const fed = scanners[channel].feed(rest)
      visible += fed.visible
      if (fed.call === undefined) break
      if (fed.call.name !== Visceral.RESULT) calls.push(fed.call)
      rest = rest.slice(fed.accepted.length)
    }
    return { calls, visible }
  }

  const runOne = (call: VisceralScan.Call, channel: ReasoningBudget.Channel) =>
    viscera.run(call, channel).pipe(
      Effect.tap((result) => Effect.sync(() => void (Visceral.failedOutcome(result, viscera.words) && failed.push(call)))),
    )

  const ran = (channel: ReasoningBudget.Channel, calls: readonly VisceralScan.Call[]) =>
    Effect.forEach(calls, (call) => runOne(call, channel), { discard: true })

  const handOver = (event: LLMEvent): LLMEvent[] => {
    if (failed.length === 0 || handed) return [event]
    if (!LLMEvent.is.stepFinish(event) && !LLMEvent.is.finish(event)) return [event]
    const call = LLMEvent.toolCall({
      id: `${Visceral.TOOL}_${Date.now().toString(36)}`,
      name: Visceral.TOOL,
      input: { written: failed.map((found) => found.source).join(" ") },
    })
    if (LLMEvent.is.stepFinish(event)) {
      handed = true
      return [call, LLMEvent.stepFinish({ ...event, reason: "tool-calls" })]
    }
    return [call, LLMEvent.finish({ ...event, reason: "tool-calls" })]
  }

  const finish = (): Effect.Effect<LLMEvent[]> =>
    Effect.gen(function* () {
      if (ended) return []
      ended = true
      const thought = scanners.thinking.end()
      const spoken = scanners.speaking.end()
      if (thought.call !== undefined && thought.call.name !== Visceral.RESULT) yield* runOne(thought.call, "thinking")
      if (spoken.call !== undefined && spoken.call.name !== Visceral.RESULT) yield* runOne(spoken.call, "speaking")
      return spoken.visible === "" || textID === undefined ? [] : [LLMEvent.textDelta({ id: textID, text: spoken.visible })]
    })

  return stream.pipe(
    Stream.flatMap((event) => {
      if (LLMEvent.is.reasoningDelta(event)) {
        const found = scanned("thinking", event.text)
        return Stream.unwrap(ran("thinking", found.calls).pipe(Effect.as(Stream.make(event as LLMEvent))))
      }
      if (LLMEvent.is.textDelta(event)) {
        textID = event.id
        const found = scanned("speaking", event.text)
        viscera.writing?.(scanners.speaking.open())
        const shown: LLMEvent[] = found.visible === "" ? [] : [LLMEvent.textDelta({ id: event.id, text: found.visible })]
        return Stream.unwrap(ran("speaking", found.calls).pipe(Effect.as(Stream.fromIterable(shown))))
      }
      if (LLMEvent.is.textStart(event) || LLMEvent.is.reasoningStart(event) || LLMEvent.is.stepStart(event))
        return Stream.make(event)
      return Stream.unwrap(finish().pipe(Effect.map((released) => Stream.fromIterable([...released, ...handOver(event)]))))
    }),
  )
}
