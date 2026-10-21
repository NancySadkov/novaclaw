import type { CommandV2Info as CommandV2InfoWire } from "@novaclaw/sdk/v2/types"
import type { Declarative } from "./declaration.js"
import type { Hooks } from "./registration.js"

export type CommandV2Info = Omit<CommandV2InfoWire, "hints"> & { hints?: readonly string[] }

export interface CommandDraft {
  list(): readonly CommandV2Info[]
  get(name: string): CommandV2Info | undefined
  update(name: string, update: (command: CommandV2Info) => void): void
  remove(name: string): void
}

export type CommandHooks = Hooks<{
  transform: CommandDraft
}> &
  Declarative<CommandV2Info>
