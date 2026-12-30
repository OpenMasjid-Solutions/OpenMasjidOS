// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * First-run admin creation + login. No part of the app is reachable without
 * passing through here (CLAUDE.md §9). No masjid/prayer details are collected.
 */
import { useEffect, useState, useRef, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { TRPCClientError } from '@trpc/client';
import { trpc } from '../lib/trpc';
import { setCsrf, getCsrf } from '../lib/session';
import { prefsStore, usePrefs } from '../lib/prefs';
import { MasjidMark } from './Glyphs';
import { RestoreModal } from './RestoreModal';
import { errorText, ShownError } from '../lib/errors';
import { Button } from '../console/Button';
import { Dialog } from '../console/Dialog';
import { Input } from '../console/fields';
import { FormRow } from '../console/FormRow';
import { Notice } from '../console/Notice';
import '../routes/store-files-signin.css';

// Keep in step with MIN_PASSWORD_LENGTH on the server (packages/core/src/auth/passwords.ts).
// Exported so Settings' change-password form holds new passwords to the same rule.
export const MIN_PW = 12;
const STRENGTH_KEYS = ['auth.pwWeak', 'auth.pwFair', 'auth.pwGood', 'auth.pwStrong'];

/** A rough 0–4 strength score: length tiers + character variety. */
function passwordScore(pw: string): number {
  if (!pw) return 0;
  let s = 0;
  if (pw.length >= MIN_PW) s += 1;
  if (pw.length >= 16) s += 1;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s += 1;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) s += 1;
  return Math.min(s, 4);
}

