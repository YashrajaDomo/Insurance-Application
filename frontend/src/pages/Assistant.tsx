// AI assistant: chat over the insurance documents the signed-in user may read (RAG on the backend).
// Answers cite numbered sources; the assistant is informational only and cannot change any record.
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { api, ApiError } from '../api';
import { useUser } from '../hooks';
import { label } from '../format';
import type { AnswerSource, AssistantAnswer, KbCategory, Role } from '../types';
import { Button } from '../ui/Button';
import { PageHeader } from '../ui/Card';
import { Icon } from '../ui/Icon';

interface Turn {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  answer?: AssistantAnswer;
  error?: string;
}

const SUGGESTIONS: Record<Role, string[]> = {
  client: [
    'What does the sample health insurance policy cover?',
    'What are the exclusions of the health policy?',
    'How do I submit a health insurance claim?',
    'Which documents are required for a motor insurance claim?',
    'What are the policy renewal guidelines?',
  ],
  agent: [
    'How do I submit a health insurance claim?',
    'Which documents are required for a life insurance death claim?',
    'What is the grace period for premium payment?',
    'What does motor own-damage cover exclude?',
  ],
  admin: [
    'Summarise the motor insurance claim procedure.',
    'What are the cancellation and refund rules?',
    'What are the waiting periods in the health policy?',
    'Which documents are required for a motor insurance claim?',
  ],
};

const CATEGORIES: KbCategory[] = ['health', 'life', 'motor', 'general'];
const STORE_KEY = 'assistant.conversation.v1';

function loadTurns(): Turn[] {
  try {
    const raw = sessionStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as Turn[]) : [];
  } catch {
    return [];
  }
}

