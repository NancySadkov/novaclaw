export * as ConfigProviderPreset from "./provider-preset"

import { Schema } from "effect"


export const ApiChannel = Schema.Literals(["@ai-sdk/openai", "@ai-sdk/anthropic", "@ai-sdk/openai-compatible"])
export type ApiChannel = Schema.Schema.Type<typeof ApiChannel>

export const AuthStyle = Schema.Literals(["bearer", "anthropic"])
export type AuthStyle = Schema.Schema.Type<typeof AuthStyle>

export class Info extends Schema.Class<Info>("ConfigV2.ProviderPreset")({
  name: Schema.String.pipe(Schema.optional).annotate({ description: "Display name shown on the preset card" }),
  description: Schema.String.pipe(Schema.optional).annotate({
    description: "One-line plain-language description shown under the name",
  }),
  baseURL: Schema.String.pipe(Schema.optional).annotate({
    description: "API base URL including any /v1 segment (e.g. https://api.deepseek.com/v1)",
  }),
  keyURL: Schema.String.pipe(Schema.optional).annotate({
    description: "Where the user creates an API key (linked from the import flow)",
  }),
  api: ApiChannel.pipe(Schema.optional).annotate({
    description: "In-tree API channel; defaults to @ai-sdk/openai-compatible",
  }),
  authStyle: AuthStyle.pipe(Schema.optional).annotate({
    description: "Model-discovery auth style; defaults to bearer",
  }),
  hidden: Schema.Boolean.pipe(Schema.optional).annotate({
    description: "Hide this preset from the import flow (overrides can hide builtins)",
  }),
}) {}

export const BUILTINS: Record<string, Info> = {}

const defined = (value: Info): Partial<Info> =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<Info>

export function effective(overrides?: Record<string, Info>): Record<string, Info> {
  const result: Record<string, Info> = { ...BUILTINS }
  for (const [id, override] of Object.entries(overrides ?? {})) {
    const base = result[id]
    result[id] = Info.make({ ...(base === undefined ? {} : defined(base)), ...defined(override) })
  }
  return result
}
