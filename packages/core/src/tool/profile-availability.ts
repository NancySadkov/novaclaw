import { Effect } from "effect"
import { Database } from "../database/database"
import * as OperatorStore from "../operator/store"

export const sharingEnabled = Effect.gen(function* () {
  const { db } = yield* Database.Service
  return (yield* OperatorStore.facts(db)).shared
})
