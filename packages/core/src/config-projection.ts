export * as ConfigProjection from "./config-projection"

import { Schema, SchemaAST } from "effect"
import { Config } from "./config"
import { ConfigAnnotation } from "@novaclaw/schema/config-annotation"
import { ConfigStoreWrite } from "./config-store-write"
import { ConfigTier } from "./config-tier"


export interface Variant {
  readonly tag: string
  readonly required: readonly string[]
  readonly optional: readonly string[]
}

export type Write =
  | { readonly kind: "value" }
  | { readonly kind: "merge" }
  | { readonly kind: "whole"; readonly required: readonly string[] }
  | { readonly kind: "variant"; readonly discriminant: string; readonly variants: readonly Variant[] }
  | { readonly kind: "alternative"; readonly variants: readonly string[] }
  | { readonly kind: "replace"; readonly of: string }

export interface Field {
  readonly path: readonly string[]
  readonly type: string
  readonly description?: string
  readonly values?: readonly string[]
  readonly constraints?: readonly string[]
  readonly default?: ConfigAnnotation.DeclaredDefault
  readonly depends?: readonly ConfigAnnotation.Dependency[]
  readonly secret: boolean
  readonly secretEntries?: readonly string[]
  readonly optional: boolean
  readonly inVariants?: readonly string[]
  readonly write: Write
  readonly children: readonly Field[]
}

export interface Key extends Field {
  readonly tier: ConfigTier.Tier
  readonly stored: { readonly kind: "stored" } | { readonly kind: "discarded"; readonly reason: string }
  readonly removable: { readonly kind: "yes" } | { readonly kind: "no"; readonly reason: string }
  readonly live: { readonly kind: "immediate" } | { readonly kind: "restart"; readonly reason: string }
}


const unwrapClass = (ast: SchemaAST.AST): SchemaAST.AST => {
  if (ast._tag !== "Declaration") return ast
  const parameters = ast.typeParameters
  const first = parameters[0]
  return parameters.length === 1 && first !== undefined && SchemaAST.isObjects(first) ? first : ast
}

const isAbsent = (ast: SchemaAST.AST): boolean => ast._tag === "Undefined"

const valueOf = (ast: SchemaAST.AST): { readonly ast: SchemaAST.AST; readonly optional: boolean } => {
  const optional = ast.context?.isOptional === true
  if (!SchemaAST.isUnion(ast)) return { ast: unwrapClass(ast), optional }
  const present = ast.types.filter((member) => !isAbsent(member))
  const nullable = ast.types.length !== present.length
  if (present.length === 1) {
    const only = present[0]!
    return { ast: unwrapClass(only), optional: optional || nullable }
  }
  return {
    ast: present.length === ast.types.length ? ast : new SchemaAST.Union(present, ast.mode, ast.annotations),
    optional: optional || nullable,
  }
}

const propertiesOf = (ast: SchemaAST.AST): SchemaAST.Objects | undefined => {
  const inner = unwrapClass(ast)
  return SchemaAST.isObjects(inner) ? inner : undefined
}

const literalOf = (ast: SchemaAST.AST): string | undefined =>
  ast._tag === "Literal" ? JSON.stringify(ast.literal) : undefined

const declaredIdentifier = (ast: SchemaAST.AST): string | undefined => {
  const candidates = SchemaAST.isUnion(ast) ? ast.types.filter((member) => !isAbsent(member)) : [ast]
  if (candidates.length !== 1) return undefined
  const only = candidates[0]!
  if (only._tag !== "Declaration" && !SchemaAST.isObjects(only)) return undefined
  const identifier = SchemaAST.resolve(only)?.["identifier"]
  return typeof identifier === "string" ? identifier : undefined
}


