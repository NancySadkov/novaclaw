import { createSignal, onCleanup, type Owner } from "solid-js"


export interface DialogRendered<Node> {
  readonly node: Node
  readonly dispose: () => void
  readonly setClosing: (closing: boolean) => void
}

export interface DialogMountInput<Element> {
  readonly id: string
  readonly layer: number
  readonly element: Element
  readonly owner: Owner
}

export interface DialogEntry<Element, Node> extends DialogRendered<Node> {
  readonly id: string
  readonly owner: Owner
  readonly onClose?: () => void
  readonly element: Element
}

export const DIALOG_CLOSE_MS = 100

let counter = 0
export const nextDialogID = () => `${(counter++).toString(36)}${Math.random().toString(36).slice(2)}`

export function createDialogStack<Element, Node>(input: {
  readonly render: (mount: DialogMountInput<Element>) => DialogRendered<Node> | undefined
}) {
  const [stack, setStack] = createSignal<DialogEntry<Element, Node>[]>([])
  const pending = { id: undefined as string | undefined, timer: undefined as ReturnType<typeof setTimeout> | undefined }
  const lock = { value: false }

  const clearPending = () => {
    if (pending.timer !== undefined) clearTimeout(pending.timer)
    pending.timer = undefined
    pending.id = undefined
  }

  onCleanup(clearPending)

  const remove = (id: string) => setStack((items) => items.filter((item) => item.id !== id))

  const close = (id?: string) => {
    const items = stack()
    const current = id ? items.find((item) => item.id === id) : items.at(-1)
    if (!current || lock.value) return
    lock.value = true
    current.onClose?.()
    current.setClosing(true)

    clearPending()
    pending.id = current.id
    pending.timer = setTimeout(() => {
      pending.timer = undefined
      pending.id = undefined
      current.dispose()
      remove(current.id)
      lock.value = false
    }, DIALOG_CLOSE_MS)
  }

  const discard = (id: string) => {
    const current = stack().find((item) => item.id === id)
    if (!current) return
    if (pending.id === id) {
      clearPending()
      lock.value = false
    }
    current.dispose()
    remove(id)
  }

  const mount = (element: Element, owner: Owner, onClose: (() => void) | undefined, layer: number, id: string) => {
    const rendered = input.render({ id, layer, element, owner })
    if (!rendered) return
    setStack((items) => [...items, { id, owner, onClose, element, ...rendered }])
  }

  const push = (element: Element, owner: Owner, onClose?: () => void, id: string = nextDialogID()) => {
    clearPending()
    lock.value = false
    mount(element, owner, onClose, stack().length, id)
  }

  const show = (element: Element, owner: Owner, onClose?: () => void, id: string = nextDialogID()) => {
    for (const item of stack()) item.dispose()
    setStack([])
    clearPending()
    lock.value = false
    mount(element, owner, onClose, 0, id)
  }

  return { stack, close, discard, show, push }
}

export type DialogStack<Element, Node> = ReturnType<typeof createDialogStack<Element, Node>>

export function createDialogScope(input: {
  readonly discard: (id: string) => void
  readonly onDispose: (fn: () => void) => void
}) {
  const owned = new Set<string>()
  let released = false
  input.onDispose(() => {
    released = true
    for (const id of [...owned]) input.discard(id)
    owned.clear()
  })
  return {
    claim(id: string) {
      if (released) {
        input.discard(id)
        return false
      }
      owned.add(id)
      return true
    },
    forget(id: string) {
      owned.delete(id)
    },
    size: () => owned.size,
  }
}
