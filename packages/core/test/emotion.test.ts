import { describe, expect, test } from "bun:test"
import { Emotion } from "../src/emotion"
import { Sentence } from "../src/sentence"

describe("the emotion states an agent can be in", () => {
  test("there are 100 of them, each named once", () => {
    expect(Emotion.STATES.length).toBe(100)
    expect(new Set(Emotion.STATES.map((state) => state.id)).size).toBe(100)
    expect(Emotion.neutral.id).toBe(Emotion.NEUTRAL)
    for (const state of Emotion.STATES) {
      expect(state.valence).toBeGreaterThanOrEqual(-1)
      expect(state.valence).toBeLessThanOrEqual(1)
      expect(state.arousal).toBeGreaterThanOrEqual(0)
      expect(state.arousal).toBeLessThanOrEqual(1)
    }
  })

  test("a model is never offered a mouth shape or an adult state as a feeling", () => {
    expect(Emotion.felt.length).toBe(94)
    expect(Emotion.felt.some((state) => state.kind === "viseme" || state.adult === true)).toBe(false)
  })
})

describe("reading the model's word as a state", () => {
  test("a state is found by its id or its name, whatever the model wraps it in", () => {
    expect(Emotion.resolve("Happy.")?.id).toBe("happy")
    expect(Emotion.resolve("  **Enraged**  ")?.id).toBe("enraged")
    expect(Emotion.resolve("Eye Roll")?.id).toBe("eye-roll")
    expect(Emotion.resolve("[blue steel]")?.id).toBe("blue-steel")
    expect(Emotion.resolve('"Sad" - the news is bad')?.id).toBe("sad")
  })

  test("a word outside the list goes to the nearest feeling, never to a face someone pulls", () => {
    expect(Emotion.resolve("joy")?.family).toBe("joy")
    expect(Emotion.resolve("furious")?.family).toBe("anger")
    expect(Emotion.resolve("frustration")?.id).toBe("frustrated")
    expect(Emotion.resolve("fear")?.family).toBe("fear")
    expect(Emotion.resolve("melancholic")?.family).toBe("sadness")
    expect(Emotion.resolve("curious")?.kind).toBe("feeling")
    expect(Emotion.resolve("calm")?.kind).toBe("feeling")
  })

  test("an answer that names no feeling is no reading, never a guess", () => {
    expect(Emotion.resolve("")).toBeUndefined()
    expect(Emotion.resolve("  ...  ")).toBeUndefined()
    expect(Emotion.resolve("42")).toBeUndefined()
    expect(Emotion.resolve("purple")).toBeUndefined()
  })
})

describe("the temperature a state asks the sampler for", () => {
  const at = (id: string, options?: { calm?: number; toolsPresent?: boolean }) => Emotion.temperature(Emotion.byId(id)!, options)

  test("neutral is the calm baseline, and the baseline is the agent's own", () => {
    expect(at("neutral")).toBe(Emotion.CALM_TEMPERATURE)
    expect(at("neutral", { calm: 0.4 })).toBe(0.4)
    expect(at("content")).toBe(Emotion.CALM_TEMPERATURE)
  })

  test("🔴 frustration and boredom widen the search, focus and fear narrow it", () => {
    const calm = Emotion.CALM_TEMPERATURE
    for (const id of ["frustrated", "angry", "enraged", "bored", "ecstatic", "surprised", "happy"]) expect(at(id)).toBeGreaterThan(calm)
    for (const id of ["determined", "thinking", "terrified", "anxious", "sad", "skeptical"]) expect(at(id)).toBeLessThan(calm)
    expect(at("enraged")).toBeGreaterThan(at("grumpy"))
    expect(at("terrified")).toBeLessThan(at("worried"))
  })

  test("every state stays inside what a sampler can use, and tighter while tools are offered", () => {
    for (const state of Emotion.STATES) {
      const free = Emotion.temperature(state)
      expect(free).toBeGreaterThanOrEqual(0.2)
      expect(free).toBeLessThanOrEqual(1.2)
      expect(Emotion.temperature(state, { toolsPresent: true })).toBeLessThanOrEqual(0.9)
      expect(Emotion.temperature(state, { calm: 1.1, toolsPresent: true })).toBeLessThanOrEqual(1.2)
    }
    expect(at("enraged", { toolsPresent: true })).toBe(0.9)
  })
})

