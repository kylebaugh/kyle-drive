import { createApp } from './app.ts';
import { createPool } from './db.ts';
import { createFolderStore } from './folders.ts';
import { createFileRepository, createFileService } from './files.ts';
import { createFileStorage } from './storage.ts';

const port = Number(process.env.PORT ?? 3001);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}

const pool = createPool();
const storage = createFileStorage();
const app = createApp(createFolderStore(pool, storage), createFileService(createFileRepository(pool), storage));
app.listen(port, '127.0.0.1', () => {
  console.log(`API listening at http://127.0.0.1:${port}`);
});
