export type FileIconName = 'file' | 'document' | 'spreadsheet' | 'pdf' | 'image'

export function fileIcon(name: string): FileIconName {
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  if (['doc', 'docx', 'odt', 'rtf', 'txt'].includes(extension)) return 'document'
  if (['csv', 'xls', 'xlsx', 'ods'].includes(extension)) return 'spreadsheet'
  if (extension === 'pdf') return 'pdf'
  if (['avif', 'bmp', 'gif', 'jpeg', 'jpg', 'png', 'svg', 'webp'].includes(extension)) return 'image'
  return 'file'
}