export function AuthScreen({
  setupRequired,
  onAuthed,
}: {
  setupRequired: boolean;
  onAuthed: () => void;
}) {
  const { t } = useTranslation();
  const [username, setUsername] = useState(''); // login identifier: the username (the email works too)
  const [name, setName] = useState(''); // first-run: display name
  const [email, setEmail] = useState(''); // first-run: admin email (login id + alerts)
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  /** What went wrong, and which part of the form it is about, if any one. */
  const [error, setError] = useState<{ at?: 'password' | 'confirm' | 'restore'; text: string } | null>(null);
  const [showReset, setShowReset] = useState(false);
  const [restoreUploading, setRestoreUploading] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const restoreInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const masjid = usePrefs().dashboardName.trim();
  const pwScore = passwordScore(password);

  // First-run restore: a fresh box can restore a backup directly — no account to
  // create first (the backup brings the admin account, settings and all app data).
  async function uploadAndRestore(file: File) {
    setRestoreUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/restore/upload', {
        method: 'POST',
        credentials: 'include',
        headers: { 'x-omos-csrf': getCsrf() }, // empty on first run; the server skips the key check then
        body: fd,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new ShownError(body.error || t('auth.genericError'));
      }
      setRestoreOpen(true);
    } catch (err) {
      setError({ at: 'restore', text: errorText(err, t('auth.genericError')) });
    } finally {
      setRestoreUploading(false);
    }
  }

  const setup = trpc.auth.setup.useMutation();
  const login = trpc.auth.login.useMutation();
  const busy = setup.isPending || login.isPending;

  /**
   * A sign-in the server is holding for a second factor.
   *
   * The password is NOT kept while this is set — the challenge stands in for it,
   * which is the whole reason `login-challenge.ts` exists. Nothing on this
   * screen has to remember credentials to finish signing in.
   */
  const [challenge, setChallenge] = useState<{ id: string; factors: readonly string[] } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      if (setupRequired) {
        if (password.length < MIN_PW) return setError({ at: 'password', text: t('auth.passwordTooShort') });
        if (password !== confirm) return setError({ at: 'confirm', text: t('auth.passwordsMismatch') });
        const res = await setup.mutateAsync({ name, email, password });
        // Persist the dashboard key BEFORE the gate re-renders, so the first
        // authenticated calls carry it.
        setCsrf(res.csrf);
        onAuthed();
        return;
      }
      const res = await login.mutateAsync({ username, password });
      if (res.needsSecondFactor) {
        // No session and no cookie yet — only an opaque id. Drop the password.
        setChallenge({ id: res.challenge, factors: res.factors });
        setPassword('');
        return;
      }
      setCsrf(res.csrf);
      onAuthed();
    } catch (err) {
      const wrong = err instanceof TRPCClientError && err.data?.code === 'UNAUTHORIZED';
      setError({ at: wrong ? 'password' : undefined, text: errorText(err, t('auth.genericError')) });
      if (wrong) passwordInput.current?.focus();
    }
  }

  const under = (at: 'password' | 'confirm') => (error?.at === at ? error.text : undefined);

  return (
    <main className="signin">
      <div className="signin__box console">
        <Brand />
        {challenge ? (
          <SecondFactor
            challenge={challenge.id}
            factors={challenge.factors}
            onDone={onAuthed}
            onStartOver={(reason) => {
              setChallenge(null);
              // Carried over, so the password screen explains why they are back on
              // it. Landing there with no message reads as the app losing its place.
              setError(reason ? { text: reason } : null);
            }}
          />
        ) : (
          <>
            <h1>{setupRequired ? t('auth.setupTitle') : masjid ? <bdi>{masjid}</bdi> : t('auth.signIn')}</h1>
            {setupRequired && <p>{t('auth.setupSubtitle')}</p>}

            <form className="signin__form" onSubmit={submit}>
              {setupRequired ? (
                <>
                  <FormRow label={t('auth.name')} hint={t('auth.nameHint')}>
                    <Input autoComplete="username" value={name} onChange={(e) => setName(e.target.value)} required />
                  </FormRow>
                  <FormRow label={t('auth.email')} hint={t('auth.emailHint')}>
                    <Input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
                  </FormRow>
                </>
              ) : (
                // The USERNAME (the name chosen at setup; older installs kept their original
                // one). A plain box, so one that isn't an email address isn't refused.
                <FormRow label={t('auth.username')}>
                  <Input autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
                </FormRow>
              )}

              {/* The length rule stays on screen until it is met. A short password that mixes
                  character types already scores "Fair", and showing that instead let the rule
                  disappear while the password would still be refused. */}
              <FormRow
                label={t('auth.password')}
                error={under('password')}
                hint={
                  !setupRequired
                    ? undefined
                    : password.length >= MIN_PW && pwScore > 0
                      ? t(STRENGTH_KEYS[pwScore - 1])
                      : t('auth.passwordHint')
                }
              >
                <Input
                  ref={passwordInput}
                  type="password"
                  autoComplete={setupRequired ? 'new-password' : 'current-password'}
                  // Back from the second step: the username is still there, the password is not.
                  autoFocus={username !== ''}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    // The rule and the strength are under here, and the error was over them.
                    if (setupRequired) setError(null);
                  }}
                  required
                />
                {setupRequired && password.length > 0 && (
                  <span className="signin__strength" data-score={pwScore} aria-hidden>
                    <i />
                    <i />
                    <i />
                    <i />
                  </span>
                )}
              </FormRow>

              {setupRequired && (
                <FormRow label={t('auth.confirmPassword')} error={under('confirm')}>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={confirm}
                    onChange={(e) => {
                      setConfirm(e.target.value);
                      setError(null);
                    }}
                    required
                  />
                </FormRow>
              )}

              {error && !error.at && <Notice tone="bad">{error.text}</Notice>}
              <Button type="submit" kind="solid" busy={busy}>
                {setupRequired ? t('auth.createAccount') : t('auth.signIn')}
              </Button>
            </form>

            {setupRequired ? (
              <>
                <p className="signin__or">{t('auth.or')}</p>
                <Button busy={restoreUploading} onClick={() => restoreInput.current?.click()}>
                  {t('auth.restore')}
                </Button>
                <input
                  ref={restoreInput}
                  type="file"
                  accept=".gz,.tgz,application/gzip"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    if (f) uploadAndRestore(f);
                    e.target.value = '';
                  }}
                />
                {error?.at === 'restore' && <Notice tone="bad">{error.text}</Notice>}
                <p className="store-hint" role="status">
                  {restoreUploading ? t('auth.restoreUploading') : t('auth.restoreHint')}
                </p>
              </>
            ) : (
              <p>
                <button type="button" className="c-link" onClick={() => setShowReset(true)}>
                  {t('auth.forgotPassword')}
                </button>
              </p>
            )}
          </>
        )}
      </div>

      <Dialog
        open={showReset}
        onClose={() => setShowReset(false)}
        title={t('auth.resetTitle')}
        actions={
          <Button kind="solid" onClick={() => setShowReset(false)}>
            {t('auth.resetClose')}
          </Button>
        }
      >
        <p>{t('auth.resetIntro')}</p>
        <pre dir="ltr" className="signin__cmd">
          {t('auth.resetCmd')}
        </pre>
        <p>{t('auth.resetOutro')}</p>
      </Dialog>

      <RestoreModal open={restoreOpen} onClose={() => setRestoreOpen(false)} />
    </main>
  );
}

