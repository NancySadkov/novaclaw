export function dismissDialogFromTabList(event: KeyboardEvent, close: () => void) {
  if (!(event.target instanceof Element) || !event.target.closest('[role="tablist"]')) return
  event.preventDefault()
  close()
}
