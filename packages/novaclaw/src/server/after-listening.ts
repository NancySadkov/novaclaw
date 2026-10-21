export * as AfterListening from "./after-listening"

import { Deferred, Effect } from "effect"

let gate: Deferred.Deferred<void> | undefined
let opened = false

const current = (): Deferred.Deferred<void> => {
  if (gate !== undefined) return gate
  gate = Deferred.makeUnsafe<void>()
  if (opened) Deferred.doneUnsafe(gate, Effect.void)
  return gate
}

export const after = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  opened ? effect : Deferred.await(current()).pipe(Effect.flatMap(() => effect))

export const open = (): void => {
  if (opened) return
  opened = true
  Deferred.doneUnsafe(current(), Effect.void)
}

export const reset = (): void => {
  gate = undefined
  opened = false
}
