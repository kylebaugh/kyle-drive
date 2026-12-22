import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient } from '@supabase/supabase-js';

export const STORAGE_BUCKET = 'kyle-drive-files';

export interface FileStorage {
  upload(key: string, data: Buffer, contentType: string): Promise<void>;
  download(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}

export class StorageConfigurationError extends Error {}

export function createFileStorage(): FileStorage {
  let client: SupabaseClient | undefined;

  function bucket() {
    if (!client) {
      const url = process.env.SUPABASE_URL;
      const key = process.env.SUPABASE_SECRET_KEY;
      if (!url || !key) {
        throw new StorageConfigurationError('Supabase Storage is not configured.');
      }
      client = createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    }
    return client.storage.from(STORAGE_BUCKET);
  }

  return {
    async upload(key, data, contentType) {
      const result = await bucket().upload(key, data, { contentType, upsert: false });
      if (result.error) throw new Error('Storage upload failed.');
    },
    async download(key) {
      const result = await bucket().download(key);
      if (result.error) throw new Error('Storage download failed.');
      return Buffer.from(await result.data.arrayBuffer());
    },
    async remove(key) {
      const result = await bucket().remove([key]);
      if (result.error) throw new Error('Storage cleanup failed.');
    },
  };
}
