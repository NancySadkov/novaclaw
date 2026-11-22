export * as BrowserPage from "./page"

import { BrowserCdp } from "./client"
import { BrowserLaunch } from "./launch"

export interface Target {
  readonly id: string
  readonly socket: string
}

export interface Element {
  readonly id: number
  readonly role: string
  readonly name: string
}

export const TEXT_LIMIT = 40_000
export const ELEMENT_LIMIT = 200

export const newTarget = async (port: number, url = "about:blank"): Promise<Target> => {
  const response = await fetch(`${BrowserLaunch.address(port)}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })
  if (!response.ok) throw new Error(`the browser refused a new tab (${response.status})`)
  const value = (await response.json()) as { id: string; webSocketDebuggerUrl: string }
  return { id: value.id, socket: value.webSocketDebuggerUrl }
}

export const closeTarget = async (port: number, id: string): Promise<void> => {
  await fetch(`${BrowserLaunch.address(port)}/json/close/${id}`).catch(() => undefined)
}

export const evaluate = async <T>(cdp: BrowserCdp.Cdp, expression: string): Promise<T> => {
  const result = await cdp.send<{
    result: { value?: T }
    exceptionDetails?: { text?: string; exception?: { description?: string } }
  }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails)
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "the page raised an error")
  return result.result.value as T
}

const ready = async (cdp: BrowserCdp.Cdp, timeoutMs: number): Promise<void> => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      if ((await evaluate<string>(cdp, "document.readyState")) === "complete") return
    } catch {
      // a navigation replaces the execution context; keep asking the new one
    }
    await Bun.sleep(150)
  }
}

export const navigate = async (cdp: BrowserCdp.Cdp, url: string): Promise<string> => {
  const result = await cdp.send<{ errorText?: string }>("Page.navigate", { url })
  if (result.errorText) throw new Error(`the page refused to load: ${result.errorText}`)
  await ready(cdp, 15_000)
  await Bun.sleep(250)
  return evaluate<string>(cdp, "document.title")
}

export const location = (cdp: BrowserCdp.Cdp): Promise<string> => evaluate<string>(cdp, "location.href")

export const text = async (cdp: BrowserCdp.Cdp): Promise<string> => {
  const value = await evaluate<string>(cdp, "document.body ? document.body.innerText : ''")
  const trimmed = value.trim()
  return trimmed.length <= TEXT_LIMIT
    ? trimmed
    : `${trimmed.slice(0, TEXT_LIMIT)}\n[read_text truncated at ${TEXT_LIMIT} characters]`
}

const SNAPSHOT = `(() => {
  for (const element of document.querySelectorAll("[data-nova-id]")) element.removeAttribute("data-nova-id");
  const out = [];
  const seen = new Set();
  const clean = (value) => String(value ?? "").replace(/\\s+/g, " ").trim().slice(0, 120);
  const add = (element, role, name) => {
    if (!element || seen.has(element)) return;
    const box = element.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return;
    if (box.bottom < 0 || box.top > innerHeight || box.right < 0 || box.left > innerWidth) return;
    const style = getComputedStyle(element);
    if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") return;
    seen.add(element);
    element.setAttribute("data-nova-id", String(out.length + 1));
    out.push({
      id: out.length + 1,
      role,
      name: clean(name || element.innerText || element.value ||
        element.getAttribute("aria-label") || element.getAttribute("placeholder") || element.getAttribute("title") || ""),
    });
  };
  for (const element of document.querySelectorAll("a[href]")) add(element, "link", element.innerText || element.getAttribute("aria-label"));
  for (const element of document.querySelectorAll("button,[role=button],input[type=submit],input[type=button],summary"))
    add(element, "button", element.innerText || element.value || element.getAttribute("aria-label"));
  for (const element of document.querySelectorAll("input:not([type=hidden]),textarea,select,[contenteditable=true]"))
    add(element, element.tagName === "SELECT" ? "select" : "field",
      element.getAttribute("aria-label") || element.getAttribute("placeholder") || element.name);
  return out;
})()`

export const snapshot = async (cdp: BrowserCdp.Cdp, match?: string): Promise<ReadonlyArray<Element>> => {
  const found = await evaluate<ReadonlyArray<Element>>(cdp, SNAPSHOT)
  const wanted = match?.trim().toLowerCase()
  const filtered = wanted === undefined || wanted === "" ? found : found.filter((element) => element.name.toLowerCase().includes(wanted))
  return filtered.slice(0, ELEMENT_LIMIT)
}

export const point = (cdp: BrowserCdp.Cdp, id: number) =>
  evaluate<{ x: number; y: number } | null>(
    cdp,
    `(() => {
      const element = document.querySelector('[data-nova-id="${id}"]');
      if (!element) return null;
      element.scrollIntoView({ block: "center", inline: "center" });
      const box = element.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    })()`,
  )

const pressMouse = async (cdp: BrowserCdp.Cdp, at: { x: number; y: number }) => {
  for (const type of ["mousePressed", "mouseReleased"])
    await cdp.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 })
}

export const click = async (cdp: BrowserCdp.Cdp, id: number): Promise<void> => {
  const at = await point(cdp, id)
  if (!at) throw new Error(`no element ${id} is on the page any more; call elements again`)
  await pressMouse(cdp, at)
  await Bun.sleep(400)
}

export const type = async (cdp: BrowserCdp.Cdp, id: number, value: string): Promise<void> => {
  const at = await point(cdp, id)
  if (!at) throw new Error(`no element ${id} is on the page any more; call elements again`)
  await pressMouse(cdp, at)
  await cdp.send("Runtime.evaluate", {
    expression: `(() => { const element = document.querySelector('[data-nova-id="${id}"]'); if (element && element.select) element.select(); return true })()`,
    returnByValue: true,
  })
  await cdp.send("Input.insertText", { text: value })
  await Bun.sleep(150)
}

const KEYS: Readonly<Record<string, { code: string; windowsVirtualKeyCode: number; text?: string }>> = {
  Enter: { code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Tab: { code: "Tab", windowsVirtualKeyCode: 9 },
  Escape: { code: "Escape", windowsVirtualKeyCode: 27 },
  Backspace: { code: "Backspace", windowsVirtualKeyCode: 8 },
  ArrowUp: { code: "ArrowUp", windowsVirtualKeyCode: 38 },
  ArrowDown: { code: "ArrowDown", windowsVirtualKeyCode: 40 },
}

export const press = async (cdp: BrowserCdp.Cdp, key: string): Promise<void> => {
  const info = KEYS[key]
  if (!info) throw new Error(`unsupported key "${key}"; use ${Object.keys(KEYS).join(", ")}`)
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...info })
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...info })
  await Bun.sleep(300)
}

export const back = async (cdp: BrowserCdp.Cdp): Promise<void> => {
  const depth = await evaluate<number>(cdp, "history.length")
  if (depth <= 1) throw new Error("this is the first page in this tab, so there is nothing to go back to")
  try {
    await evaluate(cdp, "history.back(); true")
  } catch (error) {
    if (!String(error).includes("-32000")) throw error
  }
  await ready(cdp, 10_000)
  await Bun.sleep(250)
}

export const screenshot = async (cdp: BrowserCdp.Cdp): Promise<Uint8Array> => {
  const result = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 70 })
  return Buffer.from(result.data, "base64")
}
