import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { CommunityReconcile } from "@novaclaw/core/community/reconcile"
import { CommunitySync } from "@novaclaw/core/community/sync"


const id = (n: number) => createHash("sha256").update(`message-${n}`).digest("hex")
const ids = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => id(from + i))

describe("CommunityReconcile", () => {
  test("identical logs differ in NO bucket — the common case costs one summary", () => {
    const mine = ids(0, 500)
    const theirs = [...mine].reverse()
    expect(
      CommunityReconcile.differing(CommunityReconcile.summarize(mine), CommunityReconcile.summarize(theirs)),
    ).toEqual([])
  })

  test("🔴 one message apart touches ONE bucket, not all of them", () => {
    const mine = ids(0, 500)
    const theirs = [...mine, id(999)]
    const buckets = CommunityReconcile.differing(
      CommunityReconcile.summarize(mine),
      CommunityReconcile.summarize(theirs),
    )
    expect(buckets).toHaveLength(1)
    expect(buckets[0]).toBe(CommunityReconcile.bucketOf(id(999)))
  })

  test("a full sync exchanges only the differing buckets' ids, then the gap", () => {
    const mine = ids(0, 300)
    const theirs = [...ids(0, 300), ...ids(300, 310)]

    const buckets = CommunityReconcile.differing(
      CommunityReconcile.summarize(mine),
      CommunityReconcile.summarize(theirs),
    )
    const offered = CommunityReconcile.idsIn(theirs, buckets)
    const wanted = CommunityReconcile.missing(offered, mine)

    expect(wanted.sort()).toEqual(ids(300, 310).sort())
    expect(offered.length).toBeLessThan(theirs.length / 2)
  })

  test("🔴 bucketing derives from the ID, so both sides agree without coordinating", () => {
    for (const n of [1, 42, 999, 12_345]) {
      expect(CommunityReconcile.bucketOf(id(n))).toBe(CommunityReconcile.bucketOf(id(n)))
      expect(CommunityReconcile.bucketOf(id(n))).toBeLessThan(CommunityReconcile.BUCKETS)
    }
  })

  test("🔴 mismatched bucket COUNTS are wholly different, never compared positionally", () => {
    const mine = CommunityReconcile.summarize(ids(0, 100), 64)
    const theirs = CommunityReconcile.summarize(ids(0, 100), 32)
    expect(CommunityReconcile.differing(mine, theirs)).toHaveLength(64)
  })

  test("an empty log asks for everything the peer has, and offers nothing back", () => {
    const theirs = ids(0, 50)
    const buckets = CommunityReconcile.differing(CommunityReconcile.summarize([]), CommunityReconcile.summarize(theirs))
    const wanted = CommunityReconcile.missing(CommunityReconcile.idsIn(theirs, buckets), [])
    expect(wanted.sort()).toEqual([...theirs].sort())
  })
})

describe("what one id answer may cost us (Codex P1)", () => {
  test("🔴 the answer is bounded however many ids we hold and however many buckets are asked for", () => {
    const held = ids(0, 5_000)
    const everyBucket = Array.from({ length: CommunityReconcile.BUCKETS }, (_, i) => i)
    expect(CommunityReconcile.idsIn(held, everyBucket).length, "unbounded, this is the whole table").toBe(5_000)
    expect(CommunityReconcile.answerIds(held, everyBucket).length).toBe(CommunityReconcile.MAX_IDS_PER_ANSWER)

    const absurd = Array.from({ length: 5_000 }, (_, i) => i)
    expect(CommunityReconcile.answerIds(held, absurd).length).toBe(CommunityReconcile.MAX_IDS_PER_ANSWER)
  })

  test("🔴 asking for the SAME buckets again is a livelock — why the asker chunks", () => {
    const theirs = ids(0, 3_000)
    const mine: string[] = []
    for (let round = 0; round < 3; round++) {
      const differing = CommunityReconcile.differing(
        CommunityReconcile.summarize(mine),
        CommunityReconcile.summarize(theirs),
      )
      for (const id of CommunityReconcile.answerIds(theirs, differing)) if (!mine.includes(id)) mine.push(id)
    }
    expect(mine.length, "three rounds of the naive loop buy exactly one answer").toBe(
      CommunityReconcile.MAX_IDS_PER_ANSWER,
    )
  })

  test("🔴 chunking the buckets CONVERGES — the shape the asker actually uses", () => {
    const theirs = ids(0, 3_000)
    const mine: string[] = []
    for (let round = 0; round < 20 && mine.length < theirs.length; round++) {
      const differing = CommunityReconcile.differing(
        CommunityReconcile.summarize(mine),
        CommunityReconcile.summarize(theirs),
      )
      const before = mine.length
      for (let i = 0; i < differing.length; i += CommunitySync.BUCKETS_PER_REQUEST) {
        const chunk = differing.slice(i, i + CommunitySync.BUCKETS_PER_REQUEST)
        for (const id of CommunityReconcile.answerIds(theirs, chunk)) if (!mine.includes(id)) mine.push(id)
      }
      expect(mine.length, "each round must make progress or the loop is a livelock").toBeGreaterThan(before)
    }
    expect(mine.length).toBe(theirs.length)

    const full = ids(0, 5_000)
    const widest = Math.max(
      ...Array.from(
        { length: CommunityReconcile.BUCKETS },
        (_, bucket) => CommunityReconcile.idsIn(full, [bucket]).length,
      ),
    )
    expect(widest * CommunitySync.BUCKETS_PER_REQUEST).toBeLessThan(CommunityReconcile.MAX_IDS_PER_ANSWER)
  })
})
