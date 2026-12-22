import type pg from 'pg';
import type { FileService } from '../files.ts';
import type { FolderStore } from '../folders.ts';

const samples = [
  ['Coding', 'Project Ideas', 'Features', 'Project,Status\nFile organizer,Planning\nRecipe app,Idea\n'],
  ['D&D', 'Campaign Notes', 'Maps', 'Character,Class\nAvery,Bard\nMorgan,Ranger\n'],
  ['Dogs', 'Care', 'Photos', 'Task,Frequency\nWalk,Daily\nGrooming,Monthly\n'],
  ['Home', 'Projects', 'Inspiration', 'Project,Status\nPaint room,Planning\nOrganize shelf,Idea\n'],
  ['Music', 'Playlists', 'Artwork', 'Song,Category\nMorning tune,Relaxing\nEvening rhythm,Upbeat\n'],
  ['Pictures', 'Collections', 'Artwork', 'Collection,Season\nLandscapes,Spring\nSnapshots,Summer\n'],
  ['Theatre', 'Productions', 'Designs', 'Production,Stage\nSample play,Planning\nWorkshop,Rehearsal\n'],
] as const;

export const DEFAULT_ROOT_FOLDERS = samples.map(([name]) => name);

function samplePdf(label: string): Buffer {
  const stream = `BT /F1 18 Tf 50 750 Td (Sample ${label} document) Tj ET\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
  ];
  let content = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(content));
    content += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(content);
  content += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) content += `${String(offset).padStart(10, '0')} 00000 n \n`;
  content += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(content);
}

const sampleImage = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect width="320" height="180" rx="18" fill="#e4f1e7"/><circle cx="160" cy="90" r="52" fill="#79b89d"/><path d="M75 132l57-52 37 34 27-25 49 43z" fill="#28694e"/></svg>\n',
);

export async function clearDemoRecords(pool: Pick<pg.Pool, 'connect'>): Promise<void> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM public.files');
    await client.query('DELETE FROM public.folders');
    await client.query('COMMIT');
  } catch (error: unknown) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError: unknown) {
      discard = true;
      throw new AggregateError([error, rollbackError], 'Database cleanup and rollback failed.');
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

export async function resetDemo(
  emptyBucket: () => Promise<void>,
  clearRecords: () => Promise<void>,
  folders: Pick<FolderStore, 'createFolder'>,
  files: Pick<FileService, 'upload'>,
  onRootComplete: (name: string) => void,
): Promise<void> {
  await emptyBucket();
  await clearRecords();

  for (const [name, topic, nested, csv] of samples) {
    const root = await folders.createFolder(name, null);
    const sample = await folders.createFolder('Sample Data', root.id);
    const topicFolder = await folders.createFolder(topic, sample.id);
    const nestedFolder = await folders.createFolder(nested, topicFolder.id);
    for (const file of [
      { folderId: sample.id, name: 'Read me.txt', mimeType: 'text/plain', data: Buffer.from(`Sample data for ${name}. These example files can be deleted.\n`) },
      { folderId: topicFolder.id, name: 'Sample list.csv', mimeType: 'text/csv', data: Buffer.from(csv) },
      { folderId: topicFolder.id, name: 'Sample overview.pdf', mimeType: 'application/pdf', data: samplePdf(name) },
      { folderId: nestedFolder.id, name: 'Sample image.svg', mimeType: 'image/svg+xml', data: sampleImage },
    ]) {
      await files.upload(file);
    }
    onRootComplete(name);
  }
}
