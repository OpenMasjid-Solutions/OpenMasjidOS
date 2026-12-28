// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import { formatPhone } from '../../lib/phone';
import type { RouterOutputs } from '../../lib/types';
import { PhoneField } from '../../components/PhoneField';
import { Button } from '../../console/Button';
import { Confirm } from '../../console/Dialog';
import { Input, RadioGroup } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { Notice } from '../../console/Notice';
import { SaveBar } from '../../console/SaveBar';
import { StatusDot } from '../../console/StatusDot';
import { showToast } from '../../console/Toast';
import { Toggle } from '../../console/Toggle';
import { markUnsaved } from '../../console/unsaved';
import { chatTone } from './channels';
import { AlertPerson } from './PeoplePanel';
import { Group, Loaded, Row } from './shared';

/** Must match core apps/managed.ts SIGNAL_APP_ID. */
const SIGNAL_APP_ID = 'signal-gateway';

type SignalConfig = RouterOutputs['signal']['get'];

/** Settings → Messaging → Signal: the gateway app that holds the masjid's own Signal
 *  account, registering a phone number with it, and who gets alerts there. */
export function SignalPanel() {
  const cfg = trpc.signal.get.useQuery(undefined, { refetchInterval: 10_000 });
  return <Loaded query={cfg}>{(data) => <Signal cfg={data} />}</Loaded>;
}

const formOf = (d: SignalConfig) => ({ baseUrl: d.baseUrl, token: '', alertPersonId: d.alertPersonId });