const renderType = (ast: SchemaAST.AST): string => {
  const { ast: inner } = valueOf(ast)
  const declared = declaredIdentifier(ast)
  if (declared !== undefined) return declared
  const identifier = SchemaAST.resolve(inner)?.["identifier"]
  switch (inner._tag) {
    case "String":
      return "string"
    case "Number":
      return (inner.checks ?? []).some((check) => metaOf(check)?.["_tag"] === "isInt") ? "integer" : "number"
    case "Boolean":
      return "boolean"
    case "Unknown":
    case "Any":
      return "unknown"
    case "Literal":
      return literalOf(inner) ?? "literal"
    case "Arrays": {
      const rest = inner.rest[0]
      return `array<${rest === undefined ? "unknown" : renderType(rest)}>`
    }
    case "Union":
      return inner.types.map(renderType).join(" | ")
    case "Objects": {
      const objects = inner as SchemaAST.Objects
      if (objects.propertySignatures.length === 0 && objects.indexSignatures.length > 0)
        return `record<string, ${renderType(objects.indexSignatures[0]!.type)}>`
      if (typeof identifier === "string") return identifier
      const tag = objects.propertySignatures.find((ps) => String(ps.name) === "type")
      const tagValue = tag === undefined ? undefined : literalOf(tag.type)
      if (tagValue !== undefined) return `type=${tagValue}`
      const { required } = keysOf(objects)
      return required.length === 0 ? "object" : `{${required.join(", ")}}`
    }
    default:
      return typeof identifier === "string" ? identifier : inner._tag.toLowerCase()
  }
}

const metaOf = (check: unknown): Record<string, unknown> | undefined => {
  const annotations = (check as { annotations?: Record<string, unknown> }).annotations
  const meta = annotations?.["meta"]
  return meta !== null && typeof meta === "object" ? (meta as Record<string, unknown>) : undefined
}

const constraintsOf = (ast: SchemaAST.AST): readonly string[] | undefined => {
  const { ast: inner } = valueOf(ast)
  const out: string[] = []
  for (const check of inner.checks ?? []) {
    const meta = metaOf(check)
    const tag = meta?.["_tag"]
    if (tag === "isInt") out.push("integer")
    else if (tag === "isFinite") out.push("finite")
    else if (tag === "isBetween") out.push(`between ${String(meta!["minimum"])} and ${String(meta!["maximum"])}`)
    else if (tag === "isGreaterThan") out.push(`greater than ${String(meta!["exclusiveMinimum"])}`)
    else if (tag === "isGreaterThanOrEqualTo") out.push(`at least ${String(meta!["minimum"])}`)
    else if (tag === "isLessThanOrEqualTo") out.push(`at most ${String(meta!["maximum"])}`)
    else if (tag === "isPattern")
      out.push(
        `matching ${String((check as { annotations?: { expected?: string } }).annotations?.expected ?? "a pattern")}`,
      )
  }
  return out.length > 0 ? out : undefined
}

const valuesOf = (ast: SchemaAST.AST): readonly string[] | undefined => {
  const { ast: inner } = valueOf(ast)
  if (inner._tag === "Boolean") return ["true", "false"]
  const literal = literalOf(inner)
  if (literal !== undefined) return [literal]
  if (!SchemaAST.isUnion(inner)) return undefined
  const members = inner.types.map((member) => valuesOf(member))
  return members.every((member) => member !== undefined) ? (members.flat() as readonly string[]) : undefined
}


const keysOf = (objects: SchemaAST.Objects) => ({
  required: objects.propertySignatures
    .filter((ps) => ps.type.context?.isOptional !== true)
    .map((ps) => String(ps.name)),
  optional: objects.propertySignatures
    .filter((ps) => ps.type.context?.isOptional === true)
    .map((ps) => String(ps.name)),
})

const discriminantOf = (members: readonly SchemaAST.AST[]): string | undefined => {
  const first = propertiesOf(members[0]!)
  if (first === undefined) return undefined
  for (const candidate of first.propertySignatures) {
    const name = String(candidate.name)
    const literalInEvery = members.every((member) => {
      const properties = propertiesOf(member)
      const match = properties?.propertySignatures.find((ps) => String(ps.name) === name)
      return match !== undefined && match.type.context?.isOptional !== true && literalOf(match.type) !== undefined
    })
    if (literalInEvery) return name
  }
  return undefined
}

