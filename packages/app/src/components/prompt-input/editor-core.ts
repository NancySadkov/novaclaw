import type { ContentPart, Prompt } from "@/context/prompt"
import { createTextFragment, getCursorPosition, selectionBelongsElsewhere, setCursorPosition } from "./editor-dom"

export type EditorCaretState = { collapsed: boolean; cursorPosition: number; textLength: number }

export type EditorInsertContext = {
  fallbackCursor: () => number
}

export function createEditorCore(input: { editor: () => HTMLElement; empty: () => Prompt }) {
  const el = input.editor

  const clear = () => {
    el().innerHTML = ""
  }

  const setText = (text: string) => {
    clear()
    el().textContent = text
  }

  const isNormalized = () =>
    Array.from(el().childNodes).every((node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent ?? ""
        if (!text.includes("\u200B")) return true
        if (text !== "\u200B") return false

        const prev = node.previousSibling
        const next = node.nextSibling
        const prevIsBr = prev?.nodeType === Node.ELEMENT_NODE && (prev as HTMLElement).tagName === "BR"
        return !!prevIsBr && !next
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return false
      const element = node as HTMLElement
      return element.tagName === "BR"
    })

  const render = (parts: Prompt) => {
    clear()
    for (const part of parts) {
      if (part.type === "text") {
        el().appendChild(createTextFragment(part.content))
        continue
      }
    }

    const last = el().lastChild
    if (last?.nodeType === Node.ELEMENT_NODE && (last as HTMLElement).tagName === "BR") {
      el().appendChild(document.createTextNode("\u200B"))
    }
  }

  const currentCursor = () => {
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0 || !el().contains(selection.anchorNode)) return null
    return getCursorPosition(el())
  }

  const otherOwnsTextSelection = () => {
    const active = document.activeElement
    if (!active || active === el()) return false
    if (active instanceof HTMLElement && active.isContentEditable) return true
    return active.tagName === "INPUT" || active.tagName === "TEXTAREA"
  }

  const renderWithCursor = (parts: Prompt, fallbackCursor?: number) => {
    const focused = document.activeElement === el()
    const cursor = currentCursor()
    render(parts)
    const restore = cursor ?? (focused || !otherOwnsTextSelection() ? fallbackCursor : undefined)
    if (restore !== undefined) setCursorPosition(el(), restore)
  }

  const restoreCursor = (cursor?: number) => {
    if (cursor === undefined || otherOwnsTextSelection()) return
    setCursorPosition(el(), cursor)
  }

  const parse = (): Prompt => {
    const parts: Prompt = []
    let position = 0
    let buffer = ""

    const flushText = () => {
      let content = buffer
      if (content.includes("\r")) content = content.replace(/\r\n?/g, "\n")
      if (content.includes("\u200B")) content = content.replace(/\u200B/g, "")
      buffer = ""
      if (!content) return
      parts.push({ type: "text", content, start: position, end: position + content.length })
      position += content.length
    }

    const visit = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        buffer += node.textContent ?? ""
        return
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return

      const element = node as HTMLElement
      if (element.tagName === "BR") {
        buffer += "\n"
        return
      }

      for (const child of Array.from(element.childNodes)) {
        visit(child)
      }
    }

    const children = Array.from(el().childNodes)
    children.forEach((child, index) => {
      const isBlock = child.nodeType === Node.ELEMENT_NODE && ["DIV", "P"].includes((child as HTMLElement).tagName)
      visit(child)
      if (isBlock && index < children.length - 1) {
        buffer += "\n"
      }
    })

    flushText()

    if (parts.length === 0) parts.push(...input.empty())
    return parts
  }

  const placeCursorAtEnd = () => {
    if (selectionBelongsElsewhere(el())) return
    el().focus()
    const range = document.createRange()
    const selection = window.getSelection()
    range.selectNodeContents(el())
    range.collapse(false)
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  const focusAt = (cursor: number) => {
    el().focus()
    setCursorPosition(el(), cursor)
  }

  const caretState = (textLength: number): EditorCaretState => {
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0) {
      return { collapsed: false, cursorPosition: 0, textLength }
    }
    const anchorNode = selection.anchorNode
    if (!anchorNode || !el().contains(anchorNode)) {
      return { collapsed: false, cursorPosition: 0, textLength }
    }
    return {
      collapsed: selection.isCollapsed,
      cursorPosition: getCursorPosition(el()),
      textLength,
    }
  }

  const insertPart = (part: ContentPart, ctx: EditorInsertContext): boolean => {
    if (part.type === "image") return false

    const selection = window.getSelection()
    if (!selection) return false

    if (selection.rangeCount === 0 || !el().contains(selection.anchorNode)) {
      el().focus()
      setCursorPosition(el(), ctx.fallbackCursor())
    }

    if (selection.rangeCount === 0) return false
    const range = selection.getRangeAt(0)
    if (!el().contains(range.startContainer)) return false

    if (part.type === "text") {
      const fragment = createTextFragment(part.content)
      const last = fragment.lastChild
      range.deleteContents()
      range.insertNode(fragment)
      if (last) {
        if (last.nodeType === Node.TEXT_NODE) {
          const text = last.textContent ?? ""
          if (text === "\u200B") {
            range.setStart(last, 0)
          }
          if (text !== "\u200B") {
            range.setStart(last, text.length)
          }
        }
        if (last.nodeType !== Node.TEXT_NODE) {
          const isBreak = last.nodeType === Node.ELEMENT_NODE && (last as HTMLElement).tagName === "BR"
          const next = last.nextSibling
          const emptyText = next?.nodeType === Node.TEXT_NODE && (next.textContent ?? "") === ""
          if (isBreak && (!next || emptyText)) {
            const placeholder = next && emptyText ? next : document.createTextNode("\u200B")
            if (!next) last.parentNode?.insertBefore(placeholder, null)
            placeholder.textContent = "\u200B"
            range.setStart(placeholder, 0)
          } else {
            range.setStartAfter(last)
          }
        }
      }
      range.collapse(true)
      selection.removeAllRanges()
      selection.addRange(range)
    }

    return true
  }

  const collapseBackspaceAtZeroWidth = () => {
    const selection = window.getSelection()
    if (!selection || !selection.isCollapsed) return
    const node = selection.anchorNode
    const offset = selection.anchorOffset
    if (!node || node.nodeType !== Node.TEXT_NODE) return
    const text = node.textContent ?? ""
    if (/^\u200B+$/.test(text) && offset > 0) {
      const range = document.createRange()
      range.setStart(node, 0)
      range.collapse(true)
      selection.removeAllRanges()
      selection.addRange(range)
    }
  }

  const scrollCursorIntoView = (container: HTMLElement | undefined, opts: { inset: number; contentLength: number }) => {
    const selection = window.getSelection()
    if (!container || !selection || selection.rangeCount === 0) return

    const range = selection.getRangeAt(0)
    if (!el().contains(range.startContainer)) return

    const cursor = getCursorPosition(el())
    if (cursor >= opts.contentLength) {
      container.scrollTop = container.scrollHeight
      return
    }

    const rect = range.getClientRects().item(0) ?? range.getBoundingClientRect()
    if (!rect.height) return

    const containerRect = container.getBoundingClientRect()
    const top = rect.top - containerRect.top + container.scrollTop
    const bottom = rect.bottom - containerRect.top + container.scrollTop
    const padding = 12

    if (top < container.scrollTop + padding) {
      container.scrollTop = Math.max(0, top - padding)
      return
    }

    if (bottom > container.scrollTop + container.clientHeight - opts.inset) {
      container.scrollTop = bottom - container.clientHeight + opts.inset
    }
  }

  return {
    clear,
    setText,
    isNormalized,
    render,
    renderWithCursor,
    restoreCursor,
    currentCursor,
    parse,
    placeCursorAtEnd,
    focusAt,
    caretState,
    insertPart,
    collapseBackspaceAtZeroWidth,
    scrollCursorIntoView,
  }
}

export type EditorCore = ReturnType<typeof createEditorCore>
