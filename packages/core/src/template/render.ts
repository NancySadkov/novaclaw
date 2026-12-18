import { Ncm } from "../ncm"
import { type Context, defaults } from "./variables"

export interface Rendered {
  readonly text: string
  readonly failure?: Ncm.Failure
}

export interface RenderInput {
  readonly context: Context
  readonly values?: Readonly<Record<string, string>>
  readonly command?: (content: string) => Promise<string>
  readonly refuseUnknownNames?: boolean
}

export const render = async (text: string, input: RenderInput, name = "<template>"): Promise<Rendered> => {
  const unknown: { readonly name: string; readonly at: Omit<Ncm.Failure, "message"> }[] = []
  const result = await Ncm.expand(
    text,
    {
      text: true,
      literals: { ...defaults(input.context), ...input.values },
      ...(input.command === undefined
        ? {}
        : { command: async (content: string) => ({ verbatim: await input.command!(content) }) }),
      ...(input.refuseUnknownNames === true ? { undefinedName: (unknownName: string, at: Omit<Ncm.Failure, "message">) => void unknown.push({ name: unknownName, at }) } : {}),
    },
    name,
  )
  if (!result.ok) return { text, failure: result.error }
  const first = unknown[0]
  if (first === undefined) return { text: result.text }
  const names = [...new Set(unknown.map((entry) => entry.name))].join(", ")
  return { text, failure: { message: `no value is set for ${names}`, ...first.at } }
}
