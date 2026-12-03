// TEST-ONLY doubles for the knowledge base: a deterministic AI client and a failure-injecting storage.
// The fake embedder hashes words into a fixed-size vector (bag of words), so texts that share words are
// similar — enough to test retrieval, ranking and access filtering without calling Azure. It is never used
// by the running service (buildService only uses it when a test passes `ai`).
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import {
  AiError,
  messageText,
  type AiClient,
  type ChatMessage,
  type ChatOptions,
  type ChatResult,
} from '@insurance/service-kit';
import type { DocumentStorage, PutOptions } from '../src/storage.js';

const STOP = new Set(
  'the a an and or of to in for is are be on with by at as it this that what how do i my'.split(' '),
);

export function bagOfWordsVector(text: string, dims = 1536): number[] {
  const v = new Array<number>(dims).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (STOP.has(word) || word.length < 3) continue;
    const h = createHash('md5').update(word).digest();
    v[h.readUInt32LE(0) % dims]! += 1;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

export class FakeAi implements AiClient {
  readonly embeddingModel = 'fake-embedding';
  readonly chatModel = 'fake-chat';
  readonly dimensions = 1536;
  /** Every message list sent to the "LLM" — used to prove unauthorised text never reaches it. */
  readonly chatCalls: ChatMessage[][] = [];
  /** Options of every chat call (e.g. JSON mode for claim-document reading). */
  readonly chatOptions: (ChatOptions | undefined)[] = [];
  embedCalls = 0;
  embeddedTexts = 0;
  failEmbed: AiError | undefined;
  failChat: AiError | undefined;
  answer = (messages: ChatMessage[]) =>
    `Based on the documents [1]. ${messageText(messages.at(-1)!).includes('[2]') ? 'Also [2].' : ''}`;

  embeddingProblem() {
    return undefined;
  }
  chatProblem() {
    return undefined;
  }
  async embed(texts: string[]): Promise<number[][]> {
    if (this.failEmbed) throw this.failEmbed;
    this.embedCalls++;
    this.embeddedTexts += texts.length;
    return texts.map((t) => bagOfWordsVector(t, this.dimensions));
  }
  async chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResult> {
    this.chatCalls.push(messages);
    this.chatOptions.push(options);
    if (this.failChat) throw this.failChat;
    return { content: this.answer(messages), model: this.chatModel, finishReason: 'stop' };
  }
  /** All text the LLM has ever been sent. */
  allPromptText(): string {
    return this.chatCalls
      .flat()
      .map((m) => messageText(m))
      .join('\n');
  }
}

/** Wraps a real storage and can be told to fail puts or reads. */
export class FlakyStorage implements DocumentStorage {
  failPut = false;
  failRead = false;
  readonly removed: string[] = [];
  constructor(private readonly inner: DocumentStorage) {}
  get provider() {
    return this.inner.provider;
  }
  get location() {
    return this.inner.location;
  }
  async put(data: Buffer, opts?: PutOptions) {
    if (this.failPut) throw new Error('simulated blob upload failure');
    return this.inner.put(data, opts);
  }
  async read(key: string) {
    if (this.failRead) throw new Error('simulated blob read failure');
    return this.inner.read(key);
  }
  async remove(key: string) {
    this.removed.push(key);
    return this.inner.remove(key);
  }
}

/** A minimal but valid .docx (word/document.xml with one paragraph per line). */
export async function buildDocx(paragraphs: string[]): Promise<Buffer> {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs
      .map((p) => `<w:p><w:r><w:t xml:space="preserve">${esc(p)}</w:t></w:r></w:p>`)
      .join('')}</w:body></w:document>`,
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}
