import { StorageConfigurationError } from './storage.ts';
import type { FileStorage } from './storage.ts';

export interface ArchiveRow {
  type: 'folder' | 'file';
  id: string;
  parentId: string | null;
  name: string;
  storageKey: string | null;
}

export type ArchiveEntry =
  | { type: 'folder'; path: string }
  | { type: 'file'; path: string; read: () => Promise<Buffer> };

export interface FolderDownload {
  name: string;
  entries: ArchiveEntry[];
}

function shorten(name: string, suffix: string): string {
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 && name.length - dot <= 20 ? name.slice(dot) : '';
  const stem = extension ? name.slice(0, dot) : name;
  let prefix = '';
  for (const character of stem) {
    if (Buffer.byteLength(prefix + character) > 200) break;
    prefix += character;
  }
  return `${prefix}~${suffix}${extension}`;
}

function safeSegment(name: string, id: string): string {
  let safe = name.replace(/[%<>:"/\\|?*\x00-\x1f\x7f]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
  safe = safe.replace(/[. ]+$/g, (tail) => Array.from(tail, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`).join(''));
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(safe)) {
    safe = `%${safe.charCodeAt(0).toString(16).toUpperCase()}${safe.slice(1)}`;
  }
  return Buffer.byteLength(safe) > 240 ? shorten(safe, id) : safe;
}

export function createFolderDownload(rows: ArchiveRow[], rootId: string, storage: FileStorage): FolderDownload | null {
  const root = rows.find((row) => row.type === 'folder' && row.id === rootId);
  if (!root) return null;
  const children = new Map<string, ArchiveRow[]>();
  const folderIds = new Set(rows.filter((row) => row.type === 'folder').map((row) => row.id));
  if (root.parentId && folderIds.has(root.parentId)) throw new Error('Folder hierarchy contains a cycle.');
  for (const row of rows) {
    if (row === root) continue;
    if (!row.parentId || !folderIds.has(row.parentId)) throw new Error('Folder hierarchy is incomplete.');
    const siblings = children.get(row.parentId) ?? [];
    siblings.push(row);
    children.set(row.parentId, siblings);
  }
  const rootName = safeSegment(root.name, root.id);
  const entries: ArchiveEntry[] = [{ type: 'folder', path: `${rootName}/` }];
  const queue = [{ id: root.id, path: rootName }];
  const seen = new Set([root.id]);
  for (let index = 0; index < queue.length; index++) {
    const parent = queue[index];
    if (!parent) throw new Error('Folder archive queue is invalid.');
    const names = new Set<string>();
    const siblings = children.get(parent.id) ?? [];
    siblings.sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type) || a.id.localeCompare(b.id));
    for (const row of siblings) {
      let segment = safeSegment(row.name, row.id);
      let collision = 0;
      while (names.has(segment.toLowerCase())) {
        segment = shorten(safeSegment(row.name, row.id), `${row.id}${collision ? `-${collision}` : ''}`);
        collision++;
      }
      names.add(segment.toLowerCase());
      const path = `${parent.path}/${segment}`;
      if (Buffer.byteLength(path) > 65534) throw new Error('Folder archive path is too long.');
      if (row.type === 'folder') {
        if (seen.has(row.id)) throw new Error('Folder hierarchy contains a cycle.');
        seen.add(row.id);
        entries.push({ type: 'folder', path: `${path}/` });
        queue.push({ id: row.id, path });
      } else {
        const key = row.storageKey;
        if (!key) throw new Error('File is missing its storage key.');
        entries.push({
          type: 'file',
          path,
          read: async () => {
            try {
              return await storage.download(key);
            } catch (error: unknown) {
              if (error instanceof StorageConfigurationError) throw error;
              console.error(`Failed to download storage object for file ${row.id} during folder download.`);
              throw new Error('Unable to download a file in the folder.');
            }
          },
        });
      }
    }
  }
  if (seen.size !== folderIds.size) throw new Error('Folder hierarchy is incomplete.');
  return { name: `${rootName}.zip`, entries };
}
