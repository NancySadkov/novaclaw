export * as SessionTags from "./session-tags"

import { Schema } from "effect"
import { define, inventory } from "./event"
import { SessionID } from "./session-id"

const Updated = define({
  type: "session.tags.updated",
  schema: {
    sessionID: SessionID,
    tags: Schema.Array(Schema.String),
  },
})
export const Event = { Updated, Definitions: inventory(Updated) }
