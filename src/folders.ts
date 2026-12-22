import type pg from 'pg';
import { StorageConfigurationError } from './storage.ts';
import type { FileStorage } from './storage.ts';
import { createFolderDownload } from './folder-archive.ts';
import type { ArchiveRow, FolderDownload } from './folder-archive.ts';

export interface Folder {
  id: string;
  parentId: string | null;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface FileMetadata {
  id: string;
  folderId: string | null;
  name: string;
  mimeType: string;
  sizeBytes: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface RootContents {
  folders: Folder[];
  files: FileMetadata[];
}

export interface Breadcrumb {
  id: string;
  name: string;
}

export interface FolderContents extends RootContents {
  folder: Folder;
  breadcrumbs: Breadcrumb[];
}

export interface FolderStore {
  getRootContents(): Promise<RootContents>;
  getFolderContents(id: string): Promise<FolderContents | null>;
  getFolderDownload(id: string): Promise<FolderDownload | null>;
  createFolder(name: string, parentId: string | null): Promise<Folder>;
  updateFolder(id: string, changes: FolderChanges): Promise<Folder | null>;
  deleteFolder(id: string): Promise<boolean>;
}

export interface FolderChanges {
  name?: string | undefined;
  parentId?: string | null | undefined;
}

export class FolderOperationError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function withFolderWrite<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('kyle-drive-folder-writes'))");
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error: unknown) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError: unknown) {
      discard = true;
      throw new AggregateError([error, rollbackError], 'Folder transaction rollback failed.');
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

export async function createRootFolders(pool: pg.Pool, names: readonly string[]): Promise<string[]> {
  return withFolderWrite(pool, async (client) => {
    const result = await client.query<{ name: string }>(
      `INSERT INTO public.folders (name, parent_id)
       SELECT name, NULL FROM unnest($1::text[]) AS names(name)
       ON CONFLICT ON CONSTRAINT folders_unique_sibling_name DO NOTHING
       RETURNING name`,
      [names],
    );
    return result.rows.map((row) => row.name);
  });
}

async function getChildren(pool: pg.Pool, parentId: string | null): Promise<RootContents> {
  const folderCondition = parentId === null ? 'parent_id IS NULL' : 'parent_id = $1';
  const fileCondition = parentId === null ? 'folder_id IS NULL' : 'folder_id = $1';
  const values = parentId === null ? [] : [parentId];
  const [folders, files] = await Promise.all([
    pool.query<Folder>(
      `SELECT id, parent_id AS "parentId", name,
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM public.folders
       WHERE ${folderCondition}
       ORDER BY name, id`,
      values,
    ),
    pool.query<FileMetadata>(
      `SELECT id, folder_id AS "folderId", name, mime_type AS "mimeType",
              size_bytes::text AS "sizeBytes",
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM public.files
       WHERE ${fileCondition}
       ORDER BY name, id`,
      values,
    ),
  ]);
  return { folders: folders.rows, files: files.rows };
}

export function createFolderStore(pool: pg.Pool, storage: FileStorage): FolderStore {
  return {
    getRootContents: () => getChildren(pool, null),

    async getFolderDownload(id) {
      const result = await pool.query<ArchiveRow>(
        `WITH RECURSIVE subtree AS (
           SELECT id FROM public.folders WHERE id = $1
           UNION
           SELECT child.id FROM public.folders child
           JOIN subtree parent ON child.parent_id = parent.id
         )
         SELECT 'folder' AS type, folder.id, folder.parent_id AS "parentId",
                folder.name, NULL::text AS "storageKey"
         FROM public.folders folder JOIN subtree ON subtree.id = folder.id
         UNION ALL
         SELECT 'file' AS type, file.id, file.folder_id AS "parentId",
                file.name, file.storage_key AS "storageKey"
         FROM public.files file JOIN subtree ON subtree.id = file.folder_id`,
        [id],
      );
      return createFolderDownload(result.rows, id, storage);
    },

    async getFolderContents(id) {
      const ancestors = await pool.query<Folder & { depth: number; isCycle: boolean }>(
        `WITH RECURSIVE ancestors AS (
           SELECT id, parent_id, name, created_at, updated_at, 0 AS depth
           FROM public.folders WHERE id = $1
           UNION ALL
           SELECT f.id, f.parent_id, f.name, f.created_at, f.updated_at, a.depth + 1
           FROM public.folders f JOIN ancestors a ON f.id = a.parent_id
         ) CYCLE id SET is_cycle USING cycle_path
         SELECT id, parent_id AS "parentId", name,
                created_at AS "createdAt", updated_at AS "updatedAt",
                depth, is_cycle AS "isCycle"
         FROM ancestors ORDER BY depth DESC`,
        [id],
      );
      if (ancestors.rows.length === 0) return null;
      if (ancestors.rows.some((row) => row.isCycle)) {
        throw new Error('Folder hierarchy contains a cycle.');
      }

      const current = ancestors.rows.find((row) => row.depth === 0);
      if (!current) throw new Error('Folder hierarchy is missing its starting folder.');
      const { depth: _depth, isCycle: _isCycle, ...folder } = current;
      const breadcrumbs = ancestors.rows.map(({ id: ancestorId, name }) => ({ id: ancestorId, name }));
      return { folder, breadcrumbs, ...await getChildren(pool, id) };
    },

    async createFolder(name, parentId) {
      return withFolderWrite(pool, async (client) => {
        const result = await client.query<Folder>(
          `INSERT INTO public.folders (name, parent_id)
           VALUES ($1, $2)
           RETURNING id, parent_id AS "parentId", name,
                     created_at AS "createdAt", updated_at AS "updatedAt"`,
          [name, parentId],
        );
        const folder = result.rows[0];
        if (!folder) throw new Error('Folder creation returned no record.');
        return folder;
      });
    },

    async updateFolder(id, changes) {
      return withFolderWrite(pool, async (client) => {
        const current = await client.query('SELECT id FROM public.folders WHERE id = $1', [id]);
        if (current.rowCount === 0) return null;

        if (changes.parentId !== undefined && changes.parentId !== null) {
          const ancestors = await client.query<{ id: string }>(
            `WITH RECURSIVE ancestors AS (
               SELECT id, parent_id FROM public.folders WHERE id = $1
               UNION
               SELECT f.id, f.parent_id FROM public.folders f
               JOIN ancestors a ON f.id = a.parent_id
             )
             SELECT id FROM ancestors`,
            [changes.parentId],
          );
          if (ancestors.rows.length === 0) {
            throw new FolderOperationError('Destination folder not found.', 404);
          }
          if (ancestors.rows.some((row) => row.id === id)) {
            throw new FolderOperationError('A folder cannot be moved into itself or its descendants.', 409);
          }
        }

        const result = await client.query<Folder>(
          `UPDATE public.folders
           SET name = COALESCE($2, name),
               parent_id = CASE WHEN $3::boolean THEN $4::uuid ELSE parent_id END,
               updated_at = now()
           WHERE id = $1
           RETURNING id, parent_id AS "parentId", name,
                     created_at AS "createdAt", updated_at AS "updatedAt"`,
          [id, changes.name ?? null, changes.parentId !== undefined, changes.parentId ?? null],
        );
        return result.rows[0] ?? null;
      });
    },

    async deleteFolder(id) {
      let removalAttempted = false;
      try {
        return await withFolderWrite(pool, async (client) => {
          const folders = await client.query<{ id: string }>(
            `WITH RECURSIVE subtree AS (
               SELECT id FROM public.folders WHERE id = $1
               UNION
               SELECT child.id FROM public.folders child
               JOIN subtree parent ON child.parent_id = parent.id
             )
             SELECT folder.id FROM public.folders folder
             JOIN subtree ON subtree.id = folder.id
             ORDER BY folder.id FOR UPDATE OF folder`,
            [id],
          );
          if (folders.rows.length === 0) return false;

          const files = await client.query<{ id: string; storageKey: string }>(
            `SELECT id, storage_key AS "storageKey"
             FROM public.files WHERE folder_id = ANY($1::uuid[])
             ORDER BY id FOR UPDATE`,
            [folders.rows.map((folder) => folder.id)],
          );
          let removed = 0;
          for (const file of files.rows) {
            try {
              removalAttempted = true;
              await storage.remove(file.storageKey);
              removed++;
            } catch (error: unknown) {
              if (error instanceof StorageConfigurationError && removed === 0) {
                throw new FolderOperationError('Storage is not configured on the server.', 503);
              }
              console.error(`Folder deletion stopped at file ${file.id}, object ${file.storageKey}; ${removed} earlier objects were removed.`);
              throw new FolderOperationError(
                'Folder deletion was not completed. Some files may already be permanently deleted; retry to finish.',
                502,
              );
            }
          }
          if (files.rows.length > 0) {
            const deleted = await client.query(
              'DELETE FROM public.files WHERE id = ANY($1::uuid[])',
              [files.rows.map((file) => file.id)],
            );
            if (deleted.rowCount !== files.rows.length) throw new Error('Locked file metadata was not fully deleted.');
          }
          const result = await client.query('DELETE FROM public.folders WHERE id = $1 RETURNING id', [id]);
          if (result.rowCount !== 1) throw new Error('Locked folder was not deleted.');
          return true;
        });
      } catch (error: unknown) {
        if (error instanceof FolderOperationError) throw error;
        if (removalAttempted) {
          console.error(`Folder deletion outcome is uncertain for folder ${id}; stored files may already have been removed.`);
          throw new FolderOperationError(
            'Folder deletion could not be confirmed. Some files may already be permanently deleted; refresh and retry if the folder remains.',
            500,
          );
        }
        throw error;
      }
    },
  };
}
