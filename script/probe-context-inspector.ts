
export interface ProbeOptions {
  readonly port: number
  readonly timeoutMs?: number
  readonly log?: (line: string) => void
}

const DEFAULTS = { timeoutMs: 60_000 }

export interface ProbeResult {
  readonly rendererAlive: boolean
  readonly plaqueAbsent: boolean
  readonly plaqueStringsSeen: readonly string[]
  readonly ringFound: boolean
  readonly inspectorOpened: boolean
  readonly changesListPresent: boolean
  readonly fileListPresent: boolean
  readonly inspectorCloseable: boolean
  readonly pass: boolean
  readonly failures: readonly string[]
}

const PLAQUE_STRINGS = ["See changes", "This chat needs attention.", "This chat is recovering automatically."]

export async function runProbe(options: ProbeOptions): Promise<ProbeResult> {
  const { port, timeoutMs = DEFAULTS.timeoutMs, log = () => {} } = options
  const failures: string[] = []

  const page = await findPage(port, timeoutMs)
  if (!page) {
    return {
      rendererAlive: false,
      plaqueAbsent: false,
      plaqueStringsSeen: [],
      ringFound: false,
      inspectorOpened: false,
      changesListPresent: false,
      fileListPresent: false,
      inspectorCloseable: false,
      pass: false,
      failures: ["no page target on the debugging endpoint — the client is not exposing a renderer"],
    }
  }
  log(`attached to ${page.url}`)

  const cdp = await connect(page.webSocketDebuggerUrl)
  const evaluate = async <T>(expression: string): Promise<T> => {
    const id = nextId()
    const reply = cdp.reply(id, timeoutMs)
    cdp.send({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } })
    const message = await reply
    if (message.error) throw new Error(`cdp: ${message.error.message}`)
    const result = message.result as { result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } }
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "evaluation threw")
    }
    return result.result?.value as T
  }

  const alive = await evaluate<string>("1 + 1").then(() => true).catch(() => false)
  log(`renderer answers arithmetic: ${alive}`)
  if (!alive) failures.push("the renderer did not answer Runtime.evaluate")

  const seen = await evaluate<string[]>(`(() => {
    const text = document.body?.innerText ?? ""
    const out = []
    for (const needle of ${JSON.stringify(PLAQUE_STRINGS)}) if (text.includes(needle)) out.push(needle)
    return out
  })()`)
  const plaqueAbsent = seen.length === 0
  log(`plaque strings present in the dom: ${seen.length === 0 ? "none" : seen.join(", ")}`)
  if (!plaqueAbsent) failures.push(`the plaque is still rendered: ${seen.join(", ")}`)

  const findRing = `(() => {
    for (const n of document.querySelectorAll('button,[role=button]')) {
      const label = (n.getAttribute('aria-label') ?? n.getAttribute('title') ?? '').toLowerCase()
      if (label.includes('context usage') || label.includes('context')) return true
    }
    return false
  })()`

  if (!(await evaluate<boolean>(findRing))) {
    log("not in a session yet — opening the first officer tab")
    await evaluate<boolean>(`(() => {
      const target = [...document.querySelectorAll('[aria-label],[role=tab],button')].find((n) => {
        const label = (n.getAttribute('aria-label') ?? n.innerText ?? '').trim()
        return ['Nova','Sopitis','Geryon','Xenia','Daedalus','nangl'].includes(label)
      })
      if (!target) return false
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
      return true
    })()`)
    await evaluate<boolean>(`new Promise((r) => setTimeout(() => r(true), 4000))`)
  }

  const ringFound = await evaluate<boolean>(findRing)
  log(`context indicator found in the dom: ${ringFound}`)
  if (!ringFound) failures.push("no context indicator found — the official route is not reachable")

  const clicked = await evaluate<boolean>(`(() => {
    for (const n of document.querySelectorAll('button,[role=button]')) {
      const label = (n.getAttribute('aria-label') ?? n.getAttribute('title') ?? '').toLowerCase()
      if (label.includes('context usage') || label.includes('context')) {
        n.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
        return true
      }
    }
    return false
  })()`)
  log(`clicked the context indicator: ${clicked}`)
  const opened = { opened: clicked }

  const after = await evaluate<{ opened: boolean; changes: boolean; files: boolean; closeable: boolean }>(
    `(async () => {
      const read = () => {
        const section = document.querySelector('[data-slot="context-files"]')
        const changes = !!document.querySelector('[data-slot="context-files-changes"]')
        const files = !!document.querySelector('[data-slot="context-files-all"]')
        const close = [...document.querySelectorAll("button")].find((b) => {
          const label = (b.getAttribute("aria-label") ?? b.getAttribute("title") ?? "").toLowerCase()
          return label.includes("close")
        })
        return { opened: !!section || changes || files, changes, files, closeable: !!close }
      }
      for (let attempt = 0; attempt < 40; attempt++) {
        const state = read()
        if (state.opened) return state
        await new Promise((r) => setTimeout(r, 250))
      }
      return read()
    })()`,
  )

  const inspectorOpened = after.opened
  void opened
  log(`inspector opened: ${after.opened}; changes list: ${after.changes}; file list: ${after.files}`)
  if (!after.opened) failures.push("clicking the context indicator did not open the inspector")
  if (!after.changes) failures.push("the inspector has no CHANGES list — the diff view was dropped")
  if (!after.files) failures.push("the inspector has no FILE list — the file browser was dropped")
  if (!after.closeable) failures.push("the inspector has no close affordance — the old panel's own defect")

  void inspectorOpened

  cdp.close()
  return {
    rendererAlive: alive,
    plaqueAbsent,
    plaqueStringsSeen: seen,
    ringFound,
    inspectorOpened: after.opened,
    changesListPresent: after.changes,
    fileListPresent: after.files,
    inspectorCloseable: after.closeable,
    pass: failures.length === 0,
    failures,
  }
}

