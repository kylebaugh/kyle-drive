export function formatSize(sizeBytes: string): string {
  const bytes = BigInt(sizeBytes)
  if (bytes < 1000n) return `${bytes} B`

  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB']
  let unit = 0
  let divisor = 1n
  while (unit < units.length - 1 && bytes >= divisor * 1000n) {
    divisor *= 1000n
    unit++
  }
  let tenths = (bytes * 10n + divisor / 2n) / divisor
  if (tenths >= 10000n && unit < units.length - 1) {
    divisor *= 1000n
    unit++
    tenths = (bytes * 10n + divisor / 2n) / divisor
  }
  return `${tenths / 10n}.${tenths % 10n} ${units[unit]}`
}
