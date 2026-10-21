
import type { UiI18n } from "@novaclaw/ui/context/i18n"

export interface Row {
  readonly title: string
  readonly subtitle?: string
}

export const incomingColleagueRow = (
  input: { readonly sender: string; readonly turn: "ask" | "answer" | "announce" },
  t: UiI18n["t"],
): Row => ({
  title:
    input.turn === "answer"
      ? t("ui.transcript.colleague.replied", { who: input.sender })
      : input.turn === "announce"
        ? t("ui.transcript.colleague.informed", { who: input.sender })
        : t("ui.transcript.colleague.asked", { who: input.sender }),
})

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined)

export const colleagueRow = (input: Record<string, unknown>, t: UiI18n["t"]): Row => {
  const who = text(input.colleague)
  switch (text(input.op)) {
    case "hire":
      return {
        title: t("ui.transcript.colleague.hired"),
        ...(text(input.title) ? { subtitle: text(input.title)! } : {}),
      }
    case "retire":
      return { title: t("ui.transcript.colleague.retired"), ...(who ? { subtitle: who } : {}) }
    case "list":
      return { title: t("ui.transcript.colleague.listed") }
    default:
      return {
        title: who ? t("ui.transcript.colleague.messaged", { who }) : t("ui.transcript.colleague.messagedUnknown"),
        ...(text(input.message) ? { subtitle: text(input.message)! } : {}),
      }
  }
}
