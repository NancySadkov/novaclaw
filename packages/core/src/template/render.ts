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
}

export const render = async (text: string, input: RenderInput, name = "<template>"): Promise<Rendered> => {
  const result = await Ncm.expand(
    text,
    {
      text: true,
      literals: { ...defaults(input.context), ...input.values },
      ...(input.command === undefined
        ? {}
        : { command: async (content: string) => ({ verbatim: await input.command!(content) }) }),
    },
    name,
  )
  return result.ok ? { text: result.text } : { text, failure: result.error }
}
