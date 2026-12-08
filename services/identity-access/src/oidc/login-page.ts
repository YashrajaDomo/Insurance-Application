// Server-rendered HTML for the login form and the error page, with escaped output and a strict page CSP.
// No scripts and no external assets: the styles are one inline block allowed by its hash, icons are inline SVG.
import { createHash } from 'node:crypto';

const STYLE = [
  ':root{--ink:#0b1530;--text:#0e1630;--muted:#5c6580;--border:#d6dae6;--brand:#2546b8;--violet:#6d4ce8;',
  '--grad:linear-gradient(135deg,#2546b8 0%,#4a3fd1 55%,#6d4ce8 100%);--danger:#b42318;--danger-bg:#fef3f2;--danger-border:#fecdca}',
  '*{box-sizing:border-box}',
  'html,body{height:100%}',
  "body{margin:0;font-family:Inter,'Segoe UI',system-ui,-apple-system,Roboto,'Helvetica Neue',Arial,sans-serif;",
  'font-size:15px;line-height:1.5;color:var(--text);background:#f5f6fa;-webkit-font-smoothing:antialiased}',
  'a{color:var(--brand);font-weight:600;text-decoration:none}a:hover{text-decoration:underline}',
  'a:focus-visible,button:focus-visible{outline:none;box-shadow:0 0 0 3px rgba(37,70,184,.35);border-radius:8px}',
  '.wrap{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);min-height:100%}',
  // Brand panel
  '.side{position:relative;overflow:hidden;display:flex;flex-direction:column;justify-content:space-between;gap:40px;',
  'padding:44px 56px;color:#fff;background:radial-gradient(600px 320px at 85% 10%,rgba(143,123,255,.45),transparent 60%),',
  'radial-gradient(520px 320px at 0% 110%,rgba(79,123,255,.35),transparent 60%),linear-gradient(160deg,#0b1530 0%,#16234f 100%)}',
  '.side::after{content:"";position:absolute;inset:0;pointer-events:none;',
  'background-image:radial-gradient(rgba(255,255,255,.08) 1px,transparent 1px);background-size:22px 22px;',
  '-webkit-mask-image:linear-gradient(200deg,#000,transparent 70%);mask-image:linear-gradient(200deg,#000,transparent 70%)}',
  '.side>*{position:relative;z-index:1}',
  '.brand{display:inline-flex;align-items:center;gap:10px;font-weight:700;font-size:18px;letter-spacing:-.01em;color:inherit}',
  '.mark{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:var(--grad);color:#fff;',
  'box-shadow:0 6px 16px -4px rgba(109,76,232,.6),inset 0 1px 0 rgba(255,255,255,.25)}',
  '.pitch h2{margin:0 0 12px;font-size:34px;line-height:1.15;letter-spacing:-.025em;max-width:440px}',
  '.pitch p{margin:0 0 28px;color:rgba(226,231,248,.82);font-size:16px;max-width:420px}',
  '.points{list-style:none;margin:0;padding:0;display:grid;gap:14px}',
  '.points li{display:flex;align-items:center;gap:12px;color:#e2e7f8;font-weight:500}',
  '.points svg{flex-shrink:0;padding:6px;box-sizing:content-box;border-radius:9px;background:rgba(255,255,255,.1);color:#9ff0cf}',
  '.fine{margin:0;font-size:12px;color:rgba(201,209,234,.6)}',
  // Form panel
  '.main{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;padding:40px 24px}',
  '.card{width:100%;max-width:420px;background:#fff;border:1px solid #e7e9f2;border-radius:20px;padding:36px;',
  'box-shadow:0 24px 60px -24px rgba(20,30,80,.28),0 2px 6px rgba(14,22,48,.04)}',
  '.mobile-brand{display:none;margin-bottom:24px;color:var(--ink)}',
  'h1{margin:0;font-size:26px;line-height:1.2;letter-spacing:-.02em;color:var(--ink)}',
  '.sub{margin:6px 0 24px;color:var(--muted)}',
  '.alert{display:flex;gap:10px;align-items:flex-start;margin:0 0 20px;padding:12px 14px;border-radius:12px;',
  'background:var(--danger-bg);border:1px solid var(--danger-border);color:var(--danger);font-size:14px;font-weight:500}',
  '.alert svg{flex-shrink:0;margin-top:1px}.alert.spaced{margin-top:16px}',
  '.field{margin-bottom:18px}',
  'label{display:block;margin-bottom:6px;font-size:13px;font-weight:600;color:#344054}',
  '.input{position:relative}',
  '.input svg{position:absolute;left:13px;top:50%;transform:translateY(-50%);color:#8a94a6;pointer-events:none}',
  'input[type=email],input[type=password]{width:100%;height:46px;padding:0 14px 0 42px;font:inherit;color:var(--text);',
  'background:#fff;border:1px solid var(--border);border-radius:12px;box-shadow:0 1px 2px rgba(16,24,40,.05);',
  'transition:border-color .15s ease,box-shadow .15s ease}',
  'input::placeholder{color:#98a2b3}',
  'input:hover{border-color:#b9bfd3}',
  'input:focus{outline:none;border-color:var(--brand);box-shadow:0 0 0 3px rgba(37,70,184,.2)}',
  'input[aria-invalid=true]{border-color:#f29b94}',
  '.input:focus-within svg{color:var(--brand)}',
  'button{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:46px;margin-top:8px;',
  'font:inherit;font-weight:600;color:#fff;background:var(--grad);border:0;border-radius:12px;cursor:pointer;',
  'box-shadow:0 8px 20px -8px rgba(37,70,184,.6),inset 0 1px 0 rgba(255,255,255,.18);',
  'transition:transform .1s ease,box-shadow .15s ease,filter .15s ease}',
  'button:hover{filter:brightness(1.06);box-shadow:0 12px 26px -10px rgba(37,70,184,.7),inset 0 1px 0 rgba(255,255,255,.18)}',
  'button:active{transform:translateY(1px)}',
  '.secure{display:flex;gap:8px;align-items:flex-start;margin:18px 0 0;font-size:12.5px;color:var(--muted)}',
  '.secure svg{flex-shrink:0;margin-top:2px;color:#0b7a69}',
  '.alt{margin:22px 0 0;padding-top:20px;border-top:1px solid #eceef5;text-align:center;color:var(--muted);font-size:14px}',
  '.back{display:inline-flex;align-items:center;gap:6px;font-size:14px;color:var(--muted);font-weight:500}',
  '.btn-link{display:flex;align-items:center;justify-content:center;height:46px;margin-top:20px;border-radius:12px;',
  'color:#fff;background:var(--grad);text-decoration:none}.btn-link:hover{text-decoration:none;filter:brightness(1.06)}',
  '@media (max-width:900px){.wrap{grid-template-columns:1fr}.side{display:none}.mobile-brand{display:flex}',
  '.main{justify-content:flex-start;padding:32px 16px}.card{padding:28px 22px;border-radius:18px}}',
  '@media (prefers-reduced-motion:reduce){*{transition:none!important}}',
].join('');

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

