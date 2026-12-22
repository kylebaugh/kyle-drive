import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, MouseEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import { request } from './api'
import type { FileMetadata, Folder, FolderContents } from './api'
import { FolderTree } from './components/FolderTree'
import { fileIcon } from './fileIcon'
import { formatSize } from './formatSize'
import { Icon } from './components/Icons'
import { Menu } from './components/Menu'
import type { MenuOption } from './components/Menu'
import './App.css'

type ExplorerItem =
  | { type: 'folder'; item: Folder }
  | { type: 'file'; item: FileMetadata }

type ExplorerAction = ExplorerItem & { kind: 'rename' | 'move' | 'delete' }
type MenuState = {
  x: number
  y: number
  trigger: HTMLElement
} & ({ kind: 'new' } | { kind: 'item'; entry: ExplorerItem })

const modifiedDateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function App() {
  const { folderId } = useParams()
  return <Explorer key={folderId ?? 'root'} folderId={folderId} />
}

function Explorer({ folderId }: { folderId: string | undefined }) {
  const [action, setAction] = useState<ExplorerAction | null>(null)
  const [createKind, setCreateKind] = useState<'folder' | 'file' | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [toast, setToast] = useState<{ message: string } | null>(null)
  const newButton = useRef<HTMLButtonElement>(null)
  const [dialogTrigger, setDialogTrigger] = useState<HTMLElement | null>(null)
  const folder = useQuery({
    queryKey: ['folder', folderId ?? 'root'],
    queryFn: () => request<FolderContents>(`/api/folders/${folderId ?? 'root'}`),
    retry: false,
  })
  const download = useMutation({
    mutationFn: async (entry: ExplorerItem) => {
      const response = await fetch(`/api/${entry.type === 'folder' ? 'folders' : 'files'}/${entry.item.id}/download`)
      if (!response.ok) {
        const body: unknown = await response.json()
        if (typeof body === 'object' && body !== null && 'error' in body &&
            typeof body.error === 'object' && body.error !== null && 'message' in body.error &&
            typeof body.error.message === 'string') {
          throw new Error(body.error.message)
        }
        throw new Error(`Unable to download the ${entry.type}.`)
      }
      let data: Blob
      try {
        data = await response.blob()
      } catch {
        throw new Error(`Unable to download the ${entry.type}. Please try again.`)
      }
      const url = URL.createObjectURL(data)
      const link = document.createElement('a')
      link.href = url
      link.download = entry.type === 'folder' ? `${entry.item.name}.zip` : entry.item.name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    },
  })

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 4000)
    return () => window.clearTimeout(timer)
  }, [toast])

  const closeMenu = useCallback((restoreFocus: boolean) => {
    if (restoreFocus && menu?.trigger.isConnected) menu.trigger.focus()
    setMenu(null)
  }, [menu])

  function closeDialog() {
    setAction(null)
    setCreateKind(null)
    requestAnimationFrame(() => {
      const target = dialogTrigger
      if (target?.isConnected) target.focus()
      else newButton.current?.focus()
    })
  }

  function openNew(event: MouseEvent<HTMLButtonElement>) {
    if (menu?.kind === 'new') {
      closeMenu(false)
      return
    }
    const trigger = event.currentTarget
    const rect = trigger.getBoundingClientRect()
    setMenu({ kind: 'new', x: rect.left, y: rect.bottom + 4, trigger })
  }

  function openItemMenu(entry: ExplorerItem, trigger: HTMLButtonElement, x: number, y: number) {
    setMenu({ kind: 'item', entry, trigger, x, y })
  }

  function openItemButton(entry: ExplorerItem, event: MouseEvent<HTMLButtonElement>) {
    if (menu?.kind === 'item' && menu.entry.type === entry.type && menu.entry.item.id === entry.item.id) {
      closeMenu(false)
      return
    }
    const trigger = event.currentTarget
    const rect = trigger.getBoundingClientRect()
    openItemMenu(entry, trigger, rect.right - 180, rect.bottom + 4)
  }

  function openContextMenu(entry: ExplorerItem, event: MouseEvent<HTMLTableRowElement>) {
    event.preventDefault()
    const trigger = event.currentTarget.querySelector<HTMLButtonElement>('[data-menu-trigger]')
    if (!trigger) throw new Error('Item menu trigger is missing.')
    const rect = trigger.getBoundingClientRect()
    const keyboardMenu = event.clientX === 0 && event.clientY === 0
    openItemMenu(entry, trigger, keyboardMenu ? rect.right - 180 : event.clientX,
      keyboardMenu ? rect.bottom + 4 : event.clientY)
  }

  function optionsForMenu(current: MenuState): MenuOption[] {
    if (current.kind === 'new') {
      return [
        { label: 'Create folder', opensDialog: true, onSelect: () => {
          setDialogTrigger(current.trigger)
          setCreateKind('folder')
        } },
        { label: 'Upload file', opensDialog: true, onSelect: () => {
          setDialogTrigger(current.trigger)
          setCreateKind('file')
        } },
      ]
    }
    const { entry } = current
    const options: MenuOption[] = []
    options.push({ label: 'Download', disabled: download.isPending, onSelect: () => download.mutate(entry) })
    for (const kind of ['rename', 'move', 'delete'] as const) {
      options.push({
        label: kind === 'rename' ? 'Rename' : kind === 'move' ? 'Move' : 'Delete',
        danger: kind === 'delete',
        opensDialog: true,
        onSelect: () => {
          setDialogTrigger(current.trigger)
          setAction({ ...entry, kind })
        },
      })
    }
    return options
  }

  function menuIsOpen(entry: ExplorerItem) {
    return menu?.kind === 'item' && menu.entry.type === entry.type && menu.entry.item.id === entry.item.id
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

        <div className="toolbar">
          <button ref={newButton} type="button" className="new-button" disabled={!folder.isSuccess}
            aria-haspopup="menu" aria-expanded={menu?.kind === 'new'} aria-controls={menu?.kind === 'new' ? 'explorer-menu' : undefined}
            onClick={openNew}>
            <Icon name="plus" /> New
          </button>
        </div>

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
          {download.isPending && <p className="message" role="status">Preparing download...</p>}
          {download.isError && <p className="error" role="alert">{download.error.message}</p>}
          {folder.data && (
            <>
              <div className="table-scroll" role="region" aria-label="Folder contents" tabIndex={0}>
                <table className="contents-table">
                  <thead>
                    <tr>
                      <th scope="col">Name</th>
                      <th scope="col" className="date-column">Date modified</th>
                      <th scope="col" className="size-column">File size</th>
                      <th scope="col" className="actions-column"><span className="visually-hidden">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {folder.data.folders.map((item) => {
                      const entry: ExplorerItem = { type: 'folder', item }
                      return (
                        <tr key={`folder-${item.id}`} onContextMenu={(event) => openContextMenu(entry, event)}>
                          <td>
                            <Link className="item-link" to={`/folders/${item.id}`}>
                              <span className="item-icon"><Icon name="folder" /></span>
                              <span className="item-name"><span className="visually-hidden">Folder: </span>{item.name}</span>
                            </Link>
                          </td>
                          <td className="item-metadata"><time dateTime={item.updatedAt}>{modifiedDateFormatter.format(new Date(item.updatedAt))}</time></td>
                          <td className="item-metadata"><span className="visually-hidden">Not applicable</span><span aria-hidden="true">—</span></td>
                          <td className="actions-cell">
                            <button type="button" className="more-button" data-menu-trigger
                              aria-label={`Actions for folder ${item.name}`} aria-haspopup="menu"
                              aria-expanded={menuIsOpen(entry)} aria-controls={menuIsOpen(entry) ? 'explorer-menu' : undefined}
                              onClick={(event) => openItemButton(entry, event)}><Icon name="more" /></button>
                          </td>
                        </tr>
                      )
                    })}
                    {folder.data.files.map((item) => {
                      const entry: ExplorerItem = { type: 'file', item }
                      const icon = fileIcon(item.name)
                      return (
                        <tr key={`file-${item.id}`} onContextMenu={(event) => openContextMenu(entry, event)}>
                          <td>
                            <div className="item-link">
                              <span className={`item-icon file-icon file-icon-${icon}`}><Icon name={icon} /></span>
                              <span className="item-name"><span className="visually-hidden">File: </span>{item.name}</span>
                            </div>
                          </td>
                          <td className="item-metadata"><time dateTime={item.updatedAt}>{modifiedDateFormatter.format(new Date(item.updatedAt))}</time></td>
                          <td className="item-metadata">{formatSize(item.sizeBytes)}</td>
                          <td className="actions-cell">
                            <button type="button" className="more-button" data-menu-trigger
                              aria-label={`Actions for file ${item.name}`} aria-haspopup="menu"
                              aria-expanded={menuIsOpen(entry)} aria-controls={menuIsOpen(entry) ? 'explorer-menu' : undefined}
                              onClick={(event) => openItemButton(entry, event)}><Icon name="more" /></button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              {folder.data.folders.length + folder.data.files.length === 0 && (
                <p className="message">This folder is empty. Use New to create a folder or upload a file.</p>
              )}
            </>
          )}
        </section>
      </main>
      {toast && <div className="toast" role="status">{toast.message}</div>}
      {menu && (
        <Menu key={menu.kind === 'new' ? 'new' : `${menu.entry.type}-${menu.entry.item.id}`}
          x={menu.x} y={menu.y} trigger={menu.trigger}
          align={menu.kind === 'item' ? 'right' : 'left'}
          label={menu.kind === 'new' ? 'New' : `Actions for ${menu.entry.item.name}`}
          options={optionsForMenu(menu)} onClose={closeMenu} />
      )}
      {createKind && (
        <CreateDialog kind={createKind} folderId={folderId ?? null} onClose={closeDialog}
          onCreated={() => {
            setToast({ message: createKind === 'folder' ? 'Folder created.' : 'File uploaded.' })
            closeDialog()
          }} />
      )}
      {action && <ActionDialog action={action} onClose={closeDialog} />}
    </div>
  )
}

function CreateDialog({ kind, folderId, onClose, onCreated }: {
  kind: 'folder' | 'file'
  folderId: string | null
  onClose: () => void
  onCreated: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const queryClient = useQueryClient()
  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.open) dialog.showModal()
  }, [])
  const mutation = useMutation({
    mutationFn: async () => {
      if (kind === 'folder') {
        return request<Folder>('/api/folders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, parentId: folderId }),
        })
      }
      if (!file) throw new Error('Choose a file to upload.')
      if (file.size > 5 * 1024 * 1024) throw new Error('Files must be 5 MiB or smaller.')
      const body = new FormData()
      body.append('name', file.name)
      body.append('folderId', folderId ?? '')
      body.append('file', file, 'upload')
      return request<FileMetadata>('/api/files', { method: 'POST', body })
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['folder'] })
      onCreated()
    },
  })
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    mutation.mutate()
  }
  return (
    <dialog className="action-dialog" ref={dialogRef} aria-labelledby="create-dialog-heading"
      onCancel={(event) => {
        event.preventDefault()
        if (!mutation.isPending) onClose()
      }}>
      <form onSubmit={submit}>
        <h2 id="create-dialog-heading">{kind === 'folder' ? 'Create a folder' : 'Upload a file'}</h2>
        <div className="dialog-content">
          {kind === 'folder' ? (
            <>
              <label htmlFor="folder-name">Folder name</label>
              <input id="folder-name" value={name} placeholder="e.g. Documents" required disabled={mutation.isPending}
                onChange={(event) => { setName(event.target.value); mutation.reset() }} />
            </>
          ) : (
            <>
              <label htmlFor="file-upload">Choose a file (maximum 5 MiB)</label>
              <input id="file-upload" type="file" disabled={mutation.isPending}
                onChange={(event) => { setFile(event.target.files?.[0] ?? null); mutation.reset() }} />
            </>
          )}
        </div>
        {mutation.isError && <p className="error" role="alert">{mutation.error.message}</p>}
        <div className="dialog-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={mutation.isPending}>Cancel</button>
          <button type="submit" disabled={mutation.isPending || (kind === 'folder' ? !name.trim() : !file)}>
            {mutation.isPending ? (kind === 'folder' ? 'Creating...' : 'Uploading...') :
              (kind === 'folder' ? 'Create folder' : 'Upload file')}
          </button>
        </div>
      </form>
    </dialog>
  )
}

