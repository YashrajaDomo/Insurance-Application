// Drag-and-drop (or browse) upload of several files at once, with a status line per file.
// Each file is uploaded as a document, then handed to `attach` (e.g. link it to a claim). A freshly uploaded
// document may take a moment to reach the claims service, so a 409 from `attach` is retried a few times.
import { useRef, useState, type DragEvent } from 'react';
import { api, ApiError } from '../api';
import { Icon } from './Icon';

const TYPES = ['application/pdf', 'image/png', 'image/jpeg'];
const MAX_BYTES = 10 * 1024 * 1024;

interface Item {
  key: string;
  name: string;
  state: 'uploading' | 'attaching' | 'done' | 'error';
  message?: string;
}

export interface FileDropProps {
  /** Multipart fields sent with every file (kind, relatedId, ownerClientId, ...). */
  fields: Record<string, string>;
  /** Called with the new document's id; may throw ApiError 409 while the upload is still being processed. */
  attach: (documentId: string) => Promise<unknown>;
  /** Called after each file that was attached. */
  onAttached?: () => void;
  label?: string;
  disabled?: boolean;
  /** Test seam: wait between attach retries. */
  wait?: (ms: number) => Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function FileDrop({
  fields,
  attach,
  onAttached,
  label = 'Drop files here or browse',
  disabled = false,
  wait = sleep,
}: FileDropProps) {
  const [items, setItems] = useState<Item[]>([]);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const update = (key: string, patch: Partial<Item>) =>
    setItems((cur) => cur.map((i) => (i.key === key ? { ...i, ...patch } : i)));

  async function one(file: File, key: string) {
    if (!TYPES.includes(file.type)) {
      update(key, { state: 'error', message: 'Only PDF, PNG or JPEG files can be uploaded.' });
      return;
    }
    if (file.size > MAX_BYTES) {
      update(key, { state: 'error', message: 'This file is larger than 10 MB.' });
      return;
    }
    try {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      form.append('file', file);
      const doc = await api<{ id: string }>('/api/v1/documents', { method: 'POST', body: form });
      update(key, { state: 'attaching' });
      for (let attempt = 0; ; attempt++) {
        try {
          await attach(doc.id);
          break;
        } catch (err) {
          if (err instanceof ApiError && err.status === 409 && attempt < 8) {
            await wait(750 * (attempt + 1));
            continue;
          }
          throw err;
        }
      }
      update(key, { state: 'done' });
      onAttached?.();
    } catch (err) {
      update(key, { state: 'error', message: err instanceof Error ? err.message : 'Upload failed.' });
    }
  }

  function add(files: FileList | File[] | null) {
    if (!files || disabled) return;
    const list = Array.from(files);
    const added = list.map((f, i) => ({
      key: `${Date.now()}-${i}-${f.name}`,
      name: f.name,
      state: 'uploading' as const,
    }));
    setItems((cur) => [...cur.filter((i) => i.state !== 'done'), ...added]);
    // One at a time keeps the order and is gentle on the upload rate limit.
    void (async () => {
      for (let i = 0; i < list.length; i++) await one(list[i]!, added[i]!.key);
    })();
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    add(e.dataTransfer.files);
  }

  return (
    <div className="file-drop-wrap">
      <div
        className={`file-drop${over ? ' file-drop-over' : ''}${disabled ? ' file-drop-disabled' : ''}`}
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled || undefined}
        onClick={() => !disabled && input.current?.click()}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !disabled) {
            e.preventDefault();
            input.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <Icon name="upload" size={22} />
        <span>
          <strong>{label}</strong>
          <small className="muted">PDF, PNG or JPEG · up to 10 MB each</small>
        </span>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          accept={TYPES.join(',')}
          aria-label="Choose files to upload"
          onChange={(e) => {
            add(e.target.files);
            e.target.value = '';
          }}
        />
      </div>
      {items.length > 0 && (
        <ul className="file-drop-list" aria-live="polite">
          {items.map((i) => (
            <li key={i.key} className={`file-${i.state}`}>
              <Icon
                name={i.state === 'done' ? 'check' : i.state === 'error' ? 'alert' : 'upload'}
                size={16}
              />
              <span className="file-name">{i.name}</span>
              <small className="muted">
                {i.state === 'uploading'
                  ? 'Uploading…'
                  : i.state === 'attaching'
                    ? 'Adding to your claim…'
                    : i.state === 'done'
                      ? 'Added'
                      : i.message}
              </small>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
