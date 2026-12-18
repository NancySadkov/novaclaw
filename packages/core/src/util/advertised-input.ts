export * as AdvertisedInput from "./advertised-input"

import { Effect, Schema } from "effect"

type Node = {
  readonly $ref?: string
  readonly anyOf?: readonly Node[]
  readonly type?: string | readonly string[]
  readonly properties?: Readonly<Record<string, Node>>
  readonly required?: readonly string[]
  readonly items?: Node
  readonly enum?: readonly unknown[]
}

const typed = (node: Node, kind: string) => (Array.isArray(node.type) ? node.type.includes(kind) : node.type === kind)

const NUMERIC_TEXT = /^\s*-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i

const scalarFromText = (value: string, node: Node): unknown => {
  if ((typed(node, "number") || typed(node, "integer")) && NUMERIC_TEXT.test(value)) return Number(value)
  if (typed(node, "boolean")) {
    const word = value.trim().toLowerCase()
    if (word === "true") return true
    if (word === "false") return false
  }
  return value
}

const target = (node: Node, definitions: Readonly<Record<string, Node>>): Node | undefined =>
  node.$ref === undefined ? node : definitions[node.$ref.replace(/^#\/\$defs\//, "")]

const alternatives = (node: Node, definitions: Readonly<Record<string, Node>>): Node[] => {
  const resolved = target(node, definitions)
  if (resolved === undefined) return []
  return resolved.anyOf === undefined ? [resolved] : resolved.anyOf.flatMap((branch) => alternatives(branch, definitions))
}

const fromText = (value: string, node: Node, definitions: Readonly<Record<string, Node>>): unknown => {
  const candidates = alternatives(node, definitions)
  if (candidates.some((candidate) => typed(candidate, "string") && (candidate.enum === undefined || candidate.enum.includes(value))))
    return value
  for (const candidate of candidates) {
    const converted = scalarFromText(value, candidate)
    if (converted !== value) return converted
  }
  return value
}

const absentOptionals = (value: unknown, node: Node | undefined, definitions: Readonly<Record<string, Node>>): unknown => {
  if (node === undefined || value === null) return value
  const resolved = node.$ref === undefined ? node : definitions[node.$ref.replace(/^#\/\$defs\//, "")]
  if (resolved === undefined) return value
  if (typeof value === "string") return fromText(value, resolved, definitions)
  if (typeof value !== "object") return value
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

export const normalized = (schema: Schema.Top, value: unknown): unknown => {
  const document = Schema.toJsonSchemaDocument(schema)
  return absentOptionals(value, document.schema as Node, document.definitions as Record<string, Node>)
}

export const decode =
  <S extends Schema.Top>(schema: S, options?: Parameters<typeof Schema.decodeUnknownEffect>[1]) =>
  (value: unknown) =>
    Schema.decodeUnknownEffect(schema, options)(value).pipe(
      Effect.catch((first) =>
        typeof value === "object" && value !== null
          ? Schema.decodeUnknownEffect(schema, options)(normalized(schema, value)).pipe(Effect.mapError(() => first))
          : Effect.fail(first),
      ),
    )