function Signal({ cfg }: { cfg: SignalConfig }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const catalog = trpc.store.catalog.useQuery(undefined, { enabled: cfg.enabled });

  // What the boxes were filled with, once: asking again never overwrites what is being typed,
  // and only what differs from it is sent.
  const [was, setWas] = useState(() => formOf(cfg));
  const [form, setForm] = useState(was);
  const set = (part: Partial<typeof form>) => setForm((f) => ({ ...f, ...part }));
  const [own, setOwn] = useState(cfg.baseUrl !== '');
  const [askEnable, setAskEnable] = useState(false);
  const [askUnregister, setAskUnregister] = useState(false);
  // What did not take when the number was registered: it stays on the page until it is done.
  const [notSet, setNotSet] = useState({ pin: false, name: false });
  const [askRemove, setAskRemove] = useState(false);
  // Whose new phone, and the number to compare: only the key that was shown is trusted.
  const [askTrust, setAskTrust] = useState<(typeof cfg.untrusted)[number] & { safetyNumber: string | null } | null>(null);
  const [looking, setLooking] = useState('');

  const refresh = () => {
    void utils.commands.get.invalidate();
    // The gateway app is listed in the store only while Signal is on.
    void utils.store.catalog.invalidate();
    return utils.signal.get.invalidate();
  };
  const onError = (e: unknown) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' });

  const setEnabled = trpc.signal.setEnabled.useMutation({
    // Refused halfway, it may still be on: the gateway app is started after the switch is saved.
    onSettled: refresh,
  });
  const save = trpc.signal.save.useMutation({
    onMutate: () => form,
    onSuccess: (r, _sent, pressed) => {
      // The gateway is tried first, so anything typed since Save was pressed stays.
      const stored = formOf(r);
      setWas(stored);
      setForm((now) => (now === pressed ? stored : now));
      setOwn(r.baseUrl !== '');
      void refresh();
      showToast(t('messaging.saved'));
    },
    onError,
  });
  const unregister = trpc.signal.unregister.useMutation({
    onSuccess: ({ cleared }) => {
      if (cfg.adopted) showToast(t('messaging.signal.forgotten'));
      else if (cleared) showToast(t('messaging.signal.unregisteredNow'));
      else showToast(t('messaging.signal.unregisteredPart'), { tone: 'bad' });
      setNotSet({ pin: false, name: false });
      return refresh();
    },
  });
  const test = trpc.signal.test.useMutation({ onSuccess: () => showToast(t('messaging.testSent')), onError });
  const trustPerson = trpc.signal.trustPerson.useMutation({ onSuccess: refresh });
  const lookAt = async (person: (typeof cfg.untrusted)[number]) => {
    setLooking(person.personId);
    try {
      const { safetyNumber } = await utils.signal.safetyNumber.fetch({ personId: person.personId }, { staleTime: 0 });
      setAskTrust({ ...person, safetyNumber });
    } catch (e) {
      onError(e);
    } finally {
      setLooking('');
    }
  };
  const remove = trpc.signal.remove.useMutation({
    onSuccess: ({ cleared }) => {
      if (!cleared) showToast(t('messaging.signal.removedPart'), { tone: 'bad' });
      const empty = { baseUrl: '', token: '', alertPersonId: null };
      setWas(empty);
      setForm(empty);
      setOwn(false);
      void utils.alerts.list.invalidate();
    },
    // The settings go before the app does, so a failure may still have deleted them.
    onSettled: refresh,
  });

  const { enabled, account, adopted, baseUrl, tokenSet, status, incident, gatewayInstalled } = cfg;
  const inStore = catalog.data?.some((a) => a.id === SIGNAL_APP_ID && !a.comingSoon) ?? false;
  const hasGateway = gatewayInstalled || baseUrl !== '';
  const address = form.baseUrl.trim();
  const token = form.token.trim();
  const personChanged = form.alertPersonId !== was.alertPersonId;
  const undo = () => {
    setForm(was);
    setOwn(was.baseUrl !== '');
  };

  return (
    <>
      <Group title={t('messaging.tab.signal')}>
        <p className="st-note">{t('messaging.signal.hint')}</p>
        <Row label={t('messaging.signal.enable')}>
          <Toggle
            checked={enabled}
            onChange={(v) => (v ? setAskEnable(true) : setEnabled.mutateAsync({ enabled: false }))}
            label={t('messaging.signal.enable')}
          />
          <span role="status">
            {enabled ? (
              <StatusDot showLabel status={chatTone(status.state)} label={status.detail} />
            ) : (
              <span className="st-note">{t('messaging.offHint')}</span>
            )}
          </span>
        </Row>
        {enabled && account && incident.down && (
          <Notice tone="bad">
            <p className="st-strong">{t('messaging.signal.lostTitle')}</p>
            <p>{t('messaging.signal.lostBody')}</p>
          </Notice>
        )}
        {enabled &&
          cfg.untrusted.map((p) => (
            <Notice
              key={p.personId}
              tone="warn"
              action={
                <Button busy={looking === p.personId} disabled={looking !== ''} onClick={() => void lookAt(p)}>
                  {t('messaging.signal.trust')}
                </Button>
              }
            >
              <p className="st-strong">{t('messaging.signal.newPhoneTitle', { name: p.label })}</p>
              <p>{t('messaging.signal.newPhoneBody')}</p>
            </Notice>
          ))}
      </Group>

      {enabled && !gatewayInstalled && !own && (
        <Group title={t('messaging.signal.gatewayTitle')}>
          <Row
            label={t('console.settings.status')}
            hint={inStore || !catalog.data ? t('messaging.signal.gatewayHint') : t('messaging.signal.gatewayMissing')}
          >
            <StatusDot status="idle" showLabel label={t('console.settings.notInstalled')} />
            {inStore && (
              <Link className="c-btn c-btn--solid" to={`/store?install=${SIGNAL_APP_ID}`}>
                <span className="c-btn__body">
                  <Download className="c-icon" aria-hidden />
                  {t('messaging.signal.gatewayInstall')}
                </span>
              </Link>
            )}
            <Button kind="quiet" onClick={() => setOwn(true)}>
              {t('messaging.signal.useOwn')}
            </Button>
          </Row>
        </Group>
      )}

      {enabled && own && (
        <Group title={t('messaging.signal.ownTitle')}>
          <FormRow label={t('messaging.signal.address')} hint={t('messaging.signal.addressHint')}>
            <Input dir="ltr" placeholder="http://192.168.1.60:8099" value={form.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })} />
          </FormRow>
          <FormRow label={t('messaging.signal.key')} hint={t('messaging.signal.keyHint')}>
            <Input
              type="password"
              autoComplete="off"
              placeholder={tokenSet ? t('console.settings.secretKept') : ''}
              value={form.token}
              onChange={(e) => set({ token: e.target.value })}
            />
          </FormRow>
          <p className="st-note" role="status">
            {save.isPending && t('messaging.signal.checking')}
          </p>
          {/* The bar's Undo is only there once something was typed. */}
          {was.baseUrl === '' && (
            <Button className="st-gap" kind="quiet" disabled={save.isPending} onClick={undo}>
              {t('common.cancel')}
            </Button>
          )}
        </Group>
      )}

      {enabled && hasGateway && !account && <Register pending={cfg.pendingNumber} onDone={setNotSet} onChanged={refresh} />}

      {account && (
        <Group title={t('messaging.signal.account')}>
          {(notSet.pin || notSet.name) && (
            <Notice tone="warn">
              {notSet.pin && <p>{t('messaging.signal.pinNotSet')}</p>}
              {notSet.name && <p>{t('messaging.signal.nameNotSet')}</p>}
            </Notice>
          )}
          <Row label={t('messaging.signal.accountNumber')}>
            {/* A gateway may know its account only by an id, which tells nobody anything. */}
            {account.startsWith('+') ? (
              <bdi className="st-value st-strong" dir="ltr">
                {formatPhone(account.slice(1))}
              </bdi>
            ) : (
              <span className="st-value">{t('messaging.signal.accountReady')}</span>
            )}
            <Button kind="danger" onClick={() => setAskUnregister(true)}>
              {adopted ? t('messaging.signal.forget') : t('messaging.signal.unregister')}
            </Button>
          </Row>
          {enabled && (
            <>
              <NameAndPin name={cfg.displayName} onSet={(what) => setNotSet((n) => ({ ...n, [what]: false }))} onChanged={refresh} />
              <AlertPerson
                channel="signal"
                value={form.alertPersonId}
                onChange={(alertPersonId) => set({ alertPersonId })}
                onTest={(personId) => test.mutate({ personId })}
                testing={test.isPending}
              />
            </>
          )}
        </Group>
      )}

      {(account || baseUrl || gatewayInstalled) && (
        <div className="st-group">
          <Row label="">
            <Button kind="danger" onClick={() => setAskRemove(true)}>
              {t('messaging.signal.remove')}
            </Button>
          </Row>
        </div>
      )}

      <SaveBar
        dirty={enabled && (address !== was.baseUrl || token !== '' || personChanged)}
        saving={save.isPending}
        onSave={() =>
          save.mutate({
            baseUrl: address === was.baseUrl ? undefined : address,
            token: token || undefined,
            alertPersonId: personChanged ? form.alertPersonId : undefined,
          })
        }
        onUndo={undo}
      />

      <Confirm
        open={askEnable}
        onClose={() => setAskEnable(false)}
        title={t('messaging.signal.riskTitle')}
        body={
          <div className="st-stack">
            <p>{t('messaging.riskBody')}</p>
            <p>{t('messaging.riskCost')}</p>
            <p>{t('messaging.signal.riskCost')}</p>
          </div>
        }
        action={t('settings.commandsRiskAccept')}
        // Its one failure leaves Signal on and says so, so there is nothing left here to confirm.
        onConfirm={() => setEnabled.mutateAsync({ enabled: true }).catch(onError)}
      />
      <Confirm
        open={askUnregister}
        onClose={() => setAskUnregister(false)}
        title={adopted ? t('messaging.signal.forgetTitle') : t('messaging.signal.unregisterTitle')}
        body={adopted ? t('messaging.signal.forgetBody') : t('messaging.signal.unregisterBody')}
        action={adopted ? t('messaging.signal.forget') : t('messaging.signal.unregister')}
        danger
        onConfirm={() => unregister.mutateAsync()}
      />
      <Confirm
        open={askTrust !== null}
        onClose={() => setAskTrust(null)}
        title={t('messaging.signal.trustTitle', { name: askTrust?.label ?? '' })}
        body={
          <div className="st-stack">
            <p>{t('messaging.signal.trustBody')}</p>
            {askTrust?.safetyNumber ? (
              <>
                <p>{t('messaging.signal.trustCompare')}</p>
                <bdi className="st-value st-strong" dir="ltr">
                  {askTrust.safetyNumber}
                </bdi>
              </>
            ) : (
              <p>{t('messaging.signal.trustNoNumber')}</p>
            )}
          </div>
        }
        action={t('messaging.signal.trust')}
        onConfirm={async () => {
          if (!askTrust) return;
          const { personId, label, safetyNumber } = askTrust;
          await trustPerson.mutateAsync({ personId, safetyNumber });
          showToast(t('messaging.signal.trusted', { name: label }));
        }}
      />
      <Confirm
        open={askRemove}
        onClose={() => setAskRemove(false)}
        title={t('messaging.signal.removeTitle')}
        body={t('messaging.signal.removeBody')}
        action={t('actions.remove')}
        danger
        onConfirm={() => remove.mutateAsync()}
      />
    </>
  );
}