/** The masjid's own logo, if it has one. */
function Brand() {
  const [logo, setLogo] = useState('');
  useEffect(() => {
    // Asked first: most installs have no logo, and requesting one that isn't there is an
    // error in the browser's console on every visit.
    fetch('/api/public/appearance')
      .then((r) => r.json())
      .then((a: { logo?: string; style?: string }) => {
        setLogo(a.logo ?? '');
        // The masjid's choice, for a browser that has not been here before.
        if (a.style === 'plain' || a.style === 'colorful') prefsStore.patch({ style: a.style });
      })
      .catch(() => {
        // Only decoration: the mark stays.
      });
  }, []);
  return (
    <div className="signin__brand">
      {logo ? <img src={logo} alt="" /> : <MasjidMark size={32} className="signin__mark" />}
      <span>OpenMasjidOS</span>
    </div>
  );
}

/**
 * The second step of a sign-in from outside the masjid.
 *
 * Only reached when the server held the sign-in, which today means the request
 * arrived through the Cloudflare tunnel (`routers/auth.ts` explains why it is
 * tunnel-only, and how much weaker that is than it sounds). On the LAN this
 * screen never appears, so a volunteer who left their phone at home is not
 * locked out of the masjid's own dashboard.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: it does not say which factor failed, or
 * whether the challenge expired versus never existed. It shows the server's own
 * sentence and nothing more. That sentence does say how many tries are left —
 * only someone who got the password right ever reaches this screen — but adding
 * to what it said would hand a stranger a map.
 */
function SecondFactor({
  challenge,
  factors,
  onDone,
  onStartOver,
}: {
  challenge: string;
  factors: readonly string[];
  onDone: () => void;
  /** Back to the password step. The reason is shown there, not lost. */
  onStartOver: (reason?: string) => void;
}) {
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  const [error, setError] = useState<{ at: 'code' | 'email'; text: string } | null>(null);
  const [emailed, setEmailed] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);

  const complete = trpc.auth.completeLogin.useMutation();
  const sendCode = trpc.auth.sendLoginEmailCode.useMutation();
  const canEmail = factors.includes('email');

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await complete.mutateAsync({ challenge, code });
      if (res.restart) {
        // The challenge is spent or gone. Take them back to the password step
        // CARRYING THE REASON, rather than leaving them here.
        //
        // This is the bug that reached a masjid: five wrong codes destroyed the
        // challenge, every press afterwards said "that sign-in attempt has
        // expired" — seconds after starting, which they knew was untrue — and
        // the primary button stayed "Sign in", an action that could no longer
        // succeed. The screen invited exactly the thing that could never work.
        onStartOver(res.message ?? t('auth.genericError'));
        return;
      }
      setCsrf(res.csrf);
      onDone();
    } catch (err) {
      setCode('');
      setError({ at: 'code', text: errorText(err, t('auth.genericError')) });
      codeInput.current?.focus();
    }
  }

  async function emailMe() {
    setError(null);
    try {
      await sendCode.mutateAsync({ challenge });
      setEmailed(true);
    } catch (err) {
      setError({ at: 'email', text: errorText(err, t('auth.genericError')) });
    }
  }

  return (
    <>
      <h1>{t('auth.twoFactor.title')}</h1>
      <p>{t('auth.twoFactor.subtitle')}</p>
      <form className="signin__form" onSubmit={submit}>
        <FormRow
          label={t('auth.twoFactor.code')}
          hint={t('auth.twoFactor.hint')}
          error={error?.at === 'code' ? error.text : undefined}
        >
          <Input
            ref={codeInput}
            dir="ltr"
            // `one-time-code` is what lets a phone offer the code from the
            // notification. Not `numeric`, because a backup code is letters.
            autoComplete="one-time-code"
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value)}
            required
          />
        </FormRow>
        {emailed && <Notice>{t('auth.twoFactor.emailSent')}</Notice>}
        <Button type="submit" kind="solid" busy={complete.isPending} disabled={!code.trim()}>
          {t('auth.signIn')}
        </Button>
      </form>

      {canEmail && (
        <Button busy={sendCode.isPending} onClick={emailMe}>
          {t('auth.twoFactor.emailMe')}
        </Button>
      )}
      {error?.at === 'email' && <Notice tone="bad">{error.text}</Notice>}
      <p>
        {/* Wrapped, not passed directly: `onStartOver` takes an optional reason, so handing
            it the click event would put a React SyntheticEvent where the explanation goes. */}
        <button type="button" className="c-link" onClick={() => onStartOver()}>
          {t('auth.twoFactor.startOver')}
        </button>
      </p>
    </>
  );
}
