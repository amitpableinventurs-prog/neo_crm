/**
 * Stand-in for `firebase/storage`, backed by the local server (/api/files). Images are stored
 * in PostgreSQL and served from /api/files/<id>, so uploaded logos work like normal image URLs.
 */
import { BackendError, getStoredToken } from './api';

export interface FirebaseStorage {
  readonly type: 'storage';
}

export interface StorageReference {
  fullPath: string;
  /** @internal URL assigned by the server after upload. */
  _url?: string;
}

export interface UploadResult {
  ref: StorageReference;
  metadata: { fullPath: string; contentType: string; size: number };
}

export function getStorage(): FirebaseStorage {
  return { type: 'storage' };
}

export function ref(_storage: FirebaseStorage, path: string): StorageReference {
  return { fullPath: path };
}

export async function uploadBytes(
  storageRef: StorageReference,
  data: Blob,
  metadata?: { contentType?: string; customMetadata?: Record<string, string> }
): Promise<UploadResult> {
  const res = await fetch(`/api/files/upload?path=${encodeURIComponent(storageRef.fullPath)}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${getStoredToken()}`,
      'Content-Type': metadata?.contentType || data.type || 'application/octet-stream',
    },
    body: data,
  });
  const json = (await res.json().catch(() => ({}))) as {
    url?: string;
    contentType?: string;
    size?: number;
    code?: string;
    error?: string;
  };
  if (!res.ok || !json.url) {
    throw new BackendError(json.code || 'storage/unknown', json.error || 'Upload failed.', res.status);
  }
  storageRef._url = json.url;
  return {
    ref: storageRef,
    metadata: { fullPath: storageRef.fullPath, contentType: json.contentType || '', size: json.size || 0 },
  };
}

export async function getDownloadURL(storageRef: StorageReference): Promise<string> {
  if (!storageRef._url) {
    throw new BackendError('storage/object-not-found', 'Upload the file before requesting its URL.', 404);
  }
  return storageRef._url;
}
