
export interface ProbeOptions {
  readonly port: number
  readonly agent: string
  readonly timeoutMs?: number
  readonly log?: (line: string) => void
}

const officerCard = (agent: string) => `[data-officer-id="${agent}"]`

const cdp = (port: number, path: string) => `http://127.0.0.1:${port}${path}`

async function findPage(port: number): Promise<{ id: string; webSocketDebuggerUrl: string } | undefined> {
  const response = await fetch(cdp(port, "/json/list"))
  const targets = (await response.json()) as { type: string; url: string; id: string; webSocketDebuggerUrl: string }[]
  return targets.find((target) => target.type === "page" && target.webSocketDebuggerUrl)
}

function evaluate(socket: WebSocket, expression: string, id: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const onMessage = (event: MessageEvent) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: unknown }
      if (message.id !== id) return
      socket.removeEventListener("message", onMessage)
      if (message.error) reject(new Error(JSON.stringify(message.error)))
      else resolve((message.result as { result?: { value?: unknown } } | undefined)?.result?.value)
    }
    socket.addEventListener("message", onMessage)
    socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true } }))
  })
}

function clickSelector(socket: WebSocket, selector: string, id: number): Promise<boolean> {
  const expression = `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.scrollIntoView({ block: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`
  return new Promise((resolve, reject) => {
    const onMessage = (event: MessageEvent) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown }
      if (message.id !== id) return
      socket.removeEventListener("message", onMessage)
      const box = (message.result as { result?: { value?: { x: number; y: number; w: number } } } | undefined)
        ?.result?.value
      if (!box || box.w === 0) return resolve(false)
      const base = { x: box.x, y: box.y, button: "left" as const, clickCount: 1 }
      socket.send(JSON.stringify({ id: id + 1000, method: "Input.dispatchMouseEvent", params: { ...base, type: "mousePressed" } }))
      socket.send(JSON.stringify({ id: id + 2000, method: "Input.dispatchMouseEvent", params: { ...base, type: "mouseReleased" } }))
      resolve(true)
    }
    socket.addEventListener("message", onMessage)
    socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true } }))
  })
}

export interface ProbeResult {
  readonly pass: boolean
  readonly agent: string
  readonly hadOpenTab: boolean
  readonly clicked: boolean
  readonly answeredAfter: boolean
  readonly browserAlive: boolean
  readonly notes: readonly string[]
}

async function browserAnswers(port: number, timeoutMs: number): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(cdp(port, "/json/version"), { signal: controller.signal })
    return response.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

export async function runOfficerOpenProbe(options: ProbeOptions): Promise<ProbeResult> {
  const log = options.log ?? (() => {})
  const notes: string[] = []
  const page = await findPage(options.port)
  if (!page) {
    return {
      pass: false,
      agent: options.agent,
      hadOpenTab: false,
      clicked: false,
      answeredAfter: false,
      browserAlive: await browserAnswers(options.port, 5_000),
      notes: ["no renderer page found — is the client running with --debug-port?"],
    }
  }

  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve())
    socket.addEventListener("error", () => reject(new Error("could not attach to the renderer")))
  })
  await evaluate(socket, "1", 1)

  try {
    const tabState = (await evaluate(
      socket,
      `(() => {
        const strip = document.querySelector('[data-titlebar-tab-strip]') ?? document.body;
        const text = strip.textContent ?? '';
        return { mentionsAgent: text.toLowerCase().includes(${JSON.stringify(options.agent.toLowerCase())}) };
      })()`,
      2,
    )) as { mentionsAgent: boolean }
    if (tabState?.mentionsAgent) {
      notes.push(`${options.agent} already has a tab open — this does NOT reproduce the trigger`)
    }

    await evaluate(socket, `(() => { location.hash = ''; return true })()`, 3)
    const clicked = await clickSelector(socket, officerCard(options.agent), 4)
    if (!clicked) {
      notes.push(`no card matched ${officerCard(options.agent)} — is ${options.agent} on the roster?`)
    }
    log(`clicked ${officerCard(options.agent)} -> ${clicked}`)

    const browserAlive = await browserAnswers(options.port, 5_000)
    const answeredAfter = await Promise.race([
      evaluate(socket, "1 + 1", 5).then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), options.timeoutMs ?? 15_000)),
    ])
    if (!browserAlive) notes.push("the browser process did not answer either — this is not a page-level lock")
    else if (!answeredAfter)
      notes.push(
        "browser alive but the renderer did not answer: the renderer main thread is blocked (this is the lock)",
      )

    return {
      pass: clicked && answeredAfter && !tabState?.mentionsAgent,
      agent: options.agent,
      hadOpenTab: Boolean(tabState?.mentionsAgent),
      clicked,
      answeredAfter,
      browserAlive,
      notes,
    }
  } finally {
    socket.close()
  }
}
