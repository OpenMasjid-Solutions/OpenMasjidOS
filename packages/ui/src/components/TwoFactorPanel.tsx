// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Two-step sign-in, in Settings → Account.
 *
 * WHAT THIS SCREEN HAS TO GET RIGHT, in the order it matters:
 *
 *  1. The backup codes are shown ONCE. They are stored hashed, so this dialog is
 *     the only moment they exist in readable form anywhere. Its step is `locked`
 *     — no Escape, no click-away, no close button — until the admin ticks that
 *     they have them. A dialog an admin can dismiss by reflex is, here, a
 *     lockout waiting for the day they change phone.
 *  2. Nothing is armed until a code proves it. An admin who scans the QR and
 *     walks away has changed nothing about signing in.
 *  3. Every change re-proves the admin — password, plus the current code once a
 *     factor is active. The server enforces that (`routers/twofactor.ts` says
 *     why at length); this screen asks for it in the same breath as the action
 *     rather than as a surprise error afterwards.
 *
 * On the QR: the grid is encoded on the SERVER and arrives as data, so nothing
 * here parses a URI or draws HTML from a string. The manual key is always shown
 * beside it — a camera is not always an option, and a code nobody can type in
 * is a dead end on a desktop with no webcam.
 */
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, Download } from 'lucide-react';
import { trpc } from '../lib/trpc';
import { isRemoteSession } from '../lib/apps';
import { errorText } from '../lib/errors';
import type { RouterOutputs } from '../lib/types';
import { Button } from '../console/Button';
import { Dialog } from '../console/Dialog';
import { Checkbox, Input } from '../console/fields';
import { FormRow } from '../console/FormRow';
import { Notice } from '../console/Notice';
import { showToast } from '../console/Toast';
import { Toggle } from '../console/Toggle';
import { Group, Loaded, Row } from '../routes/settings/shared';
import { QrCode } from './QrCode';

/** What `begin` handed back: enough to enrol, and nothing that outlives the dialog. */
type Enrolment = RouterOutputs['auth']['twoFactor']['begin'];

/** The secret, grouped in fours so it can be read aloud or typed without losing place. */
const groupKey = (s: string): string => (s.match(/.{1,4}/g) ?? [s]).join(' ');

export function TwoFactorPanel() {
  const { t } = useTranslation();
  const status = trpc.auth.twoFactor.status.useQuery();
  return (
    <Group title={t('settings.twoFactor.title')}>
      <Loaded query={status} rows={3}>
        {(s) => <TwoFactor s={s} />}
      </Loaded>
    </Group>
  );
}

