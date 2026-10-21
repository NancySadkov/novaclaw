import { afterEach, describe, expect, mock, test } from "bun:test"
import { createRoot } from "solid-js"
import * as sound from "@/utils/sound"


const realPlaySoundById = sound.playSoundById

let armed = false
const played: string[] = []

mock.module("@/utils/sound", () => ({
  ...sound,
  playSoundById: (id: string | undefined) => {
    if (!armed) return realPlaySoundById(id)
    played.push(id ?? "none")
    return Promise.resolve(() => {})
  },
}))

const { createDemoSound } = await import("@/components/settings-v2/appearance")

afterEach(() => {
  armed = false
  played.length = 0
})

const past = () => new Promise((resolve) => setTimeout(resolve, 220))

describe("the sound demo's lifetime", () => {
  test("disposing the owner inside the debounce window cancels the demo", async () => {
    armed = true
    let demo!: ReturnType<typeof createDemoSound>
    const dispose = createRoot((disposeRoot) => {
      demo = createDemoSound()
      return disposeRoot
    })

    demo.play("alert-01")
    dispose()
    await past()

    expect(played).toEqual([])
  })

  test("the control: the same demo DOES play while its owner is alive", async () => {
    armed = true
    const dispose = createRoot((disposeRoot) => {
      createDemoSound().play("alert-01")
      return disposeRoot
    })

    await past()
    expect(played).toEqual(["alert-01"])
    dispose()
  })

  test("a second hover replaces the first demo rather than stacking one on it", async () => {
    armed = true
    const dispose = createRoot((disposeRoot) => {
      const demo = createDemoSound()
      demo.play("alert-01")
      demo.play("alert-02")
      return disposeRoot
    })

    await past()
    expect(played).toEqual(["alert-02"])
    dispose()
  })
})
