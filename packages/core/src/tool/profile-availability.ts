import { Effect } from "effect"
import { Config } from "../config"

export const sharingEnabled = Effect.gen(function* () {
  const config = yield* Config.Service
  return Config.latest(yield* config.entries(), "user_profile")?.enabled !== false
})
