// Reusable hybrid retrieval for every RAG assistant (AC-SAF-01). Pure functions; the caller runs the searches.
//
//   question -> normalizeQuery -> analyzeQuery (insurance patterns + keywords) -> [vector search, keyword search]
//            -> fuseResults (reciprocal-rank fusion, de-duplication, relevance check, context budget)
//
// The vector search finds paraphrases; the keyword search finds exact insurance terms and numbers that
// embeddings blur ("deductible", "FIR", "30 days"). A result only reaches the LLM when it is relevant enough on
// its own merits (similarity, or keyword coverage), so a weak match never becomes "context".

/** Abbreviations and spellings expanded before matching. */
const EXPANSIONS: [RegExp, string][] = [
  [/\bncb\b/g, 'no claim bonus'],
  [/\bfir\b/g, 'first information report police report'],
  [/\brc\b/g, 'registration certificate'],
  [/\bped\b/g, 'pre-existing disease'],
  [/\bopd\b/g, 'outpatient'],
  [/\bipd\b/g, 'inpatient hospitalisation'],
  [/\btpa\b/g, 'third party administrator'],
  [/\bhospitali[sz]ation\b/g, 'hospitalisation'],
  [/\bexcess\b/g, 'excess deductible'],
  [/\bco-?pay(ment)?\b/g, 'co-payment'],
  [/\bpre[- ]?existing\b/g, 'pre-existing'],
  [/\bcan'?t\b/g, 'cannot'],
  [/\bwon'?t\b/g, 'will not'],
];

/** Lower-case, NFKC, abbreviations expanded, punctuation (except - and %) removed, single spaces. */
export function normalizeQuery(q: string): string {
  let t = q.normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'");
  for (const [re, to] of EXPANSIONS) t = t.replace(re, to);
  return t
    .replace(/[^\p{L}\p{N}%\-' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface QueryPattern {
  id: string;
  test: RegExp;
  /** Search terms added for this kind of question. */
  terms: string[];
}

/** Common insurance questions, recognised by pattern so the keyword search gets the right vocabulary. */
export const INSURANCE_PATTERNS: QueryPattern[] = [
  {
    id: 'claim_documents',
    test: /\b(documents?|papers?|proof|evidence|what (do i|should i|to) (need|submit|upload|send))\b.*\bclaim|\bclaim\b.*\b(documents?|papers?|evidence)\b/,
    terms: ['claim', 'documents', 'required', 'bill', 'report', 'certificate'],
  },
  {
    id: 'claim_process',
    test: /\bhow (do|can|to|should)\b.*\b(file|make|submit|raise|lodge|start)\b.*\bclaim|\bclaim (process|procedure|steps)\b/,
    terms: ['claim', 'procedure', 'notify', 'submit', 'steps'],
  },
  {
    id: 'exclusions',
    test: /\b(not covered|exclu\w*|excluded|what isn'?t covered|doesn'?t cover|not include)\b/,
    terms: ['exclusions', 'excluded', 'not covered'],
  },
  {
    id: 'coverage',
    test: /\b(cover(ed|age|s)?|include[sd]?|protect\w*)\b/,
    terms: ['coverage', 'covered', 'benefit', 'limit'],
  },
  {
    id: 'waiting_period',
    test: /\bwaiting period\b|\bhow long\b.*\b(wait|before)\b/,
    terms: ['waiting period', 'days', 'months'],
  },
  {
    id: 'pre_existing',
    test: /\bpre-existing\b/,
    terms: ['pre-existing', 'disease', 'condition', 'waiting period'],
  },
  {
    id: 'deductible',
    test: /\b(deductible|excess|co-payment)\b/,
    terms: ['deductible', 'excess', 'co-payment'],
  },
  {
    id: 'premium_payment',
    test: /\b(premium|pay(ment)?|instal?lments?|grace period|due date|late)\b/,
    terms: ['premium', 'payment', 'grace period', 'due'],
  },
  {
    id: 'renewal',
    test: /\b(renew(al)?|lapse[sd]?|expir\w*)\b/,
    terms: ['renewal', 'lapse', 'expiry'],
  },
  {
    id: 'cancellation',
    test: /\b(cancel\w*|refund|free look|withdraw)\b/,
    terms: ['cancellation', 'refund', 'free look'],
  },
  {
    id: 'no_claim_bonus',
    test: /\bno claim bonus\b/,
    terms: ['no claim bonus', 'discount', 'renewal'],
  },
  {
    id: 'beneficiary',
    test: /\b(nominee|beneficiar\w*|death benefit|sum assured)\b/,
    terms: ['nominee', 'beneficiary', 'death benefit', 'sum assured'],
  },
  {
    id: 'theft',
    test: /\b(stolen|theft|steal|burglar\w*)\b/,
    terms: ['theft', 'police report', 'first information report'],
  },
  {
    id: 'accident',
    test: /\b(accident|collision|crash|damage[sd]?)\b/,
    terms: ['accident', 'damage', 'repair', 'estimate'],
  },
  {
    id: 'hospital',
    test: /\b(hospital\w*|cashless|reimburse\w*|inpatient|outpatient|surgery|treatment)\b/,
    terms: ['hospitalisation', 'cashless', 'reimbursement', 'treatment'],
  },
];

/** Insurance vocabulary that is always worth matching exactly. */
export const INSURANCE_TERMS = [
  'deductible',
  'excess',
  'premium',
  'exclusion',
  'exclusions',
  'waiting period',
  'grace period',
  'pre-existing',
  'co-payment',
  'sum assured',
  'sum insured',
  'nominee',
  'beneficiary',
  'cashless',
  'reimbursement',
  'no claim bonus',
  'free look',
  'rider',
  'endorsement',
  'third party',
  'comprehensive',
  'collision',
  'liability',
  'theft',
  'hospitalisation',
  'claim',
  'renewal',
  'cancellation',
  'refund',
  'lapse',
  'surrender',
  'maturity',
  'policy schedule',
  'first information report',
  'police report',
  'discharge summary',
  'death certificate',
  'repair estimate',
];

const STOPWORDS = new Set(
  (
    'a an and are as at be been but by can cannot could do does did for from had has have how i if in into is it its ' +
    'me my of on or our please should so than that the their them then there these they this to too us was we what ' +
    'when where which who why will with would you your yours about any also am get got just know need want tell ' +
    'there here much many more most some such very will not no yes ok hi hello thanks thank'
  ).split(' '),
);

export interface QueryAnalysis {
  normalized: string;
  /** Ids of the recognised question patterns. */
  patterns: string[];
  /** Insurance terms found in the question. */
  terms: string[];
  /** Keywords to search: insurance terms, pattern terms and other significant words. */
  keywords: string[];
  /** The question's own terms and significant words (no pattern terms): what a relevant result must cover. */
  focus: string[];
}

export function analyzeQuery(question: string): QueryAnalysis {
  const normalized = normalizeQuery(question);
  const padded = ` ${normalized} `;
  const patterns = INSURANCE_PATTERNS.filter((p) => p.test.test(normalized));
  const terms = INSURANCE_TERMS.filter((t) => padded.includes(` ${t} `));
  const words = normalized
    .split(' ')
    .map((w) => w.replace(/^'+|'+$/g, ''))
    .filter((w) => (w.length >= 3 || /\d/.test(w)) && !STOPWORDS.has(w));
  const keywords = [...new Set([...terms, ...words, ...patterns.flatMap((p) => p.terms)])].slice(0, 24);
  const focus = [...new Set([...terms, ...words])].slice(0, 16);
  return { normalized, patterns: patterns.map((p) => p.id), terms, keywords, focus };
}

/** Very light stemming so "claims"/"claimed"/"claiming" match "claim". */
export function stem(word: string): string {
  const w = word.toLowerCase();
  if (w.length <= 4) return w;
  return w
    .replace(/(ations?|ingly|edly)$/, '')
    .replace(/ies$/, '')
    .replace(/(ing|ed|es|s)$/, '')
    .slice(0, 12);
}

/**
 * A safe Postgres tsquery (OR of prefix terms) for the keywords, for to_tsquery('simple', …).
 * Only [a-z0-9] reach the query, so user text cannot inject tsquery syntax. Empty string when nothing is left.
 */
export function toPrefixTsQuery(keywords: string[]): string {
  const parts = new Set<string>();
  for (const k of keywords) {
    const words = k
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 || /\d/.test(w))
      .map(stem)
      .filter((w) => w.length >= 2);
    if (words.length === 1) parts.add(`${words[0]}:*`);
    else if (words.length > 1) parts.add(`(${words.map((w) => `${w}:*`).join(' <-> ')})`);
  }
  return [...parts].slice(0, 30).join(' | ');
}

/** Share of the keywords (by stem) that occur in the text, 0..1; insurance terms count double. */
export function keywordCoverage(text: string, keywords: string[]): { coverage: number; matched: string[] } {
  if (!keywords.length) return { coverage: 0, matched: [] };
  const hay = ` ${normalizeQuery(text)} `;
  let total = 0;
  let hit = 0;
  const matched: string[] = [];
  for (const k of keywords) {
    const weight = INSURANCE_TERMS.includes(k) ? 2 : 1;
    total += weight;
    const s = stem(k.split(' ')[0]!);
    const found = k.includes(' ') ? hay.includes(` ${k} `) : hay.includes(` ${s}`);
    if (found) {
      hit += weight;
      matched.push(k);
    }
  }
  return { coverage: total ? hit / total : 0, matched };
}

export interface Candidate {
  id: string;
  content: string;
  /** Similarity 0..1 for vector results, rank-derived 0..1 for keyword results. */
  score: number;
}

export type Fused<T extends Candidate> = T & {
  /** Fused relevance used for ordering. */
  relevance: number;
  vectorScore: number | null;
  keywordScore: number | null;
  matchedTerms: string[];
  retrieval: 'vector' | 'keyword' | 'hybrid';
};

export interface FuseOptions {
  topK: number;
  maxChars: number;
  /** Minimum cosine similarity for a vector-only result. */
  minVectorScore: number;
  /** Minimum keyword coverage for a keyword-only result. */
  minKeywordCoverage: number;
  keywords: string[];
  /** Reciprocal-rank-fusion constant. */
  rrfK?: number;
}

/**
 * Combines vector and keyword results: union by id, reciprocal-rank fusion for ordering, duplicates (same text)
 * kept once, and a relevance check — a result must clear the similarity threshold, or (keyword-only) cover enough
 * of the question's keywords including an insurance term or two words. Results that appear in both lists need
 * only a little less similarity. Respects topK and the character budget.
 */
export function fuseResults<T extends Candidate>(vector: T[], keyword: T[], opts: FuseOptions): Fused<T>[] {
  const k = opts.rrfK ?? 60;
  const byId = new Map<string, { item: T; v: number | null; kw: number | null; rrf: number }>();
  vector.forEach((item, rank) => {
    byId.set(item.id, { item, v: item.score, kw: null, rrf: 1 / (k + rank + 1) });
  });
  keyword.forEach((item, rank) => {
    const e = byId.get(item.id);
    if (e) {
      e.kw = item.score;
      e.rrf += 1 / (k + rank + 1);
    } else byId.set(item.id, { item, v: null, kw: item.score, rrf: 1 / (k + rank + 1) });
  });

  const relevant: Fused<T>[] = [];
  for (const { item, v, kw, rrf } of byId.values()) {
    const { coverage, matched } = keywordCoverage(item.content, opts.keywords);
    const hasTerm = matched.some((m) => INSURANCE_TERMS.includes(m)) || matched.length >= 2;
    const both = v !== null && kw !== null;
    const vectorOk = v !== null && v >= (both ? opts.minVectorScore * 0.9 : opts.minVectorScore);
    const keywordOk = kw !== null && coverage >= opts.minKeywordCoverage && hasTerm;
    if (!vectorOk && !keywordOk) continue;
    relevant.push({
      ...item,
      relevance: rrf + (vectorOk ? (v ?? 0) * 0.01 : 0) + coverage * 0.005,
      vectorScore: v,
      keywordScore: kw,
      matchedTerms: matched,
      retrieval: both ? 'hybrid' : v !== null ? 'vector' : 'keyword',
    });
  }
  relevant.sort((a, b) => b.relevance - a.relevance);

  const seen = new Set<string>();
  const out: Fused<T>[] = [];
  let used = 0;
  for (const r of relevant) {
    const key = r.content.replace(/\s+/g, ' ').trim().toLowerCase();
    if (seen.has(key)) continue;
    if (used + r.content.length > opts.maxChars) {
      if (!out.length) {
        out.push({ ...r, content: r.content.slice(0, opts.maxChars) });
        break;
      }
      continue;
    }
    seen.add(key);
    out.push(r);
    used += r.content.length;
    if (out.length >= opts.topK) break;
  }
  return out;
}
