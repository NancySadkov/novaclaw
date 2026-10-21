export * as ConfigHarnessDrives from "./harness-drives"

import { Schema } from "effect"

export const Info = Schema.Struct({
  children: Schema.optional(Schema.Boolean).annotate({
    description:
      "Steer a turn back to child sessions it spawned but never read the results of (default: true). " +
      "Turning this off restores the silent failure where a merge of nine slices of ten looks complete.",
  }),
  imageShortcut: Schema.optional(Schema.Boolean).annotate({
    description:
      "Refuse a shell command that reads an image's BYTES (xxd/base64/cat on a PNG), which cannot " +
      "describe the picture, and name the read tool instead (default: true).",
  }),
})
export type Info = typeof Info.Type

export interface Resolved {
  readonly set: false
  readonly children: boolean
  readonly imageShortcut: boolean
}

export const resolve = (value: unknown): Resolved => {
  const info = Schema.is(Info)(value) ? value : undefined
  return {
    set: false,
    children: info?.children ?? true,
    imageShortcut: info?.imageShortcut ?? true,
  }
}
