import { Global } from "@novaclaw/core/global"
import { Presence } from "@novaclaw/core/presence"
import { AbsolutePath } from "@novaclaw/core/schema"
import type { SessionSchema } from "@novaclaw/core/session/schema"
import fs from "node:fs"
import path from "node:path"

export const scratchDirectory = (sessionID: SessionSchema.ID): string =>
  path.join(Global.Path.data, "scratch", sessionID)

export const workingDirectory = (sessionID: SessionSchema.ID, directory: string): AbsolutePath => {
  if (!Presence.isConfirmedAbsent(directory)) return AbsolutePath.make(directory)
  const scratch = scratchDirectory(sessionID)
  try {
    fs.mkdirSync(scratch, { recursive: true })
    return AbsolutePath.make(scratch)
  } catch {
    return AbsolutePath.make(directory)
  }
}
