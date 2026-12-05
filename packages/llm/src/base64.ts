export * as Base64 from "./base64"

import { Buffer } from "node:buffer"

export const canonical = (text: string): Buffer | undefined => {
  if (text === "" || text.length % 4 !== 0) return undefined
  const bytes = Buffer.from(text, "base64")
  return bytes.toString("base64") === text ? bytes : undefined
}

export interface DataUrl {
  readonly mime: string
  readonly base64: string
}

const MARKER = ";base64,"

export const dataUrlOf = (text: string): DataUrl | undefined => {
  if (!text.startsWith("data:")) return undefined
  const at = text.indexOf(MARKER)
  if (at < 0) return undefined
  const mime = text.slice(5, at)
  if (mime === "" || mime.includes(",") || mime.includes(";")) return undefined
  return { mime, base64: text.slice(at + MARKER.length) }
}
