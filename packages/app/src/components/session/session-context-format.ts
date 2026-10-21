import { DateTime } from "luxon"
import * as Timestamp from "@novaclaw/schema/time"

export function createSessionContextFormatter(locale: string) {
  return {
    number(value: number | null | undefined) {
      if (value === undefined) return "—"
      if (value === null) return "—"
      return value.toLocaleString(locale)
    },
    percent(value: number | null | undefined) {
      if (value === undefined) return "—"
      if (value === null) return "—"
      return value.toLocaleString(locale) + "%"
    },
    time(value: unknown) {
      const millis = Timestamp.toEpochMillis(value)
      if (millis === undefined) return "—"
      return DateTime.fromMillis(millis).setLocale(locale).toLocaleString(DateTime.DATETIME_MED)
    },
  }
}
