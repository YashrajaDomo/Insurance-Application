// File storage for document bytes. Keys are random UUIDs generated here, never user-supplied names.
import { randomUUID } from 'node:crypto';
import { createReadStream, mkdirSync } from 'node:fs';
import { rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';

export interface DocumentStorage {
  /** Stores the bytes under a new random key and returns the key. */
  put(data: Buffer): Promise<string>;
  /** Opens the stored bytes; rejects if the key does not exist. */
  read(key: string): Promise<Readable>;
  remove(key: string): Promise<void>;
}

const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class LocalFileStorage implements DocumentStorage {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = path.resolve(dir);
    mkdirSync(this.dir, { recursive: true });
  }

  /** Only UUID keys are accepted, so a key can never point outside the storage directory. */
  private pathFor(key: string): string {
    if (!KEY_RE.test(key)) throw new Error('invalid storage key');
    return path.join(this.dir, key);
  }

  async put(data: Buffer): Promise<string> {
    const key = randomUUID();
    await writeFile(this.pathFor(key), data, { flag: 'wx' });
    return key;
  }

  async read(key: string): Promise<Readable> {
    const file = this.pathFor(key);
    await stat(file);
    return createReadStream(file);
  }

  async remove(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }
}