describe("the emotion of each sentence, not of the reply or the conversation", () => {
  const reply = "I'm so sorry about your dog. He had a wonderful life with you! Shall we look at the photos?"

  test("a reply is cut into the sentences that are spoken", () => {
    expect(Sentence.split(reply)).toEqual([
      "I'm so sorry about your dog.",
      "He had a wonderful life with you!",
      "Shall we look at the photos?",
    ])
    expect(Sentence.split("Version 3.5 is out. See e.g. the notes")).toEqual(["Version 3.5 is out.", "See e.g. the notes"])
    expect(Sentence.split("Run:\n```sh\nnpm test. now\n```\nDone.")).toEqual(["Run:", "```sh\nnpm test. now\n```", "Done."].filter(Sentence.hasWords))
    expect(Sentence.split("  ---  \n")).toEqual([])
  })

  test("a title, an initial and a dotted word carry their period without ending the sentence", () => {
    const dursleys = "Mr. and Mrs. Dursley, of number four, Privet Drive, were proud to say that they were perfectly normal, thank you very much."
    expect(Sentence.split(dursleys)).toEqual([dursleys])
    expect(Sentence.split("Dr. Smith met Prof. Jones at St. Mungo's. They talked.")).toEqual([
      "Dr. Smith met Prof. Jones at St. Mungo's.",
      "They talked.",
    ])
    expect(Sentence.split("J. K. Rowling wrote it. It sold well.")).toEqual(["J. K. Rowling wrote it.", "It sold well."])
    expect(Sentence.split("Call album.track or config.value at once. It works.")).toEqual([
      "Call album.track or config.value at once.",
      "It works.",
    ])
    expect(Sentence.split("Wait... What happened? Nothing.")).toEqual(["Wait...", "What happened?", "Nothing."])
  })

  test("🔴 the question names each sentence and offers the states to choose from", () => {
    const asked = Emotion.sentencesPrompt(Emotion.judged(reply))
    expect(asked).toContain("1. I'm so sorry about your dog.")
    expect(asked).toContain("3. Shall we look at the photos?")
    expect(asked).toContain("Frustrated, Happy, Disgusted")
    expect(asked).not.toContain("Speaking Ah")
    expect(asked).not.toContain("Ahegao")
    expect(asked).toContain("the state of that one sentence")
  })

  test("the answer is read line by line as state ids, and a sentence the model skipped has none", () => {
    const asked = Emotion.judged(reply)
    expect(Emotion.readSentences("1: Sad\n2. **Touched**\n3) Hopeful", asked)).toEqual([
      { text: asked[0]!, emotion: "sad" },
      { text: asked[1]!, emotion: "touched" },
      { text: asked[2]!, emotion: "hopeful" },
    ])
    expect(Emotion.readSentences("1: sad\n3: Eye Roll", asked).map((sentence) => sentence.emotion)).toEqual(["sad", "eye-roll"])
    expect(Emotion.readSentences("no idea", asked)).toEqual([])
    expect(Emotion.readSentences("Happy", ["We won!"])).toEqual([{ text: "We won!", emotion: "happy" }])
    expect(Emotion.readSentences("4. Neutral", ["Let me check."])).toEqual([{ text: "Let me check.", emotion: "neutral" }])
  })

  test("🔴 the shown emotion is one question about the last sentence, offering every felt state", () => {
    const asked = Emotion.lastSentencePrompt("What's on your mind, sweet thing?")
    expect(asked).toContain(`The last sentence in this conversation is: "What's on your mind, sweet thing?"`)
    for (const state of Emotion.felt) expect(asked).toContain(state.name)
    expect(asked).not.toContain("Ahegao")
    expect(asked).toContain("exactly one state")
    expect(asked).toContain("Do not think")
  })

  test("🔴 every question the harness asks about a feeling carries the list of states", () => {
    expect(Emotion.lastSentencePrompt("What's on your mind?")).toContain(Emotion.VOCABULARY)
    expect(Emotion.sentencesPrompt(["Come here.", "Sit close."])).toContain(Emotion.VOCABULARY)
    expect(Emotion.feltPrompt("speaking", ["Come here."])).toContain(Emotion.VOCABULARY)
  })

  test("🔴 the answer is the first listed state it names, and neutral when it names none", () => {
    expect(Emotion.pickOne("Lovestruck").id).toBe("lovestruck")
    expect(Emotion.pickOne("**Touched**, maybe hopeful").id).toBe("touched")
    expect(Emotion.pickOne("I think tender, or Content").id).toBe("content")
    expect(Emotion.pickOne("eye roll").id).toBe("eye-roll")
    expect(Emotion.pickOne("Ahegao").id).toBe("neutral")
    expect(Emotion.pickOne("").id).toBe("neutral")
    expect(Emotion.pickOne("a feeling of warmth").id).toBe("neutral")
  })

  test("🔴 pacing takes the emotion of the last sentence it heard, never of an earlier one", () => {
    const asked = ["Come here.", "Sit close.", "What's on your mind?"]
    expect(Emotion.lastFelt([{ text: "Come here.", emotion: "determined" }], asked)).toBe("neutral")
    expect(Emotion.lastFelt([{ text: "Come here.", emotion: "determined" }, { text: "What's on your mind?", emotion: "lovestruck" }], asked)).toBe("lovestruck")
  })

  test("🔴 every offered name, given back as the answer, picks its own state", () => {
    const wrong = Emotion.felt.filter((state) => Emotion.pickOne(state.name).id !== state.id).map((state) => `${state.name} -> ${Emotion.pickOne(state.name).id}`)
    expect(wrong).toEqual([])
  })

  test("a spoken sentence finds its own emotion by its text", () => {
    const judged = [
      { text: "I'm so sorry about your dog.", emotion: "sad" },
      { text: "Shall we look at the photos?", emotion: "hopeful" },
    ]
    expect(Emotion.emotionOfSentence(judged, " Shall we look at the photos? ")).toBe("hopeful")
    expect(Emotion.emotionOfSentence(judged, "Something else.")).toBeUndefined()
    expect(Emotion.emotionOfSentence(undefined, "Anything.")).toBeUndefined()
  })
})

