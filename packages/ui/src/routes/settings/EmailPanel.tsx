// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import type { RouterOutputs } from '../../lib/types';
import { Button } from '../../console/Button';
import { Checkbox, Input, Select } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { SaveBar } from '../../console/SaveBar';
import { StatusDot } from '../../console/StatusDot';
import { showToast } from '../../console/Toast';
import { Group, Loaded, Row } from './shared';

type EmailConfig = RouterOutputs['email']['get'];

/** Email provider (SMTP / Resend). Configured once; the OS sends admin alerts and
 *  apps send mail (receipts, parent notices) through it via the Fabric, so no app ever
 *  handles mail credentials. */
export function EmailPanel() {
  const cfg = trpc.email.get.useQuery();
  return <Loaded query={cfg}>{(stored) => <EmailForm stored={stored} />}</Loaded>;
}

const formOf = (d: EmailConfig) => ({
  provider: d.provider,
  fromEmail: d.fromEmail,
  fromName: d.fromName,
  host: d.smtp.host,
  // As typed, so the box can be emptied while editing; turned into a number on save.
  port: String(d.smtp.port),
  secure: d.smtp.secure,
  user: d.smtp.user,
  // Typed, never filled in: the server only ever says that one is saved.
  pass: '',
  apiKey: '',
});

// Basic check so an address that cannot work is caught before Save (the server also checks
// it, and signs in to the provider, before it keeps anything).
const EMAIL_OK = /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/;

function EmailForm({ stored }: { stored: EmailConfig }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const status = trpc.email.status.useQuery(undefined, { refetchInterval: 60_000 });
  // What the boxes were filled with. Only what differs from it is sent; the rest is left
  // as the server has it, so a change made on another device since is not put back.
  const [was, setWas] = useState(stored);
  const [form, setForm] = useState(() => formOf(stored));
  const [tried, setTried] = useState(false);
  const set = (part: Partial<typeof form>) => setForm((f) => ({ ...f, ...part }));

  const save = trpc.email.save.useMutation({
    onMutate: () => form,
    onSuccess: (r, _sent, pressed) => {
      // Show what was stored, as the server tidied it. Trying the provider takes a while, so
      // anything typed since Save was pressed stays.
      setWas(r);
      setForm((now) => (now === pressed ? formOf(r) : now));
      setTried(false);
      void utils.email.get.invalidate();
      void utils.email.status.invalidate();
      // Another mail account pauses emailed sign-in codes too.
      void utils.auth.twoFactor.status.invalidate();
      showToast(t('settings.emailSaved'));
    },
    onError: (e) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' }),
  });
  const test = trpc.email.test.useMutation({
    onSuccess: (r) => showToast(t('settings.emailTestSent', { to: r.to })),
    onError: (e) => showToast(errorText(e, t('settings.emailTestFailed')), { tone: 'bad' }),
  });

  const { provider } = form;
  const from = form.fromEmail.trim();
  const fromOk = provider === 'none' || EMAIL_OK.test(from);
  const base = formOf(was);
  const dirty = (Object.keys(base) as (keyof typeof base)[]).some((k) => form[k] !== base[k]);

  function undo() {
    setForm(base);
    setTried(false);
  }

  function onSave() {
    setTried(true);
    if (!fromOk) return;
    // `undefined` leaves a field as the server has it (core store/email.ts).
    const edited = <T,>(now: T, then: T): T | undefined => (now === then ? undefined : now);
    save.mutate({
      provider: edited(provider, was.provider),
      fromEmail: edited(from, was.fromEmail),
      fromName: edited(form.fromName.trim(), was.fromName),
      smtp: {
        host: edited(form.host.trim(), was.smtp.host),
        // An emptied box keeps the stored port rather than sending nothing as a number.
        port: form.port.trim() ? edited(Number(form.port), was.smtp.port) : undefined,
        secure: edited(form.secure, was.smtp.secure),
        user: edited(form.user.trim(), was.smtp.user),
        pass: form.pass || undefined,
      },
      resend: { apiKey: form.apiKey || undefined },
    });
  }

  const configured = status.data?.configured;
  return (
    <>
      <Group title={t('settings.email')}>
        <Row label={t('console.settings.status')} hint={t('settings.emailHint')}>
          <StatusDot
            showLabel
            status={configured === undefined ? 'unknown' : configured ? 'ok' : 'idle'}
            label={configured === undefined ? t('settings.statusChecking') : configured ? t('console.settings.on') : t('console.settings.notSetUp')}
          />
          {configured && (
            <Button busy={test.isPending} onClick={() => test.mutate({})}>
              {t('settings.emailTest')}
            </Button>
          )}
        </Row>
        <FormRow label={t('settings.emailProvider')}>
          <Select value={provider} onChange={(e) => set({ provider: e.target.value as EmailConfig['provider'] })}>
            <option value="none">{t('settings.emailNone')}</option>
            <option value="smtp">SMTP</option>
            <option value="resend">Resend</option>
          </Select>
        </FormRow>

        {provider !== 'none' && (
          <>
            <FormRow
              label={t('settings.emailFrom')}
              error={!fromOk && (from !== '' || tried) ? t('settings.emailFromInvalid') : undefined}
            >
              <Input
                type="email"
                dir="ltr"
                placeholder="no-reply@yourmasjid.org"
                value={form.fromEmail}
                onChange={(e) => set({ fromEmail: e.target.value })}
              />
            </FormRow>
            <FormRow label={t('settings.emailFromName')}>
              <Input value={form.fromName} onChange={(e) => set({ fromName: e.target.value })} />
            </FormRow>
          </>
        )}

        {provider === 'smtp' && (
          <>
            <FormRow label={t('settings.emailSmtpHost')}>
              <Input dir="ltr" placeholder="smtp.example.org" value={form.host} onChange={(e) => set({ host: e.target.value })} />
            </FormRow>
            <FormRow label={t('settings.emailSmtpPort')}>
              <Input className="st-short" type="number" value={form.port} onChange={(e) => set({ port: e.target.value })} />
            </FormRow>
            {/* A box to tick, not a switch: it is saved with the rest, which the server tries as a whole. */}
            <Row label={t('console.settings.encryption')}>
              <Checkbox label={t('settings.emailSmtpSecure')} checked={form.secure} onChange={(secure) => set({ secure })} />
            </Row>
            <FormRow label={t('settings.emailSmtpUser')}>
              <Input dir="ltr" autoComplete="off" value={form.user} onChange={(e) => set({ user: e.target.value })} />
            </FormRow>
            <FormRow label={t('settings.emailSmtpPass')} hint={t('console.settings.secretHint')}>
              <Input
                type="password"
                autoComplete="off"
                placeholder={was.hasSmtpPass ? t('console.settings.secretKept') : ''}
                value={form.pass}
                onChange={(e) => set({ pass: e.target.value })}
              />
            </FormRow>
          </>
        )}

        {provider === 'resend' && (
          <FormRow label={t('settings.emailResendKey')} hint={t('console.settings.secretHint')}>
            <Input
              type="password"
              autoComplete="off"
              placeholder={was.hasResendKey ? t('console.settings.secretKept') : 're_…'}
              value={form.apiKey}
              onChange={(e) => set({ apiKey: e.target.value })}
            />
          </FormRow>
        )}
        <p className="st-note" role="status">
          {save.isPending && t('console.settings.emailTrying')}
        </p>
      </Group>
      <SaveBar dirty={dirty} saving={save.isPending} onSave={onSave} onUndo={undo} />
    </>
  );
}
