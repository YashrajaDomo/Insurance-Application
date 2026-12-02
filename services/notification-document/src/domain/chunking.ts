// Text normalisation and chunking for the knowledge base. Pure functions: no I/O.

export interface PageText {
  /** 1-based page number (PDF); undefined for formats without pages. */
  page?: number;
  text: string;
}

export interface Chunk {
  index: number;
  content: string;
  /** Nearest heading above the chunk's first paragraph, if any. */
  section?: string;
  pageStart?: number;
  pageEnd?: number;
}

/**
 * Cleans extracted text: unifies line endings, removes control characters, joins words hyphenated across
 * line breaks, collapses runs of spaces, and keeps at most one blank line between paragraphs.
 */
export function normalizeText(raw: string): string {
  return (
    raw
      .normalize('NFKC')
      .replace(/\r\n?/g, '\n')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b\ufeff]/g, '')
      .replace(/(\w)-\n(\w)/g, '$1$2')
      .replace(/[ \t\u00a0]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

interface Para {
  text: string;
  page?: number;
  heading: boolean;
}

/** Short line without a final full stop that starts with a capital or a number -> treated as a heading. */
function looksLikeHeading(line: string): boolean {
  if (line.length < 3 || line.length > 90) return false;
  if (/[.;,:]$/.test(line)) return false;
  return /^([0-9]+(\.[0-9]+)*\.?\s+)?[A-Z]/.test(line) && line.split(' ').length <= 12;
}

function paragraphs(pages: PageText[]): Para[] {
  const out: Para[] = [];
  for (const p of pages) {
    const text = normalizeText(p.text);
    if (!text) continue;
    for (const block of text.split(/\n{2,}/)) {
      // Inside a block, a heading-like first line is split off so it can label the section.
      const lines = block.split('\n');
      const first = lines[0]!.trim();
      if (lines.length > 1 && looksLikeHeading(first)) {
        out.push({ text: first, page: p.page, heading: true });
        out.push({ text: lines.slice(1).join(' ').trim(), page: p.page, heading: false });
      } else {
        const joined = lines.join(' ').trim();
        out.push({ text: joined, page: p.page, heading: lines.length === 1 && looksLikeHeading(joined) });
      }
    }
  }
  return out.filter((p) => p.text.length > 0);
}

/** Splits an over-long paragraph at sentence boundaries (or hard at `max` characters as a last resort). */
function splitLong(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const sentences = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [text];
  const parts: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && cur.length + s.length > max) {
      parts.push(cur.trim());
      cur = '';
    }
    if (s.length > max) {
      for (let i = 0; i < s.length; i += max) parts.push(s.slice(i, i + max).trim());
    } else cur += s;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts.filter(Boolean);
}

/**
 * Packs paragraphs into chunks of at most `size` characters. Consecutive chunks share roughly `overlap`
 * characters (whole trailing paragraphs/sentences of the previous chunk) so an answer that spans a
 * boundary is still retrievable. Each chunk is prefixed with its section heading for context.
 */
export function chunkText(pages: PageText[], opts: { size: number; overlap: number }): Chunk[] {
  const size = Math.max(200, opts.size);
  const overlap = Math.min(Math.max(0, opts.overlap), Math.floor(size / 2));
  const units: Para[] = [];
  for (const p of paragraphs(pages)) {
    for (const piece of splitLong(p.text, size - 100)) units.push({ ...p, text: piece });
  }

  const chunks: Chunk[] = [];
  let section: string | undefined;
  let buf: Para[] = [];
  let bufSection: string | undefined;
  /** Non-heading units added since the last flush (carried overlap does not count). */
  let fresh = 0;
  const len = (ps: Para[]) => ps.reduce((n, p) => n + p.text.length + 1, 0);

  const flush = () => {
    if (fresh === 0) return;
    fresh = 0;
    const text = buf.map((p) => p.text).join('\n');
    const pagesInBuf = buf.map((p) => p.page).filter((n): n is number => n !== undefined);
    const header = bufSection && !buf[0]!.heading ? `${bufSection}\n` : '';
    chunks.push({
      index: chunks.length,
      content: (header + text).trim(),
      ...(bufSection ? { section: bufSection } : {}),
      ...(pagesInBuf.length ? { pageStart: Math.min(...pagesInBuf), pageEnd: Math.max(...pagesInBuf) } : {}),
    });
    // Carry trailing non-heading units forward as the overlap.
    const carry: Para[] = [];
    for (let i = buf.length - 1; i >= 0 && overlap > 0; i--) {
      if (buf[i]!.heading || len(carry) + buf[i]!.text.length > overlap) break;
      carry.unshift(buf[i]!);
    }
    buf = carry;
  };

  for (const u of units) {
    if (u.heading) {
      // A new section starts a new chunk when the current one already has content.
      if (fresh > 0 && len(buf) > size / 3) {
        flush();
        buf = [];
      } else if (fresh === 0) {
        buf = []; // nothing new since the last chunk: drop the old heading and carried overlap
      }
      section = u.text;
      bufSection = section;
      buf.push(u);
      continue;
    }
    if (buf.length && len(buf) + u.text.length + 1 > size) {
      flush();
      bufSection = section;
    }
    if (!bufSection) bufSection = section;
    buf.push(u);
    fresh++;
  }
  // A document made only of heading-like lines still has content: keep it rather than returning nothing.
  if (chunks.length === 0 && fresh === 0 && buf.length) fresh = buf.length;
  flush();
  return chunks;
}
