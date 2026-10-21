export function observeAncestorReattachment(target: Element, onReattach: () => void): () => void {
  const movedTarget = (node: Node) => node === target || node.contains(target)
  const observer = new MutationObserver((records) => {
    if (!target.isConnected) return
    const moved = records.some((record) =>
      [...record.addedNodes, ...record.removedNodes].some(movedTarget),
    )
    if (moved) onReattach()
  })

  for (let ancestor = target.parentElement; ancestor; ancestor = ancestor.parentElement) {
    observer.observe(ancestor, { childList: true })
  }
  return () => observer.disconnect()
}
