import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Folder, FolderContents } from '../api'
import { request } from '../api'
import { Icon } from './Icons'

export function FolderTree({ destination, onSelect, excludedId }: {
  destination: string | null
  onSelect: (id: string | null) => void
  excludedId?: string
}) {
  return (
    <ul className="folder-tree" aria-label="Move destination">
      <FolderNode folder={null} destination={destination} onSelect={onSelect} excludedId={excludedId} />
    </ul>
  )
}

function FolderNode({ folder, destination, onSelect, excludedId }: {
  folder: Folder | null
  destination: string | null
  onSelect: (id: string | null) => void
  excludedId?: string
}) {
  const [expanded, setExpanded] = useState(false)
  const id = folder?.id ?? null
  const contents = useQuery({
    queryKey: ['folder', id ?? 'root'],
    queryFn: () => request<FolderContents>(`/api/folders/${id ?? 'root'}`),
    enabled: expanded,
    retry: false,
  })
  const children = contents.data?.folders.filter((child) => child.id !== excludedId)
  return (
    <li>
      <button type="button" className={`tree-node${destination === id ? ' selected' : ''}`}
        aria-expanded={expanded} aria-pressed={destination === id}
        onClick={() => {
          onSelect(id)
          setExpanded(!expanded)
        }}>
        <span className={`tree-chevron${expanded ? ' expanded' : ''}`}><Icon name="chevron" /></span>
        <span className="tree-folder"><Icon name="folder" /></span>
        <span>{folder?.name ?? 'My Drive'}</span>
      </button>
      {expanded && (
        <div className="tree-children">
          {contents.isPending && <p role="status">Loading folders...</p>}
          {contents.isError && <p className="error" role="alert">{contents.error.message}</p>}
          {children && children.length === 0 && <p className="tree-empty">No subfolders</p>}
          {children && children.length > 0 && (
            <ul>
              {children.map((child) => (
                <FolderNode key={child.id} folder={child} destination={destination}
                  onSelect={onSelect} excludedId={excludedId} />
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  )
}
