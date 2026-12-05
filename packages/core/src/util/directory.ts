export * as Directory from "./directory"

import fs from "node:fs"
import fsp from "node:fs/promises"
import { Effect } from "effect"

const alreadyThere = (target: string, error: unknown): boolean => {
  if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false
  try {
    return fs.statSync(target).isDirectory()
  } catch {
    return false
  }
}

export interface Options {
  readonly mode?: number
}

export function ensureSync(target: string, options: Options = {}): void {
  try {
    fs.mkdirSync(target, { recursive: true, ...options })
  } catch (error) {
    if (!alreadyThere(target, error)) throw error
  }
}

export async function ensure(target: string, options: Options = {}): Promise<void> {
  try {
    await fsp.mkdir(target, { recursive: true, ...options })
  } catch (error) {
    if (!alreadyThere(target, error)) throw error
  }
}

export const ensureEffect = (target: string, options: Options = {}): Effect.Effect<void, Error> =>
  Effect.tryPromise({
    try: () => ensure(target, options),
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  })
