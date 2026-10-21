export * as ConfigAnnotation from "./config-annotation"

import { Schema, SchemaAST } from "effect"

const SECRET = "novaclaw/config/secret"
const SECRET_ENTRIES = "novaclaw/config/secretEntries"
const DEPENDS = "novaclaw/config/depends"
const DEFAULT = "novaclaw/config/default"

export interface Dependency {
  readonly path: readonly string[]
  readonly when: "set" | "unset"
  readonly effect: string
  readonly source: string
}

export interface DeclaredDefault {
  readonly value: unknown
  readonly source: string
}

export const secret = <S extends Schema.Top>(schema: S): S["Rebuild"] => schema.annotate({ [SECRET]: true })

export const secretEntries = <S extends Schema.Top>(schema: S, names: readonly string[]): S["Rebuild"] =>
  schema.annotate({ [SECRET_ENTRIES]: names })

export const depends = <S extends Schema.Top>(schema: S, entries: readonly Dependency[]): S["Rebuild"] =>
  schema.annotate({ [DEPENDS]: entries })

export const withDefault = <S extends Schema.Top>(schema: S, declared: DeclaredDefault): S["Rebuild"] =>
  schema.annotate({ [DEFAULT]: declared })

export const isSecret = (ast: SchemaAST.AST): boolean => SchemaAST.resolve(ast)?.[SECRET] === true

export const secretEntriesOf = (ast: SchemaAST.AST): readonly string[] | undefined => {
  const value = SchemaAST.resolve(ast)?.[SECRET_ENTRIES]
  return Array.isArray(value) ? (value as readonly string[]) : undefined
}

export const dependenciesOf = (ast: SchemaAST.AST): readonly Dependency[] | undefined => {
  const value = SchemaAST.resolve(ast)?.[DEPENDS]
  return Array.isArray(value) ? (value as readonly Dependency[]) : undefined
}

export const defaultOf = (ast: SchemaAST.AST): DeclaredDefault | undefined => {
  const value = SchemaAST.resolve(ast)?.[DEFAULT]
  return value !== null && typeof value === "object" && "value" in value ? (value as DeclaredDefault) : undefined
}
