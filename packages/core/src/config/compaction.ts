export * as ConfigCompaction from "./compaction"

import { Schema } from "effect"
import { CompactionSettings } from "@novaclaw/schema/compaction"

export const MAX_PROMPT_CHARS = CompactionSettings.MAX_PROMPT_CHARS

export class Keep extends Schema.Class<Keep>("ConfigV2.Compaction.Keep")(CompactionSettings.Keep.fields) {}

export class Info extends Schema.Class<Info>("ConfigV2.Compaction")(CompactionSettings.fields) {}
