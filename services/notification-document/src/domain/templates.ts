// Notification templates: the default texts, {{placeholder}} rendering with HTML escaping, and syntax validation.

export const CATEGORIES = ['account', 'quote', 'policy', 'claim', 'payment'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CHANNELS = ['email', 'in_app'] as const;
export type Channel = (typeof CHANNELS)[number];

export interface TemplateDefinition {
  key: string;
  category: Category;
  placeholders: string[];
  subject: string;
  /** Default body for the email channel (HTML) and the in-app channel (plain text). */
  emailBody: string;
  inAppBody: string;
}

const COMMON = ['recipientName', 'clientName'];

export const TEMPLATES: TemplateDefinition[] = [
  {
    key: 'account_welcome',
    category: 'account',
    placeholders: [...COMMON, 'email'],
    subject: 'Welcome to Insure',
    emailBody: '<p>Hello {{recipientName}},</p><p>Your account ({{email}}) has been created.</p>',
    inAppBody: 'Welcome, {{recipientName}}! Your account has been created.',
  },
  {
    key: 'account_status_changed',
    category: 'account',
    placeholders: [...COMMON, 'status'],
    subject: 'Your account status changed',
    emailBody:
      '<p>Hello {{recipientName}},</p><p>Your account status is now <strong>{{status}}</strong>. If you did not expect this, contact support.</p>',
    inAppBody: 'Your account status is now {{status}}.',
  },
  {
    key: 'quote_created',
    category: 'quote',
    placeholders: [...COMMON, 'quoteId', 'productName', 'premium', 'validUntil'],
    subject: 'Your quote for {{productName}}',
    emailBody:
      '<p>Hello {{recipientName}},</p><p>A quote for {{productName}} was created: {{premium}}, valid until {{validUntil}}.</p>',
    inAppBody: 'New quote for {{productName}}: {{premium}} (valid until {{validUntil}}).',
  },
  {
    key: 'quote_converted',
    category: 'quote',
    placeholders: [...COMMON, 'quoteId', 'policyNumber'],
    subject: 'Policy {{policyNumber}} drafted',
    emailBody:
      '<p>Hello {{recipientName}},</p><p>Your quote was converted into draft policy {{policyNumber}}.</p>',
    inAppBody: 'Your quote was converted into draft policy {{policyNumber}}.',
  },
  {
    key: 'policy_submitted',
    category: 'policy',
    placeholders: [...COMMON, 'policyNumber', 'productName', 'premium'],
    subject: 'Policy {{policyNumber}} submitted',
    emailBody:
      '<p>Hello {{recipientName}},</p><p>Policy {{policyNumber}} ({{productName}}) for {{clientName}} was submitted for underwriting.</p>',
    inAppBody: 'Policy {{policyNumber}} for {{clientName}} was submitted for underwriting.',
  },
  {
    key: 'policy_approved',
    category: 'policy',
    placeholders: [...COMMON, 'policyNumber', 'productName', 'premium'],
    subject: 'Policy {{policyNumber}} approved',
    emailBody:
      '<p>Hello {{recipientName}},</p><p>Policy {{policyNumber}} ({{productName}}) for {{clientName}} was approved. Premium: {{premium}}.</p>',
    inAppBody: 'Policy {{policyNumber}} for {{clientName}} was approved. Premium: {{premium}}.',
  },
  {
    key: 'policy_activated',
    category: 'policy',
    placeholders: [
      ...COMMON,
      'policyNumber',
      'productName',
      'effectiveDate',
      'expiryDate',
      'renewalDate',
      'documentId',
    ],
    subject: 'Policy {{policyNumber}} is active',
    emailBody:
      '<p>Hello {{recipientName}},</p><p>Policy {{policyNumber}} ({{productName}}) for {{clientName}} is active from {{effectiveDate}} to {{expiryDate}}. Renewal date: {{renewalDate}}. The policy document is available in your documents.</p>',
    inAppBody:
      'Policy {{policyNumber}} for {{clientName}} is active ({{effectiveDate}} to {{expiryDate}}). The policy document is available.',
  },
  {
    key: 'policy_cancelled',
    category: 'policy',
    placeholders: [...COMMON, 'policyNumber', 'reason'],
    subject: 'Policy {{policyNumber}} cancelled',
    emailBody:
      '<p>Hello {{recipientName}},</p><p>Policy {{policyNumber}} for {{clientName}} was cancelled ({{reason}}).</p>',
    inAppBody: 'Policy {{policyNumber}} for {{clientName}} was cancelled ({{reason}}).',
  },
  {
    key: 'policy_expired',
    category: 'policy',
    placeholders: [...COMMON, 'policyNumber', 'expiryDate'],
    subject: 'Policy {{policyNumber}} expired',
    emailBody:
      '<p>Hello {{recipientName}},</p><p>Policy {{policyNumber}} for {{clientName}} expired on {{expiryDate}}.</p>',
    inAppBody: 'Policy {{policyNumber}} for {{clientName}} expired on {{expiryDate}}.',
  },
  {
    key: 'claim_submitted',
    category: 'claim',
    placeholders: [...COMMON, 'claimNumber', 'policyNumber', 'amount', 'incidentDate'],
    subject: 'Claim {{claimNumber}} submitted',
    emailBody:
      '<p>Hello {{recipientName}},</p><p>Claim {{claimNumber}} on policy {{policyNumber}} for {{clientName}} was submitted ({{amount}}).</p>',
    inAppBody: 'Claim {{claimNumber}} for {{clientName}} was submitted ({{amount}}).',
  },
  {
    key: 'claim_assessed',
    category: 'claim',
    placeholders: [...COMMON, 'claimNumber', 'recommendation'],
    subject: 'AI assessment ready for claim {{claimNumber}}',
    emailBody:
      '<p>Hello {{recipientName}},</p><p>The AI assessment of claim {{claimNumber}} for {{clientName}} is ready: {{recommendation}}. It is a recommendation only; your decision is needed.</p>',
    inAppBody:
      'AI assessment ready for claim {{claimNumber}} ({{clientName}}): {{recommendation}}. Your decision is needed.',
  },
  {
    key: 'claim_status_changed',
    category: 'claim',
    placeholders: [...COMMON, 'claimNumber', 'from', 'to', 'reason', 'amount'],
    subject: 'Claim {{claimNumber}} is now {{to}}',
    emailBody:
      '<p>Hello {{recipientName}},</p><p>Claim {{claimNumber}} for {{clientName}} moved from {{from}} to {{to}}. {{reason}}</p>',
    inAppBody: 'Claim {{claimNumber}} for {{clientName}} is now {{to}}.',
  },
  {
    key: 'claim_paid',
    category: 'claim',
    placeholders: [...COMMON, 'claimNumber', 'amount'],
    subject: 'Claim {{claimNumber}} paid',
    emailBody:
      '<p>Hello {{recipientName}},</p><p>Claim {{claimNumber}} for {{clientName}} was paid: {{amount}}.</p>',
    inAppBody: 'Claim {{claimNumber}} for {{clientName}} was paid: {{amount}}.',
  },
  {
    key: 'invoice_issued',
    category: 'payment',
    placeholders: [...COMMON, 'invoiceNumber', 'amount', 'dueDate'],
    subject: 'Invoice {{invoiceNumber}} issued',
    emailBody:
      '<p>Hello {{recipientName}},</p><p>Invoice {{invoiceNumber}} for {{amount}} is due on {{dueDate}}.</p>',
    inAppBody: 'Invoice {{invoiceNumber}} for {{amount}} is due on {{dueDate}}.',
  },
  {
    key: 'payment_succeeded',
    category: 'payment',
    placeholders: [...COMMON, 'amount', 'kind'],
    subject: 'Payment received',
    emailBody: '<p>Hello {{recipientName}},</p><p>Your payment of {{amount}} succeeded.</p>',
    inAppBody: 'Payment of {{amount}} succeeded.',
  },
  {
    key: 'payment_failed',
    category: 'payment',
    placeholders: [...COMMON, 'amount', 'kind', 'failureCode'],
    subject: 'Payment failed',
    emailBody: '<p>Hello {{recipientName}},</p><p>Your payment of {{amount}} failed ({{failureCode}}).</p>',
    inAppBody: 'Payment of {{amount}} failed ({{failureCode}}).',
  },
  {
    key: 'refund_completed',
    category: 'payment',
    placeholders: [...COMMON, 'amount', 'reason'],
    subject: 'Refund completed',
    emailBody: '<p>Hello {{recipientName}},</p><p>A refund of {{amount}} was completed ({{reason}}).</p>',
    inAppBody: 'Refund of {{amount}} completed ({{reason}}).',
  },
];

export function findTemplate(key: string): TemplateDefinition | undefined {
  return TEMPLATES.find((t) => t.key === key);
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

/** Replaces {{name}} with the HTML-escaped value; unknown placeholders become empty. */
export function renderTemplate(text: string, vars: Record<string, string | undefined>): string {
  return text.replace(PLACEHOLDER, (_m, name: string) => escapeHtml(vars[name] ?? ''));
}

/** Returns an error message if the text has malformed placeholders (stray `{{` or `}}`), else undefined. */
export function placeholderSyntaxError(text: string): string | undefined {
  const rest = text.replace(PLACEHOLDER, '');
  if (rest.includes('{{') || rest.includes('}}'))
    return 'placeholders must look like {{name}} (letters, digits, _)';
  return undefined;
}

/** Turns a status code into words for people: "under_review" -> "under review". */
export function humanizeStatus(status: string): string {
  return status.replace(/_/g, ' ');
}

/** Formats integer minor units as e.g. "USD 1234.56". */
export function formatMoney(amountMinor: number, currency: string): string {
  const whole = Math.floor(amountMinor / 100);
  const cents = String(amountMinor % 100).padStart(2, '0');
  return `${currency} ${whole}.${cents}`;
}
