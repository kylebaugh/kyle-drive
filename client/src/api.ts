export interface FolderReference {
  id: string
  name: string
}

export interface Folder extends FolderReference {
  updatedAt: string
}

export interface FileMetadata {
  id: string
  name: string
  sizeBytes: string
  updatedAt: string
}

export interface FolderContents {
  folder?: Folder
  breadcrumbs?: FolderReference[]
  folders: Folder[]
  files: FileMetadata[]
}

export async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options)
  const body: unknown = await response.json()
  if (!response.ok) {
    if (typeof body === 'object' && body !== null && 'error' in body &&
        typeof body.error === 'object' && body.error !== null && 'message' in body.error &&
        typeof body.error.message === 'string') {
      throw new Error(body.error.message)
    }
    throw new Error('The request failed. Please try again.')
  }
  return body as T
}