const writeOf = (ast: SchemaAST.AST): Write => {
  const { ast: inner } = valueOf(ast)
  if (inner._tag === "Arrays") {
    const rest = inner.rest[0]
    return { kind: "replace", of: rest === undefined ? "unknown" : renderType(rest) }
  }
  if (SchemaAST.isUnion(inner)) {
    const members = inner.types
    if (members.every((member) => literalOf(member) !== undefined)) return { kind: "value" }
    const discriminant = discriminantOf(members)
    if (discriminant !== undefined)
      return {
        kind: "variant",
        discriminant,
        variants: members.map((member) => {
          const properties = propertiesOf(member)!
          const tag = properties.propertySignatures.find((ps) => String(ps.name) === discriminant)!
          const { required, optional } = keysOf(properties)
          return {
            tag: literalOf(tag.type) ?? "?",
            required: required.filter((name) => name !== discriminant),
            optional,
          }
        }),
      }
    return { kind: "alternative", variants: members.map(renderType) }
  }
  const objects = propertiesOf(inner)
  if (objects === undefined) return { kind: "value" }
  const { required } = keysOf(objects)
  return required.length === 0 ? { kind: "merge" } : { kind: "whole", required }
}


const OPEN_KEY = "<key>"

const ELEMENT = "[]"

interface Child {
  readonly name: string
  readonly ast: SchemaAST.AST
  readonly inVariants?: readonly string[]
  readonly optional?: boolean
}

const unionChildren = (members: readonly SchemaAST.AST[]): readonly Child[] => {
  const discriminant = discriminantOf(members)
  const tagOf = (member: SchemaAST.AST) => {
    const properties = propertiesOf(member)
    const tag = properties?.propertySignatures.find((ps) => String(ps.name) === discriminant)
    return tag === undefined ? renderType(member) : (literalOf(tag.type) ?? renderType(member))
  }
  const order: string[] = []
  const branches = new Map<string, { tag: string; ast: SchemaAST.AST; optional: boolean }[]>()
  for (const member of members)
    for (const ps of propertiesOf(member)?.propertySignatures ?? []) {
      const name = String(ps.name)
      if (!branches.has(name)) {
        branches.set(name, [])
        order.push(name)
      }
      branches.get(name)!.push({ tag: tagOf(member), ast: ps.type, optional: ps.type.context?.isOptional === true })
    }
  const named: Child[] = order.map((name) => {
    const carried = branches.get(name)!
    const distinct = [...new Map(carried.map((entry) => [renderType(entry.ast), entry.ast])).values()]
    return {
      name,
      ast: distinct.length === 1 ? distinct[0]! : new SchemaAST.Union(distinct, "anyOf"),
      optional: carried.length < members.length || carried.some((entry) => entry.optional),
      ...(carried.length < members.length ? { inVariants: carried.map((entry) => entry.tag) } : {}),
    }
  })
  const open = members.flatMap((member) => propertiesOf(member)?.indexSignatures ?? [])
  return open.length === 0 ? named : [...named, { name: OPEN_KEY, ast: open[0]!.type, optional: true } satisfies Child]
}

const childrenOf = (ast: SchemaAST.AST, path: readonly string[]): readonly Child[] => {
  const { ast: inner } = valueOf(ast)
  if (inner._tag === "Arrays") {
    const rest = inner.rest[0]
    return rest === undefined ? [] : [{ name: ELEMENT, ast: rest, optional: true }]
  }
  if (SchemaAST.isUnion(inner)) return unionChildren(inner.types)
  const objects = propertiesOf(inner)
  if (objects === undefined) return []
  const named = objects.propertySignatures.map((ps) => ({ name: String(ps.name), ast: ps.type }))
  const open = objects.indexSignatures.map((is) => ({ name: OPEN_KEY, ast: is.type }))
  return path.length === 0 ? named : [...named, ...open]
}

const secretAt = (ast: SchemaAST.AST): boolean => {
  if (ConfigAnnotation.isSecret(ast)) return true
  if (!SchemaAST.isUnion(ast)) return false
  return ast.types.some((member) => !isAbsent(member) && ConfigAnnotation.isSecret(member))
}