interface RegisterProps {
  /** The number a code was asked for: step 2, also after the page was loaded again. */
  pending: string | null;
  onDone: (notSet: { pin: boolean; name: boolean }) => void;
  onChanged: () => Promise<void>;
}

/** Registering the masjid's number: Signal sends it a code, and the code proves it is theirs. */
function Register({ pending, onDone, onChanged }: RegisterProps) {
  const { t } = useTranslation();
  const masjid = trpc.settings.get.useQuery().data?.masjid.name ?? '';
  const [number, setNumber] = useState('');
  const [captcha, setCaptcha] = useState('');
  const [how, setHow] = useState<'sms' | 'voice'>('sms');
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [existingPin, setExistingPin] = useState('');
  // Null = not touched, so the masjid's own name fills it in.
  const [typedName, setTypedName] = useState<string | null>(null);
  const name = typedName ?? masjid.slice(0, 60);
  const howName = useId();

  const onError = (e: unknown) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' });
  const register = trpc.signal.register.useMutation({
    onSuccess: ({ registered }) => {
      // The link works once.
      setCaptcha('');
      if (registered) showToast(t('messaging.signal.alreadyThere'));
      return onChanged();
    },
    onError,
  });
  const verify = trpc.signal.verify.useMutation({
    onSuccess: ({ pinSet, nameSet }) => {
      onDone({ pin: !pinSet, name: !nameSet });
      showToast(t('messaging.signal.registeredNow'));
      return onChanged();
    },
    onError,
  });
  const cancel = trpc.signal.cancelRegister.useMutation({
    onSuccess: () => {
      setCode('');
      return onChanged();
    },
    onError,
  });

  const unsaved = pending ? code !== '' || pin !== '' : captcha !== '';
  useEffect(() => (unsaved ? markUnsaved() : undefined), [unsaved]);

  if (pending) {
    const ready = code.trim() !== '' && pin.trim() !== '' && name.trim() !== '';
    const finish = () => ready && !verify.isPending && verify.mutate({ code, pin, existingPin: existingPin.trim() || undefined, name });
    return (
      <Group title={t('messaging.signal.registerTitle')}>
        <p className="st-note" role="status">
          {t('messaging.signal.codeSent', { number: `\u2066${formatPhone(pending.slice(1))}\u2069` })}
        </p>
        <FormRow label={t('messaging.signal.code')} hint={t('messaging.signal.codeHint')}>
          <Input dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={12} value={code} onChange={(e) => setCode(e.target.value)} />
        </FormRow>
        <FormRow label={t('messaging.signal.pin')} hint={t('messaging.signal.pinHint')}>
          <Input dir="ltr" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={20} value={pin} onChange={(e) => setPin(e.target.value)} />
        </FormRow>
        <FormRow label={t('messaging.signal.existingPin')} hint={t('messaging.signal.existingPinHint')}>
          <Input dir="ltr" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={100} value={existingPin} onChange={(e) => setExistingPin(e.target.value)} />
        </FormRow>
        <FormRow label={t('messaging.signal.name')} hint={t('messaging.signal.nameHint')}>
          <Input autoComplete="off" maxLength={60} value={name} onChange={(e) => setTypedName(e.target.value)} />
        </FormRow>
        <Row label="">
          <Button kind="solid" busy={verify.isPending} disabled={!ready || cancel.isPending} onClick={finish}>
            {t('messaging.signal.finish')}
          </Button>
          <Button kind="quiet" busy={cancel.isPending} disabled={verify.isPending} onClick={() => cancel.mutate()}>
            {t('messaging.signal.startAgain')}
          </Button>
        </Row>
      </Group>
    );
  }

  return (
    <Group title={t('messaging.signal.registerTitle')}>
      <Notice tone="warn">
        <p className="st-strong">{t('messaging.signal.warnTitle')}</p>
        <p>{t('messaging.signal.warn')}</p>
      </Notice>
      <PhoneField label={t('messaging.signal.number')} value={number} onChange={setNumber} disabled={register.isPending} />
      <Row label={t('messaging.signal.captchaTitle')}>
        <div className="st-stack">
          <ol className="st-steps">
            <li>{t('messaging.signal.captchaStep1')}</li>
            <li>{t('messaging.signal.captchaStep2')}</li>
            <li>{t('messaging.signal.captchaStep3')}</li>
          </ol>
          <a className="c-link" href="https://signalcaptchas.org/registration/generate.html" target="_blank" rel="noopener noreferrer">
            {t('messaging.signal.openCaptcha')}
          </a>
        </div>
      </Row>
      <FormRow label={t('messaging.signal.captcha')} hint={t('messaging.signal.captchaHint')}>
        <Input dir="ltr" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="signalcaptcha://" value={captcha} onChange={(e) => setCaptcha(e.target.value)} />
      </FormRow>
      <Row label={t('messaging.signal.how')} hint={t('messaging.signal.howHint')}>
        <RadioGroup
          name={howName}
          label={t('messaging.signal.how')}
          value={how}
          onChange={setHow}
          options={[
            { value: 'sms', label: t('messaging.signal.sms') },
            { value: 'voice', label: t('messaging.signal.voice') },
          ]}
        />
      </Row>
      <Row label="">
        <Button
          kind="solid"
          busy={register.isPending}
          disabled={number.length < 8 || captcha.trim() === ''}
          onClick={() => register.mutate({ number, captcha, voice: how === 'voice' })}
        >
          {t('messaging.signal.sendCode')}
        </Button>
      </Row>
    </Group>
  );
}

