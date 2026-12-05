import { NUL, cstr, substitutePlaceholders } from "./chars"
import { Engine, NcmFatal, PendingCommand, type CommandRecord } from "./engine"
import { expandLineMacros } from "./line-macro"
import type { Failure, Options, Result } from "./options"

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error))

const failureFrom = (error: unknown, name: string, engine: Engine | undefined): Failure => {
  if (error instanceof NcmFatal) return error.failure
  const where = engine?.location() ?? { file: name, row: 1, col: 0 }
  if (error instanceof RangeError)
    return { message: "macro expansion nested too deeply: the stack was exhausted", ...where }
  return { message: `internal error: ${describe(error)}`, ...where }
}

type Attempt = { readonly done: Result } | { readonly pending: PendingCommand }

const attempt = (
  options: Options,
  log: CommandRecord[],
  name: string,
  drive: (engine: Engine) => void,
): Attempt => {
  let engine: Engine | undefined
  try {
    engine = new Engine(options, log)
    for (const [macroName, body] of Object.entries(options.macros ?? {})) engine.defineMacro(macroName, body, name)
    for (const [literalName, value] of Object.entries(options.literals ?? {}))
      engine.defineLiteral(literalName, value, name)
    drive(engine)
    let text = cstr(engine.out + NUL)
    if (!options.text) text = expandLineMacros(text, options.mchar?.[0] ?? "#", name)
    return { done: { ok: true, text: substitutePlaceholders(text, engine.verbatimValues) } }
  } catch (error) {
    if (error instanceof PendingCommand) return { pending: error }
    return { done: { ok: false, error: failureFrom(error, name, engine) } }
  }
}

const run = async (options: Options, name: string, drive: (engine: Engine) => void): Promise<Result> => {
  const log: CommandRecord[] = []
  for (;;) {
    const outcome = attempt(options, log, name, drive)
    if ("done" in outcome) return outcome.done
    const pending = outcome.pending
    try {
      log.push({ content: pending.content, output: await pending.promise })
    } catch (error) {
      return { ok: false, error: { message: `command failed: ${describe(error)}`, ...pending.location } }
    }
  }
}

export const expand = (source: string, options: Options = {}, name = "<template>"): Promise<Result> =>
  run(options, name, (engine) => engine.evaluate(name, String(source)))

export const expandFile = (path: string, options: Options = {}): Promise<Result> =>
  run(options, path, (engine) => engine.expandFile2(path))
