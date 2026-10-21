import { Popover as KobaltePopover } from "@kobalte/core/popover"
import { createSignal, type JSX } from "solid-js"
import { useDialogPortal } from "../../context/dialog-portal"

export function InfoPopoverV2(props: {
  readonly label: string
  readonly children: JSX.Element
  readonly contentClass?: string
}) {
  const portal = useDialogPortal()
  const [hovered, setHovered] = createSignal(false)
  const [pinned, setPinned] = createSignal(false)
  const shown = () => hovered() || pinned()
  let ownToggle = false
  const close = () => {
    setHovered(false)
    setPinned(false)
  }
  const hoverCapable = () => typeof window !== "undefined" && (window.matchMedia?.("(hover: hover)").matches ?? false)

  return (
    <KobaltePopover
      placement="top"
      gutter={6}
      modal={false}
      open={shown()}
      onOpenChange={(next) => {
        if (ownToggle) {
          ownToggle = false
          return
        }
        if (!next) close()
      }}
    >
      <KobaltePopover.Trigger
        data-slot="settings-explain"
        data-component="info-popover-v2-trigger"
        aria-label={props.label}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onPointerDown={() => setHovered(false)}
        onClick={(event) => {
          ownToggle = true
          if (hoverCapable() && (event as MouseEvent).detail > 0) return
          setPinned((value) => !value)
        }}
      >
        ?
      </KobaltePopover.Trigger>
      <KobaltePopover.Portal mount={portal?.()}>
        <KobaltePopover.Content data-component="info-popover-v2" data-placement="top" class={props.contentClass}>
          {props.children}
        </KobaltePopover.Content>
      </KobaltePopover.Portal>
    </KobaltePopover>
  )
}