/** The registered number's name and PIN. Signal is told at once, so neither waits for Save. */
function NameAndPin({ name, onSet, onChanged }: { name: string; onSet: (what: 'pin' | 'name') => void; onChanged: () => Promise<void> }) {
  const { t } = useTranslation();
  // Null = not being changed.
  const [typedName, setTypedName] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const onError = (e: unknown) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' });
  const setName = trpc.signal.setName.useMutation({
    onSuccess: async () => {
      onSet('name');
      showToast(t('messaging.signal.nameSaved'));
      await onChanged();
      setTypedName(null);
    },
    onError,
  });
  const savePin = trpc.signal.setPin.useMutation({
    onSuccess: () => {
      onSet('pin');
      setPin('');
      showToast(t('messaging.signal.pinSaved'));
    },
    onError,
  });
  const nameChanged = typedName !== null && typedName.trim() !== name;
  const unsaved = nameChanged || pin !== '';
  useEffect(() => (unsaved ? markUnsaved() : undefined), [unsaved]);
  return (
    <>
      <FormRow label={t('messaging.signal.name')} hint={t('messaging.signal.nameHint')}>
        <Input autoComplete="off" maxLength={60} value={typedName ?? name} onChange={(e) => setTypedName(e.target.value)} />
        <Button busy={setName.isPending} disabled={!nameChanged || !typedName?.trim()} onClick={() => setName.mutate({ name: typedName ?? '' })}>
          {t('common.save')}
        </Button>
      </FormRow>
      <FormRow label={t('messaging.signal.newPin')} hint={t('messaging.signal.newPinHint')}>
        <Input dir="ltr" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={20} value={pin} onChange={(e) => setPin(e.target.value)} />
        <Button busy={savePin.isPending} disabled={pin.trim() === ''} onClick={() => savePin.mutate({ pin })}>
          {t('messaging.signal.setPin')}
        </Button>
      </FormRow>
    </>
  );
}