async function findPage(port: number, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {
        type: string
        url: string
        webSocketDebuggerUrl: string
      }[]
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl)
      if (page) return page
    } catch {
      // the client has not opened its debugging port yet
    }
    await new Promise((r) => setTimeout(r, 400))
  }
  return undefined
}

let sequence = 0
const nextId = () => ++sequence

async function connect(url: string) {
  const socket = new WebSocket(url)
  const pending = new Map<number, (value: { id: number; result?: unknown; error?: { message: string } }) => void>()
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id: number }
    const resolve = pending.get(message.id)
    if (resolve) {
      pending.delete(message.id)
      resolve(message)
    }
  })
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve())
    socket.addEventListener("error", () => reject(new Error("cdp socket failed")))
  })
  return {
    send(payload: { id: number; method: string; params?: unknown }) {
      socket.send(JSON.stringify(payload))
    },
    reply(id: number, timeoutMs: number) {
      return new Promise<{ id: number; result?: unknown; error?: { message: string } }>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`cdp reply ${id} timed out`))
        }, timeoutMs)
        pending.set(id, (value) => {
          clearTimeout(timer)
          resolve(value)
        })
      })
    },
    close() {
      socket.close()
    },
  }
}

if (import.meta.main) {
  const port = Number(process.argv[2] ?? 9333)
  const result = await runProbe({ port, log: (line) => console.log(`  ${line}`) })
  console.log("")
  for (const [key, value] of Object.entries(result)) {
    if (key === "failures") continue
    console.log(`  ${key}: ${Array.isArray(value) ? JSON.stringify(value) : String(value)}`)
  }
  for (const failure of result.failures) console.log(`  FAIL ${failure}`)
  console.log("")
  console.log(result.pass ? "  PASS" : "  FAIL")
  process.exit(result.pass ? 0 : 1)
}
