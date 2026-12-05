export * as AffectAppraisal from "./appraisal"

import { Effect } from "effect"
import { Log } from "@novaclaw/schema/log"
import type { Database } from "../database/database"
import type { NovaGarb } from "../novagarb/service"
import type { SettingsConfigStore } from "../settings-config-store"
import { AffectAppraise } from "./appraise"
import { AffectDictionary } from "./dictionary"
import { AffectStore } from "./store"

type Db = Database.Interface["db"]

export const dictionary = (settings: SettingsConfigStore.Interface): Effect.Effect<AffectDictionary.Entry[]> =>
  settings.get("emotionDictionary").pipe(
    Effect.map((value) => AffectDictionary.entries(value as AffectDictionary.Config | undefined)),
    Effect.orElseSucceed(() => AffectDictionary.entries(undefined)),
  )

export const feel = (
  db: Db,
  novaGarb: NovaGarb.Interface,
  settings: SettingsConfigStore.Interface,
  input: {
    readonly sessionID: string
    readonly text: string
    readonly subject?: string
    readonly source: string
    readonly perspective?: AffectAppraise.Perspective
    readonly failed?: { reported: boolean }
  },
): Effect.Effect<void> =>
  Effect.forkDetach(
    Effect.gen(function* () {
      const entries = yield* dictionary(settings)
      const connection = yield* novaGarb.connect()
      const picked = yield* Effect.tryPromise(() => AffectAppraise.appraise(connection.client, { text: input.text, entries, ...(input.perspective === undefined ? {} : { perspective: input.perspective }) }))
      yield* AffectStore.enqueue(
        db,
        input.sessionID,
        AffectAppraise.stimuliOf(picked, { source: input.source, ...(input.subject === undefined ? {} : { subject: input.subject }) }),
      )
    }).pipe(
      Effect.catchCause((cause) => {
        if (input.failed?.reported === true) return Effect.void
        if (input.failed !== undefined) input.failed.reported = true
        return Log.event("session.affect.appraisal.failed", { "session.id": input.sessionID, "session.cause": Log.fault(cause) })
      }),
    ),
  ).pipe(Effect.asVoid)
