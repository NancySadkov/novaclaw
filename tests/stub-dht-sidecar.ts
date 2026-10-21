#!/usr/bin/env bun

const decoder = new TextDecoder()
let buffer = ""

const PEERS = (process.env["STUB_DHT_PEERS"] ?? "").split(",").filter((entry) => entry !== "")

const REFUSE = process.env["STUB_DHT_REFUSE"] === "1"

for await (const chunk of Bun.stdin.stream()) {
  buffer += decoder.decode(chunk)
  for (;;) {
    const at = buffer.indexOf(String.fromCharCode(10))
    if (at < 0) break
    const line = buffer.slice(0, at)
    buffer = buffer.slice(at + 1)
    if (line.trim() === "") continue

    let request: { op?: string } = {}
    try {
      request = JSON.parse(line) as { op?: string }
    } catch {
      // A malformed line is ANSWERED, not fatal — the real sidecar does the same, because the
      // parent is entitled to one reply per line or it waits forever for one that never comes.
    }

    if (request.op === "announce") console.log(JSON.stringify({ announced: !REFUSE }))
    else if (request.op === "find") console.log(JSON.stringify({ peers: PEERS }))
    else console.log(JSON.stringify({ table: PEERS.length, mode: "client" }))
  }
}
