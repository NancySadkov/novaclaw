export * as SessionCompletion from "./completion"

import { Effect } from "effect"
import { AgentV2 } from "../agent"
import { AgentConfigStore } from "../agent-config-store"
import { SessionDrive } from "./runner/drive"
import { ShortChat } from "./runner/short-chat"
import type { SessionEffectiveConfig } from "./effective-config"
import type { SessionSchema } from "./schema"
import type { SessionStore } from "./store"

export type Mode = "chat-reply" | "accepted-exit"

export interface Officer {
  readonly kind?: unknown
  readonly shortChat?: unknown
  readonly operationMode?: "interactive" | "unattended" | undefined
  readonly exitReminders?: boolean | undefined
}

export const modeOf = (input: {
  readonly shortChat: boolean | undefined
  readonly sessionType: string | undefined
  readonly officer: Officer | undefined
}): Mode =>
  SessionDrive.mayEndWithoutExit({
    shortChat: ShortChat.enabled(input.shortChat),
    sessionType: input.sessionType,
    operationMode: AgentV2.operationModeOf(input.officer as Parameters<typeof AgentV2.operationModeOf>[0]),
    exitReminders: input.officer?.exitReminders,
  })
    ? "chat-reply"
    : "accepted-exit"

export const endsWithReply = (input: Parameters<typeof modeOf>[0]): boolean => modeOf(input) === "chat-reply"

export const resolve = (
  deps: {
    readonly effectiveConfig: SessionEffectiveConfig.Interface
    readonly store: SessionStore.Interface
    readonly agentConfigs: AgentConfigStore.Interface
  },
  sessionID: SessionSchema.ID,
) =>
  Effect.gen(function* () {
    const config = yield* deps.effectiveConfig.resolve(sessionID)
    const session = yield* deps.store.get(sessionID).pipe(Effect.orElseSucceed(() => undefined))
    const officer =
      session?.agent === undefined
        ? undefined
        : AgentConfigStore.fold((yield* deps.agentConfigs.agents())[session.agent] ?? [])
    return modeOf({ shortChat: config.shortChat, sessionType: session?.type, officer })
  })
