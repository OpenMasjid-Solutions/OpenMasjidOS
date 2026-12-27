// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CreditCard } from 'lucide-react';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import type { RouterOutputs } from '../../lib/types';
import { Button } from '../../console/Button';
import { Card } from '../../console/Card';
import { Confirm, Dialog } from '../../console/Dialog';
import { EmptyState } from '../../console/EmptyState';
import { Checkbox, Input } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { Notice } from '../../console/Notice';
import { StatusDot } from '../../console/StatusDot';
import { Tag } from '../../console/Tag';
import { showToast } from '../../console/Toast';
import { markUnsaved } from '../../console/unsaved';
import { CardTitle, Loaded } from './shared';

type StripeAccount = RouterOutputs['stripe']['list'][number];

/** Stripe account vault. The admin stores named accounts here once and says which apps may
 *  use each; those apps fetch the keys at runtime, so no key is ever typed into an app. */
export function StripePanel() {
  const { t } = useTranslation();
  const accounts = trpc.stripe.list.useQuery();
  const [adding, setAdding] = useState(false);
  const add = (
    <Button kind="solid" onClick={() => setAdding(true)}>
      {t('settings.stripeAdd')}
    </Button>
  );
  return (
    <>
      <Loaded query={accounts}>
        {(list) =>
          list.length === 0 ? (
            <EmptyState icon={CreditCard} title={t('settings.stripeNone')} action={add}>
              {t('settings.paymentsHint')}
            </EmptyState>
          ) : (
            <Card title={<CardTitle icon={CreditCard}>{t('settings.payments')}</CardTitle>} action={add}>
              <p className="st-note">{t('settings.paymentsHint')}</p>
              <StripeAccounts list={list} keys />
            </Card>
          )
        }
      </Loaded>
      <Card>
        <details className="st-more">
          <summary>{t('settings.stripeGuideTitle')}</summary>
          <ul className="st-bullets">
            <li>
              {t('settings.stripeGuideKeys')}{' '}
              <a className="c-link" href="https://dashboard.stripe.com/apikeys" target="_blank" rel="noopener noreferrer">
                <bdi>dashboard.stripe.com/apikeys</bdi>
              </a>{' '}
              {t('settings.stripeGuideKeysAfter')}
            </li>
            <li>{t('settings.stripeGuideWebhook')}</li>
            <li>{t('settings.stripeGuideTest')}</li>
          </ul>
        </details>
      </Card>
      {adding && <StripeAccountForm account={null} isFirst={accounts.data?.length === 0} onClose={() => setAdding(false)} />}
    </>
  );
}

/** Test or live, read off the key itself: Stripe names every key that way. */
function StripeMode({ publishableKey }: { publishableKey: string }) {
  const { t } = useTranslation();
  if (publishableKey.startsWith('pk_test')) return <Tag>{t('console.settings.modeTest')}</Tag>;
  if (publishableKey.startsWith('pk_live')) return <Tag>{t('console.settings.modeLive')}</Tag>;
  return <>-</>;
}

