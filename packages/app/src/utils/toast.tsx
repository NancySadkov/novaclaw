import { Icon, type IconProps } from "@novaclaw/ui/v2/icon"
import { ToastV2, dismissToastV2, showToastV2 } from "@novaclaw/ui/v2/toast-v2"
import { recordToastHistory } from "./toast-history"

export type ToastVariant = "default" | "success" | "error" | "loading"

export interface ToastAction {
  label: string
  onClick: "dismiss" | (() => void)
}

export interface ToastOptions {
  title?: string
  description?: string
  icon?: IconProps["name"]
  variant?: ToastVariant
  duration?: number
  persistent?: boolean
  actions?: ToastAction[]
}

export const DEFAULT_TOAST_DURATION_MS = 7_000

export function resolveToastLifetime(options: Pick<ToastOptions, "duration" | "persistent" | "variant">) {
  const persistent = options.persistent ?? options.variant === "loading"
  return {
    persistent,
    duration: options.duration ?? DEFAULT_TOAST_DURATION_MS,
  }
}

export function ToastRegion() {
  return <ToastV2.Region />
}

export const dismissToast = (toastId: number): void => dismissToastV2(toastId)

export function showToast(options: ToastOptions | string) {
  const normalized: ToastOptions = typeof options === "string" ? { description: options } : options
  const lifetime = resolveToastLifetime(normalized)
  recordToastHistory({
    title: normalized.title,
    description: normalized.description,
    variant: normalized.variant ?? "default",
    time: Date.now(),
  })

  return showToastV2({
    ...normalized,
    ...lifetime,
    icon: resolveIcon(normalized.icon, normalized.variant),
    actions: normalized.actions?.map((action) => ({
      ...action,
      variant: action.onClick === "dismiss" ? "secondary" : "primary",
    })),
  })
}

function resolveIcon(icon: IconProps["name"] | undefined, variant: ToastVariant | undefined) {
  const name = icon ?? (variant === "success" ? "check" : undefined)
  if (!name) return
  return <Icon name={name} size="large" />
}
