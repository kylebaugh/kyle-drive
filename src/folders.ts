import type pg from 'pg';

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

export function createFolderStore(pool: pg.Pool): FolderStore {
  return {
    getRootContents: () => getChildren(pool, null),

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
      return withFolderWrite(pool, async (client) => {
        const result = await client.query('DELETE FROM public.folders WHERE id = $1 RETURNING id', [id]);
        return result.rowCount !== 0;
      });
    },
  };
}
