// Server-rendered HTML for the login form and the error page, with escaped output and a strict page CSP.
import { createHash } from 'node:crypto';

const STYLE =
  'body{font-family:system-ui,sans-serif;background:#f4f5f7;margin:0;padding:16px}' +
  'main{max-width:360px;margin:10vh auto;background:#fff;padding:24px;border-radius:8px;box-shadow:0 1px 4px rgba(0,0,0,.15)}' +
  'h1{font-size:1.3rem;margin:0 0 16px}label{display:block;margin:12px 0 4px}' +
  'input[type=email],input[type=password]{width:100%;box-sizing:border-box;padding:8px;font-size:1rem}' +
  'button{margin-top:16px;width:100%;padding:10px;font-size:1rem}.error{color:#b00020;margin:0 0 8px}';

const STYLE_HASH = createHash('sha256').update(STYLE).digest('base64');

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** CSP for the login page only: no scripts, inline style allowed by hash, form posts to self or the client. */
export function loginPageCsp(redirectOrigins: string[]): string {
  return [
    "default-src 'none'",
    `style-src 'sha256-${STYLE_HASH}'`,
    `form-action 'self' ${redirectOrigins.join(' ')}`.trim(),
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; ');
}

function page(title: string, body: string): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head>` +
    `<body><main>${body}</main></body></html>`
  );
}

export function renderLoginPage(params: Record<string, string>, csrfToken: string, error?: string): string {
  const hidden = Object.entries({ ...params, csrf: csrfToken })
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`)
    .join('');
  const errorHtml = error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : '';
  // Relative action so the form also works when served through the gateway proxy.
  return page(
    'Sign in',
    `<h1>Sign in</h1>${errorHtml}<form method="post" action="authorize">${hidden}` +
      `<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required maxlength="254">` +
      `<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256">` +
      `<button type="submit">Sign in</button></form>`,
  );
}

export function renderErrorPage(message: string): string {
  return page('Sign-in error', `<h1>Sign-in error</h1><p class="error">${escapeHtml(message)}</p>`);
}
