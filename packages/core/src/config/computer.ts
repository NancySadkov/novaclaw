export * as ConfigComputer from "./computer"

import { Schema } from "effect"
import { optional } from "@novaclaw/schema/schema"

export interface Info extends Schema.Schema.Type<typeof Info> {}
export const Info = Schema.Struct({
  desktop: Schema.Boolean.pipe(optional).annotate({
    description:
      "Whether colleagues may see and use this server's screen. On unless set to false; off, " +
      "the computer tool cannot reach this server's screen at all.",
  }),
  display: Schema.String.pipe(optional).annotate({
    description:
      "X display of this server's screen on Linux, e.g. \":0\" or \":99\". Unset there means the server has no screen to use. Ignored on Windows.",
  }),
  assist: Schema.Array(Schema.String).pipe(optional).annotate({
    description:
      "Executable basenames (for example firefox.exe) whose window-state imports NovaClaw may redirect so the " +
      "program accepts input while it stays in the background. Only the human can set this list; empty means " +
      "assist is off and the tool refuses it.",
  }),
}).annotate({ identifier: "ConfigComputer.Info" })