function TwoFactor({ s }: { s: RouterOutputs['auth']['twoFactor']['status'] }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const refresh = () => utils.auth.twoFactor.status.invalidate();

  /** Which dialog is open. One at a time, so the password and code are never ambiguous. */
  const [flow, setFlow] = useState<'enrol' | 'disable' | 'regen' | 'email' | null>(null);
  /** Codes waiting to be written down. Set by enrolment OR by asking for new ones. */
  const [codes, setCodes] = useState<string[] | null>(null);
  /**
   * Whether the set on screen REPLACED an earlier one, which the dialog has to
   * say, because it silently does. Confirming a new authenticator app reissues
   * the backup codes, so an admin swapping phones would otherwise keep a card in
   * their wallet that stopped working the moment they scanned the new QR.
   * Captured when the flow opens, not read at display time: by then the status
   * query has refetched and says "yes, TOTP is on" either way.
   */
  const [replacing, setReplacing] = useState(false);

  // These live HERE, not in `SudoDialog`: a mutation unmounted mid-flight is one
  // whose result nobody is listening for.
  const disable = trpc.auth.twoFactor.disable.useMutation();
  const regen = trpc.auth.twoFactor.regenerateBackupCodes.useMutation();
  const setEmailFactor = trpc.auth.twoFactor.setEmailFactor.useMutation();

  const close = () => setFlow(null);
  /** Emailed codes are on AND going where they went when switched on. Paused ones
   *  read as off here, so the switch turns them back on for the new address. */
  const emailOn = s.email && !s.emailPaused;

  return (
    <>
      <Row
        label={t('settings.twoFactor.appTitle')}
        info={t('settings.twoFactor.intro')}
        hint={s.totp ? t('settings.twoFactor.appOn') : t('settings.twoFactor.notSetUp')}
      >
        <span className={s.totp ? 'st-ok' : 'st-note'}>{s.totp ? t('console.settings.on') : t('console.settings.off')}</span>
        <Button
          kind={s.totp ? 'quiet' : 'outline'}
          onClick={() => {
            setReplacing(s.totp);
            setFlow('enrol');
          }}
        >
          {s.totp ? t('settings.twoFactor.replace') : t('settings.twoFactor.setUp')}
        </Button>
      </Row>

      {s.totp && (
        <>
          <Row label={t('settings.twoFactor.backupTitle')}>
            <span className="st-value">
              {t('settings.twoFactor.backupLeft', { count: s.backupCodesRemaining, total: s.backupCodeCount })}
            </span>
            <Button
              kind="quiet"
              onClick={() => {
                setReplacing(true);
                setFlow('regen');
              }}
            >
              {t('settings.twoFactor.newCodes')}
            </Button>
          </Row>
          {/* Paused: switched on, but the address or mail account changed since, so codes are
              not sent until the admin turns them on again for the new one (core
              auth/twofactor.ts says why the destination is bound). That hint invites turning
              them on, so it is shown only when that is possible: with no mail account left,
              what to do first is set one up. */}
          <Row
            label={t('settings.twoFactor.emailTitle')}
            hint={
              !s.emailPossible
                ? s.emailMissing === 'address'
                  ? t('settings.twoFactor.emailNoAddress')
                  : t('settings.twoFactor.emailUnavailable')
                : s.emailPaused
                  ? t('settings.twoFactor.emailPaused')
                  : t('settings.twoFactor.emailHint')
            }
          >
            <Toggle
              checked={emailOn}
              disabled={!s.emailPossible && !emailOn}
              onChange={() => setFlow('email')}
              label={t('settings.twoFactor.emailTitle')}
            />
          </Row>
          <Row label={t('console.settings.twoFactorOff')}>
            <Button kind="danger" onClick={() => setFlow('disable')}>
              {t('settings.twoFactor.turnOff')}
            </Button>
          </Row>
        </>
      )}

      {/* ── dialogs ────────────────────────────────────────────────────── */}

      <EnrolDialog
        open={flow === 'enrol'}
        active={s.active}
        onClose={close}
        onEnrolled={(c) => {
          setFlow(null);
          setCodes(c);
          void refresh();
        }}
      />

      <SudoDialog
        open={flow === 'disable'}
        active={s.active}
        danger
        title={t('settings.twoFactor.turnOffTitle')}
        // From outside, "here" is outside: turning it off shuts THIS window out at once,
        // and only someone at the masjid can set it up again. The masjid's wording said
        // the opposite to anyone reading it from home.
        body={isRemoteSession() ? t('settings.twoFactor.turnOffBodyRemote') : t('settings.twoFactor.turnOffBody')}
        cost={isRemoteSession() ? t('settings.cfCutOffCost') : undefined}
        confirmLabel={t('settings.twoFactor.turnOff')}
        onClose={close}
        run={async (vars) => {
          await disable.mutateAsync(vars);
          void refresh();
          showToast(t('settings.twoFactor.turnedOff'));
        }}
      />

      <SudoDialog
        open={flow === 'regen'}
        active={s.active}
        title={t('settings.twoFactor.newCodesTitle')}
        body={t('settings.twoFactor.newCodesBody')}
        confirmLabel={t('settings.twoFactor.newCodes')}
        onClose={close}
        run={async (vars) => {
          const { backupCodes } = await regen.mutateAsync(vars);
          setCodes(backupCodes);
          void refresh();
        }}
      />

      <SudoDialog
        open={flow === 'email'}
        active={s.active}
        title={emailOn ? t('settings.twoFactor.emailOffTitle') : t('settings.twoFactor.emailOnTitle')}
        body={emailOn ? t('settings.twoFactor.emailOffBody') : t('settings.twoFactor.emailOnBody')}
        confirmLabel={emailOn ? t('common.turnOff') : t('common.turnOn')}
        onClose={close}
        run={async (vars) => {
          await setEmailFactor.mutateAsync({ ...vars, enabled: !emailOn });
          void refresh();
        }}
      />

      <BackupCodesDialog codes={codes} replacing={replacing} onDone={() => setCodes(null)} />
    </>
  );
}

