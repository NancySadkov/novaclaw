import { afterEach, describe, expect, test } from "bun:test"
import { PLAYER_CLASS, playHostFile } from "@/apps/agent-file-link"
import { setInstanceFileReader } from "@/apps/instance-origin"
import { soundedOf } from "@/apps/visceral-sound"

const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

afterEach(() => {
  setInstanceFileReader(undefined)
  document.body.innerHTML = ""
})

describe("a sound a colleague played", () => {
  test("the live event names the file and whether to play it aloud", () => {
    expect(
      soundedOf({ sessionID: "ses_1", messageID: "msg_1", sound: { path: "C:/n/sounds/alarm.wav", name: "alarm.wav" }, autoplay: true }),
    ).toEqual({ sessionID: "ses_1", path: "C:/n/sounds/alarm.wav", name: "alarm.wav", autoplay: true })
    expect(soundedOf({ sessionID: "ses_1", sound: { path: "C:/n/a.mp3", name: "a.mp3" } })?.autoplay).toBe(false)
    expect(soundedOf({ sessionID: "ses_1" })).toBeUndefined()
    expect(soundedOf(undefined)).toBeUndefined()
  })

  test("its card in the chat mounts a player with Save that stays silent until pressed", async () => {
    setInstanceFileReader(async () => ({ type: "binary", content: btoa("RIFF"), encoding: "base64", mimeType: "audio/wav" }) as never)
    const label = document.createElement("span")
    document.body.appendChild(label)
    await playHostFile("C:/n/sounds/alarm.wav", label, false)
    await settle()
    const holder = label.nextElementSibling as HTMLElement
    expect(holder.classList.contains(PLAYER_CLASS)).toBe(true)
    const player = holder.querySelector("audio")!
    expect(player.controls).toBe(true)
    expect(player.autoplay).toBe(false)
    expect(holder.querySelector("button")).not.toBeNull()
  })
})
