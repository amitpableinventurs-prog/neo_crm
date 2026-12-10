/**
 * Uploaded file storage in MongoDB (collection `sys_files`, unreachable through /api/db).
 * Only raster images are accepted: logos, favicons and photos. SVG is rejected because it can
 * carry scripts.
 */
import crypto from 'node:crypto';
import { Binary } from 'mongodb';
import { mongoDb } from './store.ts';

interface StoredFileRecord {
  _id: string;
  storagePath: string;
  contentType: string;
  size: number;
  data: Binary;
  uploadedBy: string;
  createdAt: Date;
}

const MAX_BYTES = 5 * 1024 * 1024;
const PATH_PATTERN = /^companies\/[A-Za-z0-9_-]{1,128}\/[A-Za-z0-9_./-]{1,200}$/;

function sniffImageType(data: Buffer): string | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length >= 12 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  if (data.length >= 6 && (data.toString('ascii', 0, 6) === 'GIF87a' || data.toString('ascii', 0, 6) === 'GIF89a')) {
    return 'image/gif';
  }
  if (data.length >= 4 && data[0] === 0 && data[1] === 0 && data[2] === 1 && data[3] === 0) return 'image/x-icon';
  return null;
}

function files() {
  return mongoDb().collection<StoredFileRecord>('sys_files');
}

export async function saveUploadedFile(params: {
  storagePath: string;
  contentType: string;
  data: Buffer;
  uploadedBy: string;
}): Promise<{ id: string; url: string; contentType: string; size: number }> {
  if (!PATH_PATTERN.test(params.storagePath) || params.storagePath.includes('..')) {
    throw new Error('Invalid storage path.');
  }
  if (params.data.length === 0) throw new Error('The file is empty.');
  if (params.data.length > MAX_BYTES) throw new Error('Files must be 5 MB or smaller.');
  const detected = sniffImageType(params.data);
  if (!detected) throw new Error('Only PNG, JPEG, WebP, GIF or ICO images can be uploaded.');

  const id = crypto.randomBytes(18).toString('base64url');
  await files().insertOne({
    _id: id,
    storagePath: params.storagePath,
    contentType: detected,
    size: params.data.length,
    data: new Binary(params.data),
    uploadedBy: params.uploadedBy,
    createdAt: new Date(),
  });
  return { id, url: `/api/files/${id}`, contentType: detected, size: params.data.length };
}

export async function getStoredFile(id: string): Promise<{ contentType: string; data: Buffer } | null> {
  if (!/^[A-Za-z0-9_-]{10,64}$/.test(id)) return null;
  const rec = await files().findOne({ _id: id });
  if (!rec) return null;
  return { contentType: rec.contentType, data: Buffer.from(rec.data.buffer) };
}
