import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { env } from '../env';

/**
 * Envelope encryption for uploaded files.
 *
 * Each file gets its own random 256-bit data key and is encrypted with
 * AES-256-GCM. The data key is itself encrypted ("wrapped") with the master key
 * from the environment and stored next to the version row. The file store only
 * ever sees ciphertext; deleting the row makes the stored bytes unreadable even
 * if a copy of the blob survives somewhere.
 */

const IV_BYTES = 12;
const TAG_BYTES = 16;

function masterKey(): Buffer {
  const key = Buffer.from(env.FILE_MASTER_KEY, 'base64');
  if (key.length !== 32) throw new Error('FILE_MASTER_KEY must be 32 bytes, base64-encoded.');
  return key;
}

function seal(key: Buffer, plain: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]);
}

function open(key: Buffer, sealed: Buffer): Buffer {
  if (sealed.length < IV_BYTES + TAG_BYTES) throw new Error('Ciphertext is too short.');
  const iv = sealed.subarray(0, IV_BYTES);
  const tag = sealed.subarray(sealed.length - TAG_BYTES);
  const body = sealed.subarray(IV_BYTES, sealed.length - TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

export function encryptFile(plain: Buffer): { blob: Buffer; wrappedKey: string } {
  const dataKey = randomBytes(32);
  return { blob: seal(dataKey, plain), wrappedKey: seal(masterKey(), dataKey).toString('base64') };
}

export function decryptFile(blob: Buffer, wrappedKey: string): Buffer {
  const dataKey = open(masterKey(), Buffer.from(wrappedKey, 'base64'));
  return open(dataKey, blob);
}
