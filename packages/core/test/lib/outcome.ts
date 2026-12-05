import { Visceral } from "@novaclaw/core/visceral"

const replaced = (text: string, words: readonly string[], canonical: string): string =>
  text.replace(new RegExp(`(?<=~|^) ${Visceral.wordsPattern(words)}`, "g"), ` ${canonical}`)

export const canonical = <Text extends string | undefined>(text: Text): Text =>
  text === undefined
    ? text
    : (replaced(replaced(replaced(text, Visceral.DONE_WORDS, "Success."), Visceral.NOTHING_WORDS, "Nothing."), Visceral.FAILED_LEADS, "Failed:") as Text)
