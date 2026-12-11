import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { env, ROOT_DIR } from '../env';

/** Where encrypted file blobs live. Callers encrypt before `put`. */
export interface FileStore {
  put(key: string, blob: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  /** Deleting a key that does not exist is not an error. */
  delete(key: string): Promise<void>;
}

class DiskStore implements FileStore {
  constructor(private readonly dir: string) {}

  private resolve(key: string): string {
    const full = path.resolve(this.dir, key);
    if (!full.startsWith(path.resolve(this.dir) + path.sep))
      throw new Error('Invalid storage key.');
    return full;
  }

  async put(key: string, blob: Buffer): Promise<void> {
    const file = this.resolve(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, blob);
  }

  get(key: string): Promise<Buffer> {
    return readFile(this.resolve(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }
}

/** Any S3-compatible bucket (Supabase Storage in the hosted deployment). */
class S3Store implements FileStore {
  private readonly client = new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION ?? 'auto',
    forcePathStyle: true,
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID!, secretAccessKey: env.S3_SECRET_ACCESS_KEY! },
  });
  private readonly bucket = env.S3_BUCKET!;

  async put(key: string, blob: Buffer): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: blob,
        ContentType: 'application/octet-stream',
      }),
    );
  }

  async get(key: string): Promise<Buffer> {
    const out = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!out.Body) throw new Error('Stored file is empty.');
    return Buffer.from(await out.Body.transformToByteArray());
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

export const fileStore: FileStore =
  env.FILE_STORE === 's3'
    ? new S3Store()
    : new DiskStore(path.resolve(ROOT_DIR, env.FILE_STORE_DIR));
