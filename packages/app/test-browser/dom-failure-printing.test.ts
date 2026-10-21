import { afterEach, expect, test } from "bun:test"

const mounted: Element[] = []

afterEach(() => {
  for (const node of mounted.splice(0)) node.remove()
})

const control = () => {
  const button = document.createElement("button")
  button.className = "ml-auto rounded-md bg-v2-background-bg-layer-03"
  button.setAttribute("data-action", "agent-save")
  button.textContent = "agentConfig.save"
  document.body.appendChild(button)
  mounted.push(button)
  return button
}

test("an element prints as one line, at a depth the assertion printer itself uses", () => {
  const printed = Bun.inspect(control(), { depth: 6 })
  expect(printed.length).toBeLessThan(200)
  expect(printed).toContain("agent-save")
  expect(printed).toContain("button")
})

test("the saving is real, not vacuous — and the hook is what makes it one", () => {
  control()
  const hook = Symbol.for("nodejs.util.inspect.custom")
  const protos = [Node.prototype, Element.prototype] as any[]
  for (const proto of protos) expect(typeof proto[hook]).toBe("function")
  expect(document.querySelectorAll("*").length).toBeGreaterThan(3)

  for (let row = 0; row < 12; row++) {
    const tr = document.createElement("div")
    tr.className = "row-" + row
    for (let cell = 0; cell < 4; cell++) {
      const td = document.createElement("span")
      td.textContent = `cell ${row}-${cell}`
      tr.appendChild(td)
    }
    document.body.appendChild(tr)
    mounted.push(tr)
  }
  const saved = protos.map((proto) => ({ proto, descriptor: Object.getOwnPropertyDescriptor(proto, hook) }))
  let unguarded = 0
  try {
    for (const { proto } of saved) delete proto[hook]
    unguarded = Bun.inspect(control(), { depth: 4 }).length
  } finally {
    for (const { proto, descriptor } of saved) {
      if (descriptor) Object.defineProperty(proto, hook, descriptor)
    }
  }
  expect(protos.every((proto) => typeof proto[hook] === "function")).toBe(true)
  expect(unguarded).toBeGreaterThan(10_000)
  expect(Bun.inspect(control(), { depth: 4 }).length).toBeLessThan(unguarded / 50)
})
