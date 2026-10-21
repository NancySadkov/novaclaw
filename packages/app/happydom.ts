import { GlobalRegistrator } from "@happy-dom/global-registrator"

GlobalRegistrator.register()

const originalGetContext = HTMLCanvasElement.prototype.getContext
// @ts-expect-error - we're overriding with a simplified mock
HTMLCanvasElement.prototype.getContext = function (contextType: string, _options?: unknown) {
  if (contextType === "2d") {
    return {
      canvas: this,
      fillStyle: "#000000",
      strokeStyle: "#000000",
      font: "12px monospace",
      textAlign: "start",
      textBaseline: "alphabetic",
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      imageSmoothingEnabled: true,
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      miterLimit: 10,
      shadowBlur: 0,
      shadowColor: "rgba(0, 0, 0, 0)",
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      fillRect: () => {},
      strokeRect: () => {},
      clearRect: () => {},
      fillText: () => {},
      strokeText: () => {},
      measureText: (text: string) => ({ width: text.length * 8 }),
      drawImage: () => {},
      save: () => {},
      restore: () => {},
      scale: () => {},
      rotate: () => {},
      translate: () => {},
      transform: () => {},
      setTransform: () => {},
      resetTransform: () => {},
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      createPattern: () => null,
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      bezierCurveTo: () => {},
      quadraticCurveTo: () => {},
      arc: () => {},
      arcTo: () => {},
      ellipse: () => {},
      rect: () => {},
      fill: () => {},
      stroke: () => {},
      clip: () => {},
      isPointInPath: () => false,
      isPointInStroke: () => false,
      getTransform: () => ({}),
      getImageData: () => ({
        data: new Uint8ClampedArray(0),
        width: 0,
        height: 0,
      }),
      putImageData: () => {},
      createImageData: () => ({
        data: new Uint8ClampedArray(0),
        width: 0,
        height: 0,
      }),
    } as unknown as CanvasRenderingContext2D
  }
  return originalGetContext.call(this, contextType as "2d", _options)
}

const describeNodeForFailure = (node: any): string => {
  const tag = typeof node?.tagName === "string" ? String(node.tagName).toLowerCase() : "node"
  const id = typeof node?.id === "string" && node.id ? `#${node.id}` : ""
  const className = typeof node?.className === "string" ? node.className.trim() : ""
  const classes = className ? "." + className.split(/\s+/).slice(0, 2).join(".") : ""
  const where = ["data-slot", "data-action", "role", "type"]
    .map((attribute) => {
      const value = typeof node?.getAttribute === "function" ? node.getAttribute(attribute) : null
      return value === null ? "" : ` ${attribute}="${value}"`
    })
    .join("")
    .trim()
  const text = typeof node?.textContent === "string" ? node.textContent.replace(/\s+/g, " ").trim() : ""
  const snippet = text.length > 40 ? `${text.slice(0, 40)}…` : text
  return `<${tag}${id}${classes}${where ? ` ${where}` : ""}${snippet ? ` "${snippet}"` : ""}>`
}

const inspectHook = Symbol.for("nodejs.util.inspect.custom")
for (const ctor of [globalThis.Node, globalThis.Element] as const) {
  if (ctor?.prototype) {
    Object.defineProperty(ctor.prototype, inspectHook, {
      value: function (this: unknown) {
        return describeNodeForFailure(this)
      },
      configurable: true,
      writable: true,
    })
  }
}
