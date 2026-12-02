// Admin knowledge base: upload PDF/DOCX/TXT documents for the AI assistant, watch them being indexed
// (stored -> extracted -> chunked -> embedded), inspect chunks, re-index, replace or delete them.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { dateTime, label } from '../format';
import type { AccountUser, KbCategory, KbDocument, KbStatus, KbVisibility, Page } from '../types';
import { Button } from '../ui/Button';
import { Card, PageHeader } from '../ui/Card';
import { ConfirmDialog, Dialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { EmptyState, ErrorNote, LoadingState, Notice } from '../ui/PageState';
import { StatusBadge } from '../ui/StatusBadge';
import { Table } from '../ui/Table';

const CATEGORIES: KbCategory[] = ['health', 'life', 'motor', 'general'];
const VISIBILITY: { value: KbVisibility; text: string }[] = [
  { value: 'public', text: 'Everyone (clients, agents, admins)' },
  { value: 'client', text: 'One client (plus their agents and admins)' },
  { value: 'internal', text: 'Admins only' },
];
const ACCEPT =
  '.pdf,.docx,.txt,application/pdf,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX = 10 * 1024 * 1024;

export function KnowledgeBase() {
  const [reloadKey, setReloadKey] = useState(0);
  const reload = () => setReloadKey((k) => k + 1);
  const status = useApi<KbStatus>('/api/v1/knowledge-base/status', reloadKey);
  const docs = useApi<Page<KbDocument>>(
    '/api/v1/knowledge-base/documents?pageSize=100&sort=title',
    reloadKey,
  );
  const working = docs.data?.data.some((d) => d.status === 'uploaded' || d.status === 'processing');

  // While something is being indexed, poll so the real status shows up without a manual refresh.
  useEffect(() => {
    if (!working) return;
    const t = setTimeout(reload, 2500);
    return () => clearTimeout(t);
  }, [working, docs.data]);

  return (
    <>
      <PageHeader
        title="Knowledge base"
        description="Documents the AI assistant answers from. Files are stored in object storage, split into chunks, embedded and indexed for semantic search."
        actions={
          <Button onClick={reload}>
            <Icon name="refresh" size={16} /> Refresh
          </Button>
        }
      />
      {status.data && <PipelineStatus s={status.data} />}
      <UploadForm onUploaded={reload} />
      <Card title="Documents">
        {docs.loading && !docs.data ? (
          <LoadingState />
        ) : docs.error ? (
          <ErrorNote error={docs.error} />
        ) : !docs.data?.data.length ? (
          <EmptyState compact text="No documents yet. Upload a PDF, DOCX or TXT file above." />
        ) : (
          <DocTable docs={docs.data.data} onChange={reload} />
        )}
      </Card>
    </>
  );
}

function PipelineStatus({ s }: { s: KbStatus }) {
  const total = Object.values(s.documents).reduce((a, b) => a + (b ?? 0), 0);
  return (
    <>
      {s.storage.provider === 'local' && (
        <Notice tone="warning">
          Azure Blob Storage is not configured: files are kept in the service&apos;s local directory.
        </Notice>
      )}
      {(!s.embedding.configured || !s.llm.configured) && (
        <Notice tone="warning">
          AI is not fully configured. {[s.embedding.problem, s.llm.problem].filter(Boolean).join(' ')}
        </Notice>
      )}
      <div className="kb-stats">
        <Stat
          label="Storage"
          value={s.storage.provider === 'azure_blob' ? 'Azure Blob' : 'Local'}
          hint={s.storage.location}
        />
        <Stat
          label="Embedding model"
          value={s.embedding.model ?? 'not set'}
          hint={`${s.embedding.dimensions} dimensions`}
        />
        <Stat label="Answer model" value={s.llm.model ?? 'not set'} hint="Azure AI Foundry" />
        <Stat
          label="Indexed"
          value={`${s.documents.indexed ?? 0} / ${total}`}
          hint={`${s.chunks} chunks${s.documents.failed ? ` · ${s.documents.failed} failed` : ''}`}
        />
      </div>
    </>
  );
}

function Stat({ label: l, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="kb-stat card">
      <small className="muted">{l}</small>
      <strong title={value}>{value}</strong>
      {hint && (
        <small className="muted" title={hint}>
          {hint}
        </small>
      )}
    </div>
  );
}

function UploadForm({ onUploaded }: { onUploaded: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<KbCategory>('general');
  const [visibility, setVisibility] = useState<KbVisibility>('public');
  const [ownerClientId, setOwner] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const { busy, error, run, fields } = useAction();
  const clients = useApi<Page<AccountUser>>(
    visibility === 'client' ? '/api/v1/users?role=client&pageSize=100' : null,
  );
  const tooBig = !!file && file.size > MAX;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    const form = new FormData();
    if (title.trim()) form.append('title', title.trim());
    form.append('category', category);
    form.append('visibility', visibility);
    if (visibility === 'client' && ownerClientId) form.append('ownerClientId', ownerClientId);
    form.append('file', file);
    const done = await run(
      () => api('/api/v1/knowledge-base/documents', { method: 'POST', body: form }),
      'Document uploaded. Indexing has started.',
    );
    if (done) {
      setFile(null);
      setTitle('');
      if (fileRef.current) fileRef.current.value = '';
      onUploaded();
    }
  }

  return (
    <Card title="Upload a document">
      <form onSubmit={submit}>
        <div className="grid">
          <Field
            label="File (PDF, DOCX or TXT, up to 10 MB)"
            required
            error={tooBig ? 'That file is larger than 10 MB.' : fields.file}
          >
            <input
              ref={fileRef}
              type="file"
              accept={ACCEPT}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </Field>
          <Field label="Title" hint="Defaults to the file name" error={fields.title}>
            <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Category" required>
            <select value={category} onChange={(e) => setCategory(e.target.value as KbCategory)}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {label(c)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Who can use it" required>
            <select value={visibility} onChange={(e) => setVisibility(e.target.value as KbVisibility)}>
              {VISIBILITY.map((v) => (
                <option key={v.value} value={v.value}>
                  {v.text}
                </option>
              ))}
            </select>
          </Field>
          {visibility === 'client' && (
            <Field label="Client" required error={fields.ownerClientId}>
              <select value={ownerClientId} onChange={(e) => setOwner(e.target.value)}>
                <option value="">Choose a client…</option>
                {clients.data?.data.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.displayName} ({c.email})
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
        <ErrorNote error={error} shownFields={['file', 'title', 'ownerClientId']} />
        <div className="form-foot">
          <Button
            type="submit"
            kind="primary"
            busy={busy}
            disabled={!file || tooBig || (visibility === 'client' && !ownerClientId)}
          >
            <Icon name="plus" size={16} /> Upload and index
          </Button>
        </div>
      </form>
    </Card>
  );
}

function DocTable({ docs, onChange }: { docs: KbDocument[]; onChange: () => void }) {
  const [confirm, setConfirm] = useState<KbDocument | null>(null);
  const [chunksOf, setChunksOf] = useState<KbDocument | null>(null);
  const { busy, run } = useAction();

  async function reindex(d: KbDocument) {
    if (
      await run(
        () => api(`/api/v1/knowledge-base/documents/${d.id}/reindex`, { method: 'POST' }),
        'Re-indexing started.',
      )
    )
      onChange();
  }
  async function remove(d: KbDocument) {
    const ok = await run(
      () => api(`/api/v1/knowledge-base/documents/${d.id}`, { method: 'DELETE' }),
      'Document deleted.',
    );
    setConfirm(null);
    if (ok !== undefined) onChange();
  }

  return (
    <>
      <Table<KbDocument>
        caption="Knowledge base documents"
        rows={docs}
        rowKey={(d) => d.id}
        columns={[
          {
            label: 'Document',
            render: (d) => (
              <>
                <a href={`/api/v1/knowledge-base/documents/${d.id}/content`} download>
                  {d.title}
                </a>
                <br />
                <small className="muted">
                  {d.fileName} · {Math.ceil(d.sizeBytes / 1024)} KB · v{d.version}
                </small>
              </>
            ),
          },
          { label: 'Category', render: (d) => label(d.category) },
          { label: 'Access', render: (d) => label(d.visibility) },
          {
            label: 'Status',
            render: (d) => (
              <>
                <StatusBadge status={d.status} />
                {d.lastError && (
                  <small className="kb-error" title={d.lastError}>
                    {d.lastError}
                  </small>
                )}
              </>
            ),
          },
          {
            label: 'Chunks',
            render: (d) => (
              <>
                {d.chunkCount}
                {d.status === 'indexed' && d.embedMs != null && (
                  <small className="muted" title="Extraction / embedding time">
                    {' '}
                    ({d.extractMs} / {d.embedMs} ms)
                  </small>
                )}
              </>
            ),
          },
          { label: 'Storage', render: (d) => (d.storageProvider === 'azure_blob' ? 'Azure Blob' : 'Local') },
          { label: 'Updated', render: (d) => dateTime(d.updatedAt) },
          {
            label: 'Actions',
            render: (d) => (
              <span className="row-actions">
                <Button size="sm" kind="ghost" onClick={() => setChunksOf(d)} disabled={!d.chunkCount}>
                  Chunks
                </Button>
                <Button
                  size="sm"
                  kind="ghost"
                  onClick={() => void reindex(d)}
                  disabled={busy}
                  aria-label={`Re-index ${d.title}`}
                >
                  <Icon name="refresh" size={14} />
                </Button>
                <Button size="sm" kind="ghost" onClick={() => setConfirm(d)} aria-label={`Delete ${d.title}`}>
                  <Icon name="trash" size={14} />
                </Button>
              </span>
            ),
          },
        ]}
      />
      {confirm && (
        <ConfirmDialog
          title="Delete document?"
          confirmLabel="Delete"
          tone="danger"
          busy={busy}
          onConfirm={() => void remove(confirm)}
          onCancel={() => setConfirm(null)}
        >
          <p>
            “{confirm.title}” will be removed from storage and its {confirm.chunkCount} indexed chunks
            deleted. The assistant will no longer use it.
          </p>
        </ConfirmDialog>
      )}
      {chunksOf && <ChunksDialog doc={chunksOf} onClose={() => setChunksOf(null)} />}
    </>
  );
}

interface ChunkRow {
  chunkIndex: number;
  section: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  content: string;
  embeddingDimensions: number;
}

function ChunksDialog({ doc, onClose }: { doc: KbDocument; onClose: () => void }) {
  const { data, error, loading } = useApi<{ data: ChunkRow[] }>(
    `/api/v1/knowledge-base/documents/${doc.id}/chunks`,
  );
  return (
    <Dialog title={`Chunks — ${doc.title}`} onClose={onClose}>
      <div className="dialog-body kb-chunks">
        {loading ? (
          <LoadingState />
        ) : error ? (
          <ErrorNote error={error} />
        ) : (
          <ol>
            {data?.data.map((c) => (
              <li key={c.chunkIndex}>
                <small className="muted">
                  #{c.chunkIndex} {c.section ? `· ${c.section}` : ''}{' '}
                  {c.pageStart ? `· p. ${c.pageStart}` : ''} · {c.embeddingDimensions}-d vector
                </small>
                <p className="pre">{c.content}</p>
              </li>
            ))}
          </ol>
        )}
      </div>
      <div className="dialog-actions">
        <Button onClick={onClose}>Close</Button>
      </div>
    </Dialog>
  );
}
