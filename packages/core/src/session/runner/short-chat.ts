export * as ShortChat from "./short-chat"

import { stanceOf } from "../config-resolve"

export const enabled = (stance: boolean | undefined): boolean => stanceOf("shortChat", stance)

export const offered = (stance: boolean | undefined, _toolName: string): boolean => !enabled(stance)
