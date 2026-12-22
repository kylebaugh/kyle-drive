import { Readable } from 'node:stream';
import express from 'express';
import type { ErrorRequestHandler } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { ZipFile } from 'yazl';
import { FileOperationError, MAX_FILE_SIZE } from './files.ts';
import type { FileService } from './files.ts';
import { FolderOperationError } from './folders.ts';
import type { FolderStore } from './folders.ts';

const folderIdSchema = z.uuid();

const folderNameSchema = z.string().trim().min(1)
  .refine((value) => Array.from(value).length <= 255 && !value.includes('\0'));

  const createFolderSchema = z.strictObject({
  name: folderNameSchema,
  parentId: folderIdSchema.nullable(),
});

const updateFolderSchema = z.strictObject({
  name: folderNameSchema.optional(),
  parentId: folderIdSchema.nullable().optional(),
}).refine((value) => value.name !== undefined || value.parentId !== undefined);

const fileNameSchema = folderNameSchema.refine((value) => !/[\/\\\x00-\x1f\x7f]/.test(value));

const uploadSchema = z.strictObject({
  name: fileNameSchema,
  folderId: z.union([z.literal(''), folderIdSchema]),
});

const updateFileSchema = z.strictObject({
  name: fileNameSchema.optional(),
  folderId: folderIdSchema.nullable().optional(),
}).refine((value) => value.name !== undefined || value.folderId !== undefined);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: 1, fields: 2, parts: 3, fieldSize: 4096 },
});

