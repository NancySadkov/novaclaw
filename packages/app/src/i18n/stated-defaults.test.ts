import { describe, expect, test } from "bun:test"
import { DEFAULT_IMAGE_LIMIT } from "@novaclaw/schema/model"
import { PREFILL_TIMEOUT_MS } from "@novaclaw/schema/provider-timeouts"
import { DEFAULT_REPETITION_PENALTY } from "@novaclaw/core/session/runner/repetition-floor"
import { dict as en } from "./en"

const SAMPLING_KEYS = [
  "temperature",
  "top_p",
  "top_k",
  "min_p",
  "repetition_penalty",
  "presence_penalty",
  "frequency_penalty",
] as const

describe("what a help text says an empty field does is what the code does", () => {
  test("no sampling field claims that leaving it empty turns it off, because empty leaves the choice to the server", () => {
    for (const key of SAMPLING_KEYS) {
      const text = en[`settings.models.config.${key}.desc`]
      expect(text).not.toMatch(/blank\s*=\s*off|or blank/i)
      expect(text).toContain("Default ")
    }
  })

  test("the repetition penalty text names the floor NovaClaw actually sends", () => {
    expect(en["settings.models.config.repetition_penalty.desc"]).toContain(`Default sends ${DEFAULT_REPETITION_PENALTY} `)
  })

  test("the image and first-reply defaults stated in the texts match the code", () => {
    expect(en["settings.models.config.images.desc"]).toContain(`Blank assumes ${DEFAULT_IMAGE_LIMIT}.`)
    expect(en["settings.models.config.prefillTimeout.desc"]).toContain(`(${PREFILL_TIMEOUT_MS / 60_000} minutes)`)
  })
})
