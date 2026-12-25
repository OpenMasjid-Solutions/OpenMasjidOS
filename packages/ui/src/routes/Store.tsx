// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * App Store: browse the OpenMasjidAPPS catalog and one-click install. The
 * "3rd Party App" entry only appears when custom apps are enabled (CLAUDE.md §11).
 */
import { useMemo, useState, useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { Search, Plus, RefreshCw, Check, ExternalLink } from 'lucide-react';
import { trpc } from '../lib/trpc';
import { errorText } from '../lib/errors';
import { appInitial, launchApp } from '../lib/apps';
import { Page } from '../components/Page';
import { Modal } from '../components/Modal';
import { MasjidScene } from '../components/Glyphs';
import { useToast } from '../components/ToastProvider';
import { staggerContainer, staggerItem } from '../lib/motion';
import type { CatalogApp } from '../lib/types';
import { ShareOnlineChoice } from '../components/ShareOnlineChoice';
import { CheckboxField } from '../components/CheckboxField';

export function Store() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const utils = trpc.useUtils();
  const navigate = useNavigate();

  // The server already caches the catalog ~5 min; match it here so reopening the
  // Store paints instantly instead of refetching + skeletoning. The Refresh
  // button still force-updates via the mutation + invalidate below.
  const catalog = trpc.store.catalog.useQuery(undefined, { staleTime: 5 * 60 * 1000 });
  const installed = trpc.apps.list.useQuery();
  const settings = trpc.settings.get.useQuery();
  const refresh = trpc.store.refresh.useMutation({ onSuccess: () => utils.store.catalog.invalidate() });

  const [query, setQuery] = useState('');
  const [active, setActive] = useState<CatalogApp | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);

  // One-click install for apps with NO install settings — no popup at all. Apps
  // that need input (a setting) still open the install dialog.
  const directInstall = trpc.store.install.useMutation({
    onSuccess: () => { utils.apps.list.invalidate(); toast(t('common.saved'), 'success'); },
    onError: (e) => toast(errorText(e, t('store.installError')), 'error'),
    onSettled: () => setInstallingId(null),
  });
  function startInstall(app: CatalogApp) {
    // An app that asks to be reachable from the internet (`tunnel: true`) has to
    // open the dialog even with no settings — that request is the admin's to
    // answer, and a one-click install that silently drops it leaves the app with
    // no public address and no way for the admin to know it was ever asked for.
    if ((app.settings?.length ?? 0) > 0 || app.tunnel === true) {
      setActive(app);
    } else {
      setInstallingId(app.id);
      directInstall.mutate({ id: app.id, settings: {}, expose: false });
    }
  }

  const installedById = new Map((installed.data ?? []).map((a) => [a.id, a]));
  const apps = catalog.data ?? [];

  // `?install=<id>` opens that app's install dialog on arrival. Settings sends the admin
  // here after they switch WhatsApp on, so turning the feature on leads straight into
  // installing its gateway — rather than leaving them in a store to hunt for an app they
  // have never heard of. Fires once, and never for an app that is already installed.
  const [searchParams, setSearchParams] = useSearchParams();
  const wanted = searchParams.get('install');
  useEffect(() => {
    if (!wanted || catalog.isLoading || installed.isLoading) return;
    const app = apps.find((a) => a.id === wanted);
    // Drop the parameter either way, so a refresh or a back-navigation doesn't reopen it.
    setSearchParams({}, { replace: true });
    if (app && !installedById.has(app.id)) startInstall(app);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run on arrival, not on every render
  }, [wanted, catalog.isLoading, installed.isLoading]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return apps;
    return apps.filter(
      (a) => a.name.toLowerCase().includes(q) || (a.tagline ?? '').toLowerCase().includes(q),
    );
  }, [apps, query]);

  return (
    <Page>
      <header className="page-head" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
        <div>
          <h1 className="page-title">{t('store.title')}</h1>
          <p className="page-sub">{t('store.subtitle')}</p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          {settings.data?.allowCustomApps && (
            <Link to="/store/custom" className="btn btn--ghost">
              <Plus size={16} /> {t('store.thirdParty')}
            </Link>
          )}
          <button className="btn" onClick={() => refresh.mutate()} disabled={refresh.isPending}>
            <RefreshCw size={16} /> {t('store.refresh')}
          </button>
        </div>
      </header>

      <div className="field" style={{ maxWidth: '22rem' }}>
        <div className="glass-inset" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0 0.7rem' }}>
          <Search size={16} style={{ color: 'var(--color-ink-faint)' }} />
          <input
            className="input"
            style={{ background: 'transparent', boxShadow: 'none', paddingInline: 0 }}
            placeholder={t('store.search')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      {catalog.isLoading ? (
        <div className="app-grid">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="skeleton" style={{ height: 130 }} />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="glass panel">
          <div className="empty-state">
            <div className="empty-art"><MasjidScene size={88} /></div>
            <h3>{t('store.empty')}</h3>
            <p>{t('store.emptyHint')}</p>
          </div>
        </div>
      ) : (
        <motion.div className="app-grid" variants={staggerContainer} initial="initial" animate="animate">
          {filtered.map((app) => {
            const mine = installedById.get(app.id);
            return (
              <motion.div
                key={app.id}
                className="app-card glass fx-glint"
                variants={staggerItem}
                style={app.comingSoon ? { opacity: 0.92 } : undefined}
              >
                <div className="app-card__top">
                  <div className="app-icon">{app.icon ? <img src={app.icon} alt="" /> : appInitial(app.name)}</div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="app-name" title={app.name}>{app.name}</div>
                    <div className="app-meta" style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis' }}>{app.tagline}</div>
                  </div>
                </div>
                <div className="app-card__actions">
                  {app.comingSoon ? (
                    <span className="tag tag--custom" style={{ marginInlineStart: 'auto' }}>{t('store.comingSoon')}</span>
                  ) : mine ? (
                    <>
                      <span className="app-meta">
                        <Check size={14} /> {t('store.installedAlready')}
                      </span>
                      {/* An engine the platform drives is not somewhere to go: it is reached
                          from Settings, as the dashboard and dock already have it. */}
                      {mine.managed ? (
                        <Link to={mine.id === 'signal-gateway' ? '/settings/messaging/signal' : '/settings/messaging/whatsapp'} className="btn btn--sm" style={{ marginInlineStart: 'auto' }}>
                          {t('nav.settings')}
                        </Link>
                      ) : (
                        <button
                          className="btn btn--sm btn--primary"
                          style={{ marginInlineStart: 'auto' }}
                          aria-label={t('store.openApp', { name: app.name })}
                          onClick={() => launchApp(mine, navigate)}
                        >
                          <ExternalLink size={14} /> {t('actions.open')}
                        </button>
                      )}
                    </>
                  ) : (
                    <button className="btn btn--sm btn--primary" style={{ marginInlineStart: 'auto' }} disabled={installingId === app.id} onClick={() => startInstall(app)}>
                      {installingId === app.id ? t('store.installing') : t('actions.install')}
                    </button>
                  )}
                </div>
              </motion.div>
            );
          })}
        </motion.div>
      )}

      {active && (
        <InstallModal
          app={active}
          onClose={() => setActive(null)}
          onInstalled={() => {
            setActive(null);
            utils.apps.list.invalidate();
            toast(t('common.saved'), 'success');
          }}
        />
      )}
    </Page>
  );
}