interface SudoVars {
  password: string;
  code?: string;
}

/** The password, and the current code once two-step sign-in is on: every change asks for both. */
function ProveIt({
  active,
  password,
  code,
  onPassword,
  onCode,
}: {
  active: boolean;
  password: string;
  code: string;
  onPassword: (v: string) => void;
  onCode: (v: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <FormRow label={t('settings.currentPassword')}>
        <Input type="password" autoComplete="current-password" value={password} onChange={(e) => onPassword(e.target.value)} />
      </FormRow>
      {active && (
        <FormRow label={t('settings.twoFactor.currentCode')} hint={t('settings.twoFactor.currentCodeHint')}>
          <Input autoComplete="one-time-code" dir="ltr" value={code} onChange={(e) => onCode(e.target.value)} />
        </FormRow>
      )}
    </>
  );
}

/* ── enrolment ─────────────────────────────────────────────────────────── */

/** Also opened from Settings → Remote access, which needs two-step sign-in first. */
export function EnrolDialog({
  open,
  active,
  onClose,
  onEnrolled,
}: {
  open: boolean;
  active: boolean;
  onClose: () => void;
  onEnrolled: (codes: string[]) => void;
}) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [sudoCode, setSudoCode] = useState('');
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');

  const begin = trpc.auth.twoFactor.begin.useMutation();
  const confirm = trpc.auth.twoFactor.confirm.useMutation();
  const busy = begin.isPending || confirm.isPending;

  function reset() {
    setPassword('');
    setSudoCode('');
    setEnrolment(null);
    setCode('');
    setError('');
  }

  async function doBegin() {
    setError('');
    try {
      setEnrolment(await begin.mutateAsync({ password, code: sudoCode || undefined }));
      // The password is not needed again in this flow, so it stops being held.
      setPassword('');
      setSudoCode('');
    } catch (e) {
      setError(errorText(e, t('errors.generic')));
    }
  }

  async function doConfirm() {
    setError('');
    try {
      const { backupCodes } = await confirm.mutateAsync({ code });
      reset();
      onEnrolled(backupCodes);
    } catch (e) {
      setError(errorText(e, t('errors.generic')));
    }
  }

  function cancel() {
    reset();
    onClose();
  }

  return (
    <Dialog
      open={open}
      onClose={cancel}
      // Half-way through, a click beside it must not throw the new key away.
      locked={busy || enrolment !== null}
      title={t('settings.twoFactor.setUpTitle')}
      actions={
        <>
          <Button kind="quiet" disabled={busy} onClick={cancel}>
            {t('common.cancel')}
          </Button>
          {enrolment ? (
            <Button kind="solid" busy={confirm.isPending} disabled={code.length < 6} onClick={() => void doConfirm()}>
              {t('settings.twoFactor.turnOn')}
            </Button>
          ) : (
            <Button kind="solid" busy={begin.isPending} disabled={!password} onClick={() => void doBegin()}>
              {t('common.continue')}
            </Button>
          )}
        </>
      }
    >
      {!enrolment ? (
        <>
          <p>{t('settings.twoFactor.setUpIntro')}</p>
          <ProveIt active={active} password={password} code={sudoCode} onPassword={setPassword} onCode={setSudoCode} />
        </>
      ) : (
        <>
          <p>{t('settings.twoFactor.scanIntro')}</p>
          <div className="st-qr">
            <QrCode grid={enrolment.qr} label={t('settings.twoFactor.qrLabel')} />
          </div>
          <Row label={t('settings.twoFactor.manualKey')} hint={t('settings.twoFactor.manualKeyHint', { account: enrolment.account })}>
            <code className="st-code" dir="ltr">
              {groupKey(enrolment.secret)}
            </code>
          </Row>
          <FormRow label={t('settings.twoFactor.enterCode')}>
            <Input
              className="st-short"
              inputMode="numeric"
              autoComplete="one-time-code"
              dir="ltr"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            />
          </FormRow>
        </>
      )}
      {error && <Notice tone="bad">{error}</Notice>}
    </Dialog>
  );
}

