import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { Visceral } from "@novaclaw/core/visceral"
import { VisceralScan } from "@novaclaw/core/visceral/scan"
import { VisceralSound } from "@novaclaw/core/visceral/sound"
import { VisceralSoundFile } from "@novaclaw/core/visceral/sound-file"
import { canonical } from "./lib/outcome"

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-sound-"))
const SOUNDS = path.join(ROOT, "sounds")
const PROJECT = path.join(ROOT, "project")
fs.mkdirSync(path.join(PROJECT, "media"), { recursive: true })
fs.writeFileSync(path.join(PROJECT, "media", "track one.mp3"), "ID3")
fs.writeFileSync(path.join(PROJECT, "notes.txt"), "words")
afterAll(() => fs.rmSync(ROOT, { recursive: true, force: true }))

const definitions = Visceral.enabled({ ...Visceral.NONE, sound: true })
const arity = Visceral.arityOf(definitions)

const played: string[] = []
const host: Visceral.Host = {
  showEmotion: () => Effect.void,
  react: () => Effect.succeed("reacted"),
  touch: () => Effect.void,
  act: () => Effect.void,
  evaluate: () => Effect.succeed({ value: "" }),
  sound: (file) =>
    Effect.sync(() => {
      const found = VisceralSoundFile.find(file, PROJECT, SOUNDS)
      if ("problem" in found) return Visceral.failed(found.problem)
      played.push(found.path)
      return Visceral.SUCCESS
    }),
}

const answer = (written: string) => {
  const [call] = VisceralScan.calls(written, arity)
  if (call === undefined) throw new Error(`not a visceral: ${written}`)
  return Effect.runSync(Visceral.run(definitions, call, host))
}

describe("~sound~ plays a file to the person", () => {
  test("a default sound is a real wav, made once and reused", () => {
    expect(canonical(answer("~sound alarm~"))).toBe(" Success.")
    const alarm = path.join(SOUNDS, "alarm.wav")
    expect(played.at(-1)).toBe(alarm)
    const bytes = fs.readFileSync(alarm)
    expect(bytes.subarray(0, 4).toString("ascii")).toBe("RIFF")
    expect(bytes.subarray(8, 12).toString("ascii")).toBe("WAVE")
    expect(bytes.length).toBeGreaterThan(44 + 22050 * 2 * 3)
    const made = fs.statSync(alarm).mtimeMs
    expect(canonical(answer("~sound ALARM.wav~"))).toBe(" Success.")
    expect(fs.statSync(alarm).mtimeMs).toBe(made)
  })

  test("the alarm is loud and every default sound is audible", () => {
    const peak = (samples: Float32Array) => samples.reduce((top, sample) => Math.max(top, Math.abs(sample)), 0)
    const alarm = VisceralSound.DEFAULTS.find((sound) => sound.name === "alarm")!
    expect(peak(alarm.samples())).toBeGreaterThan(0.8)
    for (const sound of VisceralSound.DEFAULTS) expect(peak(sound.samples())).toBeGreaterThan(0.2)
  })

  test("every default sound fades to silence instead of being cut off", () => {
    for (const sound of VisceralSound.DEFAULTS) {
      const samples = sound.samples()
      const tail = samples.subarray(samples.length - Math.round(22050 * 0.01))
      expect(tail.reduce((top, sample) => Math.max(top, Math.abs(sample)), 0), sound.name).toBeLessThan(0.005)
    }
  })

  test("a default sound left by an older build is made anew", () => {
    const chime = path.join(SOUNDS, "chime.wav")
    fs.mkdirSync(SOUNDS, { recursive: true })
    fs.writeFileSync(chime, "RIFF stale")
    expect(canonical(answer("~sound chime~"))).toBe(" Success.")
    expect(fs.readFileSync(chime).length).toBeGreaterThan(44 + 22050)
  })

  test("a file of its own plays from the project folder, a path with spaces in backticks", () => {
    expect(canonical(answer("~sound `media/track one.mp3`~"))).toBe(" Success.")
    expect(played.at(-1)).toBe(path.join(PROJECT, "media", "track one.mp3"))
    expect(canonical(answer(`~sound \`${path.join(PROJECT, "media", "track one.mp3")}\`~`))).toBe(" Success.")
  })

  test("no file, a missing file or a file that is not audio fails and offers the default sounds", () => {
    const offered = (text: string) => {
      expect(canonical(text).startsWith(" Failed: ")).toBeTrue()
      expect(text).toContain("alarm (loud, to wake or call someone)")
      for (const sound of VisceralSound.DEFAULTS) expect(text).toContain(sound.name)
      expect(text.endsWith(".")).toBeTrue()
    }
    offered(answer("~sound~"))
    const missing = answer("~sound gone.mp3~")
    offered(missing)
    expect(missing).toContain("`gone.mp3`")
    const words = answer("~sound notes.txt~")
    offered(words)
    expect(words).toContain("`notes.txt` is not a sound")
  })

  test("the outcomes are the ones the trainer masks as harness-written", () => {
    const outcome = new RegExp(Visceral.OUTCOME)
    expect(outcome.test(`~sound alarm~${answer("~sound alarm~")}`)).toBeTrue()
    expect(outcome.test(`~sound~${answer("~sound~")}`)).toBeTrue()
  })

  test("the prompt names the default sounds and says it plays with voice off", () => {
    const sound = definitions.find((definition) => definition.name === "sound")!
    expect(sound.about).toContain("even with your voice off")
    expect(sound.about).toContain(VisceralSound.DEFAULT_LIST)
  })
})
