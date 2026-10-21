export * as ConfigComputer from "./computer"

import { Schema } from "effect"
import path from "node:path"
import { Global } from "../global"
import { ConfigAnnotation } from "@novaclaw/schema/config-annotation"
import { optional } from "@novaclaw/schema/schema"

export const DEFAULT_SCREENSHOT_PATH = path.join(Global.Path.tmp, "novaclaw-computer.jpg")

export interface Info extends Schema.Schema.Type<typeof Info> {}
export const Info = Schema.Struct({
  display: Schema.String.pipe(optional).annotate({
    description: 'X display the computer tool drives, e.g. ":99". Unset means the tool is unavailable.',
  }),
  screenshotPath: ConfigAnnotation.depends(
    ConfigAnnotation.withDefault(
      Schema.String.pipe(optional).annotate({
        description: "Path inside the substrate where screenshots are written. Defaults to a temp file.",
      }),
      { value: DEFAULT_SCREENSHOT_PATH, source: "config/computer.ts DEFAULT_SCREENSHOT_PATH" },
    ),
    [
      {
        path: ["computer", "display"],
        when: "set",
        effect: "the computer tool is unavailable and captures nothing, so the path is never written",
        source: "packages/core/src/config/computer.ts (display: 'Absent = the tool is unavailable')",
      },
    ],
  ),
}).annotate({ identifier: "ConfigComputer.Info" })
