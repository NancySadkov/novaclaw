export * as ImageShortcut from "./image-shortcut"

import { displayPath } from "../../util/path"


const BYTE_READERS = new Set([
  "xxd",
  "od",
  "hexdump",
  "base64",
  "cat",
  "head",
  "tail",
  "file",
  "identify",
  "exiftool",
  "strings",
  "magick",
  "convert",
  "stat",
  "wc",
])

const IMAGE_FILE = /\.(?:png|jpe?g|webp|gif|bmp|tiff?)(?:$|[?#])/i
const SEGMENT_BOUNDARY = new Set(["|", "||", ";", "&&", "&"])
const OUTPUT_REDIRECT = new Set([">", ">>"])

const shellTokens = (command: string): string[] => {
  const tokens: string[] = []
  let word = ""
  let quote: "'" | '"' | undefined
  const flush = () => {
    if (word === "") return
    tokens.push(word)
    word = ""
  }
  for (let index = 0; index < command.length; index++) {
    const char = command[index]!
    if (quote !== undefined) {
      if (char === quote) quote = undefined
      else if (char === "\\" && quote === '"' && index + 1 < command.length) word += command[++index]!
      else word += char
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      continue
    }
    if (char === "\\" && index + 1 < command.length) {
      word += command[++index]!
      continue
    }
    if (/\s/.test(char)) {
      flush()
      continue
    }
    if ("|;&<>".includes(char)) {
      flush()
      const next = command[index + 1]
      if (next === char && (char === "|" || char === "&" || char === ">" || char === "<")) {
        tokens.push(char + next)
        index++
      } else tokens.push(char)
      continue
    }
    word += char
  }
  flush()
  return tokens
}

const executableName = (token: string): string => token.replaceAll("\\", "/").split("/").at(-1)?.toLowerCase() ?? ""
const assignment = (token: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*=/.test(token)

const readerTarget = (segment: readonly string[]): string | undefined => {
  let executable = 0
  while (executable < segment.length && assignment(segment[executable]!)) executable++
  if (segment[executable] === "command" || segment[executable] === "sudo" || segment[executable] === "env") {
    executable++
    while (executable < segment.length && (segment[executable]!.startsWith("-") || assignment(segment[executable]!)))
      executable++
  }
  if (!BYTE_READERS.has(executableName(segment[executable] ?? ""))) return undefined

  for (let index = executable + 1; index < segment.length; index++) {
    const token = segment[index]!
    if (OUTPUT_REDIRECT.has(token)) {
      index++
      continue
    }
    if (IMAGE_FILE.test(token)) return token
  }
  return undefined
}

const target = (command: string): string | undefined => {
  let segment: string[] = []
  for (const token of shellTokens(command)) {
    if (SEGMENT_BOUNDARY.has(token)) {
      const found = readerTarget(segment)
      if (found !== undefined) return found
      segment = []
    } else segment.push(token)
  }
  return readerTarget(segment)
}

export const isImageShortcut = (command: string): boolean => target(command) !== undefined

export const targetOf = target

export const refusal = (command: string): string => {
  const target = targetOf(command)
  return (
    `That command reads the FILE BYTES of ${target === undefined ? "an image" : displayPath(target)}, so it cannot say what the picture ` +
    `shows — a PNG/JPEG is compressed data, and dumping it as hex, text or base64 yields nothing about ` +
    `the image's content. It was not run.${target === undefined ? "" : ` Call read with path="${displayPath(target)}" instead`}` +
    `${target === undefined ? " Use the read tool on the image path instead" : ""} — that returns the ` +
    `actual pixels to you, and it is the only way to describe an image here. There is no cheaper route ` +
    `to these descriptions than looking at each file.`
  )
}
