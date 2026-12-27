// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import { formatPhone } from '../../lib/phone';
import type { RouterOutputs } from '../../lib/types';
import { QrCode } from '../../components/QrCode';
import { Button } from '../../console/Button';
import { Confirm } from '../../console/Dialog';
import { Input } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { Notice } from '../../console/Notice';
import { SaveBar } from '../../console/SaveBar';
import { StatusDot } from '../../console/StatusDot';
import { showToast } from '../../console/Toast';
import { Toggle } from '../../console/Toggle';
import { chatTone } from './channels';
import { AlertPerson } from './PeoplePanel';
import { Group, Loaded, Row } from './shared';

/** Must match core apps/managed.ts SIGNAL_APP_ID. */
const SIGNAL_APP_ID = 'signal-gateway';

type SignalConfig = RouterOutputs['signal']['get'];

/** Settings → Messaging → Signal: the gateway app that holds the Signal account, linking a
 *  phone to it, and who gets alerts there. */
export function SignalPanel() {
  const cfg = trpc.signal.get.useQuery(undefined, { refetchInterval: 10_000 });
  return <Loaded query={cfg}>{(data) => <Signal cfg={data} />}</Loaded>;
}

const formOf = (d: SignalConfig) => ({ baseUrl: d.baseUrl, token: '', alertPersonId: d.alertPersonId });

function Signal({ cfg }: { cfg: SignalConfig }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const [qr, setQr] = useState<RouterOutputs['signal']['link']['qr'] | null>(null);
  const catalog = trpc.store.catalog.useQuery(undefined, { enabled: cfg.enabled });
  // Asked only while a code is on screen: somebody is standing there with the phone.
  const linking = trpc.signal.linkStatus.useQuery(undefined, { enabled: qr !== null, refetchInterval: 3_000 });

  // What the boxes were filled with, once: asking again never overwrites what is being typed,
  // and only what differs from it is sent.
  const [was, setWas] = useState(() => formOf(cfg));
  const [form, setForm] = useState(was);
  const set = (part: Partial<typeof form>) => setForm((f) => ({ ...f, ...part }));
  const [own, setOwn] = useState(cfg.baseUrl !== '');
  const [askEnable, setAskEnable] = useState(false);
  const [askUnlink, setAskUnlink] = useState(false);
  const [askRemove, setAskRemove] = useState(false);

  const refresh = () => {
    void utils.commands.get.invalidate();
    // The gateway app is listed in the store only while Signal is on.
    void utils.store.catalog.invalidate();
    return utils.signal.get.invalidate();
  };
  const onError = (e: unknown) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' });

  useEffect(() => {
    if (qr && linking.data?.linked) {
      setQr(null);
      void refresh();
      showToast(t('messaging.signal.linkedNow'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rest are stable.
  }, [qr, linking.data?.linked]);
  // Signal's linking code is dead within a couple of minutes, so it is not left up.
  useEffect(() => {
    if (!qr) return;
    const timer = setTimeout(() => setQr(null), 90_000);
    return () => clearTimeout(timer);
  }, [qr]);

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
  const link = trpc.signal.link.useMutation({
    onSuccess: async (r) => {
      // The answer from the last time still says "linked", and would close this code at once.
      await utils.signal.linkStatus.reset();
      setQr(r.qr);
    },
    // It may be refused because the last code has just been used.
    onError: (e) => {
      onError(e);
      void refresh();
    },
  });
  const unlink = trpc.signal.unlink.useMutation({
    onSuccess: ({ cleared }) => {
      if (cleared) showToast(t('messaging.signal.unlinkedNow'));
      else showToast(t('messaging.signal.unlinkedPart'), { tone: 'bad' });
      return refresh();
    },
  });
  const test = trpc.signal.test.useMutation({ onSuccess: () => showToast(t('messaging.testSent')), onError });
  const remove = trpc.signal.remove.useMutation({
    onSuccess: () => {
      const empty = { baseUrl: '', token: '', alertPersonId: null };
      setWas(empty);
      setForm(empty);
      setOwn(false);
      setQr(null);
      void utils.alerts.list.invalidate();
    },
    // The settings go before the app does, so a failure may still have deleted them.
    onSettled: refresh,
  });

  const { enabled, account, baseUrl, tokenSet, status, incident, gatewayInstalled } = cfg;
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
      </Group>

      {enabled && !gatewayInstalled && !own && (
        <Group title={t('messaging.signal.gatewayTitle')}>
          <Row
            label={t('console.settings.status')}
            hint={inStore || catalog.isLoading ? t('messaging.signal.gatewayHint') : t('messaging.signal.gatewayMissing')}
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

      {enabled && hasGateway && !account && (
        <Group title={t('messaging.signal.linkTitle')}>
          <p className="st-note">{t('messaging.signal.linkHint')}</p>
          {qr ? (
            <>
              <div className="st-qr">
                <QrCode grid={qr} label={t('messaging.signal.qrLabel')} />
              </div>
              <p className="st-note" role="status">
                {t('messaging.signal.qrHint')}
              </p>
              <Button className="st-gap" kind="quiet" onClick={() => setQr(null)}>
                {t('common.cancel')}
              </Button>
            </>
          ) : (
            <Button className="st-gap" busy={link.isPending} onClick={() => link.mutate()}>
              {t('messaging.signal.showQr')}
            </Button>
          )}
        </Group>
      )}

      {account && (
        <Group title={t('messaging.signal.account')}>
          <Row label={t('messaging.signal.linkedTo')} hint={t('messaging.signal.expires')}>
            {/* A gateway may know its account only by an id, which tells nobody anything. */}
            {account.startsWith('+') ? (
              <bdi className="st-value st-strong" dir="ltr">
                {formatPhone(account.slice(1))}
              </bdi>
            ) : (
              <span className="st-value">{t('messaging.signal.linkedNow')}</span>
            )}
            <Button kind="quiet" onClick={() => setAskUnlink(true)}>
              {t('messaging.signal.unlink')}
            </Button>
          </Row>
          {enabled && (
            <AlertPerson
              channel="signal"
              value={form.alertPersonId}
              onChange={(alertPersonId) => set({ alertPersonId })}
              onTest={(personId) => test.mutate({ personId })}
              testing={test.isPending}
            />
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
        open={askUnlink}
        onClose={() => setAskUnlink(false)}
        title={t('messaging.signal.unlinkTitle')}
        body={t('messaging.signal.unlinkBody')}
        action={t('messaging.signal.unlink')}
        danger
        onConfirm={() => unlink.mutateAsync()}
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
