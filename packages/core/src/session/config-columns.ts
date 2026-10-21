export * as SessionConfigColumns from "./config-columns"

import { AgentV2 } from "../agent"
import { ModelV2 } from "../model"
import { ProviderV2 } from "../provider"
import {
  SESSION_CONFIG_FIELDS,
  SESSION_CONFIG_FIELD_KEYS,
  isRowCarried,
  type SessionConfig,
  type SessionConfigColumn,
} from "./config-resolve"
import type { SessionSchema } from "./schema"
import type { SessionTable } from "./sql"

type Row = Pick<typeof SessionTable.$inferSelect, SessionConfigColumn>
type RowInsert = typeof SessionTable.$inferInsert

type EveryDeclaredColumnExists =
  SessionConfigColumn extends keyof Row ? true : ["not a session column", Exclude<SessionConfigColumn, keyof Row>]
const _everyDeclaredColumnExists: EveryDeclaredColumnExists = true
void _everyDeclaredColumnExists

export const SESSION_CONFIG_COLUMNS: readonly SessionConfigColumn[] = SESSION_CONFIG_FIELD_KEYS.flatMap((key) => {
  const column = SESSION_CONFIG_FIELDS[key].column
  return column === undefined ? [] : [column as SessionConfigColumn]
})

export type SessionConfigInfoFields = Pick<SessionSchema.Info, keyof SessionConfig>

const DECODE: Partial<{ [K in keyof SessionConfig]: (row: Row) => unknown }> = {
  agent: (row) => (row.agent ? AgentV2.ID.make(row.agent) : undefined),
  model: (row) =>
    row.model
      ? {
          id: ModelV2.ID.make(row.model.id),
          providerID: ProviderV2.ID.make(row.model.providerID),
          variant: ModelV2.VariantID.make(row.model.variant ?? "default"),
        }
      : undefined,
}

export interface SessionConfigInput extends Omit<SessionConfig, "model"> {
  readonly model?: ModelV2.Ref
}

const INPUT_DECODE: Partial<{ [K in keyof SessionConfig]: (input: SessionConfigInput) => unknown }> = {
  model: (input) =>
    input.model
      ? {
          id: ModelV2.ID.make(input.model.id),
          providerID: input.model.providerID,
          variant: ModelV2.VariantID.make(input.model.variant ?? "default"),
        }
      : undefined,
}

export const configFromInput = (input: SessionConfigInput): SessionConfigInfoFields => {
  const info: Record<string, unknown> = {}
  for (const key of SESSION_CONFIG_FIELD_KEYS) {
    if (!isRowCarried(key)) continue
    const decode = INPUT_DECODE[key]
    info[key] = decode ? decode(input) : (input as Record<string, unknown>)[key]
  }
  return info as SessionConfigInfoFields
}

export const configFromRow = (row: Row): SessionConfigInfoFields => {
  const info: Record<string, unknown> = {}
  for (const key of SESSION_CONFIG_FIELD_KEYS) {
    const column = SESSION_CONFIG_FIELDS[key].column
    if (column === undefined) continue
    const decode = DECODE[key]
    info[key] = decode ? decode(row) : ((row as Record<string, unknown>)[column] ?? undefined)
  }
  return info as SessionConfigInfoFields
}

export const configToRow = (info: SessionConfigInfoFields): Pick<RowInsert, SessionConfigColumn> => {
  const row: Record<string, unknown> = {}
  for (const key of SESSION_CONFIG_FIELD_KEYS) {
    if (!isRowCarried(key)) continue
    row[SESSION_CONFIG_FIELDS[key].column as SessionConfigColumn] = (info as Record<string, unknown>)[key]
  }
  return row as Pick<RowInsert, SessionConfigColumn>
}
