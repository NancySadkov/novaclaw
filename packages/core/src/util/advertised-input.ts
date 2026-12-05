export * as AdvertisedInput from "./advertised-input"

import { Effect, Schema } from "effect"

type Node = {
  readonly $ref?: string
  readonly anyOf?: readonly Node[]
  readonly type?: string | readonly string[]
  readonly properties?: Readonly<Record<string, Node>>
  readonly required?: readonly string[]
  readonly items?: Node
}

const typed = (node: Node, kind: string) => (Array.isArray(node.type) ? node.type.includes(kind) : node.type === kind)

const absentOptionals = (value: unknown, node: Node | undefined, definitions: Readonly<Record<string, Node>>): unknown => {
  if (node === undefined || value === null || typeof value !== "object") return value
  const resolved = node.$ref === undefined ? node : definitions[node.$ref.replace(/^#\/\$defs\//, "")]
  if (resolved === undefined) return value
  if (resolved.anyOf !== undefined) {
    const shape = Array.isArray(value) ? "array" : "object"
    const branch = resolved.anyOf.find((candidate) => {
      const target = candidate.$ref === undefined ? candidate : definitions[candidate.$ref.replace(/^#\/\$defs\//, "")]
      return target !== undefined && (typed(target, shape) || (shape === "object" && target.properties !== undefined))
    })
    return absentOptionals(value, branch, definitions)
  }
  if (Array.isArray(value)) return value.map((item) => absentOptionals(item, resolved.items, definitions))
  if (resolved.properties === undefined) return value
  const required = new Set(resolved.required ?? [])
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, child]) => !(child === null && !required.has(key) && key in resolved.properties!))
      .map(([key, child]) => [key, absentOptionals(child, resolved.properties![key], definitions)]),
  )
}

const holdsNull = (value: unknown): boolean =>
  value === null ||
  (Array.isArray(value) ? value.some(holdsNull) : typeof value === "object" && Object.values(value as object).some(holdsNull))

export const normalized = (schema: Schema.Top, value: unknown): unknown => {
  const document = Schema.toJsonSchemaDocument(schema)
  return absentOptionals(value, document.schema as Node, document.definitions as Record<string, Node>)
}

export const decode =
  <S extends Schema.Top>(schema: S, options?: Parameters<typeof Schema.decodeUnknownEffect>[1]) =>
  (value: unknown) =>
    Schema.decodeUnknownEffect(schema, options)(value).pipe(
      Effect.catch((first) =>
        typeof value === "object" && value !== null && holdsNull(value)
          ? Schema.decodeUnknownEffect(schema, options)(normalized(schema, value)).pipe(Effect.mapError(() => first))
          : Effect.fail(first),
      ),
    )
