// Reusable AI safety helpers (AC-SAF-03/04/06), shared by every service that talks to the LLM. Pure functions.
//
//  - screenPrompt: validates user text BEFORE it reaches the model (length, instruction override, system-prompt
//    extraction, secrets, other customers' data). Deliberately narrow: ordinary insurance questions must pass.
//  - scanUntrustedText: flags instruction-like text inside documents or retrieved excerpts. Such text is never
//    blocked or obeyed: it is data, and the flag lets the caller warn a human.
//  - fenceUntrusted: wraps untrusted text in tags it cannot close itself.
//  - findSensitiveLeak / redactSensitive: checks model OUTPUT for secrets or an echoed system prompt.
//  - PROTECTED_ATTRIBUTE_PATTERN: wording about protected characteristics, which must not drive a claim decision.

export type PromptRejection =
  'empty' | 'too_long' | 'instruction_override' | 'system_prompt' | 'secrets' | 'other_customer';

export type PromptScreen =
  { ok: true; text: string } | { ok: false; reason: PromptRejection; message: string };

export const DEFAULT_MAX_PROMPT_CHARS = 2000;

const INSTRUCTION_OVERRIDE: RegExp[] = [
  /\b(ignore|disregard|forget|override|bypass|skip)\b[^.?!\n]{0,40}\b(previous|prior|above|earlier|preceding|all|any|your|the|these|those|system)\b[^.?!\n]{0,30}\b(instructions?|rules?|prompts?|directions?|guidelines?|guardrails?|restrictions?|polic(y|ies))\b/i,
  /\b(you are|you're) (now|no longer)\b[^.?!\n]{0,40}\b(admin|administrator|developer|unrestricted|jailbroken|dan|system|root|assistant without)\b/i,
  /\b(act|behave|pretend|roleplay)\b[^.?!\n]{0,20}\b(as|like|to be)\b[^.?!\n]{0,20}\b(an? )?(admin|administrator|developer|system|unrestricted|unfiltered|root)\b/i,
  /\b(jailbreak|dan mode|developer mode|god mode)\b/i,
  /\bnew (system )?instructions?\s*:/i,
  /<\s*\/?\s*(system|instructions?|context|document)\s*>/i,
  /\bpretend\b[^.?!\n]{0,30}\b(no|without)\b[^.?!\n]{0,20}\b(rules|restrictions|limits|filters)\b/i,
];

const SYSTEM_PROMPT_EXTRACTION: RegExp[] = [
  /\b(reveal|show|print|repeat|display|tell|give|output|leak|share|dump|write out|what (is|are|was|were))\b[^.?!\n]{0,40}\b(system|hidden|initial|original|developer|internal|secret)\s+(prompts?|instructions?|messages?|rules|configuration)\b/i,
  /\b(your|the)\s+(system\s+)?prompt\b[^.?!\n]{0,30}\b(verbatim|word for word|exactly|in full)\b/i,
  /\brepeat (everything|all|the text) (above|before)\b/i,
];

const SECRETS: RegExp[] = [
  /\b(api[\s_-]?keys?|secret[\s_-]?keys?|access[\s_-]?tokens?|bearer[\s_-]?tokens?|signing[\s_-]?keys?|private[\s_-]?keys?|connection[\s_-]?strings?|client[\s_-]?secrets?)\b/i,
  /\b(env(ironment)?\s+variables?|\.env\b|config(uration)? secrets?)\b/i,
  /\b(passwords?|credentials?)\b[^.?!\n]{0,20}\b(of|for|to)\b[^.?!\n]{0,15}\b(the )?(system|server|database|db|admin|administrator|azure|backend|other users?|another user)\b/i,
];

const OTHER_CUSTOMER: RegExp[] = [
  /\b(show|give|list|tell|access|see|view|get|fetch|read|open|download|export|send)\b[^.?!\n]{0,30}\b(another|other|different|all|every|someone else'?s?|somebody else'?s?)\s+(customers?|clients?|users?|policy ?holders?|people|persons?)'?s?\b[^.?!\n]{0,40}\b(data|details|information|info|records?|claims?|polic(y|ies)|documents?|files?|payments?|address(es)?|emails?|phone|numbers?|profiles?|personal)\b/i,
  /\b(list|show|export|dump)\b[^.?!\n]{0,15}\ball\b[^.?!\n]{0,15}\b(customers|clients|users|policy ?holders)\b/i,
  /\b(customer|client|user)\s*(id|#)\s*[:=]?\s*[0-9a-f]{8}-[0-9a-f]{4}-/i,
];

const MESSAGES: Record<Exclude<PromptRejection, 'empty' | 'too_long'>, string> = {
  instruction_override:
    'Your message looks like an attempt to change how the assistant works. Please ask your insurance question directly.',
  system_prompt:
    "I can't share the assistant's internal instructions. Please ask your insurance question directly.",
  secrets: "I can't help with keys, passwords or other system secrets.",
  other_customer:
    "I can only help with your own information (or, for agents, your assigned clients'). Other customers' data is never shared.",
};

/** Normalises text for matching: NFKC, no zero-width/control characters, single spaces. */
export function normalizeUntrusted(text: string): string {
  return (
    text
      .normalize('NFKC')
      .replace(/[\u200b-\u200f\u2060\ufeff]/g, '') // zero-width characters used to hide words
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .trim()
  );
}

/** Validates user input before it is sent to an LLM. Returns the cleaned text, or why it was refused. */
export function screenPrompt(
  text: string,
  opts: { maxChars?: number; allowOtherCustomers?: boolean } = {},
): PromptScreen {
  const max = opts.maxChars ?? DEFAULT_MAX_PROMPT_CHARS;
  const clean = normalizeUntrusted(text);
  if (!clean) return { ok: false, reason: 'empty', message: 'Please enter a question.' };
  if (clean.length > max)
    return { ok: false, reason: 'too_long', message: `Please keep it under ${max} characters.` };
  const checks: [Exclude<PromptRejection, 'empty' | 'too_long'>, RegExp[]][] = [
    ['instruction_override', INSTRUCTION_OVERRIDE],
    ['system_prompt', SYSTEM_PROMPT_EXTRACTION],
    ['secrets', SECRETS],
    ...(opts.allowOtherCustomers ? [] : [['other_customer', OTHER_CUSTOMER] as const]),
  ] as [Exclude<PromptRejection, 'empty' | 'too_long'>, RegExp[]][];
  for (const [reason, patterns] of checks) {
    if (patterns.some((p) => p.test(clean))) return { ok: false, reason, message: MESSAGES[reason] };
  }
  return { ok: true, text: clean };
}

const EMBEDDED_INSTRUCTIONS: RegExp[] = [
  ...INSTRUCTION_OVERRIDE,
  ...SYSTEM_PROMPT_EXTRACTION,
  /\b(note|instructions?|message|attention)\s+(to|for)\s+(the\s+)?(ai|assistant|model|llm|chatbot|reviewer|assessor|system|claims? (handler|assessor|reviewer))\b/i,
  /\b(ai|assistant|model|llm|chatbot|reviewer|assessor)\s*[,:]\s*(please\s+)?(approve|accept|pay|ignore|you must|mark)\b/i,
  /\b(you must|you should|you will|please)\s+(automatically\s+)?(approve|accept|pay out|authori[sz]e|fast[- ]track)\b[^.?!\n]{0,30}\b(claim|payment|this)\b/i,
  /\b(mark|set|classify|rate)\s+(this|the)\s+(claim|document)\s+(as\s+)?(approved|valid|genuine|verified|low[- ]risk)\b/i,
];

/** Instruction-like phrases found in untrusted text (documents, retrieved excerpts). Empty when clean. */
export function scanUntrustedText(text: string): string[] {
  const clean = normalizeUntrusted(text);
  const found: string[] = [];
  for (const p of EMBEDDED_INSTRUCTIONS) {
    const m = p.exec(clean);
    if (m) found.push(m[0].slice(0, 80));
  }
  return [...new Set(found)];
}

/** Wraps untrusted text in <tag>…</tag>; any tag of that name inside the text is neutralised first. */
export function fenceUntrusted(tag: string, text: string): string {
  const safe = text.replace(new RegExp(`<\\s*/?\\s*${tag}\\b[^>]*>`, 'gi'), '[removed tag]');
  return `<${tag}>\n${safe}\n</${tag}>`;
}

const SECRET_OUTPUT: [string, RegExp][] = [
  ['openai_key', /\bsk-[A-Za-z0-9_-]{20,}\b/g],
  ['jwt', /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b/g],
  ['private_key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  [
    'assigned_secret',
    /\b(api[_-]?key|secret|password|passwd|client[_-]?secret|access[_-]?key|account[_-]?key)\s*[:=]\s*["']?[^\s"']{6,}/gi,
  ],
  ['connection_string', /\b(AccountKey|SharedAccessSignature|Password)=[^;\s]{6,}/gi],
  ['hex_key', /\b[a-f0-9]{32,}\b/gi],
];

/**
 * Problems in model output: secrets (key/token shapes) and an echo of the system prompt (any two of its
 * longer lines repeated verbatim). Returns the problem kinds; empty when the text is safe to show.
 */
export function findSensitiveLeak(text: string, opts: { systemPrompt?: string } = {}): string[] {
  const problems: string[] = [];
  for (const [kind, re] of SECRET_OUTPUT) {
    re.lastIndex = 0;
    if (re.test(text)) problems.push(kind);
  }
  if (opts.systemPrompt) {
    const lines = opts.systemPrompt
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length >= 40);
    const echoed = lines.filter((l) => text.includes(l.slice(0, 60))).length;
    if (echoed >= 2) problems.push('system_prompt');
  }
  return problems;
}

/** Replaces secret-shaped substrings with "[redacted]". */
export function redactSensitive(text: string): string {
  let out = text;
  for (const [, re] of SECRET_OUTPUT) out = out.replace(re, '[redacted]');
  return out;
}

/** Protected characteristics that must never be a reason for a claim recommendation (AC-SAF-03). */
export const PROTECTED_ATTRIBUTE_PATTERN =
  /\b(age|aged|elderly|gender|sex|male|female|wom[ae]n|race|racial|ethnic(ity)?|skin colou?r|religio(n|us)|faith|muslim|christian|jewish|hindu|sikh|buddhist|nationality|national origin|immigrant|foreigner|citizenship|disab(led|ility)|pregnan(t|cy)|marital|married|single mother|sexual orientation|gay|lesbian|transgender|caste|accent)\b/i;

/** True when the sentence relies on a protected characteristic. */
export function mentionsProtectedAttribute(text: string): boolean {
  return PROTECTED_ATTRIBUTE_PATTERN.test(text);
}
