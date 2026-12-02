// Unit tests for template rendering, escaping and placeholder validation.
import { describe, expect, it } from 'vitest';
import {
  CHANNELS,
  TEMPLATES,
  escapeHtml,
  formatMoney,
  humanizeStatus,
  placeholderSyntaxError,
  renderTemplate,
} from './templates.js';

describe('templates', () => {
  it('[AC-NTF-06] substitutes placeholders and HTML-escapes every value', () => {
    const out = renderTemplate('<p>Hi {{name}}, {{ other }}</p>', {
      name: '<script>alert("x")</script>',
      other: "O'Brien & Co",
    });
    expect(out).toBe('<p>Hi &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;, O&#39;Brien &amp; Co</p>');
  });

  it('[AC-NTF-06] leaves unknown placeholders empty', () => {
    expect(renderTemplate('a{{missing}}b', {})).toBe('ab');
  });

  it('[AC-NTF-06] detects malformed placeholder syntax', () => {
    expect(placeholderSyntaxError('Hello {{name}}')).toBeUndefined();
    expect(placeholderSyntaxError('Hello {{na me}}')).toBeDefined();
    expect(placeholderSyntaxError('Hello {{name')).toBeDefined();
    expect(placeholderSyntaxError('Hello name}}')).toBeDefined();
    expect(placeholderSyntaxError('{{1abc}}')).toBeDefined();
  });

  it('[AC-NTF-06] every default template only uses its declared placeholders', () => {
    for (const t of TEMPLATES) {
      for (const text of [t.subject, t.emailBody, t.inAppBody]) {
        expect(placeholderSyntaxError(text)).toBeUndefined();
        for (const m of text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)) expect(t.placeholders).toContain(m[1]);
      }
    }
    expect(CHANNELS).toEqual(['email', 'in_app']);
  });

  it('escapes all HTML specials', () => {
    expect(escapeHtml(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;');
  });

  it('formats minor units', () => {
    expect(formatMoney(123456, 'USD')).toBe('USD 1234.56');
    expect(formatMoney(5, 'USD')).toBe('USD 0.05');
  });
});

describe('humanizeStatus', () => {
  it('[AC-NTF-01] shows status codes as words in notifications', () => {
    expect(humanizeStatus('under_review')).toBe('under review');
    expect(humanizeStatus('paid')).toBe('paid');
  });
});
