import {
  createContext,
  createRoot,
  getOwner,
  onCleanup,
  type Owner,
  type ParentProps,
  runWithOwner,
  useContext,
  type JSX,
  startTransition,
  For,
  createSignal,
} from "solid-js"
import { DialogPortalContext } from "./dialog-portal"
import { Dialog as Kobalte } from "@kobalte/core/dialog"
import { createDialogScope, createDialogStack, nextDialogID } from "./dialog-stack"

type DialogElement = () => JSX.Element

const Context = createContext<ReturnType<typeof init>>()

function init() {
  const stack = createDialogStack<DialogElement, JSX.Element>({
    render: ({ id, layer, element, owner }) => {
      const zIndex = 50 + layer * 10
      let dispose: (() => void) | undefined
      let setClosing: ((closing: boolean) => void) | undefined

      const node = runWithOwner(owner, () =>
        createRoot((d: () => void) => {
          dispose = d
          const [portal, setPortal] = createSignal<HTMLElement>()
          const [closing, setClosingSignal] = createSignal(false)
          setClosing = setClosingSignal
          return (
            <Kobalte
              modal
              open={!closing()}
              onOpenChange={(open: boolean) => {
                if (open) return
                stack.close(id)
              }}
            >
              <Kobalte.Portal>
                <Kobalte.Overlay
                  data-component="dialog-overlay"
                  style={{ "z-index": String(zIndex) }}
                  onClick={() => stack.close(id)}
                />
                <div
                  ref={setPortal}
                  data-dialog-layer={layer}
                  style={{
                    position: "fixed",
                    inset: "0",
                    "z-index": String(zIndex),
                    display: "flex",
                    "align-items": "center",
                    "justify-content": "center",
                    "pointer-events": "none",
                  }}
                >
                  <DialogPortalContext.Provider value={portal}>{element()}</DialogPortalContext.Provider>
                </div>
              </Kobalte.Portal>
            </Kobalte>
          )
        }),
      )

      if (!dispose || !setClosing) return undefined
      return { node, dispose, setClosing }
    },
  })


  return stack
}

export function DialogProvider(props: ParentProps) {
  const ctx = init()
  return (
    <Context.Provider value={ctx}>
      {props.children}
      <div data-component="dialog-stack">
        <For each={ctx.stack()}>{(item) => item.node}</For>
      </div>
    </Context.Provider>
  )
}

export function useDialog() {
  const ctx = useContext(Context)
  const owner = getOwner()

  if (!owner) {
    throw new Error("useDialog must be used within a DialogProvider")
  }
  if (!ctx) {
    throw new Error("useDialog must be used within a DialogProvider")
  }

  const scope = createDialogScope({ discard: (id) => ctx.discard(id), onDispose: onCleanup })

  return {
    get active() {
      return ctx.stack().at(-1)
    },
    show(element: DialogElement, onClose?: () => void) {
      const base = ctx.stack().at(-1)?.owner ?? owner
      return startTransition(() => ctx.show(element, base, onClose))
    },
    showScoped(element: DialogElement, onClose?: () => void) {
      const base = ctx.stack().at(-1)?.owner ?? owner
      const id = nextDialogID()
      if (!scope.claim(id)) return
      return startTransition(() =>
        ctx.show(
          element,
          base,
          () => {
            scope.forget(id)
            onClose?.()
          },
          id,
        ),
      )
    },
    push(element: DialogElement, onClose?: () => void) {
      const base = ctx.stack().at(-1)?.owner ?? owner
      return startTransition(() => ctx.push(element, base, onClose))
    },
    close() {
      ctx.close()
    },
  }
}
