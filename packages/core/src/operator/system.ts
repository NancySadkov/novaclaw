import { userInfo } from "node:os"
import { asName, FALLBACK_NAME } from "./name"

export const systemName = (): string => {
  try {
    return asName(userInfo().username) ?? FALLBACK_NAME
  } catch {
    return FALLBACK_NAME
  }
}
