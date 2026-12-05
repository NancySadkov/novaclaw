export * as Model from "./model"

import { Schema } from "effect"
import { optional, statics } from "./schema"
import { Provider } from "./provider"

export const ID = Schema.String.pipe(Schema.brand("ModelV2.ID"))
export type ID = typeof ID.Type

export const VariantID = Schema.String.pipe(Schema.brand("VariantID"))
export type VariantID = typeof VariantID.Type

export const Ref = Schema.Struct({
  id: ID,
  providerID: Provider.ID,
  variant: VariantID.pipe(optional),
}).annotate({ identifier: "Model.Ref" })
export interface Ref extends Schema.Schema.Type<typeof Ref> {}

export const parseRef = (value: string | undefined): { providerID: string; id: string } | undefined => {
  if (!value) return undefined
  const slash = value.indexOf("/")
  if (slash <= 0 || slash === value.length - 1) return undefined
  return { providerID: value.slice(0, slash), id: value.slice(slash + 1) }
}

export const formatRef = (input: { readonly providerID: string; readonly id: string }): string =>
  `${input.providerID}/${input.id}`

export const Family = Schema.String.pipe(Schema.brand("Family"))
export type Family = typeof Family.Type

export const DEFAULT_LIMIT = { context: 262_144, output: 16_384 } as const

export const DEFAULT_IMAGE_LIMIT = 1

export const Taxonomy = Schema.Literals(["smart", "usual", "fast", "special"])
export type Taxonomy = typeof Taxonomy.Type

export const Rank = Schema.Literals(["smart", "usual", "fast"])
export type Rank = typeof Rank.Type

export const Requirement = Schema.Literals(["smart", "usual", "fast"])
export type Requirement = typeof Requirement.Type

export const DEFAULT_TAXONOMY: Taxonomy = "usual"

export const PrefixCache = Schema.Struct({
  enabled: Schema.Boolean,
  ttlMinutes: Schema.Finite.check(Schema.isGreaterThan(0)).pipe(optional),
}).annotate({ identifier: "Model.PrefixCache" })
export type PrefixCache = typeof PrefixCache.Type

export interface Capabilities extends Schema.Schema.Type<typeof Capabilities> {}
export const Capabilities = Schema.Struct({
  tools: Schema.Boolean,
  input: Schema.Array(Schema.String),
  output: Schema.Array(Schema.String),
}).annotate({ identifier: "Model.Capabilities" })

export interface Cost extends Schema.Schema.Type<typeof Cost> {}
export const Cost = Schema.Struct({
  tier: Schema.Struct({
    type: Schema.Literal("context"),
    size: Schema.Int,
  }).pipe(optional),
  input: Schema.Finite,
  output: Schema.Finite,
  cache: Schema.Struct({
    read: Schema.Finite,
    write: Schema.Finite,
  }),
}).annotate({ identifier: "Model.Cost" })

export const Api = Schema.Union([
  Schema.Struct({
    id: ID,
    ...Provider.AISDK.fields,
  }),
  Schema.Struct({
    id: ID,
    ...Provider.Native.fields,
  }),
])
  .pipe(Schema.toTaggedUnion("type"))
  .annotate({ identifier: "Model.Api" })
export type Api = typeof Api.Type

export const Lora = Schema.Struct({
  agent: Schema.String,
  fallback: Schema.String.pipe(optional),
}).annotate({ identifier: "Model.Lora" })
export type Lora = typeof Lora.Type

export interface Info extends Schema.Schema.Type<typeof Info> {}
export const Info = Schema.Struct({
  id: ID,
  providerID: Provider.ID,
  family: Family.pipe(optional),
  taxonomy: Taxonomy.pipe(optional),
  prefixCache: PrefixCache.pipe(optional),
  retry: Schema.Struct({
    attempts: Schema.Int,
  }).pipe(optional),
  lora: Lora.pipe(optional),
  name: Schema.String,
  api: Api,
  apiKey: Schema.String.pipe(optional),
  capabilities: Capabilities,
  request: Schema.Struct({
    ...Provider.Request.fields,
    variant: Schema.String.pipe(optional),
  }),
  variants: Schema.Struct({
    id: VariantID,
    ...Provider.Request.fields,
  }).pipe(Schema.Array),
  time: Schema.Struct({
    released: Schema.Finite,
  }),
  cost: Schema.Array(Cost),
  status: Schema.Literals(["alpha", "beta", "deprecated", "active"]),
  enabled: Schema.Boolean,
  limit: Schema.Struct({
    context: Schema.Int,
    input: Schema.Int.pipe(optional),
    output: Schema.Int,
    images: Schema.Int.pipe(optional),
  }),
})
  .annotate({ identifier: "ModelV2.Info" })
  .pipe(
    statics((schema) => ({
      empty: (providerID: Provider.ID, modelID: ID) =>
        schema.make({
          id: modelID,
          providerID,
          name: modelID,
          api: { id: modelID, type: "native", settings: {} },
          capabilities: { tools: false, input: [], output: [] },
          request: { headers: {}, body: {} },
          variants: [],
          time: { released: 0 },
          cost: [],
          status: "active",
          enabled: true,
          retry: { attempts: 3 },
          limit: { ...DEFAULT_LIMIT },
        }),
    })),
  )