// Inline icons (decorative: hidden from assistive technology).
const svg = (size: number, body: string) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ` +
  `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
const ICONS = {
  shield: (s = 18) => svg(s, '<path d="M12 3l8 3v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10V6z"/>'),
  mail: (s = 18) => svg(s, '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>'),
  lock: (s = 18) =>
    svg(s, '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
  arrow: (s = 18) => svg(s, '<path d="M5 12h14M13 6l6 6-6 6"/>'),
  back: (s = 16) => svg(s, '<path d="M19 12H5M11 18l-6-6 6-6"/>'),
  alert: (s = 18) => svg(s, '<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/>'),
  check: (s = 14) => svg(s, '<path d="M5 12l5 5L20 7"/>'),
};

const brand = `<span class="brand"><span class="mark">${ICONS.shield(18)}</span>Northstar</span>`;

/** The full page: brand panel (desktop) beside the form panel. */
function page(title: string, card: string): string {
  const side =
    `<aside class="side" aria-hidden="true">${brand}` +
    `<div class="pitch"><h2>Insurance, without the paperwork</h2>` +
    `<p>Quotes, policies, payments and claims, all in one secure account.</p>` +
    `<ul class="points">` +
    `<li>${ICONS.check()}Personal data encrypted at rest</li>` +
    `<li>${ICONS.check()}Claims decided by people, with AI help</li>` +
    `<li>${ICONS.check()}You only ever see your own records</li>` +
    `</ul></div>` +
    `<p class="fine">Northstar Insurance · sample application</p></aside>`;
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="referrer" content="no-referrer"><meta name="color-scheme" content="light">` +
    `<title>${escapeHtml(title)} · Northstar Insurance</title><style>${STYLE}</style></head>` +
    `<body><div class="wrap">${side}<main class="main">` +
    `<div class="card"><div class="mobile-brand">${brand}</div>${card}</div>` +
    `<a class="back" href="/">${ICONS.back()}Back to home</a>` +
    `</main></div></body></html>`
  );
}

/**
 * The sign-in form. `email` (optional) refills the email box after a failed attempt; it is the user's own input,
 * escaped like every other value.
 */
export function renderLoginPage(
  params: Record<string, string>,
  csrfToken: string,
  error?: string,
  email = '',
): string {
  const hidden = Object.entries({ ...params, csrf: csrfToken })
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`)
    .join('');
  const invalid = error ? ' aria-invalid="true" aria-describedby="login-error"' : '';
  const errorHtml = error
    ? `<div class="alert" id="login-error" role="alert">${ICONS.alert()}<span>${escapeHtml(error)}</span></div>`
    : '';
  const prefill = email.slice(0, 254);
  // Focus the field the user needs next: the email box, or the password box when the email is already filled in.
  const emailFocus = prefill ? '' : ' autofocus';
  const passwordFocus = prefill ? ' autofocus' : '';
  // Relative action so the form also works when served through the gateway proxy.
  return page(
    'Sign in',
    `<h1>Sign in</h1><p class="sub">Welcome back. Use the email and password of your Northstar account.</p>` +
      `${errorHtml}<form method="post" action="authorize">${hidden}` +
      `<div class="field"><label for="email">Email address</label><div class="input">${ICONS.mail()}` +
      `<input id="email" name="email" type="email" autocomplete="username" required maxlength="254" ` +
      `placeholder="you@example.com" value="${escapeHtml(prefill)}"${invalid}${emailFocus}></div></div>` +
      `<div class="field"><label for="password">Password</label><div class="input">${ICONS.lock()}` +
      `<input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256" ` +
      `placeholder="Your password"${invalid}${passwordFocus}></div></div>` +
      `<button type="submit">Sign in ${ICONS.arrow()}</button></form>` +
      `<p class="secure">${ICONS.lock(14)}<span>Secure sign-in: your password goes only to the Northstar sign-in service, never to the app itself.</span></p>` +
      `<p class="alt">New to Northstar? <a href="/register">Create an account</a></p>`,
  );
}

export function renderErrorPage(message: string): string {
  return page(
    'Sign-in error',
    `<h1>Sign-in problem</h1><div class="alert spaced" role="alert">${ICONS.alert()}` +
      `<span>${escapeHtml(message)}</span></div>` +
      `<p class="sub">Please start again from the Northstar home page.</p>` +
      `<a class="btn-link" href="/">Go to the home page</a>`,
  );
}
