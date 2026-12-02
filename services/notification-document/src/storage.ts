// File storage for document bytes. Keys are random UUIDs generated here, never user-supplied names.
// Two implementations: Azure Blob Storage (private container) and a local directory (tests / offline dev).
import { randomUUID } from 'node:crypto';
import { createReadStream, mkdirSync } from 'node:fs';
import { rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ContainerClient } from '@azure/storage-blob';

export interface PutOptions {
  contentType?: string;
  /** Small ASCII-safe metadata stored with the object (Azure blob metadata). */
  metadata?: Record<string, string>;
}

export interface DocumentStorage {
  /** `azure_blob` or `local` — recorded with knowledge-base documents so the UI shows where files live. */
  readonly provider: 'azure_blob' | 'local';
  /** Container (Azure) or directory (local) the keys live in. */
  readonly location: string;
  /** Stores the bytes under a new random key and returns the key. */
  put(data: Buffer, opts?: PutOptions): Promise<string>;
  /** Opens the stored bytes; rejects if the key does not exist. */
  read(key: string): Promise<Readable>;
  remove(key: string): Promise<void>;
}

const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertKey(key: string): void {
  if (!KEY_RE.test(key)) throw new Error('invalid storage key');
}

/** Reads a whole stored object into memory (files are at most 10 MiB). */
export async function readAll(storage: DocumentStorage, key: string): Promise<Buffer> {
  const stream = await storage.read(key);
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(Buffer.isBuffer(part) ? part : Buffer.from(part as string));
  return Buffer.concat(parts);
}

export class LocalFileStorage implements DocumentStorage {
  readonly provider = 'local' as const;
  readonly location: string;
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = path.resolve(dir);
    this.location = this.dir;
    mkdirSync(this.dir, { recursive: true });
  }

  /** Only UUID keys are accepted, so a key can never point outside the storage directory. */
  private pathFor(key: string): string {
    assertKey(key);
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

/**
 * Azure Blob Storage. Objects are `<prefix><uuid>` block blobs in a private container (no anonymous access).
 * Auth is decided by the caller: account connection string, or DefaultAzureCredential (managed identity,
 * workload identity or `az login`) with the "Storage Blob Data Contributor" role.
 */
export class AzureBlobStorage implements DocumentStorage {
  readonly provider = 'azure_blob' as const;
  readonly location: string;

  constructor(
    private readonly container: ContainerClient,
    private readonly prefix: string,
  ) {
    this.location = `${container.accountName}/${container.containerName}/${prefix}`;
  }

  private blob(key: string) {
    assertKey(key);
    return this.container.getBlockBlobClient(`${this.prefix}${key}`);
  }

  async put(data: Buffer, opts: PutOptions = {}): Promise<string> {
    const key = randomUUID();
    await this.blob(key).uploadData(data, {
      blobHTTPHeaders: { blobContentType: opts.contentType ?? 'application/octet-stream' },
      ...(opts.metadata ? { metadata: opts.metadata } : {}),
      // Never overwrite: the key is new, so an existing blob means something is wrong.
      conditions: { ifNoneMatch: '*' },
    });
    return key;
  }

  async read(key: string): Promise<Readable> {
    const res = await this.blob(key).download();
    const body = res.readableStreamBody;
    if (!body) throw new Error('blob has no body');
    return body instanceof Readable ? body : Readable.from(body as AsyncIterable<Buffer>);
  }

  async remove(key: string): Promise<void> {
    await this.blob(key).deleteIfExists({ deleteSnapshots: 'include' });
  }

  async exists(key: string): Promise<boolean> {
    return this.blob(key).exists();
  }
}

/**
 * Writes go to the primary store; reads and deletes fall back to the legacy store for objects written
 * before the switch to Azure (e.g. policy PDFs generated while the service used the local directory).
 */
export class FallbackStorage implements DocumentStorage {
  get provider() {
    return this.primary.provider;
  }
  get location() {
    return this.primary.location;
  }

  constructor(
    private readonly primary: DocumentStorage,
    private readonly legacy: DocumentStorage,
  ) {}

  put(data: Buffer, opts?: PutOptions) {
    return this.primary.put(data, opts);
  }

  async read(key: string): Promise<Readable> {
    try {
      return await this.primary.read(key);
    } catch {
      return this.legacy.read(key);
    }
  }

  async remove(key: string): Promise<void> {
    await this.primary.remove(key);
    await this.legacy.remove(key).catch(() => undefined);
  }
}

/** Connects to Azure Blob Storage and makes sure the private container exists. */
export async function connectAzureContainer(opts: {
  connectionString?: string;
  accountUrl?: string;
  container: string;
}): Promise<ContainerClient> {
  const { BlobServiceClient } = await import('@azure/storage-blob');
  let service: InstanceType<typeof BlobServiceClient>;
  if (opts.connectionString) {
    service = BlobServiceClient.fromConnectionString(opts.connectionString, {
      retryOptions: { maxTries: 4, tryTimeoutInMs: 30_000 },
    });
  } else if (opts.accountUrl) {
    const { DefaultAzureCredential } = await import('@azure/identity');
    service = new BlobServiceClient(opts.accountUrl, new DefaultAzureCredential(), {
      retryOptions: { maxTries: 4, tryTimeoutInMs: 30_000 },
    });
  } else {
    throw new Error('AZURE_STORAGE_CONNECTION_STRING or AZURE_STORAGE_ACCOUNT_URL is required');
  }
  const container = service.getContainerClient(opts.container);
  // No `access` option = private container: every read needs credentials.
  await container.createIfNotExists();
  return container;
}
