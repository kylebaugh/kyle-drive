import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import './App.css'

interface Folder {
  id: string
  name: string
}

interface FileMetadata {
  id: string
  name: string
  sizeBytes: string
}

interface FolderContents {
  folder?: Folder
  breadcrumbs?: Folder[]
  folders: Folder[]
  files: FileMetadata[]
}

type ExplorerAction =
  | { kind: 'rename' | 'move'; type: 'folder' | 'file'; item: Folder | FileMetadata }
  | { kind: 'delete'; type: 'folder' | 'file'; item: Folder | FileMetadata }

async function request<T>(url: string, options?: RequestInit): Promise<T> {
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

function App() {
  const { folderId } = useParams()
  return <Explorer key={folderId ?? 'root'} folderId={folderId} />
}

function Explorer({ folderId }: { folderId: string | undefined }) {
  const [name, setName] = useState('')
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [action, setAction] = useState<ExplorerAction | null>(null)
  const queryClient = useQueryClient()
  const folder = useQuery({
    queryKey: ['folder', folderId ?? 'root'],
    queryFn: () => request<FolderContents>(`/api/folders/${folderId ?? 'root'}`),
    retry: false,
  })
  const createFolder = useMutation({
    mutationFn: (folderName: string) => request<Folder>('/api/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: folderName, parentId: folderId ?? null }),
    }),
    onSuccess: async () => {
      setName('')
      await queryClient.invalidateQueries({ queryKey: ['folder'] })
    },
  })
  const uploadFile = useMutation({
    mutationFn: (file: File) => {
      if (file.size > 5 * 1024 * 1024) throw new Error('Files must be 5 MiB or smaller.')
      const body = new FormData()
      body.append('name', file.name)
      body.append('folderId', folderId ?? '')
      body.append('file', file, 'upload')
      return request<FileMetadata>('/api/files', { method: 'POST', body })
    },
    onSuccess: async () => {
      setSelectedFile(null)
      if (fileInput.current) fileInput.current.value = ''
      await queryClient.invalidateQueries({ queryKey: ['folder'] })
    },
  })
  const downloadFile = useMutation({
    mutationFn: async (file: FileMetadata) => {
      const response = await fetch(`/api/files/${file.id}/download`)
      if (!response.ok) {
        const body: unknown = await response.json()
        if (typeof body === 'object' && body !== null && 'error' in body &&
            typeof body.error === 'object' && body.error !== null && 'message' in body.error &&
            typeof body.error.message === 'string') {
          throw new Error(body.error.message)
        }
        throw new Error('Unable to download the file.')
      }
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = file.name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    },
  })

  function submitFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    createFolder.mutate(name)
  }

  function submitFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (selectedFile) uploadFile.mutate(selectedFile)
  }

  return (
    <div className="shell">
      <header className="header">
        <Link className="brand" to="/">Kyle Drive</Link>
        <span className="header-label">Your files, simply organized.</span>
      </header>
      <main>
        <div className="heading">
          <div>
            <p className="eyebrow">YOUR SPACE</p>
            <h1>{folderId ? folder.data?.folder?.name ?? 'Folder' : 'My Drive'}</h1>
          </div>
        </div>

        <nav className="breadcrumbs" aria-label="Breadcrumb">
          <Link to="/">My Drive</Link>
          {folder.data?.breadcrumbs?.map((item) => (
            <span key={item.id}>
              <span className="separator" aria-hidden="true">/</span>
              <Link to={`/folders/${item.id}`}>{item.name}</Link>
            </span>
          ))}
        </nav>

        <section className="create-section" aria-labelledby="create-heading">
          <h2 id="create-heading">Create a folder</h2>
          <form onSubmit={submitFolder}>
            <label htmlFor="folder-name">Folder name</label>
            <div className="form-row">
              <input
                id="folder-name"
                name="folderName"
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  createFolder.reset()
                }}
                placeholder="e.g. Documents"
                required
              />
              <button type="submit" disabled={!folder.isSuccess || createFolder.isPending || !name.trim()}>
                {createFolder.isPending ? 'Creating...' : 'Create folder'}
              </button>
            </div>
            {createFolder.isError && <p className="error" role="alert">{createFolder.error.message}</p>}
            {createFolder.isSuccess && <p className="success" role="status">Folder created.</p>}
          </form>
        </section>

        <section className="create-section" aria-labelledby="upload-heading">
          <h2 id="upload-heading">Upload a file</h2>
          <form onSubmit={submitFile}>
            <label htmlFor="file-upload">Choose a file (maximum 5 MiB)</label>
            <div className="form-row">
              <input
                id="file-upload"
                type="file"
                ref={fileInput}
                onChange={(event) => {
                  setSelectedFile(event.target.files?.[0] ?? null)
                  uploadFile.reset()
                }}
              />
              <button type="submit" disabled={!folder.isSuccess || !selectedFile || uploadFile.isPending}>
                {uploadFile.isPending ? 'Uploading...' : 'Upload file'}
              </button>
            </div>
            {uploadFile.isError && <p className="error" role="alert">{uploadFile.error.message}</p>}
            {uploadFile.isSuccess && <p className="success" role="status">File uploaded.</p>}
          </form>
        </section>

        <section className="contents" aria-labelledby="contents-heading">
          <div className="section-heading">
            <h2 id="contents-heading">Contents</h2>
            {folder.data && <span>
              {folder.data.folders.length + folder.data.files.length}{' '}
              {folder.data.folders.length + folder.data.files.length === 1 ? 'item' : 'items'}
            </span>}
          </div>
          {folder.isPending && <p className="message" role="status">Loading folder...</p>}
          {folder.isError && <p className="error" role="alert">{folder.error.message}</p>}
          {downloadFile.isError && <p className="error" role="alert">{downloadFile.error.message}</p>}
          {folder.data && folder.data.folders.length + folder.data.files.length === 0 && (
            <p className="message">This folder is empty. Create a folder or upload a file to get started.</p>
          )}
          {folder.data && folder.data.folders.length + folder.data.files.length > 0 && (
            <ul className="item-list">
              {folder.data.folders.map((item) => (
                <li className="folder-row" key={item.id}>
                  <Link className="item-link" to={`/folders/${item.id}`}>
                    <span className="item-icon" aria-hidden="true">F</span>
                    <span className="item-name">{item.name}</span>
                    <span className="item-type">Folder</span>
                  </Link>
                  <div className="item-actions">
                    <button className="action-button" type="button" aria-label={`Rename ${item.name}`}
                      onClick={() => setAction({ kind: 'rename', type: 'folder', item })}>Rename</button>
                    <button className="action-button" type="button" aria-label={`Move ${item.name}`}
                      onClick={() => setAction({ kind: 'move', type: 'folder', item })}>Move</button>
                    <button className="action-button danger-text" type="button" aria-label={`Delete ${item.name}`}
                      onClick={() => setAction({ kind: 'delete', type: 'folder', item })}>Delete</button>
                  </div>
                </li>
              ))}
              {folder.data.files.map((item) => (
                <li className="file-row" key={item.id}>
                  <span className="item-icon file-icon" aria-hidden="true">D</span>
                  <span className="item-name">{item.name}</span>
                  <span className="item-type">{item.sizeBytes} bytes</span>
                  <div className="item-actions">
                    <button type="button" className="action-button" aria-label={`Download ${item.name}`}
                      disabled={downloadFile.isPending} onClick={() => downloadFile.mutate(item)}>Download</button>
                    <button type="button" className="action-button" aria-label={`Rename file ${item.name}`}
                      onClick={() => setAction({ kind: 'rename', type: 'file', item })}>Rename</button>
                    <button type="button" className="action-button" aria-label={`Move file ${item.name}`}
                      onClick={() => setAction({ kind: 'move', type: 'file', item })}>Move</button>
                    <button type="button" className="action-button danger-text" aria-label={`Delete file ${item.name}`}
                      onClick={() => setAction({ kind: 'delete', type: 'file', item })}>Delete</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
      {action && <ActionDialog action={action} onClose={() => setAction(null)} />}
    </div>
  )
}

function ActionDialog({ action, onClose }: { action: ExplorerAction; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(action.item.name)
  const [destination, setDestination] = useState<string | null>(null)
  const queryClient = useQueryClient()
  const destinationContents = useQuery({
    queryKey: ['folder', destination ?? 'root'],
    queryFn: () => request<FolderContents>(`/api/folders/${destination ?? 'root'}`),
    enabled: action.kind === 'move',
    retry: false,
  })

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.open) dialog.showModal()
  }, [])

  const mutation = useMutation({
    mutationFn: async () => {
      const url = `/api/${action.type === 'folder' ? 'folders' : 'files'}/${action.item.id}`
      if (action.kind === 'delete') {
        await request<{ deleted: boolean }>(url, { method: 'DELETE' })
        return
      }
      const changes = action.kind === 'rename' ? { name } :
        action.type === 'folder' ? { parentId: destination } : { folderId: destination }
      await request<Folder | FileMetadata>(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changes),
      })
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['folder'] })
      onClose()
    },
  })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    mutation.mutate()
  }

  return (
    <dialog
      className="action-dialog"
      ref={dialogRef}
      aria-labelledby="dialog-heading"
      onCancel={(event) => {
        event.preventDefault()
        if (!mutation.isPending) onClose()
      }}
    >
      <form onSubmit={submit}>
        <h2 id="dialog-heading">
          {action.kind === 'rename' ? `Rename ${action.type}` : action.kind === 'move' ? `Move ${action.type}` : `Delete ${action.type}`}
        </h2>
        {action.kind === 'rename' && (
          <div className="dialog-content">
            <label htmlFor="rename-item">{action.type === 'folder' ? 'Folder' : 'File'} name</label>
            <input id="rename-item" value={name} onChange={(event) => setName(event.target.value)} required />
          </div>
        )}
        {action.kind === 'move' && (
          <div className="dialog-content">
            <p>Choose where to move <strong>{action.item.name}</strong>.</p>
            <nav className="destination-breadcrumbs" aria-label="Move destination">
              <button type="button" className="text-button" onClick={() => setDestination(null)}>My Drive</button>
              {destinationContents.data?.breadcrumbs?.map((item) => (
                <span key={item.id}>
                  <span className="separator" aria-hidden="true">/</span>
                  <button type="button" className="text-button" onClick={() => setDestination(item.id)}>{item.name}</button>
                </span>
              ))}
            </nav>
            {destinationContents.isPending && <p role="status">Loading folders...</p>}
            {destinationContents.isError && <p className="error" role="alert">{destinationContents.error.message}</p>}
            {destinationContents.data && (
              <ul className="destination-list">
                {destinationContents.data.folders.filter((folder) => action.type !== 'folder' || folder.id !== action.item.id).map((folder) => (
                  <li key={folder.id}>
                    <button type="button" className="destination-button" onClick={() => setDestination(folder.id)}>
                      {folder.name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {action.kind === 'delete' && (
          <div className="dialog-content">
            {action.type === 'folder' ? (
              <>
                <p>Delete <strong>{action.item.name}</strong> and all its subfolders? This cannot be undone.</p>
                <p>Folders containing files cannot be deleted yet.</p>
              </>
            ) : (
              <p>Permanently delete <strong>{action.item.name}</strong>? This cannot be undone.</p>
            )}
          </div>
        )}
        {mutation.isError && <p className="error" role="alert">{mutation.error.message}</p>}
        <div className="dialog-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={mutation.isPending}>Cancel</button>
          <button
            type="submit"
            className={action.kind === 'delete' ? 'danger-button' : undefined}
            disabled={mutation.isPending || (action.kind === 'rename' && !name.trim()) ||
              (action.kind === 'move' && !destinationContents.isSuccess)}
          >
            {mutation.isPending ? 'Saving...' : action.kind === 'rename' ? 'Save name' : action.kind === 'move' ? 'Move here' : `Delete ${action.type}`}
          </button>
        </div>
      </form>
    </dialog>
  )
}

export default App
