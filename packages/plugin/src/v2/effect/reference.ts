import type { ReferenceGitSource, ReferenceLocalSource } from "@novaclaw/sdk/v2/types"
import type { Effect, Scope } from "effect"
import type { Registration } from "./registration.js"
import type { Hooks } from "./registration.js"

export interface ReferenceDraft {
  add(name: string, source: ReferenceLocalSource | ReferenceGitSource): void
  remove(name: string): void
  list(): readonly (readonly [string, ReferenceLocalSource | ReferenceGitSource])[]
}

export type ReferenceDeclaration =
  | { readonly name: string; readonly source: ReferenceLocalSource | ReferenceGitSource }
  | { readonly name: string; readonly remove: true }

export type ReferenceHooks = Hooks<{
  transform: ReferenceDraft
}> & {
  readonly declare: (
    items: readonly ReferenceDeclaration[],
  ) => Effect.Effect<Registration, never, Scope.Scope>
}