const secretEntriesAt = (ast: SchemaAST.AST): readonly string[] | undefined =>
  ConfigAnnotation.secretEntriesOf(ast) ?? ConfigAnnotation.secretEntriesOf(valueOf(ast).ast)

const fieldAt = (ast: SchemaAST.AST, path: readonly string[], depth: number, override?: Child): Field => {
  const { optional: declaredOptional } = valueOf(ast)
  const optional = override?.optional ?? (path[path.length - 1] === OPEN_KEY ? true : declaredOptional)
  const description = SchemaAST.resolve(ast)?.description
  return {
    path,
    type: renderType(ast),
    ...(override?.inVariants !== undefined ? { inVariants: override.inVariants } : {}),
    ...(typeof description === "string" ? { description } : {}),
    ...(valuesOf(ast) !== undefined ? { values: valuesOf(ast)! } : {}),
    ...(constraintsOf(ast) !== undefined ? { constraints: constraintsOf(ast)! } : {}),
    ...(ConfigAnnotation.defaultOf(ast) !== undefined ? { default: ConfigAnnotation.defaultOf(ast)! } : {}),
    ...(ConfigAnnotation.dependenciesOf(ast) !== undefined ? { depends: ConfigAnnotation.dependenciesOf(ast)! } : {}),
    secret: secretAt(ast),
    ...(secretEntriesAt(ast) !== undefined ? { secretEntries: secretEntriesAt(ast)! } : {}),
    optional,
    write: writeOf(ast),
    children:
      depth <= 0
        ? []
        : childrenOf(ast, path).map((child) => fieldAt(child.ast, [...path, child.name], depth - 1, child)),
  }
}

const nodeAt = (path: readonly string[]): SchemaAST.AST | undefined => {
  const fields = Config.Info.fields as Record<string, Schema.Top | undefined>
  const head = path[0]
  if (head === undefined) return undefined
  let node: SchemaAST.AST | undefined = fields[head]?.ast
  for (const segment of path.slice(1)) {
    if (node === undefined) return undefined
    const { ast: inner } = valueOf(node)
    if (inner._tag === "Arrays") {
      node = segment === ELEMENT ? inner.rest[0] : undefined
      continue
    }
    const candidates = SchemaAST.isUnion(inner) ? inner.types : [inner]
    let next: SchemaAST.AST | undefined
    for (const candidate of candidates) {
      const objects = propertiesOf(candidate)
      if (objects === undefined) continue
      const named = objects.propertySignatures.find((ps) => String(ps.name) === segment)
      if (named !== undefined) {
        next = named.type
        break
      }
      const open = objects.indexSignatures[0]
      if (open !== undefined) {
        next = open.type
        break
      }
    }
    node = next
  }
  return node
}


export const keys = (): readonly string[] => Object.keys(Config.Info.fields)

export const describe = (path: readonly string[], depth = 1): Field | undefined => {
  const node = nodeAt(path)
  return node === undefined ? undefined : fieldAt(node, path, depth)
}

export const key = (name: string, depth = 1): Key | undefined => {
  const field = describe([name], depth)
  if (field === undefined) return undefined
  const discarded = ConfigStoreWrite.NOT_ROUTED_KEYS.get(name)
  const refused = ConfigStoreWrite.REMOVE_REFUSED_KEYS.get(name)
  const restart = ConfigStoreWrite.RESTART_REQUIRED_KEYS.get(name)
  return {
    ...field,
    tier: ConfigTier.tierOf(name),
    stored: discarded === undefined ? { kind: "stored" } : { kind: "discarded", reason: discarded },
    removable: refused === undefined ? { kind: "yes" } : { kind: "no", reason: refused },
    live: restart === undefined ? { kind: "immediate" } : { kind: "restart", reason: restart },
  }
}

export const overview = (): readonly Key[] => keys().map((name) => key(name, 0)!)

