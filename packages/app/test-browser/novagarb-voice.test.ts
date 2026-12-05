import { describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import {
  createReplyVoice,
  emotionFor,
  firstSoundAt,
  mayVoice,
  newSpeech,
  replyText,
  writtenAt,
  writtenSoFar,
  type Playback,
  type SpeechCursor,
} from "@/utils/reply-voice"
import { EXIT_PART } from "@novaclaw/session-ui/v2/answer-text"
import { MicrophoneError, createVoiceRecorder, microphoneFailure, recordingName } from "@/utils/voice-recorder"
import { readSpeech, novaGarbCan, type NovaGarbStatus } from "@/utils/novagarb-api"

const assistant = (id: string, text: string, completed?: number) => ({
  id,
  type: "assistant",
  content: [
    { type: "reasoning", text: "thinking it over" },
    { type: "text", text },
  ],
  time: { created: 1, ...(completed === undefined ? {} : { completed }) },
})
const user = (id: string) => ({ id, type: "user", text: "hello" })

describe("what is spoken, and when", () => {
  const streaming = (id: string, parts: { type: string; id?: string; text?: string; name?: string }[], completed?: number) => ({
    id,
    type: "assistant",
    content: parts,
    time: { created: 200, ...(completed === undefined ? {} : { completed }) },
  })
  const said = (chunks: readonly { text: string }[]) => chunks.filter((chunk) => chunk.text !== "").map((chunk) => chunk.text)

  test("only the answer text, never the reasoning", () => {
    expect(replyText(assistant("a", "The build is green."))).toBe("The build is green.")
    const cursor: SpeechCursor = new Map()
    const message = streaming("a1", [{ type: "reasoning", text: "Let me think. Hard." }, { type: "text", text: "Done." }], 300)
    expect(said(newSpeech([message], 100, cursor))).toEqual(["Done."])
  })

  test("🔴 each sentence is spoken as soon as it is written, once", () => {
    const cursor: SpeechCursor = new Map()
    const at = (text: string, completed?: number) => [user("u1"), streaming("a1", [{ type: "text", text }], completed)]
    expect(said(newSpeech(at("Hello the"), 100, cursor))).toEqual([])
    expect(said(newSpeech(at("Hello there. How ar"), 100, cursor))).toEqual(["Hello there."])
    expect(said(newSpeech(at("Hello there. How ar"), 100, cursor))).toEqual([])
    expect(said(newSpeech(at("Hello there. How are you? I am"), 100, cursor))).toEqual(["How are you?"])
    expect(said(newSpeech(at("Hello there. How are you? I am fine"), 100, cursor))).toEqual([])
    expect(said(newSpeech(at("Hello there. How are you? I am fine", 300), 100, cursor))).toEqual(["I am fine"])
    expect(said(newSpeech(at("Hello there. How are you? I am fine", 300), 100, cursor))).toEqual([])
  })

  test("🔴 a tool call or new thinking after the text speaks what was written so far", () => {
    const cursor: SpeechCursor = new Map()
    const writing = streaming("a1", [{ type: "text", text: "Let me check the logs" }])
    expect(said(newSpeech([writing], 100, cursor))).toEqual([])
    const calling = streaming("a1", [{ type: "text", text: "Let me check the logs" }, { type: "tool", name: "read" }])
    expect(said(newSpeech([calling], 100, cursor))).toEqual(["Let me check the logs"])
    const thinking = streaming("a2", [{ type: "text", text: "Found it" }, { type: "reasoning", text: "hmm" }])
    expect(said(newSpeech([calling, thinking], 100, cursor))).toEqual(["Found it"])
  })

  test("🔴 an ~emotion~ or a feeling arriving mid-reply never makes the voice read word by word", () => {
    const cursor: SpeechCursor = new Map()
    const asides = [
      { type: "reasoning", id: "visceral-0", text: "~emotion happy~" },
      { type: "reasoning", id: "felt-0", text: "I feel clear joy... I" },
    ]
    const at = (text: string, completed?: number) =>
      streaming("a1", [{ type: "text", id: "text-0", text }, ...asides], completed)
    const heard: string[] = []
    for (const text of ["Oh", "Oh hi", "Oh hi Nancy", "Oh hi Nancy, it is", "Oh hi Nancy, it is good. I", "Oh hi Nancy, it is good. I missed", "Oh hi Nancy, it is good. I missed you"])
      heard.push(...said(newSpeech([at(text)], 100, cursor)))
    expect(heard).toEqual(["Oh hi Nancy, it is good."])
    expect(said(newSpeech([at("Oh hi Nancy, it is good. I missed you", 300)], 100, cursor))).toEqual(["I missed you"])
  })

  test("🔴 a later reply part waits behind an unfinished sentence, so the order is never scrambled", () => {
    const cursor: SpeechCursor = new Map()
    const parts = (completed?: number) =>
      streaming(
        "a1",
        [
          { type: "text", id: "text-0", text: "First one. And then" },
          { type: "reasoning", id: "visceral-0", text: "~react 👍~" },
          { type: "text", id: "text-1", text: "Second one. " },
        ],
        completed,
      )
    expect(said(newSpeech([parts()], 100, cursor))).toEqual(["First one.", "And then", "Second one."])
  })

  test("🔴 every reply of a turn is spoken, not only the last one", () => {
    const cursor: SpeechCursor = new Map()
    const turn = [
      user("u1"),
      streaming("a1", [{ type: "text", text: "First I will look." }, { type: "tool", name: "read" }], 210),
      streaming("a2", [{ type: "text", text: "Then I will fix it." }, { type: "tool", name: "edit" }], 220),
      streaming("a3", [{ type: "text", text: "All done." }], 230),
    ]
    expect(said(newSpeech(turn, 100, cursor))).toEqual(["First I will look.", "Then I will fix it.", "All done."])
  })

  test("a reply handed over through exit is spoken once the exit is accepted", () => {
    const cursor: SpeechCursor = new Map()
    const working = streaming("a9", [{ type: "reasoning", text: "thinking" }, { type: "tool", name: "exit" }], 250)
    expect(said(newSpeech([working], 100, cursor))).toEqual([])
    const accepted = { ...working, acceptedExit: { result: " The report is ready. " } }
    expect(said(newSpeech([accepted], 100, cursor))).toEqual(["The report is ready."])
    expect(said(newSpeech([accepted], 100, cursor))).toEqual([])
    expect(replyText({ ...assistant("a", "Written answer."), acceptedExit: { result: "exit result" } })).toBe("Written answer.")
  })

  test("🔴 an exit after narration and tools is spoken, revealed under its own part", () => {
    const cursor: SpeechCursor = new Map()
    const narrated = streaming(
      "a8",
      [{ type: "text", text: "Re-running the step. " }, { type: "tool", name: "read" }, { type: "tool", name: "exit" }],
      250,
    )
    expect(said(newSpeech([narrated], 100, cursor))).toEqual(["Re-running the step."])
    const accepted = { ...narrated, acceptedExit: { result: "Checked again. Nothing changed." } }
    const chunks = newSpeech([accepted], 100, cursor)
    expect(said(chunks)).toEqual(["Checked again.", "Nothing changed."])
    expect(chunks.every((chunk) => chunk.part === EXIT_PART)).toBe(true)
    const answered = { ...streaming("a7", [{ type: "tool", name: "exit" }, { type: "text", text: "Done." }], 250), acceptedExit: { result: "x" } }
    expect(said(newSpeech([answered], 100, new Map()))).toEqual(["Done."])
  })

  test("🔴 a reply whose time arrives as an ISO string counts as written when it was", () => {
    const cursor: SpeechCursor = new Map()
    const iso = { ...streaming("a1", [{ type: "text", text: "Fresh. " }], 300), time: { created: new Date(500).toISOString(), completed: 600 } }
    expect(said(newSpeech([iso], 100, cursor))).toEqual(["Fresh."])
    const old = { ...streaming("a0", [{ type: "text", text: "Old. " }], 60), time: { created: new Date(50).toISOString(), completed: 60 } }
    expect(said(newSpeech([old], 100, new Map()))).toEqual([])
    expect(writtenAt(iso)).toBe(500)
  })

  test("nothing that was on screen when the chat opened, and nothing without words", () => {
    const cursor: SpeechCursor = new Map()
    const old = { ...streaming("a0", [{ type: "text", text: "Old answer." }], 60), time: { created: 50, completed: 60 } }
    expect(said(newSpeech([old], 100, cursor))).toEqual([])
    expect(said(newSpeech([streaming("a1", [{ type: "text", text: "   \n---\n" }], 300)], 100, new Map()))).toEqual([])
  })

  test("a code block is never cut in the middle", () => {
    const text = "Run this.\n```sh\nnpm test.\nnpm run build. "
    expect(text.slice(0, writtenSoFar(text, 0))).toBe("Run this.\n")
    const closed = text + "\n```\nThen wait. "
    expect(closed.slice(0, writtenSoFar(closed, 0))).toBe(closed.trimEnd())
  })

  test("a flushed stretch of text is spoken one sentence at a time", () => {
    const whole = streaming("a1", [{ type: "text", text: "One. Two! Three?" }], 300)
    expect(said(newSpeech([whole], 100, new Map()))).toEqual(["One.", "Two!", "Three?"])
  })

  test("🔴 a sentence is spoken in its own emotion; before that is read, in the reply's or the previous reply's", () => {
    const earlier = { ...streaming("a0", [{ type: "text", text: "Old." }], 60), emotion: "tender" }
    const writing = streaming("a1", [{ type: "text", text: "We won the grant! More" }])
    expect(emotionFor([earlier, writing], "a1", "We won the grant!")).toBe("tender")
    const read = {
      ...streaming("a1", [{ type: "text", text: "We won the grant! Sadly Tom is leaving." }], 300),
      emotion: "sad",
      emotions: [
        { text: "We won the grant!", emotion: "excited" },
        { text: "Sadly Tom is leaving.", emotion: "sad" },
      ],
    }
    expect(emotionFor([earlier, read], "a1", "We won the grant!")).toBe("excited")
    expect(emotionFor([earlier, read], "a1", "Sadly Tom is leaving.")).toBe("sad")
    expect(emotionFor([earlier, read], "a1", "A sentence nobody judged.")).toBe("sad")
    expect(emotionFor([writing], "a1", "We won the grant!")).toBeUndefined()
  })
})

describe("who is heard", () => {
  const looking = { voice: true, always: false, tabOpen: true, windowOnScreen: true }

  test("🔴 a colleague is heard only while its tab is open and the window is in front", () => {
    expect(mayVoice(looking)).toBe(true)
    expect(mayVoice({ ...looking, tabOpen: false })).toBe(false)
    expect(mayVoice({ ...looking, windowOnScreen: false })).toBe(false)
  })

  test("Always heard overrides both, and no voice setting means silence", () => {
    expect(mayVoice({ voice: true, always: true, tabOpen: false, windowOnScreen: false })).toBe(true)
    expect(mayVoice({ voice: false, always: true, tabOpen: true, windowOnScreen: true })).toBe(false)
  })
})

describe("reading a reply aloud", () => {
  const rig = () => {
    const played: Blob[] = []
    const stopped: number[] = []
    const ends: (() => void)[] = []
    const hears: (() => void)[] = []
    const requests: { text: string; voice?: string; emotion?: string; style?: string; signal: AbortSignal }[] = []
    const errors: unknown[] = []
    let fail = false
    const voice = createRoot(() =>
      createReplyVoice({
        speak: async (request, signal) => {
          const text = request.text
          requests.push({ ...request, signal })
          if (fail) throw new Error("The audio node is not running.")
          return new Blob([text])
        },
        play: (audio): Playback => {
          const index = played.push(audio) - 1
          return {
            stop: () => stopped.push(index),
            audible: new Promise<void>((resolve) => {
              hears[index] = resolve
            }),
            ended: new Promise<void>((resolve) => {
              ends[index] = resolve
            }),
          }
        },
        onError: (error) => errors.push(error),
      }),
    )
    return { voice, played, stopped, ends, hears, requests, errors, failNext: () => (fail = true) }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  test("🔴 a sentence is shown when its sound is heard, not when it is asked to play", async () => {
    const r = rig()
    const started: string[] = []
    void r.voice.enqueue("a1", "Rain falls.", { started: () => started.push("rain") })
    await settle()
    expect(r.played.length).toBe(1)
    expect(started).toEqual([])
    r.hears[0]!()
    await settle()
    expect(started).toEqual(["rain"])
    r.ends[0]!()
  })

  test("🔴 stopping one session's voice leaves another session reading aloud", async () => {
    const r = rig()
    const dropped: string[] = []
    void r.voice.enqueue("a1", "Rain falls.", { group: "s1", dropped: () => dropped.push("s1") })
    void r.voice.enqueue("b1", "Snow falls.", { group: "s2", dropped: () => dropped.push("s2") })
    await settle()
    expect(r.played.length, "the first session is the one playing").toBe(1)
    r.voice.stop("s2")
    await settle()
    expect(dropped, "only the cleared chat's sentence is dropped").toEqual(["s2"])
    expect(r.stopped, "what is playing keeps playing").toEqual([])
    r.voice.stop()
    await settle()
    expect(dropped, "stopping the rest takes the playing sentence too").toEqual(["s2", "s1"])
    expect(r.stopped).toEqual([0])
  })

  test("the first sound of a clip is found past its leading silence", () => {    const quiet = new Float32Array(100)
    const voiced = new Float32Array(100)
    voiced[50] = 0.5
    expect(firstSoundAt([quiet, voiced], 100)).toBe(0.5)
    expect(firstSoundAt([quiet], 100)).toBe(0)
  })

  test("says which reply is being read, and clears it when the sound ends", async () => {
    const r = rig()
    const done = r.voice.say("a1", "hello", { voice: "Bella" })
    expect(r.voice.speaking()).toBe("a1")
    await settle()
    expect(r.requests[0]).toMatchObject({ text: "hello", voice: "Bella" })
    expect(r.played.length).toBe(1)
    r.ends[0]!()
    await done
    expect(r.voice.speaking()).toBeUndefined()
  })

  test("a second click on the same reply stops it; another reply takes over", async () => {
    const r = rig()
    r.voice.toggle("a1", "one")
    await settle()
    r.voice.toggle("a1", "one")
    expect(r.stopped).toEqual([0])
    expect(r.voice.speaking()).toBeUndefined()

    r.voice.toggle("a1", "one")
    await settle()
    r.voice.toggle("a2", "two")
    expect(r.voice.speaking()).toBe("a2")
    expect(r.stopped).toEqual([0, 1])
    await settle()
    expect(r.played.length).toBe(3)
  })

  test("a reply stopped while its speech is still being made is never played", async () => {
    const r = rig()
    r.voice.toggle("a1", "one")
    r.voice.stop()
    await settle()
    expect(r.requests[0]!.signal.aborted).toBe(true)
    expect(r.played.length).toBe(0)
    expect(r.errors).toEqual([])
  })

  test("a failure is reported once and leaves nothing marked as speaking", async () => {
    const r = rig()
    r.failNext()
    await r.voice.say("a1", "hello")
    expect(r.errors.length).toBe(1)
    expect((r.errors[0] as Error).message).toBe("The audio node is not running.")
    expect(r.voice.speaking()).toBeUndefined()
  })

  test("🔴 queued sentences are all spoken, in order, and each asks for its emotion when its own audio is made", async () => {
    const r = rig()
    let mood = "calm"
    void r.voice.enqueue("a1", "One.", { emotion: () => mood })
    await settle()
    expect(r.requests.map((request) => request.emotion)).toEqual(["calm"])
    mood = "joyful"
    void r.voice.enqueue("a1", "Two.", { emotion: () => mood })
    const last = r.voice.enqueue("a2", "Three.", { emotion: () => mood })
    await settle()
    expect(r.requests.map((request) => request.text)).toEqual(["One.", "Two.", "Three."])
    expect(r.requests.map((request) => request.emotion)).toEqual(["calm", "joyful", "joyful"])
    expect(r.played.length, "audio is prepared ahead, but only one sentence plays at a time").toBe(1)
    expect(r.voice.speaking()).toBe("a1")
    r.ends[0]!()
    await settle()
    expect(r.played.length).toBe(2)
    r.ends[1]!()
    await settle()
    expect(r.voice.speaking()).toBe("a2")
    r.ends[2]!()
    await last
    expect(r.played.length).toBe(3)
    expect(r.stopped).toEqual([])
    expect(r.voice.speaking()).toBeUndefined()
  })

  test("one sentence failing is reported and the next is still spoken", async () => {
    const r = rig()
    r.failNext()
    void r.voice.enqueue("a1", "Lost.")
    await settle()
    expect(r.errors.length).toBe(1)
    expect(r.voice.speaking()).toBeUndefined()
  })
})

describe("recording a spoken message", () => {
  class FakeRecorder {
    static isTypeSupported = (type: string) => type === "audio/ogg;codecs=opus"
    mimeType: string
    ondataavailable: ((event: { data: Blob }) => void) | null = null
    onstop: (() => void) | null = null
    constructor(
      readonly stream: unknown,
      options?: { mimeType?: string },
    ) {
      this.mimeType = options?.mimeType ?? ""
    }
    start() {}
    stop() {
      this.ondataavailable?.({ data: new Blob(["sound"]) })
      this.onstop?.()
    }
  }
  const stream = () => {
    const tracks = [
      {
        stopped: false,
        stop() {
          this.stopped = true
        },
      },
    ]
    return { tracks, stream: { getTracks: () => tracks } as unknown as MediaStream }
  }

  test("records in a format the browser offers, names the file after it, and lets the microphone go", async () => {
    const held = stream()
    let clock = 1_000
    const recorder = createVoiceRecorder({
      getUserMedia: async () => held.stream,
      Recorder: FakeRecorder as unknown as typeof MediaRecorder,
      now: () => clock,
    })
    await recorder.start()
    expect(recorder.active()).toBe(true)
    clock += 2_500
    const recording = await recorder.stop()
    expect(recording).toMatchObject({ name: "speech.ogg", seconds: 2.5 })
    expect(await recording!.blob.text()).toBe("sound")
    expect(held.tracks[0]!.stopped).toBe(true)
    expect(recorder.active()).toBe(false)
    expect(await recorder.stop()).toBeUndefined()
  })

  test("a blocked or missing microphone is named, not thrown as a browser error", async () => {
    const named = (name: string) => Object.assign(new Error("x"), { name })
    expect(microphoneFailure(named("NotAllowedError"))).toBe("blocked")
    expect(microphoneFailure(named("NotFoundError"))).toBe("missing")
    expect(microphoneFailure(new Error("x"))).toBe("unsupported")
    const blocked = createVoiceRecorder({
      getUserMedia: async () => {
        throw named("NotAllowedError")
      },
      Recorder: FakeRecorder as unknown as typeof MediaRecorder,
    })
    const failure = await blocked.start().catch((error) => error)
    expect(failure).toBeInstanceOf(MicrophoneError)
    expect((failure as MicrophoneError).failure).toBe("blocked")
    expect(blocked.active()).toBe(false)
    expect(recordingName("audio/mp4")).toBe("speech.m4a")
    expect(recordingName("audio/webm;codecs=opus")).toBe("speech.webm")
  })
})

describe("the speech NovaClaw receives for a reply", () => {
  test("is a WAV to play, and an empty answer is an error, never a silent success", async () => {
    const audio = await readSpeech(new Response(new Uint8Array([82, 73, 70, 70])))
    expect(audio.type).toBe("audio/wav")
    expect(audio.size).toBe(4)
    expect(await readSpeech(new Response(new Uint8Array())).catch((error: Error) => error.message)).toBe(
      "NovaGarb returned no sound for this text.",
    )
  })
})

describe("what the app shows of NovaGarb", () => {
  const status = (state: NovaGarbStatus["state"], transcribe: boolean): NovaGarbStatus => ({
    state,
    capabilities: { transcribe: { ready: transcribe }, speak: { ready: false, reason: "The audio node is not running." } },
    voices: [],
  })
  test("an ability counts only while NovaGarb is connected and that ability is ready", () => {
    expect(novaGarbCan(status("connected", true), "transcribe")).toBe(true)
    expect(novaGarbCan(status("connected", true), "speak")).toBe(false)
    expect(novaGarbCan(status("connected", true), "music")).toBe(false)
    expect(novaGarbCan(status("unavailable", true), "transcribe")).toBe(false)
    expect(novaGarbCan(status("off", true), "transcribe")).toBe(false)
    expect(novaGarbCan(undefined, "transcribe")).toBe(false)
  })

})
