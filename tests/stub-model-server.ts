#!/usr/bin/env bun

const port = Number(process.argv[2] ?? 4111)

const ANSWER = "I did not see it myself; two peers upriver say the bridge is standing."

const seen: { prompts: string[] } = { prompts: [] }

Bun.serve({
  port,
  idleTimeout: 30,
  async fetch(request) {
    const url = new URL(request.url)

    if (url.pathname.endsWith("/models")) {
      return Response.json({ object: "list", data: [{ id: "stub-model", object: "model" }] })
    }

    if (url.pathname.endsWith("/chat/completions")) {
      const body = (await request.json().catch(() => ({}))) as {
        messages?: Array<{ role: string; content: unknown }>
        stream?: boolean
      }
      seen.prompts.push(JSON.stringify(body.messages ?? []))

      if (body.stream === true) {
        const chunks = [
          `data: ${JSON.stringify({ id: "cmpl", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: ANSWER } }] })}\n\n`,
          `data: ${JSON.stringify({ id: "cmpl", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
          "data: [DONE]\n\n",
        ]
        return new Response(chunks.join(""), {
          headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
        })
      }

      return Response.json({
        id: "cmpl",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "stub-model",
        choices: [{ index: 0, message: { role: "assistant", content: ANSWER }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    }

    if (url.pathname === "/seen") return Response.json(seen)

    return new Response("not found", { status: 404 })
  },
})

console.log(`stub model on http://127.0.0.1:${port}/v1 — answers every completion with a fixed line`)