export const secretPaths = (): readonly string[] => {
  const found = new Set<string>()
  const visit = (ast: SchemaAST.AST, path: readonly string[], depth: number) => {
    if (depth <= 0) return
    if (secretAt(ast)) {
      found.add(path.join("."))
      return
    }
    for (const entry of secretEntriesAt(ast) ?? []) found.add([...path, entry].join("."))
    for (const child of childrenOf(ast, path)) visit(child.ast, [...path, child.name], depth - 1)
  }
  const fields = Config.Info.fields as Record<string, Schema.Top>
  for (const [name, schema] of Object.entries(fields)) visit(schema.ast, [name], 8)
  return [...found].sort()
}

export const ambiguousSecretNames = (
  fields: Record<string, Schema.Top> = Config.Info.fields as Record<string, Schema.Top>,
): readonly string[] => {
  const found = new Set<string>()
  const visit = (ast: SchemaAST.AST, depth: number) => {
    if (depth <= 0) return
    const { ast: inner } = valueOf(ast)
    if (SchemaAST.isUnion(inner)) {
      const branches = inner.types
      const names = new Set(branches.flatMap((branch) => childrenOf(branch, ["x"]).map((child) => child.name)))
      for (const name of names) {
        const nodes = branches.flatMap((branch) => childAst(branch, name))
        if (nodes.some(secretAt) && nodes.some((node) => !secretAt(node))) found.add(name)
      }
    }
    for (const child of childrenOf(ast, ["x"])) visit(child.ast, depth - 1)
  }
  for (const schema of Object.values(fields)) visit(schema.ast, 8)
  return [...found].sort()
}


export const REDACTED = ConfigTier.REDACTED

export const redact = (value: unknown): unknown => {
  const fields = Config.Info.fields as Record<string, Schema.Top | undefined>
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([name, entry]) => [
      name,
      fields[name] === undefined ? entry : redactNode(entry, fields[name]!.ast),
    ]),
  )
}

const redactNode = (value: unknown, ast: SchemaAST.AST): unknown => {
  if (secretAt(ast)) return blank(value)
  const { ast: inner } = valueOf(ast)
  if (Array.isArray(value)) {
    const rest = inner._tag === "Arrays" ? inner.rest[0] : undefined
    return rest === undefined ? value : value.map((entry) => redactNode(entry, rest))
  }
  if (value === null || typeof value !== "object") return value
  const entries = ConfigAnnotation.secretEntriesOf(inner) ?? ConfigAnnotation.secretEntriesOf(ast)
  const branches = SchemaAST.isUnion(inner) ? inner.types : [inner]
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([name, entry]) => {
      if (entries?.includes(name) === true) return [name, blank(entry)]
      const candidate = branches.flatMap((branch) => childAst(branch, name))[0]
      return candidate === undefined ? [name, entry] : [name, redactNode(entry, candidate)]
    }),
  )
}

const childAst = (branch: SchemaAST.AST, name: string): SchemaAST.AST[] => {
  const objects = propertiesOf(branch)
  if (objects === undefined) return []
  const named = objects.propertySignatures.find((ps) => String(ps.name) === name)
  if (named !== undefined) return [named.type]
  const open = objects.indexSignatures[0]
  return open === undefined ? [] : [open.type]
}

const blank = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(blank)
  if (value === null || typeof value !== "object") return REDACTED
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([name, entry]) => [name, blank(entry)]),
  )
}


const showPath = (path: readonly string[]) => JSON.stringify(path)

