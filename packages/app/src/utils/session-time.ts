import * as Timestamp from "@novaclaw/schema/time"


export function normalizeSessionTimes<
  T extends { time?: { created?: unknown; updated?: unknown; archived?: unknown } },
>(info: T): T {
  const time = info?.time
  if (!time) return info
  const created = Timestamp.toEpochMillis(time.created)
  const updated = Timestamp.toEpochMillis(time.updated)
  const archived = Timestamp.toEpochMillis(time.archived)
  const conformant = created === time.created && updated === time.updated && archived === time.archived
  if (conformant) return info
  return {
    ...info,
    time: {
      ...time,
      created: created ?? time.created,
      updated: updated ?? time.updated,
      ...(time.archived === undefined ? {} : { archived: archived ?? time.archived }),
    },
  }
}

export function sessionTimeMillis(value: unknown): number {
  return Timestamp.toEpochMillis(value) ?? 0
}