export function createApp(store: FolderStore, files: FileService) {
  const app = express();

  app.use((req, res, next) => {
    const host = req.get('host');
    let target: URL;
    try {
      if (!host) throw new Error('Missing host.');
      target = new URL(`http://${host}`);
      if (target.host.toLowerCase() !== host.toLowerCase()
        || !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)) {
        throw new Error('Non-local host.');
      }
    } catch {
      res.status(403).json({ error: { message: 'Only local requests are allowed.' } });
      return;
    }

    const origin = req.get('origin');
    if (origin && origin !== target.origin) {
      res.status(403).json({ error: { message: 'Cross-origin requests are not allowed.' } });
      return;
    }
    next();
  });

  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/folders/root', async (_req, res) => {
    try {
      res.json(await store.getRootContents());
    } catch (error: unknown) {
      logError('Failed to load root contents', error);
      res.status(500).json({ error: { message: 'Unable to load folder contents.' } });
    }
  });

  app.get('/api/folders/:id', async (req, res) => {
    const id = folderIdSchema.safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: { message: 'Invalid folder ID.' } });
      return;
    }
    try {
      const contents = await store.getFolderContents(id.data);
      if (!contents) {
        res.status(404).json({ error: { message: 'Folder not found.' } });
        return;
      }
      res.json(contents);
    } catch (error: unknown) {
      logError('Failed to load folder contents', error);
      res.status(500).json({ error: { message: 'Unable to load folder contents.' } });
    }
  });

  app.get('/api/folders/:id/download', async (req, res) => {
    const id = folderIdSchema.safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: { message: 'Invalid folder ID.' } });
      return;
    }
    try {
      const folder = await store.getFolderDownload(id.data);
      if (!folder) {
        res.status(404).json({ error: { message: 'Folder not found.' } });
        return;
      }
      const zip = new ZipFile();
      const output = zip.outputStream;
      if (!(output instanceof Readable)) throw new Error('ZIP output is not readable.');
      let stopped = false;
      const fail = (error: unknown) => {
        if (stopped) return;
        stopped = true;
        logError('Failed to create folder archive', error);
        output.unpipe(res);
        output.destroy();
        if (res.headersSent) res.destroy();
        else res.status(502).json({ error: { message: 'Unable to download the folder.' } });
      };
      zip.on('error', fail);
      output.on('error', fail);
      res.on('close', () => {
        if (!res.writableFinished) {
          stopped = true;
          output.destroy();
        }
      });
      for (const entry of folder.entries) {
        if (entry.type === 'folder') {
          zip.addEmptyDirectory(entry.path);
        } else {
          zip.addReadStreamLazy(entry.path, (callback) => {
            entry.read().then(
              (data) => {
                if (!stopped) callback(null, Readable.from(data));
              },
              (error: unknown) => {
                if (!stopped) callback(error, Readable.from([]));
              },
            );
          });
        }
      }
      res.attachment(folder.name);
      res.type('application/zip');
      res.set('X-Content-Type-Options', 'nosniff');
      output.pipe(res);
      zip.end();
    } catch (error: unknown) {
      logError('Failed to prepare folder download', error);
      if (res.headersSent) res.destroy();
      else res.status(500).json({ error: { message: 'Unable to download the folder.' } });
    }
  });

  app.post('/api/folders', async (req, res) => {
    const input = createFolderSchema.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: { message: 'Enter a folder name of 1-255 characters and a valid destination.' } });
      return;
    }
    try {
      const folder = await store.createFolder(input.data.name, input.data.parentId);
      res.status(201).json(folder);
    } catch (error: unknown) {
      if (isDatabaseError(error, '23505', 'folders_unique_sibling_name')) {
        res.status(409).json({ error: { message: 'A folder with that name already exists here.' } });
        return;
      }
      if (isDatabaseError(error, '23503', 'folders_parent_id_fkey')) {
        res.status(404).json({ error: { message: 'Destination folder not found.' } });
        return;
      }
      logError('Failed to create folder', error);
      res.status(500).json({ error: { message: 'Unable to create folder.' } });
    }
  });

  app.patch('/api/folders/:id', async (req, res) => {
    const id = folderIdSchema.safeParse(req.params.id);
    const changes = updateFolderSchema.safeParse(req.body);
    if (!id.success || !changes.success) {
      res.status(400).json({ error: { message: 'Provide a valid folder ID and name or destination.' } });
      return;
    }
    try {
      const folder = await store.updateFolder(id.data, changes.data);
      if (!folder) {
        res.status(404).json({ error: { message: 'Folder not found.' } });
        return;
      }
      res.json(folder);
    } catch (error: unknown) {
      if (error instanceof FolderOperationError) {
        res.status(error.status).json({ error: { message: error.message } });
      } else if (isDatabaseError(error, '23505', 'folders_unique_sibling_name')) {
        res.status(409).json({ error: { message: 'A folder with that name already exists in the destination. Choose a different name.' } });
      } else if (isDatabaseError(error, '23503', 'folders_parent_id_fkey')) {
        res.status(404).json({ error: { message: 'Destination folder not found.' } });
      } else {
        logError('Failed to update folder', error);
        res.status(500).json({ error: { message: 'Unable to update folder.' } });
      }
    }
  });

  app.delete('/api/folders/:id', async (req, res) => {
    const id = folderIdSchema.safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: { message: 'Invalid folder ID.' } });
      return;
    }
    try {
      if (!await store.deleteFolder(id.data)) {
        res.status(404).json({ error: { message: 'Folder not found.' } });
        return;
      }
      res.json({ deleted: true });
    } catch (error: unknown) {
      if (error instanceof FolderOperationError) {
        res.status(error.status).json({ error: { message: error.message } });
      } else {
        logError('Failed to delete folder', error);
        res.status(500).json({ error: { message: 'Unable to delete folder.' } });
      }
    }
  });

  app.post('/api/files', upload.single('file'), async (req, res) => {
    const input = uploadSchema.safeParse(req.body);
    if (!input.success || !req.file) {
      res.status(400).json({ error: { message: 'Choose a file with a valid name and destination.' } });
      return;
    }
    const mimeType = /^[\w!#$&^_.+-]+\/[\w!#$&^_.+-]+$/.test(req.file.mimetype)
      ? req.file.mimetype : 'application/octet-stream';
    try {
      const file = await files.upload({
        name: input.data.name,
        folderId: input.data.folderId || null,
        mimeType,
        data: req.file.buffer,
      });
      res.status(201).json(file);
    } catch (error: unknown) {
      if (error instanceof FileOperationError) {
        res.status(error.status).json({ error: { message: error.message } });
      } else {
        logError('Failed to upload file', error);
        res.status(500).json({ error: { message: 'Unable to upload the file.' } });
      }
    }
  });

  app.patch('/api/files/:id', async (req, res) => {
    const id = folderIdSchema.safeParse(req.params.id);
    const changes = updateFileSchema.safeParse(req.body);
    if (!id.success || !changes.success) {
      res.status(400).json({ error: { message: 'Provide a valid file ID and name or destination.' } });
      return;
    }
    try {
      const file = await files.update(id.data, changes.data);
      if (!file) {
        res.status(404).json({ error: { message: 'File not found.' } });
        return;
      }
      res.json(file);
    } catch (error: unknown) {
      if (isDatabaseError(error, '23505', 'files_unique_sibling_name')) {
        res.status(409).json({ error: { message: 'A file with that name already exists in the destination. Choose a different name.' } });
      } else if (isDatabaseError(error, '23503', 'files_folder_id_fkey')) {
        res.status(404).json({ error: { message: 'Destination folder not found.' } });
      } else {
        logError('Failed to update file', error);
        res.status(500).json({ error: { message: 'Unable to update file.' } });
      }
    }
  });

  app.delete('/api/files/:id', async (req, res) => {
    const id = folderIdSchema.safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: { message: 'Invalid file ID.' } });
      return;
    }
    try {
      if (!await files.delete(id.data)) {
        res.status(404).json({ error: { message: 'File not found.' } });
        return;
      }
      res.json({ deleted: true });
    } catch (error: unknown) {
      if (error instanceof FileOperationError) {
        res.status(error.status).json({ error: { message: error.message } });
      } else {
        logError('Failed to delete file', error);
        res.status(500).json({ error: { message: 'Unable to delete file.' } });
      }
    }
  });

  app.get('/api/files/:id/download', async (req, res) => {
    const id = folderIdSchema.safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: { message: 'Invalid file ID.' } });
      return;
    }
    try {
      const file = await files.download(id.data);
      if (!file) {
        res.status(404).json({ error: { message: 'File not found.' } });
        return;
      }
      res.attachment(file.name);
      res.type('application/octet-stream');
      res.set('X-Content-Type-Options', 'nosniff');
      res.send(file.data);
    } catch (error: unknown) {
      if (error instanceof FileOperationError) {
        res.status(error.status).json({ error: { message: error.message } });
      } else {
        logError('Failed to download file', error);
        res.status(500).json({ error: { message: 'Unable to download the file.' } });
      }
    }
  });

  const jsonErrorHandler: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (error instanceof multer.MulterError) {
      const tooLarge = error.code === 'LIMIT_FILE_SIZE';
      res.status(tooLarge ? 413 : 400).json({
        error: { message: tooLarge ? 'Files must be 5 MiB or smaller.' : 'Invalid upload request.' },
      });
      return;
    }
    if (error instanceof SyntaxError && 'status' in error && error.status === 400) {
      res.status(400).json({ error: { message: 'Invalid JSON body.' } });
      return;
    }
    if (error instanceof Error && 'status' in error && error.status === 413) {
      res.status(413).json({ error: { message: 'Request body is too large.' } });
      return;
    }
    next(error);
  };
  app.use(jsonErrorHandler);
  return app;
}

function isDatabaseError(error: unknown, code: string, constraint: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
    && 'constraint' in error && error.constraint === constraint;
}

function logError(message: string, error: unknown): void {
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
    && /^[A-Z0-9_]{1,30}$/.test(error.code) ? ` (${error.code})` : '';
  console.error(`${message}${code}.`);
}
