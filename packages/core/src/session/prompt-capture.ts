export * as PromptCapture from "./prompt-capture"

import { Directory } from "../util/directory"
import fs from "node:fs/promises"
import path from "node:path"


export const DIR = "tmp"

export const latestFile = (input: { readonly scratchFolder: string; readonly sessionID: string }): string =>
  path.join(input.scratchFolder, DIR, `prompt-${input.sessionID}.txt`)

export const initialFile = (input: { readonly scratchFolder: string; readonly sessionID: string }): string =>
  path.join(input.scratchFolder, DIR, `prompt-${input.sessionID}.initial.txt`)

export const capture = async (input: {
  readonly scratchFolder: string
  readonly sessionID: string
  readonly text: string
}): Promise<void> => {
  try {
    await Directory.ensure(path.join(input.scratchFolder, DIR))
    await fs.writeFile(latestFile(input), input.text, { encoding: "utf8", flag: "w" })
    try {
      await fs.writeFile(initialFile(input), input.text, { encoding: "utf8", flag: "wx" })
    } catch {
      /* exists: the first request is the init prompt, and it stays that one */
    }
  } catch {
    /* a debug artifact never fails a turn */
  }
}

export const read = async (input: {
  readonly scratchFolder: string
  readonly sessionID: string
}): Promise<{ readonly initial?: string; readonly latest?: string }> => {
  const readOne = async (file: string) => {
    try {
      return await fs.readFile(file, "utf8")
    } catch {
      return undefined
    }
  }
  const [initial, latest] = await Promise.all([readOne(initialFile(input)), readOne(latestFile(input))])
  return {
    ...(initial === undefined ? {} : { initial }),
    ...(latest === undefined ? {} : { latest }),
  }
}
