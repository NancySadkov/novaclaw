export namespace Bytes {
  export const KIB = 1024
  export const MIB = 1024 ** 2
  export const GIB = 1024 ** 3

  export function binary(value: number): string {
    if (value >= GIB) return `${(value / GIB).toFixed(1)} GiB`
    if (value >= MIB) return `${(value / MIB).toFixed(value >= 10 * MIB ? 0 : 1)} MiB`
    return `${Math.round(value / KIB)} KiB`
  }

  export function requirement(value: number): string {
    const gib = Math.max(0, value) / GIB
    return `${gib < 10 ? gib.toFixed(1) : Math.ceil(gib)} GiB`
  }
}