function ActionDialog({ action, onClose }: { action: ExplorerAction; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(action.item.name)
  const [destination, setDestination] = useState<string | null>(null)
  const queryClient = useQueryClient()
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
    <dialog className="action-dialog" ref={dialogRef} aria-labelledby="dialog-heading"
      onCancel={(event) => {
        event.preventDefault()
        if (!mutation.isPending) onClose()
      }}>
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
            <FolderTree destination={destination} onSelect={setDestination}
              excludedId={action.type === 'folder' ? action.item.id : undefined} />
          </div>
        )}
        {action.kind === 'delete' && (
          <div className="dialog-content">
            {action.type === 'folder' ? (
              <p>Permanently delete <strong>{action.item.name}</strong> and all its files and subfolders? This cannot be undone.</p>
            ) : (
              <p>Permanently delete <strong>{action.item.name}</strong>? This cannot be undone.</p>
            )}
          </div>
        )}
        {mutation.isError && <p className="error" role="alert">{mutation.error.message}</p>}
        <div className="dialog-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={mutation.isPending}>Cancel</button>
          <button type="submit" className={action.kind === 'delete' ? 'danger-button' : undefined}
            disabled={mutation.isPending || (action.kind === 'rename' && !name.trim())}>
            {mutation.isPending ? 'Saving...' : action.kind === 'rename' ? 'Save name' : action.kind === 'move' ? 'Move here' : `Delete ${action.type}`}
          </button>
        </div>
      </form>
    </dialog>
  )
}

export default App