/** The accounts, with Edit and Remove. On the Payments page (`keys`) also which keys are saved. */
export function StripeAccounts({ list, keys }: { list: StripeAccount[]; keys?: boolean }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  // Asks Stripe itself, so not on every visit.
  const status = trpc.stripe.status.useQuery(undefined, { refetchInterval: 60_000 });
  const apps = trpc.stripe.apps.useQuery();
  const [editing, setEditing] = useState<StripeAccount | null>(null);
  const [removing, setRemoving] = useState<StripeAccount | null>(null);
  const remove = trpc.stripe.remove.useMutation();

  const usedBy = (id: string) => (apps.data ?? []).filter((x) => x.accounts.includes(id)).map((x) => x.name);

  return (
    <div className={keys ? 'st-table st-table--stack' : 'st-table'}>
      <table className="c-table">
        <thead>
          <tr>
            <th>{t('console.settings.name')}</th>
            <th>{t('console.settings.mode')}</th>
            <th className={keys ? undefined : 'c-table__wide'}>{t('console.settings.usedBy')}</th>
            <th>{t('console.settings.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {list.map((a) => {
            const online = status.data?.find((s) => s.id === a.id)?.online;
            const names = usedBy(a.id);
            return (
              <tr key={a.id}>
                <td>
                  <span className="c-cell">
                    <StatusDot
                      status={online === undefined ? 'unknown' : online ? 'ok' : 'offline'}
                      label={online === undefined ? t('settings.statusChecking') : online ? t('settings.statusOnline') : t('settings.statusOffline')}
                    />
                    <span>
                      <bdi>{a.label}</bdi>
                      {keys && (
                        <span className="st-note st-keys">
                          {a.publishableKey && <bdi className="st-code">{a.publishableKey}</bdi>}
                          <span>{a.hasSecret ? t('settings.stripeSecretSet') : t('settings.stripeSecretMissing')}</span>
                          {a.hasWebhook && <span>{t('settings.stripeWebhookSet')}</span>}
                        </span>
                      )}
                    </span>
                  </span>
                </td>
                <td>
                  <StripeMode publishableKey={a.publishableKey} />
                </td>
                <td className={keys ? undefined : 'c-table__wide'}>
                  {/* Nothing to say until there is an app that takes payments. */}
                  {!apps.data?.length ? '-' : names.length > 0 ? <bdi>{names.join(', ')}</bdi> : t('settings.stripeUsedByNone')}
                </td>
                <td>
                  <span className="st-pair">
                    <button type="button" className="c-link" onClick={() => setEditing(a)}>
                      {t('settings.stripeEdit')}
                    </button>
                    {/* Asked first: a saved secret key can never be shown again, so one
                        misclick would mean making a new one in Stripe. */}
                    <button type="button" className="c-link" onClick={() => setRemoving(a)}>
                      {t('settings.backupRemove')}
                    </button>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {editing && <StripeAccountForm account={editing} isFirst={false} onClose={() => setEditing(null)} />}
      <Confirm
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={t('confirm.stripeRemoveTitle', { name: removing?.label ?? '' })}
        body={
          <div className="st-stack">
            <p>{t('confirm.stripeRemoveBody')}</p>
            <p>{t('confirm.stripeRemoveCost')}</p>
          </div>
        }
        action={t('confirm.stripeRemoveConfirm')}
        danger
        onConfirm={async () => {
          if (!removing) return;
          await remove.mutateAsync({ id: removing.id });
          void utils.stripe.list.invalidate();
          void utils.stripe.apps.invalidate();
          showToast(t('settings.stripeRemoved'));
        }}
      />
    </div>
  );
}

function StripeAccountForm({ account, isFirst, onClose }: {
  account: StripeAccount | null;
  /** No account exists yet, so every payments app is waiting for this one. */
  isFirst: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const [label, setLabel] = useState(account?.label ?? '');
  const [publishableKey, setPublishableKey] = useState(account?.publishableKey ?? '');
  const [secretKey, setSecretKey] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const apps = trpc.stripe.apps.useQuery();
  /** The admin's own ticks; null until they touch one. */
  const [ticked, setTicked] = useState<string[] | null>(null);
  const mayUse =
    ticked ?? (apps.data ?? []).filter((x) => (account ? x.accounts.includes(account.id) : isFirst)).map((x) => x.id);

  const save = trpc.stripe.save.useMutation({
    onSuccess: () => {
      void utils.stripe.list.invalidate();
      void utils.stripe.apps.invalidate();
      void utils.stripe.status.invalidate();
      showToast(t('settings.stripeSaved'));
      onClose();
    },
  });
  const typed =
    label !== (account?.label ?? '') || publishableKey !== (account?.publishableKey ?? '') || !!secretKey || !!webhookSecret || ticked !== null;
  useEffect(() => (typed ? markUnsaved() : undefined), [typed]);

  function submit() {
    save.mutate({
      id: account?.id,
      label: label.trim(),
      publishableKey: publishableKey.trim(),
      secretKey: secretKey.trim() || undefined,
      webhookSecret: webhookSecret.trim() || undefined,
      apps: apps.data ? mayUse : undefined,
    });
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={account ? t('settings.stripeEditTitle') : t('settings.stripeAddTitle')}
      // A click beside it must not throw away a pasted key.
      locked={save.isPending || typed}
      actions={
        <>
          <Button kind="quiet" disabled={save.isPending} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button kind="solid" busy={save.isPending} disabled={apps.isLoading || !label.trim()} onClick={submit}>
            {t('settings.stripeSave')}
          </Button>
        </>
      }
    >
      <FormRow label={t('settings.stripeLabel')}>
        <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t('settings.stripeLabelPlaceholder')} />
      </FormRow>
      <FormRow label={t('settings.stripePublishable')}>
        <Input value={publishableKey} onChange={(e) => setPublishableKey(e.target.value)} placeholder="pk_live_…" autoComplete="off" />
      </FormRow>
      <FormRow label={t('settings.stripeSecret')}>
        <Input
          type="password"
          value={secretKey}
          onChange={(e) => setSecretKey(e.target.value)}
          placeholder={account?.hasSecret ? t('console.settings.secretKept') : 'sk_live_…'}
          autoComplete="off"
        />
      </FormRow>
      <FormRow label={t('settings.stripeWebhook')} hint={t('settings.stripeWebhookHint')}>
        <Input
          type="password"
          value={webhookSecret}
          onChange={(e) => setWebhookSecret(e.target.value)}
          placeholder={account?.hasWebhook ? t('console.settings.secretKept') : 'whsec_…'}
          autoComplete="off"
        />
      </FormRow>
      {!!apps.data?.length && (
        <fieldset className="st-fieldset">
          <legend>{t('settings.stripeApps')}</legend>
          {apps.data.map((x) => (
            <Checkbox
              key={x.id}
              label={<bdi>{x.name}</bdi>}
              checked={mayUse.includes(x.id)}
              onChange={(on) => setTicked(on ? [...mayUse, x.id] : mayUse.filter((id) => id !== x.id))}
            />
          ))}
          <p className="st-note">{t('settings.stripeAppsHint')}</p>
        </fieldset>
      )}
      {save.error && <Notice tone="bad">{errorText(save.error, t('errors.generic'))}</Notice>}
    </Dialog>
  );
}
