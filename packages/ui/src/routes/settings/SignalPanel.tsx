// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Check, Download } from 'lucide-react';
import { trpc } from '../../lib/trpc';
import type { RouterOutputs } from '../../lib/types';
import { Toggle } from '../../components/Toggle';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { QrCode } from '../../components/QrCode';
import { formatPhone } from '../../lib/phone';
import { useToast } from '../../components/ToastProvider';
import { errorText } from '../../lib/errors';
import { StatusDot, Field } from './shared';
import { AlertPerson } from './PeoplePanel';

/** Must match core apps/managed.ts SIGNAL_APP_ID. */
const SIGNAL_APP_ID = 'signal-gateway';

/** Settings → Messaging → Signal: the gateway app that holds the Signal account, linking a
 *  phone to it, and who gets alerts there. */
export function SignalPanel() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const utils = trpc.useUtils();
  const [qr, setQr] = useState<RouterOutputs['signal']['link']['qr'] | null>(null);
  const cfg = trpc.signal.get.useQuery(undefined, { refetchInterval: 10_000 });
  const catalog = trpc.store.catalog.useQuery(undefined, { enabled: cfg.data?.enabled === true });
  // Asked only while a code is on screen: somebody is standing there with the phone.
  const linking = trpc.signal.linkStatus.useQuery(undefined, { enabled: qr !== null, refetchInterval: 3_000 });

  const [address, setAddress] = useState('');
  const [token, setToken] = useState('');
  const [own, setOwn] = useState(false);
  const [askEnable, setAskEnable] = useState(false);
  const [askUnlink, setAskUnlink] = useState(false);
  const [askRemove, setAskRemove] = useState(false);

  const filled = useRef(false);
  useEffect(() => {
    if (cfg.data && !filled.current) {
      filled.current = true;
      setAddress(cfg.data.baseUrl);
      setOwn(cfg.data.baseUrl !== '');
    }
  }, [cfg.data]);

  const refresh = () => {
    void utils.signal.get.invalidate();
    void utils.commands.get.invalidate();
    // The gateway app is listed in the store only while Signal is on.
    void utils.store.catalog.invalidate();
  };
  const onError = (e: unknown) => toast(errorText(e, t('errors.generic')), 'error');

  useEffect(() => {
    if (qr && linking.data?.linked) {
      setQr(null);
      refresh();
      toast(t('messaging.signal.linkedNow'), 'success');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rest are stable.
  }, [qr, linking.data?.linked]);
  // Signal's linking code is dead within a couple of minutes, so it is not left up.
  useEffect(() => {
    if (!qr) return;
    const timer = setTimeout(() => setQr(null), 90_000);
    return () => clearTimeout(timer);
  }, [qr]);

  const setEnabled = trpc.signal.setEnabled.useMutation({ onSuccess: refresh, onError, onSettled: () => setAskEnable(false) });
  const save = trpc.signal.save.useMutation({
    onSuccess: (now, sent) => {
      // Choosing who gets alerts saves too, and must not empty a key still being typed.
      if (sent.token) setToken('');
      if (sent.baseUrl !== undefined) setOwn(now.baseUrl !== '');
      refresh();
      toast(t('messaging.saved'), 'success');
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
      refresh();
    },
  });
  const unlink = trpc.signal.unlink.useMutation({
    onSuccess: ({ cleared }) => {
      setAskUnlink(false);
      refresh();
      if (cleared) toast(t('messaging.signal.unlinkedNow'), 'info');
      else toast(t('messaging.signal.unlinkedPart'), 'error');
    },
    onError,
  });
  const test = trpc.signal.test.useMutation({ onSuccess: () => toast(t('messaging.testSent'), 'success'), onError });
  const remove = trpc.signal.remove.useMutation({
    onSuccess: () => {
      setAskRemove(false);
      setAddress('');
      setOwn(false);
      refresh();
    },
    onError,
  });

  if (!cfg.data) return null;
  const { enabled, account, baseUrl, tokenSet, status, incident, gatewayInstalled, alertPersonId } = cfg.data;
  const inStore = catalog.data?.some((a) => a.id === SIGNAL_APP_ID && !a.comingSoon) ?? false;
  const hasGateway = gatewayInstalled || baseUrl !== '';

  return (
    <section className="glass-raised panel">
      <h2 className="panel-title" style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
        {enabled && <StatusDot online={status.state === 'connecting' ? undefined : status.state === 'connected'} />}
        {t('messaging.tab.signal')}
      </h2>
      <p className="setting-row__hint" style={{ marginBlockEnd: '0.6rem' }}>{t('messaging.signal.hint')}</p>

      <div className="setting-row">
        <div className="setting-row__text">
          <div className="setting-row__title">{t('messaging.signal.enable')}</div>
          <div className="setting-row__hint">{enabled ? status.detail : t('messaging.offHint')}</div>
        </div>
        <Toggle
          checked={enabled}
          disabled={setEnabled.isPending}
          onChange={(v) => (v ? setAskEnable(true) : setEnabled.mutate({ enabled: false }))}
          label={t('messaging.signal.enable')}
        />
      </div>

      {enabled && !gatewayInstalled && !own && (
        <div className="glass-inset panel" style={{ marginBlock: '0.8rem', borderInlineStart: '3px solid var(--color-accent)' }}>
          <div className="setting-row__title">{t('messaging.signal.gatewayTitle')}</div>
          <div className="setting-row__hint" style={{ marginBlockEnd: '0.6rem' }}>
            {inStore || catalog.isLoading ? t('messaging.signal.gatewayHint') : t('messaging.signal.gatewayMissing')}
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            {inStore && (
              <Link className="btn btn--primary" to={`/store?install=${SIGNAL_APP_ID}`}>
                <Download size={15} /> {t('messaging.signal.gatewayInstall')}
              </Link>
            )}
            <button className="btn" onClick={() => setOwn(true)}>{t('messaging.signal.useOwn')}</button>
          </div>
        </div>
      )}

      {enabled && own && (
        <div className="glass-inset panel" style={{ marginBlock: '0.8rem' }}>
          <Field label={t('messaging.signal.address')} hint={t('messaging.signal.addressHint')} style={{ maxInlineSize: '30rem' }}>
            {(id) => (
              <input id={id} className="input glass-inset" placeholder="http://192.168.1.60:8099" value={address} onChange={(e) => setAddress(e.target.value)} />
            )}
          </Field>
          <Field label={t('messaging.signal.key')} hint={t('messaging.signal.keyHint')} style={{ maxInlineSize: '30rem' }}>
            {(id) => (
              <input
                id={id}
                className="input glass-inset"
                type="password"
                autoComplete="off"
                placeholder={tokenSet ? t('messaging.signal.keyKept') : ''}
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            )}
          </Field>
          <button
            className="btn btn--primary"
            style={{ marginBlockStart: '0.6rem' }}
            disabled={save.isPending}
            onClick={() => save.mutate({ baseUrl: address.trim(), token: token.trim() || undefined })}
          >
            <Check size={15} /> {save.isPending ? t('messaging.signal.checking') : t('common.save')}
          </button>
        </div>
      )}

      {enabled && hasGateway && !account && (
        <div className="glass-inset panel" style={{ marginBlock: '0.8rem', borderInlineStart: '3px solid var(--color-accent)' }}>
          <div className="setting-row__title">{t('messaging.signal.linkTitle')}</div>
          <div className="setting-row__hint" style={{ marginBlockEnd: '0.6rem' }}>{t('messaging.signal.linkHint')}</div>
          {qr ? (
            <>
              <QrCode grid={qr} label={t('messaging.signal.qrLabel')} />
              <p className="setting-row__hint">{t('messaging.signal.qrHint')}</p>
              <button className="btn btn--sm" onClick={() => setQr(null)}>{t('common.cancel')}</button>
            </>
          ) : (
            <button className="btn btn--primary" disabled={link.isPending} onClick={() => link.mutate()}>
              {link.isPending ? t('common.working') : t('messaging.signal.showQr')}
            </button>
          )}
        </div>
      )}

      {enabled && account && incident.down && (
        <div className="glass-inset panel" style={{ marginBlock: '0.8rem', borderInlineStart: '3px solid var(--color-accent)' }}>
          <div className="setting-row__title">{t('messaging.signal.lostTitle')}</div>
          <div className="setting-row__hint">{t('messaging.signal.lostBody')}</div>
        </div>
      )}

      {account && (
        <div className="setting-row" style={{ flexWrap: 'wrap' }}>
          <div className="setting-row__text" style={{ flexBasis: '14rem' }}>
            <div className="setting-row__title">{account.startsWith('+') ? t('messaging.signal.linkedAs', { phone: formatPhone(account.slice(1)) }) : t('messaging.signal.linkedNow')}</div>
            <div className="setting-row__hint">{t('messaging.signal.expires')}</div>
          </div>
          <button className="btn btn--sm" onClick={() => setAskUnlink(true)}>{t('messaging.signal.unlink')}</button>
        </div>
      )}

      {enabled && account && (
        <AlertPerson
          channel="signal"
          value={alertPersonId}
          busy={save.isPending || test.isPending}
          onChange={(id) => save.mutate({ alertPersonId: id })}
          onTest={(personId) => test.mutate({ personId })}
        />
      )}

      {(account || baseUrl || gatewayInstalled) && (
        <button className="btn btn--sm btn--danger" style={{ marginBlockStart: '1rem' }} onClick={() => setAskRemove(true)}>
          {t('messaging.signal.remove')}
        </button>
      )}

      <ConfirmDialog
        open={askEnable}
        onClose={() => setAskEnable(false)}
        onConfirm={() => setEnabled.mutate({ enabled: true })}
        title={t('messaging.signal.riskTitle')}
        body={t('messaging.riskBody')}
        cost={t('messaging.signal.riskCost')}
        confirmLabel={t('settings.commandsRiskAccept')}
        pending={setEnabled.isPending}
      />
      <ConfirmDialog
        open={askUnlink}
        onClose={() => setAskUnlink(false)}
        onConfirm={() => unlink.mutate()}
        title={t('messaging.signal.unlinkTitle')}
        body={t('messaging.signal.unlinkBody')}
        confirmLabel={t('messaging.signal.unlink')}
        pending={unlink.isPending}
      />
      <ConfirmDialog
        open={askRemove}
        onClose={() => setAskRemove(false)}
        onConfirm={() => remove.mutate()}
        title={t('messaging.signal.removeTitle')}
        body={t('messaging.signal.removeBody')}
        confirmLabel={t('actions.remove')}
        pending={remove.isPending}
      />
    </section>
  );
}
