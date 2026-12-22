import type { FileIconName } from '../fileIcon'

type IconName = 'folder' | FileIconName | 'more' | 'chevron' | 'plus'

export function Icon({ name }: { name: IconName }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {name === 'folder' && <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H10l2 2h6.5A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z" />}
      {['file', 'document', 'spreadsheet', 'pdf', 'image'].includes(name) &&
        <><path d="M6 3.5h7l5 5v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z" /><path d="M13 3.5v5h5" /></>}
      {name === 'document' && <path d="M7.5 12h7M7.5 15h7M7.5 18h5" />}
      {name === 'spreadsheet' && <path d="M7 11h8v7H7zM11 11v7M7 14.5h8" />}
      {name === 'pdf' && <text x="5.6" y="16.5" fill="currentColor" stroke="none" fontSize="5.2" fontWeight="bold">PDF</text>}
      {name === 'image' && <><circle cx="9" cy="12" r="1" /><path d="m6.5 18 3.5-3 2 1.5 2-2 2.5 3.5" /></>}
      {name === 'more' && <><circle cx="12" cy="5" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="12" cy="19" r="1" /></>}
      {name === 'chevron' && <path d="m9 6 6 6-6 6" />}
      {name === 'plus' && <path d="M12 5v14M5 12h14" />}
    </svg>
  )
}