function InstallModal({
  app,
  onClose,
  onInstalled,
}: {
  app: CatalogApp;
  onClose: () => void;
  onInstalled: () => void;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const fields = app.settings ?? [];
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(fields.map((f) => [f.key, f.default ?? ''])),
  );
  // The manifest's `tunnel: true` is a REQUEST, not a decision — we pre-tick the
  // box so the app's need is honoured by default, but the admin sees it and can
  // say no. Nothing becomes public without them clicking Install with it ticked.
  const wantsTunnel = app.tunnel === true;
  const [expose, setExpose] = useState(wantsTunnel);
  // A `stripe-account` field is a picker of the Stripe accounts configured in the
  // OS — the admin chooses one instead of re-typing keys (see Settings → Payments).
  const hasStripeField = fields.some((f) => f.type === 'stripe-account');
  const takesPayments = app.stripe === true;
  const stripeAccounts = trpc.stripe.list.useQuery(undefined, { enabled: hasStripeField || takesPayments });
  // Which accounts the app may use. One account needs no choosing, so it starts ticked;
  // with several nothing is ticked, because only the admin knows which money goes where.
  const [ticked, setTicked] = useState<string[] | null>(null);
  const mayUse = ticked ?? (stripeAccounts.data?.length === 1 ? [stripeAccounts.data[0]!.id] : []);
  // Default each stripe-account field to the first configured account.
  useEffect(() => {
    const accts = stripeAccounts.data;
    if (!accts || accts.length === 0) return;
    setValues((v) => {
      const next = { ...v };
      let changed = false;
      for (const f of app.settings ?? []) {
        if (f.type === 'stripe-account' && !next[f.key]) { next[f.key] = accts[0].id; changed = true; }
      }
      return changed ? next : v;
    });
  }, [stripeAccounts.data, app.settings]);

  const install = trpc.store.install.useMutation({
    onSuccess: onInstalled,
    onError: (e) => toast(errorText(e, t('store.installError')), 'error'),
  });

  return (
    <Modal open onClose={onClose} title={t('store.installTitle', { name: app.name })}>
      {app.tagline && <p style={{ marginBottom: '1rem' }}>{app.tagline}</p>}
      {fields.map((f) => (
        <div className="field" key={f.key}>
          <label className="label" htmlFor={`setting-${f.key}`}>{f.label}</label>
          {f.type === 'stripe-account' ? (
            (stripeAccounts.data?.length ?? 0) > 0 ? (
              <select
                id={`setting-${f.key}`}
                className="select glass-inset"
                value={values[f.key] ?? ''}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              >
                {stripeAccounts.data!.map((a) => (
                  <option key={a.id} value={a.id}>{a.label}</option>
                ))}
              </select>
            ) : (
              <p className="setting-row__hint">
                {t('store.stripeNone')}{' '}
                <Link to="/settings/payments" style={{ color: 'var(--color-primary)' }}>{t('store.stripeNoneLink')}</Link>
              </p>
            )
          ) : f.type === 'select' ? (
            <select
              id={`setting-${f.key}`}
              className="select glass-inset"
              value={values[f.key] ?? ''}
              onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
            >
              {(f.options ?? []).map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
          ) : (
            <input
              id={`setting-${f.key}`}
              className="input glass-inset"
              type={f.type === 'password' ? 'password' : f.type === 'number' ? 'number' : 'text'}
              value={values[f.key] ?? ''}
              onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
            />
          )}
        </div>
      ))}
      {takesPayments && !hasStripeField && (stripeAccounts.data?.length ?? 0) > 0 && (
        <fieldset className="field" style={{ border: 0, padding: 0, marginInline: 0 }}>
          <legend className="label">{t('store.stripeUse')}</legend>
          {stripeAccounts.data!.map((a) => (
            <CheckboxField
              key={a.id}
              checked={mayUse.includes(a.id)}
              onChange={(on) => setTicked(on ? [...mayUse, a.id] : mayUse.filter((id) => id !== a.id))}
            >
              {a.label}
            </CheckboxField>
          ))}
          <p className="setting-row__hint">{t('store.stripeUseHint')}</p>
        </fieldset>
      )}
      {wantsTunnel && (
        <ShareOnlineChoice
          id="store-expose"
          value={expose}
          onChange={setExpose}
          hint={t('store.shareOnlineHint', { name: app.name })}
          style={{ marginBlockEnd: '1rem' }}
        />
      )}
      {install.isPending ? (
        <p style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
          <span className="spinner" /> {t('store.installingHint')}
        </p>
      ) : (
        <button
          className="btn btn--primary btn--block"
          disabled={takesPayments && stripeAccounts.isLoading}
          onClick={() => install.mutate({ id: app.id, settings: values, expose, stripeAccounts: hasStripeField ? [] : mayUse })}
        >
          {t('store.installCta')}
        </button>
      )}
    </Modal>
  );
}
