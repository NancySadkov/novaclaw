export * as Act from "./act"

export const MAX_VERBS = 32

export const verbs = (raw: unknown): readonly string[] =>
  Array.isArray(raw)
    ? [
        ...new Set(
          raw
            .filter((verb): verb is string => typeof verb === "string")
            .map((verb) => verb.trim().toLowerCase())
            .filter((verb) => /^[a-z][a-z_]{0,23}$/.test(verb)),
        ),
      ].slice(0, MAX_VERBS)
    : []

export const written = (raw: string): readonly string[] => verbs(raw.split(/[\s,]+/))
