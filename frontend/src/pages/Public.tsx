// Public pages: landing / sign-in and client registration.
import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, browser, loginUrl } from '../api';
import { useAction } from '../hooks';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { Icon, type IconName } from '../ui/Icon';
import { ErrorNote, Notice } from '../ui/PageState';

const authErrors: Record<string, string> = {
  invalid_state: 'Your sign-in expired or was started in another tab. Please try again.',
  access_denied: 'Sign-in was cancelled or refused.',
  login_failed: 'Sign-in failed. Please try again.',
};

const features: [IconName, string, string][] = [
  ['quote', 'Quotes in minutes', 'Answer a few questions and see a clear price breakdown before you buy.'],
  [
    'shield',
    'Policies in one place',
    'Coverage, documents, renewals and payments for every policy you hold.',
  ],
  ['claim', 'Claims you can follow', 'Submit a claim with evidence and track each step until it is paid.'],
];

/** What the app actually does to keep people's data and decisions safe (shown under the hero). */
const trust: [IconName, string][] = [
  ['lock', 'Personal data encrypted at rest'],
  ['users', 'AI assists, people decide claims'],
  ['shield', 'You only ever see your own records'],
  ['chat', 'Assistant answers cite their sources'],
];

/** Decorative preview of the signed-in app beside the hero text (hidden from assistive technology). */
function HeroPreview() {
  const steps = ['Submitted', 'In review', 'Decision', 'Paid'];
  return (
    <div className="hero-visual" aria-hidden="true">
      <div className="preview-card preview-policy">
        <div className="preview-head">
          <span className="preview-icon">
            <Icon name="shield" size={18} />
          </span>
          <div>
            <strong>Auto cover</strong>
            <small>Policy · sample</small>
          </div>
          <span className="badge badge-success">Active</span>
        </div>
        <dl className="preview-facts">
          <div>
            <dt>Collision</dt>
            <dd>Covered</dd>
          </div>
          <div>
            <dt>Theft</dt>
            <dd>Covered</dd>
          </div>
          <div>
            <dt>Liability</dt>
            <dd>Covered</dd>
          </div>
        </dl>
        <div className="preview-meter">
          <span style={{ width: '62%' }} />
        </div>
        <small className="preview-foot">Policy year 62% complete</small>
      </div>
      <div className="preview-card preview-claim">
        <strong>Claim progress</strong>
        <ol>
          {steps.map((s, i) => (
            <li key={s} className={i < 2 ? 'done' : i === 2 ? 'current' : ''}>
              <span className="dot">{i < 2 && <Icon name="check" size={12} />}</span>
              {s}
            </li>
          ))}
        </ol>
      </div>
      <div className="preview-card preview-chip">
        <span className="preview-icon small">
          <Icon name="sparkle" size={14} />
        </span>
        Answers with sources
      </div>
    </div>
  );
}

export function Landing() {
  const [params] = useSearchParams();
  const authError = params.get('auth_error');
  const returnTo = window.location.pathname === '/' ? '/dashboard' : undefined;
  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow">Northstar Insurance</span>
          <h1>Insurance, without the paperwork</h1>
          <p>Get quotes, buy a policy, pay your premium and file claims — all from one secure account.</p>
          {authError && (
            <div className="alert alert-danger" role="alert">
              <Icon name="alert" />
              <div>{authErrors[authError] ?? 'Sign-in failed. Please try again.'}</div>
            </div>
          )}
          <div className="actions">
            <Button kind="primary" onClick={() => browser.go(loginUrl(returnTo))}>
              Sign in
            </Button>
            <Link className="btn btn-secondary" to="/register">
              Create an account
            </Link>
          </div>
        </div>
        <HeroPreview />
      </section>
      <ul className="trust" aria-label="How we protect you">
        {trust.map(([icon, text]) => (
          <li key={text}>
            <Icon name={icon} size={18} />
            {text}
          </li>
        ))}
      </ul>
      <div className="features">
        {features.map(([icon, title, text]) => (
          <section className="card feature" key={title}>
            <Icon name={icon} size={22} />
            <h2>{title}</h2>
            <p>{text}</p>
          </section>
        ))}
      </div>
    </>
  );
}

export function Register() {
  const [form, setForm] = useState({ email: '', displayName: '', password: '' });
  const [local, setLocal] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);
  const { busy, error, run, fields } = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problems: Record<string, string> = {};
    if (!form.email.includes('@')) problems.email = 'Enter a valid email address.';
    if (!form.displayName.trim()) problems.displayName = 'Enter your name.';
    if (form.password.length < 12) problems.password = 'Use at least 12 characters.';
    setLocal(problems);
    if (Object.keys(problems).length) return;
    const user = await run(() => api('/api/v1/registrations', { method: 'POST', body: form }));
    if (user) setDone(true);
  }

  if (done) {
    return (
      <section className="card auth-card">
        <h1>Account created</h1>
        <Notice>You can now sign in with {form.email}.</Notice>
        <Button kind="primary" onClick={() => browser.go(loginUrl('/dashboard'))}>
          Sign in
        </Button>
      </section>
    );
  }

  const set = (name: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [name]: e.target.value });
  return (
    <form className="card auth-card" onSubmit={submit} noValidate>
      <h1>Create your account</h1>
      <p className="muted">It takes a minute. You can add your details later.</p>
      <Field label="Email" required error={local.email ?? fields.email}>
        <input
          type="email"
          value={form.email}
          onChange={set('email')}
          autoComplete="email"
          placeholder="you@example.com"
        />
      </Field>
      <Field label="Full name" required error={local.displayName ?? fields.displayName}>
        <input
          value={form.displayName}
          onChange={set('displayName')}
          autoComplete="name"
          placeholder="Jane Doe"
        />
      </Field>
      <Field
        label="Password"
        required
        error={local.password ?? fields.password}
        hint="At least 12 characters, mixing upper/lower case, digits and symbols."
      >
        <input type="password" value={form.password} onChange={set('password')} autoComplete="new-password" />
      </Field>
      <ErrorNote error={error} shownFields={['email', 'displayName', 'password']} />
      <Button kind="primary" type="submit" busy={busy} className="btn-block">
        Create account
      </Button>
      <p className="muted form-foot">
        Already registered? <Link to="/">Sign in</Link>
      </p>
    </form>
  );
}