const writeSentence = (write: Write): string => {
  switch (write.kind) {
    case "value":
      return "Send the value."
    case "merge":
      return "Send only the fields you are changing — every field is optional and objects merge."
    case "whole":
      return (
        `Send the COMPLETE object: ${write.required.join(", ")} ${write.required.length === 1 ? "is" : "are"} ` +
        "REQUIRED, so a fragment fails with `Missing key`. Read the value first and spread it."
      )
    case "variant":
      return (
        `Send one COMPLETE alternative including its \`${write.discriminant}\` — a fragment without the ` +
        `\`${write.discriminant}\` matches no branch and cannot decode at all. Alternatives: ` +
        write.variants
          .map(
            (variant) =>
              `${write.discriminant}=${variant.tag} needs {${[`${write.discriminant}`, ...variant.required].join(", ")}}` +
              (variant.optional.length > 0 ? ` (optional: ${variant.optional.join(", ")})` : ""),
          )
          .join(" · ")
      )
    case "alternative": {
      const listed = `Send a value that is wholly one of: ${write.variants.join(" | ")}`
      const discriminated = write.variants.some((variant) => variant.startsWith("type="))
      return discriminated
        ? `${listed}. A branch that carries \`type\` is chosen by it — a fragment without one matches ` +
            "none of those branches."
        : `${listed}.`
    }
    case "replace":
      return "An array — arrays REPLACE wholesale, so send the full list including the entries you are keeping."
  }
}

const renderField = (field: Field, indent: string): string[] => {
  const last = field.path[field.path.length - 1]
  const line = [
    `${indent}${showPath(field.path)}: ${field.type}${field.optional ? "" : " (required)"}`,
    last === OPEN_KEY ? " — one entry; the segment is whichever id this instance holds" : "",
    field.inVariants === undefined ? "" : ` — only in ${field.inVariants.join(", ")}`,
    field.secret ? " [secret — writable, never read back]" : "",
    field.secretEntries === undefined
      ? ""
      : ` [the ${field.secretEntries.join(", ")} entr${field.secretEntries.length === 1 ? "y is" : "ies are"} secret — writable, never read back]`,
  ].join("")
  const out = [line]
  if (field.description !== undefined) out.push(`${indent}  ${field.description}`)
  if (field.values !== undefined) out.push(`${indent}  legal values: ${field.values.join(" | ")}`)
  if (field.constraints !== undefined) out.push(`${indent}  constraints: ${field.constraints.join(", ")}`)
  if (field.default !== undefined)
    out.push(`${indent}  default: ${JSON.stringify(field.default.value)} (from ${field.default.source})`)
  for (const dependency of field.depends ?? [])
    out.push(
      `${indent}  depends: ${showPath(dependency.path)} must be ${dependency.when} — ` +
        `${dependency.effect} (${dependency.source})`,
    )
  out.push(`${indent}  write: ${writeSentence(field.write)}`)
  for (const child of field.children) out.push(...renderField(child, `${indent}  `))
  return out
}

export const renderKey = (name: string, depth = 1): string => {
  const projected = key(name, depth)
  if (projected === undefined)
    return `"${name}" is not a configuration key. The keys this instance has are: ${[...keys()].sort().join(", ")}.`
  return [
    ...renderField(projected, ""),
    "  — a field with no `default:` line declares none in this schema; its compiled fallback lives in code.",
    `  price: ${projected.tier}${projected.tier === "operational" ? " (written without asking)" : " (one approval, scoped to this key)"}`,
    projected.stored.kind === "stored"
      ? ""
      : `  ⚠️ accepted and DISCARDED — this instance stores no value for it: ${projected.stored.reason}`,
    projected.removable.kind === "yes"
      ? `  remove: POST /api/config/remove with segment arrays, e.g. {"paths":[${showPath([name])}]}`
      : `  remove: refused — ${projected.removable.reason}`,
    projected.live.kind === "immediate" ? "" : `  ⚠️ NOT live until restart: ${projected.live.reason}`,
  ]
    .filter(Boolean)
    .join("\n")
}

export const renderOverview = (): string =>
  [
    `This instance's configuration schema — ${keys().length} keys. Ask for one by name to see its fields, legal values and write shape.`,
    ...overview().map(
      (projected) =>
        `${projected.path[0]} [${projected.tier}] ${projected.type}` +
        (projected.secret ? " [secret]" : "") +
        (projected.removable.kind === "yes" ? "" : " [not removable]") +
        (projected.description === undefined ? "" : ` — ${projected.description.split(". ")[0]}`),
    ),
    "",
    "Paths are SEGMENT ARRAYS, never dotted strings — a config id can contain dots and slashes.",
  ].join("\n")
