import { describe, expect, test } from "bun:test"
import { applySteerProvenance } from "../steer-provenance"
import { CutReply } from "./cut-reply"

const user = { type: "user", text: "Tell me a story." }
const reply = (text: string, finish?: string) => ({ type: "assistant", ...(finish ? { finish } : {}), content: [{ type: "text", text }] })

describe("a reply abandoned by a worker that died mid-reply", () => {
  test("an unfinished reply stopping mid-sentence is found, with its tail", () => {
    expect(CutReply.abandoned([user, reply("…called dubstep! Now let me tell you another story, my")], 20)).toBe("ou another story, my")
  })
  test("a finished reply, a reply ending a sentence, or a newer message from the person is not abandoned", () => {
    expect(CutReply.abandoned([user, reply("half a sentence and", "stop")], 20)).toBeUndefined()
    expect(CutReply.abandoned([user, reply("That is the whole story.")], 20)).toBeUndefined()
    expect(CutReply.abandoned([reply("half a sentence and"), user], 20)).toBeUndefined()
    expect(CutReply.abandoned([user, { type: "assistant", content: [{ type: "tool" }] }], 20)).toBeUndefined()
    expect(CutReply.abandoned([], 20)).toBeUndefined()
  })
  test("an automated check after the cut reply is not the person answering it", () => {
    const check = { type: "user", text: applySteerProvenance("Still working?") }
    expect(CutReply.abandoned([user, reply("half a sentence and"), check], 20)).toBe("half a sentence and")
  })
})
