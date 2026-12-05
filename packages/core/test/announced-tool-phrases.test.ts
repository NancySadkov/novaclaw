import { describe, expect, test } from "bun:test"
import { AnnouncedTool } from "@novaclaw/core/announced-tool"
import { NudgeDefinition } from "@novaclaw/core/nudge-definition"
import { Nudge } from "@novaclaw/core/nudge"
import type { ConfigNudge } from "@novaclaw/core/config/nudge"

const fires = (text: string) => AnnouncedTool.announces(text) !== undefined

describe("a reply that only promises a tool call is caught in every shipped language", () => {
  test("English: the reported forms, curly apostrophes and a trailing colon", () => {
    for (const text of [
      "I'll start by calling write to create the file.",
      "I will now run the build.",
      "Let me read the config first.",
      "I'm going to use bash to check.",
      "I'll proceed to edit the file.",
      "I’ll call read now.",
      "The folder has 400 files. Let me open the first one.",
      "First, let me get a complete listing of all files in the folder:",
    ])
      expect(fires(text), text).toBe(true)
  })

  test("Chinese, French, Spanish and Russian", () => {
    for (const text of [
      "好的，让我先查看一下配置文件。",
      "我现在调用 read 工具读取文件",
      "接下来我将运行测试。",
      "Je vais lire le fichier de configuration.",
      "D'abord, laissez-moi vérifier le dossier.",
      "Voy a ejecutar las pruebas ahora.",
      "Primero, déjame revisar el archivo.",
      "Сейчас я запущу сборку.",
      "Сначала проверю конфигурацию.",
    ])
      expect(fires(text), text).toBe(true)
  })
})

describe("NEGATIVE CONTROLS: a finished answer is not steered", () => {
  test("past tense, advice to the user, questions and plain statements", () => {
    for (const text of [
      "I called write and the file now exists.",
      "I read the config and it looks correct.",
      "You should run the build yourself, then tell me the output.",
      "To fix this, edit the config and restart.",
      "The config sets the port to 4096 and enables WAL mode.",
      "Which of the two folders did you mean?",
      "Let me know if you need anything else.",
      "I'll explain what I found. The folder holds 400 icons, and every one is 256x256 pixels.",
      "我已经读取了文件，配置是正确的。",
      "J'ai lu le fichier et tout est correct.",
      "He leído el archivo y todo está bien.",
      "Я прочитал файл, всё в порядке.",
      "",
    ])
      expect(fires(text), text).toBe(false)
  })
})

describe("the phrases belong to the nudge, so a colleague can change them", () => {
  const builtin = NudgeDefinition.defaults().find((item) => item.id === NudgeDefinition.ANNOUNCED_TOOL_ID)!
  const event = (text: string): Nudge.Event => ({ type: "announced-tool", id: "a", text })
  const withPhrases = (phrases?: readonly string[]): ConfigNudge.Info =>
    ({ ...builtin, hook: phrases === undefined ? { type: "announced-tool" } : { type: "announced-tool", phrases: [...phrases] } }) as never

  test("the shipped nudge carries its phrases in its own hook", () => {
    expect(builtin.hook).toEqual({ type: "announced-tool", phrases: [...AnnouncedTool.DEFAULT_PHRASES] })
    expect(Nudge.matches(builtin as never, event("Let me read the file."))).toBe(true)
  })

  test("an added phrase in another language fires, and removing a language silences it", () => {
    const german = "(?:^|[.!?]\\s|\\n)\\s*(?:ich werde|lass mich)\\s[^.!?\\n]*[.!?]?\\s*$"
    expect(Nudge.matches(withPhrases(AnnouncedTool.DEFAULT_PHRASES), event("Ich werde die Datei lesen."))).toBe(false)
    expect(Nudge.matches(withPhrases([...AnnouncedTool.DEFAULT_PHRASES, german]), event("Ich werde die Datei lesen."))).toBe(true)
    expect(Nudge.matches(withPhrases([":\\s*$"]), event("Сейчас я запущу сборку."))).toBe(false)
  })

  test("a nudge stored before phrases existed uses the shipped list; a broken pattern is skipped, not fatal", () => {
    expect(Nudge.matches(withPhrases(undefined), event("Voy a ejecutar las pruebas."))).toBe(true)
    expect(AnnouncedTool.invalidPhrases(["(unclosed", "ok"])).toEqual(["(unclosed"])
    expect(Nudge.matches(withPhrases(["(unclosed", "lire"]), event("Je vais lire."))).toBe(true)
  })
})
