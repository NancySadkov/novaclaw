export * as ColleagueHop from "./colleague-hop"

import type { SessionMessage } from "./message"
import { ColleagueStall } from "./colleague-stall"
import { isSteerText } from "./steer-provenance"

export const fromContext = (context: readonly SessionMessage.Message[]): number => {
  for (let index = context.length - 1; index >= 0; index -= 1) {
    const message = context[index]
    if (message?.type === "colleague")
      return typeof message.hops === "number" && Number.isFinite(message.hops) ? message.hops : 0
    if (message?.type !== "user") continue
    if (ColleagueStall.isNotice((message as { id?: string }).id)) continue
    if (isSteerText(message.text)) continue
    const origin = (message as { origin?: { via?: string; hops?: number } }).origin
    if (origin?.via !== "agent") {
      return 0
    }
    return typeof origin.hops === "number" && Number.isFinite(origin.hops) ? origin.hops : 0
  }
  return 0
}
