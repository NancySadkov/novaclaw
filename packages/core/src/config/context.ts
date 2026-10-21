export * as ConfigContext from "./context"

import { Schema } from "effect"

const Share = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))

export class Profile extends Schema.Class<Profile>("ConfigV2.Context.Profile")({
  system: Share.pipe(Schema.optional),
  messages: Share.pipe(Schema.optional),
  tool_output: Share.pipe(Schema.optional),
}) {}

export class Profiles extends Schema.Class<Profiles>("ConfigV2.Context.Profiles")({
  officer: Profile.pipe(Schema.optional),
  "sub-agent": Profile.pipe(Schema.optional),
}) {}

export class Info extends Schema.Class<Info>("ConfigV2.Context")({
  enabled: Schema.Boolean.pipe(Schema.optional),
  profiles: Profiles.pipe(Schema.optional),
}) {}