export function Assistant() {
  const user = useUser();
  const [turns, setTurns] = useState<Turn[]>(loadTurns);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [categories, setCategories] = useState<KbCategory[]>([]);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify(turns.slice(-30)));
    } catch {
      /* storage unavailable: the conversation just isn't kept across reloads */
    }
    endRef.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' });
  }, [turns, busy]);

  async function send(question: string, base: Turn[] = turns) {
    const q = question.trim();
    if (q.length < 2 || busy) return;
    const history = base
      .filter((t) => !t.error)
      .slice(-6)
      .map((t) => ({ role: t.role, content: t.content }));
    const userTurn: Turn = { id: Date.now(), role: 'user', content: q };
    const next = [...base, userTurn];
    setTurns(next);
    setDraft('');
    setBusy(true);
    try {
      const answer = await api<AssistantAnswer>('/api/v1/assistant/ask', {
        method: 'POST',
        body: { question: q, history, ...(categories.length ? { categories } : {}) },
      });
      setTurns([...next, { id: Date.now() + 1, role: 'assistant', content: answer.answer, answer }]);
    } catch (err) {
      const message =
        err instanceof ApiError && err.status === 429
          ? 'Too many questions right now. Please wait a moment and try again.'
          : err instanceof Error
            ? err.message
            : 'Something went wrong.';
      setTurns([...next, { id: Date.now() + 1, role: 'assistant', content: '', error: message }]);
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  /** Re-asks the question that failed (drops the failed pair first). */
  function retry(index: number) {
    const question = turns[index - 1];
    if (!question || question.role !== 'user') return;
    void send(question.content, turns.slice(0, index - 1));
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void send(draft);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send(draft);
    }
  }

  const toggle = (c: KbCategory) =>
    setCategories((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]));

  return (
    <>
      <PageHeader
        title="AI assistant"
        description="Ask about coverage, exclusions, claims, required documents, premiums and renewals. Answers come from the insurance documents you can access, with sources."
        actions={
          turns.length > 0 && (
            <Button onClick={() => setTurns([])} disabled={busy}>
              <Icon name="refresh" size={16} /> New conversation
            </Button>
          )
        }
      />
      <section className="assistant card" aria-label="Conversation">
        <div className="assistant-log" aria-live="polite" aria-busy={busy}>
          {turns.length === 0 && (
            <div className="assistant-empty">
              <span className="assistant-empty-icon">
                <Icon name="chat" size={22} />
              </span>
              <p>
                Hi {user.name.split(' ')[0]}, I can explain what the Northstar insurance documents say. I
                can&apos;t approve claims, change policies or take payments; use the Claims, Policies and
                Billing pages for that.
              </p>
              <div className="suggestions" role="group" aria-label="Suggested questions">
                {SUGGESTIONS[user.role].map((s) => (
                  <button key={s} type="button" className="suggestion" onClick={() => void send(s)}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {turns.map((t, i) =>
            t.role === 'user' ? (
              <div key={t.id} className="msg msg-user">
                <p className="pre">{t.content}</p>
              </div>
            ) : t.error ? (
              <div key={t.id} className="msg msg-assistant msg-error" role="alert">
                <p>
                  <Icon name="alert" size={16} /> {t.error}
                </p>
                <Button size="sm" onClick={() => retry(i)} disabled={busy}>
                  <Icon name="refresh" size={14} /> Retry
                </Button>
              </div>
            ) : (
              <AnswerBubble key={t.id} answer={t.answer!} />
            ),
          )}
          {busy && (
            <div className="msg msg-assistant msg-pending">
              <span className="typing" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <span className="muted">Searching your documents and writing an answer…</span>
            </div>
          )}
          <div ref={endRef} />
        </div>

        <form className="assistant-input" onSubmit={onSubmit}>
          <div className="chips" role="group" aria-label="Limit to document categories">
            <span className="muted small">Search in:</span>
            {CATEGORIES.map((c) => (
              <button
                key={c}
                type="button"
                className={`chip${categories.includes(c) ? ' chip-on' : ''}`}
                aria-pressed={categories.includes(c)}
                onClick={() => toggle(c)}
              >
                {label(c)}
              </button>
            ))}
            {categories.length === 0 && <span className="muted small">all categories</span>}
          </div>
          <div className="assistant-compose">
            <label htmlFor="assistant-question" className="sr-only">
              Your question
            </label>
            <textarea
              id="assistant-question"
              ref={inputRef}
              rows={2}
              maxLength={1000}
              placeholder={
                turns.length ? 'Ask a follow-up question…' : 'Ask a question about your insurance…'
              }
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
            />
            <Button
              type="submit"
              kind="primary"
              busy={busy}
              disabled={draft.trim().length < 2}
              aria-label="Send"
            >
              <Icon name="send" size={16} />
            </Button>
          </div>
          <p className="muted small">
            Informational only. The documents are sample documents of a fictional insurer; your policy
            schedule always applies.
          </p>
        </form>
      </section>
    </>
  );
}

function AnswerBubble({ answer }: { answer: AssistantAnswer }) {
  const cited = answer.sources.filter((s) => s.cited);
  const shown = cited.length ? cited : answer.sources;
  return (
    <div className="msg msg-assistant">
      <RichText text={answer.answer} />
      {answer.safety?.blocked ? (
        <p className="muted small">This question was not sent to the AI.</p>
      ) : answer.safety?.fallback ? (
        <p className="muted small">
          The AI&apos;s answer could not be verified against the sources, so it is not shown.
        </p>
      ) : null}
      {!answer.safety?.blocked && !answer.grounded && answer.sources.length === 0 && (
        <p className="muted small">No matching passages were found in the documents you can access.</p>
      )}
      {shown.length > 0 && (
        <details className="sources" open>
          <summary>
            Sources ({shown.length}){answer.cached ? ' · from cache' : ''}
          </summary>
          <ol>
            {shown.map((s) => (
              <SourceItem key={s.ref} s={s} />
            ))}
          </ol>
        </details>
      )}
      <p className="msg-meta muted small">
        {answer.model ? `${answer.model} · ` : ''}
        {(answer.timings.totalMs / 1000).toFixed(1)} s
      </p>
    </div>
  );
}

function SourceItem({ s }: { s: AnswerSource }) {
  const pages =
    s.pageStart == null
      ? ''
      : s.pageStart === s.pageEnd
        ? `p. ${s.pageStart}`
        : `pp. ${s.pageStart}–${s.pageEnd}`;
  return (
    <li value={s.ref}>
      <a href={`/api/v1/knowledge-base/documents/${s.documentId}/content`} download>
        {s.title}
      </a>
      <small className="muted">
        {' '}
        {[s.section, pages, `relevance ${Math.round(s.score * 100)}%`].filter(Boolean).join(' · ')}
      </small>
      <blockquote>{s.excerpt}</blockquote>
    </li>
  );
}

/** Minimal, safe rendering of the model's text: paragraphs, bullet/numbered lists, **bold**, [n] citations. */
export function RichText({ text }: { text: string }) {
  const blocks = text.replace(/\r/g, '').split(/\n{2,}/);
  return (
    <div className="rich">
      {blocks.map((block, i) => {
        const lines = block.split('\n').filter((l) => l.trim());
        if (lines.length && lines.every((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l))) {
          const ordered = /^\s*\d/.test(lines[0]!);
          const items = lines.map((l, j) => (
            <li key={j}>{inline(l.replace(/^\s*([-*•]|\d+[.)])\s+/, ''))}</li>
          ));
          return ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>;
        }
        return (
          <p key={i}>
            {lines.map((l, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(l.replace(/^#+\s*/, ''))}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

function inline(line: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|\[(\d{1,2})\]/g;
  let last = 0;
  for (const m of line.matchAll(re)) {
    if (m.index! > last) out.push(line.slice(last, m.index));
    out.push(
      m[1] !== undefined ? (
        <strong key={m.index}>{m[1]}</strong>
      ) : (
        <sup key={m.index} className="cite">
          {m[2]}
        </sup>
      ),
    );
    last = m.index! + m[0].length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}