/* ── the shared "prove it's you" dialog ────────────────────────────────── */

function SudoDialog({
  open,
  active,
  danger,
  title,
  body,
  cost,
  confirmLabel,
  onClose,
  run,
}: {
  open: boolean;
  active: boolean;
  danger?: boolean;
  title: string;
  body: ReactNode;
  /** What it costs to undo, when that is the real point. */
  cost?: string;
  confirmLabel: string;
  onClose: () => void;
  /** Closes the dialog when it is done. If it fails, the dialog stays and says why. */
  run: (v: SudoVars) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function close() {
    setPassword('');
    setCode('');
    setError('');
    onClose();
  }

  async function go() {
    setError('');
    setBusy(true);
    try {
      await run({ password, code: code || undefined });
      close();
    } catch (e) {
      setError(errorText(e, t('errors.generic')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      locked={busy}
      title={title}
      actions={
        <>
          <Button kind="quiet" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button kind={danger ? 'danger' : 'solid'} busy={busy} disabled={!password || (active && !code)} onClick={() => void go()}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p>{body}</p>
      {cost && <Notice tone="warn">{cost}</Notice>}
      <ProveIt active={active} password={password} code={code} onPassword={setPassword} onCode={setCode} />
      {error && <Notice tone="bad">{error}</Notice>}
    </Dialog>
  );
}

/* ── backup codes, shown once ──────────────────────────────────────────── */

export function BackupCodesDialog({
  codes,
  replacing,
  onDone,
}: {
  codes: string[] | null;
  /** True when an earlier set has just stopped working: say so, don't imply it. */
  replacing: boolean;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [saved, setSaved] = useState(false);
  const text = (codes ?? []).join('\n');

  function copy() {
    const failed = () => showToast(t('settings.twoFactor.copyFailed'), { tone: 'bad' });
    // No clipboard at all on a page that is not secure (plain http on the LAN), which
    // used to make this button do nothing, and say nothing, on the one screen where the
    // admin needs to know whether they have the codes.
    if (!navigator.clipboard) return failed();
    navigator.clipboard.writeText(text).then(() => showToast(t('settings.twoFactor.copied')), failed);
  }

  function download() {
    // A Blob and an anchor: no dependency, and the file never touches a server.
    const blob = new Blob([`${t('settings.twoFactor.fileHeader')}\n\n${text}\n`], {
      type: 'text/plain;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'openmasjidos-backup-codes.txt';
    a.click();
    // Not straight away: some browsers abort a download whose address is revoked
    // before it has started.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  function done() {
    setSaved(false);
    onDone();
  }

  return (
    <Dialog
      open={codes !== null}
      /* LOCKED. These exist nowhere else: not on the server in readable form, not in this
         dialog once it closes. Escape or a stray click here is a lockout on the day the
         admin changes phone. */
      locked={!saved}
      onClose={done}
      title={t('settings.twoFactor.codesTitle')}
      actions={
        <Button kind="solid" disabled={!saved} onClick={done}>
          {t('common.done')}
        </Button>
      }
    >
      <div className="st-stack">
        <p>{t('settings.twoFactor.codesIntro')}</p>
        {replacing && <p>{t('settings.twoFactor.codesReplaced')}</p>}
        <div className="st-codes st-code" dir="ltr">
          {(codes ?? []).map((c) => (
            <span key={c}>{c}</span>
          ))}
        </div>
        <span className="st-acts">
          <Button icon={Copy} onClick={copy}>
            {t('common.copy')}
          </Button>
          <Button icon={Download} onClick={download}>
            {t('settings.twoFactor.download')}
          </Button>
        </span>
        <Checkbox label={t('settings.twoFactor.codesSaved')} checked={saved} onChange={setSaved} />
      </div>
    </Dialog>
  );
}