describe("the emotion visceral", () => {
  test("🔴 its prompt line lists every state the agent may name, and only those are accepted", async () => {
    const { Visceral } = await import("../src/visceral")
    expect(Visceral.emotion.name).toBe("emotion")
    for (const state of Emotion.felt) {
      expect(Visceral.emotion.about).toContain(state.name)
      expect(Emotion.listed(state.name)?.id).toBe(state.id)
    }
    expect(Visceral.emotion.about).not.toContain("Ahegao")
    expect(Visceral.emotion.about).not.toContain("Speaking Ah")
    for (const wrong of ["Ahegao", "Speaking Ah", "affectionate", ""]) expect(Emotion.listed(wrong)).toBeUndefined()
  })
})

describe("a state the colleague names in its own words", () => {
  test("an unlisted word maps through the colleague's synonyms, then the built-in ones, then the closest mood", () => {
    expect(Emotion.expressed("Lovestruck")?.id).toBe("lovestruck")
    expect(Emotion.expressed("loving")?.id).toBe("lovestruck")
    expect(Emotion.expressed("loving", { loving: "happy" })?.id).toBe("happy")
    expect(Emotion.expressed("Heartbroken.")?.id).toBe("sobbing")
    expect(Emotion.expressed("blushing")?.id).toBe("shy")
    expect(Emotion.expressed("cheerful")?.kind).toBe("feeling")
    expect(Emotion.expressed("xyzzy")).toBeUndefined()
  })

  test("stored synonyms keep only real words pointing at listed states, never shadowing a listed name", () => {
    expect(Emotion.synonymsOf({ " Adoring ": "Lovestruck", happy: "sad", "": "happy", bad: "nope" })).toEqual({ adoring: "lovestruck" })
    expect(Emotion.synonymsOf(["x"])).toEqual({})
    for (const [word, state] of Object.entries(Emotion.DEFAULT_SYNONYMS)) {
      expect(Emotion.listed(state)?.id).toBe(state)
      expect(Emotion.listed(word)).toBeUndefined()
    }
  })
})
