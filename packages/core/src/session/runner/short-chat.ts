export * as ShortChat from "./short-chat"

import type { Permission } from "@novaclaw/schema/permission"
import { stanceOf } from "../config-resolve"

export const enabled = (stance: boolean | undefined): boolean => stanceOf("shortChat", stance)

export const offered = (stance: boolean | undefined, _toolName: string): boolean => !enabled(stance)

export const permissionRules = (stance: boolean | undefined): Permission.Ruleset =>
  enabled(stance) ? [{ action: "*", resource: "*", effect: "deny" }] : []
