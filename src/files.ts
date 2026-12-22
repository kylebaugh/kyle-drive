import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { FileMetadata } from './folders.ts';
import { StorageConfigurationError } from './storage.ts';
import type { FileStorage } from './storage.ts';

export const MAX_FILE_SIZE = 5 * 1024 * 1024;

interface StoredFile extends FileMetadata {
  storageKey: string;
}

interface NewFile {
  name: string;
  folderId: string | null;
  mimeType: string;
  data: Buffer;
}

export interface FileChanges {
  name?: string | undefined;
  folderId?: string | null | undefined;
}

export interface FileRepository {
  folderExists(id: string): Promise<boolean>;
  create(id: string, file: NewFile): Promise<FileMetadata>;
  find(id: string): Promise<StoredFile | null>;
  update(id: string, changes: FileChanges): Promise<FileMetadata | null>;
  delete(id: string, removeObject: (storageKey: string) => Promise<void>): Promise<boolean>;
}

export interface FileService {
  upload(file: NewFile): Promise<FileMetadata>;
  download(id: string): Promise<{ name: string; data: Buffer } | null>;
  update(id: string, changes: FileChanges): Promise<FileMetadata | null>;
  delete(id: string): Promise<boolean>;
}

export class FileOperationError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function createFileRepository(pool: pg.Pool): FileRepository {
  return {
    async folderExists(id) {
      const result = await pool.query('SELECT 1 FROM public.folders WHERE id = $1', [id]);
      return result.rowCount !== 0;
    },
    async create(id, file) {
      const result = await pool.query<FileMetadata>(
        `INSERT INTO public.files (id, folder_id, name, storage_key, mime_type, size_bytes)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, folder_id AS "folderId", name, mime_type AS "mimeType",
                   size_bytes::text AS "sizeBytes",
                   created_at AS "createdAt", updated_at AS "updatedAt"`,
        [id, file.folderId, file.name, id, file.mimeType, file.data.length],
      );
      const metadata = result.rows[0];
      if (!metadata) throw new Error('File creation returned no record.');
      return metadata;
    },
    async find(id) {
      const result = await pool.query<StoredFile>(
        `SELECT id, folder_id AS "folderId", name, storage_key AS "storageKey",
                mime_type AS "mimeType", size_bytes::text AS "sizeBytes",
                created_at AS "createdAt", updated_at AS "updatedAt"
         FROM public.files WHERE id = $1`,
        [id],
      );
      return result.rows[0] ?? null;
    },

    async update(id, changes) {
      const result = await pool.query<FileMetadata>(
        `UPDATE public.files
         SET name = COALESCE($2, name),
             folder_id = CASE WHEN $3::boolean THEN $4::uuid ELSE folder_id END,
             updated_at = now()
         WHERE id = $1
         RETURNING id, folder_id AS "folderId", name, mime_type AS "mimeType",
                   size_bytes::text AS "sizeBytes",
                   created_at AS "createdAt", updated_at AS "updatedAt"`,
        [id, changes.name ?? null, changes.folderId !== undefined, changes.folderId ?? null],
      );
      return result.rows[0] ?? null;
    },

    async delete(id, removeObject) {
      const client = await pool.connect();
      let discard = false;
      try {
        await client.query('BEGIN');
        const result = await client.query<{ storageKey: string }>(
          'SELECT storage_key AS "storageKey" FROM public.files WHERE id = $1 FOR UPDATE',
          [id],
        );
        const file = result.rows[0];
        if (file) {
          await removeObject(file.storageKey);
          const deleted = await client.query('DELETE FROM public.files WHERE id = $1 RETURNING id', [id]);
          if (deleted.rowCount !== 1) throw new Error('Locked file metadata was not deleted.');
        }
        await client.query('COMMIT');
        return Boolean(file);
      } catch (error: unknown) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError: unknown) {
          discard = true;
          throw new AggregateError([error, rollbackError], 'File deletion rollback failed.');
        }
        throw error;
      } finally {
        client.release(discard);
      }
    },
  };
}

function isConstraint(error: unknown, code: string, constraint: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
    && 'constraint' in error && error.constraint === constraint;
}

export function createFileService(repository: FileRepository, storage: FileStorage): FileService {
  return {
    update: (id, changes) => repository.update(id, changes),

    async delete(id) {
      let storageKey: string | undefined;
      try {
        return await repository.delete(id, async (key) => {
          storageKey = key;
          try {
            await storage.remove(key);
          } catch (error: unknown) {
            if (error instanceof StorageConfigurationError) {
              throw new FileOperationError('Storage is not configured on the server.', 503);
            }
            console.error(`Storage deletion outcome is uncertain for file ${id}, object ${key}.`);
            throw new FileOperationError(
              'File deletion could not be completed. The stored file may already be gone; try deleting again.',
              502,
            );
          }
        });
      } catch (error: unknown) {
        if (error instanceof FileOperationError) throw error;
        console.error(`File deletion outcome is uncertain for file ${id}${storageKey ? `, object ${storageKey}` : ''}.`);
        throw new FileOperationError('File deletion could not be confirmed. Refresh and retry if the file is still listed.', 500);
      }
    },

    async upload(file) {
      if (file.folderId && !await repository.folderExists(file.folderId)) {
        throw new FileOperationError('Destination folder not found.', 404);
      }

      const id = randomUUID();
      try {
        await storage.upload(id, file.data, file.mimeType);
      } catch (error: unknown) {
        if (error instanceof StorageConfigurationError) {
          throw new FileOperationError('Storage is not configured on the server.', 503);
        }
        console.error(`Storage upload failed; object ${id} may require reconciliation.`);
        throw new FileOperationError('Unable to upload the file. Check server logs before retrying.', 502);
      }

      try {
        return await repository.create(id, file);
      } catch (error: unknown) {
        const duplicate = isConstraint(error, '23505', 'files_unique_sibling_name');
        const missingFolder = isConstraint(error, '23503', 'files_folder_id_fkey');
        if (!duplicate && !missingFolder) {
          console.error(`File metadata outcome is unknown for object ${id}; reconcile metadata and storage.`);
          throw new FileOperationError('File metadata could not be saved. Check server logs before retrying.', 500);
        }

        try {
          await storage.remove(id);
        } catch {
          console.error(`Failed to clean up storage object ${id} after a rejected file upload.`);
          throw new FileOperationError('Upload was rejected and storage cleanup failed. Check server logs.', 502);
        }
        if (duplicate) throw new FileOperationError('A file with that name already exists here.', 409);
        throw new FileOperationError('Destination folder not found.', 404);
      }
    },

    async download(id) {
      const file = await repository.find(id);
      if (!file) return null;
      try {
        return { name: file.name, data: await storage.download(file.storageKey) };
      } catch (error: unknown) {
        if (error instanceof StorageConfigurationError) {
          throw new FileOperationError('Storage is not configured on the server.', 503);
        }
        console.error(`Failed to download storage object for file ${id}.`);
        throw new FileOperationError('Unable to download the file.', 502);
      }
    },
  };
}
