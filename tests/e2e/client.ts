// A tiny browser-like HTTP client for e2e tests: cookie jar, real OIDC login through the gateway, CSRF header.

// Test responses are read loosely (res.body.data[0].id); the tests assert the shapes they rely on.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

export interface Res {
  status: number;
  headers: Headers;
  /** Parsed JSON for JSON responses, otherwise the text. */
  body: Json;
  /** The raw response bytes (for downloads). */
  bytes: Buffer;
}

export interface UploadFile {
  name: string;
  type: string;
  data: Buffer;
}

export class Client {
  private readonly cookies = new Map<string, string>();
  csrfToken = '';
  userId = '';

  constructor(private readonly baseUrl: string) {}

  /** One HTTP call with the cookie jar; redirects are never followed automatically. */
  async raw(
    method: string,
    url: string,
    init: { headers?: Record<string, string>; body?: string | FormData } = {},
  ) {
    const headers: Record<string, string> = { ...init.headers };
    if (this.cookies.size) {
      headers['cookie'] = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    const res = await fetch(new URL(url, this.baseUrl), {
      method,
      headers,
      redirect: 'manual',
      ...(init.body !== undefined ? { body: init.body } : {}),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair = '', ...attributes] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = attributes.some(
        (a) => /^\s*max-age=0\s*$/i.test(a) || /expires=thu, 01 jan 1970/i.test(a),
      );
      if (!value || expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }

  /** The real login: gateway /auth/login -> identity login form -> /auth/callback -> session. */
  async tryLogin(email: string, password: string): Promise<boolean> {
    const start = await this.raw('GET', '/auth/login');
    const authorizeUrl = start.headers.get('location') ?? '';
    const form = await this.raw('GET', authorizeUrl);
    const html = await form.text();
    if (form.status !== 200) throw new Error(`login form returned ${form.status}: ${html.slice(0, 200)}`);

    const fields = new URLSearchParams();
    for (const m of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) {
      fields.set(m[1]!, decodeHtml(m[2]!));
    }
    fields.set('email', email);
    fields.set('password', password);
    const action = /<form method="post" action="([^"]+)"/.exec(html)?.[1] ?? 'authorize';
    const submitted = await this.raw(
      'POST',
      new URL(action, new URL(authorizeUrl, this.baseUrl)).toString(),
      {
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: fields.toString(),
      },
    );
    await submitted.body?.cancel();
    if (submitted.status !== 302) return false;

    const callback = await this.raw('GET', submitted.headers.get('location') ?? '');
    await callback.body?.cancel();
    if ((callback.headers.get('location') ?? '').includes('auth_error')) return false;

    const session = await this.get('/auth/session');
    if (!session.body.authenticated) return false;
    this.csrfToken = session.body.csrfToken;
    this.userId = session.body.user.id;
    return true;
  }

  async login(email: string, password: string): Promise<this> {
    if (!(await this.tryLogin(email, password))) throw new Error(`login failed for ${email}`);
    return this;
  }

  private async send(
    method: string,
    path: string,
    body?: string | FormData,
    headers: Record<string, string> = {},
  ) {
    const res = await this.raw(method, path, {
      headers: { 'x-csrf-token': this.csrfToken, ...headers },
      ...(body !== undefined ? { body } : {}),
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    const text = bytes.toString('utf8');
    const isJson = (res.headers.get('content-type') ?? '').includes('json');
    return {
      status: res.status,
      headers: res.headers,
      body: isJson && text ? JSON.parse(text) : text,
      bytes,
    };
  }

  private json(method: string, path: string, body: unknown, headers?: Record<string, string>) {
    return this.send(method, path, JSON.stringify(body ?? {}), {
      'content-type': 'application/json',
      ...headers,
    });
  }

  get(path: string): Promise<Res> {
    return this.send('GET', path);
  }

  post(path: string, body?: unknown, headers?: Record<string, string>): Promise<Res> {
    return this.json('POST', path, body, headers);
  }

  patch(path: string, body: unknown, headers?: Record<string, string>): Promise<Res> {
    return this.json('PATCH', path, body, headers);
  }

  put(path: string, body: unknown, headers?: Record<string, string>): Promise<Res> {
    return this.json('PUT', path, body, headers);
  }

  /** multipart/form-data upload with one file in the "file" field. */
  upload(path: string, fields: Record<string, string>, file: UploadFile): Promise<Res> {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.set(name, value);
    form.set('file', new Blob([new Uint8Array(file.data)], { type: file.type }), file.name);
    return this.send('POST', path, form);
  }
}

function decodeHtml(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}
