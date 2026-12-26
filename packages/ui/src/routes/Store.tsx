// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * App Store: browse the OpenMasjidAPPS catalog and install. "Custom apps" only appears when
 * they are allowed (CLAUDE.md §11).
 */
import { useEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { getMutationKey } from '@trpc/react-query';
import { useMutationState } from '@tanstack/react-query';
import { Boxes, Check, CloudOff, Download, ExternalLink, Info, LoaderCircle, RefreshCw, Search, Store as StoreIcon } from 'lucide-react';
import { trpc } from '../lib/trpc';
import { cn } from '../lib/cn';
import { errorText } from '../lib/errors';
import { launchApp } from '../lib/apps';
import type { CatalogApp, CommunityApp, InstalledApp } from '../lib/types';
import { AppIcon } from '../components/AppIcon';
import { AppUpdate } from '../components/AppUpdate';
import { ShareOnlineChoice } from '../components/ShareOnlineChoice';
import { useWindows } from '../components/Windows';
import { Button } from '../console/Button';
import { Card } from '../console/Card';
import { DetailPanel } from '../console/DetailPanel';
import { EmptyState } from '../console/EmptyState';
import { Checkbox, Input, SearchField, Select } from '../console/fields';
import { FormRow } from '../console/FormRow';
import { Notice, TechnicalDetails } from '../console/Notice';
import { Page } from '../console/Page';
import { Segmented } from '../console/Segmented';
import { Skeleton } from '../console/Skeleton';
import { showToast } from '../console/Toast';
import { textBox } from '../console/useEscape';
import { useListUrl } from '../console/useListUrl';
import './store-files-signin.css';

type Shown = 'all' | 'installed' | 'updates';

export function Store() {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const windows = useWindows();
  const url = useListUrl({});

  // The server already caches the catalog ~5 min; match it here so reopening the
  // Store paints instantly instead of refetching + skeletoning. The Refresh
  // button still force-updates via the mutation + invalidate below.
  const catalog = trpc.store.catalog.useQuery(undefined, { staleTime: 5 * 60 * 1000 });
  const installed = trpc.apps.list.useQuery();
  const updates = trpc.apps.updates.useQuery(undefined, { staleTime: 5 * 60 * 1000 });
  const settings = trpc.settings.get.useQuery();
  const refresh = trpc.store.refresh.useMutation({
    onSuccess: async () => {
      // A newer list can hold newer versions.
      await Promise.all([utils.store.catalog.invalidate(), utils.apps.updates.invalidate()]);
      showToast(t('console.store.refreshed'));
    },
    onError: (e) => showToast(errorText(e, t('console.store.loadBody')), { tone: 'bad' }),
  });

  const [query, setQuery] = useState('');
  const [shown, setShown] = useState<Shown>('all');

  // Here and not in the panel: an install goes on when its panel or this page is closed, and
  // still says how it ended.
  const install = trpc.store.install.useMutation({
    onSuccess: async (_app, { id }) => {
      await utils.apps.list.invalidate();
      showToast(t('console.store.installed', { name: nameOf(id) }));
    },
    onError: (e, { id }) => {
      if (panelShows('/store', id)) return; // it says so itself
      showToast(t('console.store.notInstalled', { name: nameOf(id), why: errorText(e, t('store.installError')) }), { tone: 'bad' });
    },
  });
  // From the cache of all of them: two can run at once, and one may have been started before
  // this page was left and opened again.
  const tries = useMutationState({
    filters: { mutationKey: getMutationKey(trpc.store.install) },
    select: (m) => ({ id: (m.state.variables as { id: string } | undefined)?.id, status: m.state.status, error: m.state.error }),
  });
  const lastTry = (id: string) => tries.filter((x) => x.id === id).at(-1);

  const apps = catalog.data ?? [];
  const nameOf = (id: string) => apps.find((a) => a.id === id)?.name ?? id;
  const mineById = new Map((installed.data ?? []).map((a) => [a.id, a]));
  const updateById = new Map((updates.data ?? []).map((u) => [u.id, u]));
  const ready = catalog.data !== undefined && installed.data !== undefined;

  // `?install=<id>` opens that app's panel on arrival. Settings sends the admin here after
  // they switch WhatsApp on, so turning the feature on leads straight into installing its
  // gateway — rather than leaving them in a store to hunt for an app they have never heard
  // of. Fires once, and never for an app that is already installed.
  const [searchParams, setSearchParams] = useSearchParams();
  const wanted = searchParams.get('install');
  useEffect(() => {
    if (!wanted || !ready) return;
    const wants = apps.some((a) => a.id === wanted) && !mineById.has(wanted);
    // Drop the parameter either way, so a refresh or a back-navigation doesn't reopen it.
    setSearchParams(wants ? { panel: wanted } : {}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run on arrival, not on every render
  }, [wanted, ready]);

  const searchBox = useRef<HTMLInputElement>(null);
  useSlash(searchBox);

  function update(app: InstalledApp) {
    // Locked until it finishes: closed and started again, one update runs over the other.
    let winId = -1;
    winId = windows.open({
      title: t('appUpdate.title', { name: app.name }),
      dedupeKey: `update:${app.id}`,
      wide: true,
      locked: true,
      icon: <Download size={15} />,
      node: <AppUpdate id={app.id} name={app.name} onDone={() => windows.setLocked(winId, false)} />,
    });
  }

  const q = query.trim().toLowerCase();
  const inView = apps.filter((a) => shown === 'all' || (shown === 'installed' ? mineById : updateById).has(a.id));
  const filtered = inView.filter((a) => !q || a.name.toLowerCase().includes(q) || (a.tagline ?? '').toLowerCase().includes(q));
  const open = ready ? apps.find((a) => a.id === url.panel) : undefined;
  const loadError = catalog.data ? installed.error : catalog.error;

  function footOf(app: CatalogApp): ReactNode {
    const mine = mineById.get(app.id);
    if (app.comingSoon) {
      return (
        <Button size="sm" disabled>
          {t('store.comingSoon')}
        </Button>
      );
    }
    if (!mine) {
      const busy = lastTry(app.id)?.status === 'pending';
      return (
        <Button
          size="sm"
          icon={busy ? LoaderCircle : undefined}
          data-opens={app.id}
          aria-label={busy ? undefined : t('store.installTitle', { name: app.name })}
          onClick={() => url.openPanel(app.id)}
        >
          {busy ? t('store.installing') : t('actions.install')}
        </Button>
      );
    }
    return (
      <>
        {updateById.has(app.id) ? (
          <Button
            size="sm"
            icon={Download}
            className="store-card__state"
            aria-label={t('console.shell.updateNamed', { name: app.name })}
            onClick={() => update(mine)}
          >
            {t('console.shell.update')}
          </Button>
        ) : (
          <span className="store-card__state store-muted">
            <Check className="c-icon" aria-hidden />
            {t('store.installedAlready')}
          </span>
        )}
        <OpenOrSettings app={mine} size="sm" />
      </>
    );
  }

  function nothing(): ReactNode {
    if (apps.length === 0) {
      return (
        <EmptyState
          icon={StoreIcon}
          title={t('store.empty')}
          action={
            <Button busy={refresh.isPending} onClick={() => refresh.mutate()}>
              {t('store.refresh')}
            </Button>
          }
        >
          {t('store.emptyHint')}
        </EmptyState>
      );
    }
    if (inView.length > 0) {
      return (
        <EmptyState
          icon={Search}
          title={t('console.store.noMatch')}
          action={<Button onClick={() => setQuery('')}>{t('console.store.clearSearch')}</Button>}
        >
          {t('console.store.noMatchBody')}
        </EmptyState>
      );
    }
    if (shown === 'updates') {
      if (updates.isPending) return <Skeleton rows={8} />;
      return (
        <EmptyState
          icon={updates.isError ? CloudOff : Check}
          title={updates.isError ? t('console.store.unsureTitle') : t('console.store.noUpdates')}
          action={
            updates.isError ? (
              <Button busy={updates.isFetching} onClick={() => void updates.refetch()}>
                {t('common.tryAgain')}
              </Button>
            ) : (
              <Button onClick={() => setShown('all')}>{t('console.store.showAll')}</Button>
            )
          }
        >
          {updates.isError ? t('console.store.loadBody') : t('console.store.noUpdatesBody')}
        </EmptyState>
      );
    }
    return (
      <EmptyState icon={Download} title={t('console.store.noneInstalled')} action={<Button onClick={() => setShown('all')}>{t('console.store.showAll')}</Button>}>
        {t('console.store.noneInstalledBody')}
      </EmptyState>
    );
  }

  return (
    <Page
      title={t('store.title')}
      panel={
        open && (
          <DetailPanel
            id={open.id}
            title={mineById.has(open.id) ? open.name : t('store.installTitle', { name: open.name })}
            onClose={url.closePanel}
            tabs={[
              {
                id: 'install',
                label: open.name,
                icon: Info,
                content: (
                  <AppPanel
                    app={open}
                    mine={mineById.get(open.id)}
                    installing={lastTry(open.id)?.status === 'pending'}
                    failed={lastTry(open.id)?.error}
                    onInstall={(input) => install.mutate({ id: open.id, ...input })}
                  />
                ),
              },
            ]}
          />
        )
      }
    >
      <div className="store-bar">
        <SearchField ref={searchBox} value={query} onChange={setQuery} label={t('store.search')} />
        <Segmented
          line
          label={t('console.store.show')}
          value={shown}
          onChange={setShown}
          options={[
            { value: 'all', label: t('console.store.all') },
            { value: 'installed', label: t('store.installedAlready') },
            { value: 'updates', label: t('console.shell.updates') },
          ]}
        />
        <div className="store-bar__end">
          {settings.data?.allowCustomApps && (
            <Link to="/store/custom" className="c-btn">
              <span className="c-btn__body">
                <Boxes className="c-icon" aria-hidden />
                {t('store.thirdParty')}
              </span>
            </Link>
          )}
          <Button kind="quiet" icon={RefreshCw} busy={refresh.isPending} onClick={() => refresh.mutate()}>
            {t('store.refresh')}
          </Button>
        </div>
      </div>

      {!ready && loadError ? (
        <EmptyState
          icon={CloudOff}
          title={t('console.store.loadTitle')}
          action={
            <Button
              busy={catalog.isFetching || installed.isFetching}
              onClick={() => {
                void catalog.refetch();
                void installed.refetch();
              }}
            >
              {t('common.tryAgain')}
            </Button>
          }
          details={<TechnicalDetails>{loadError.message}</TechnicalDetails>}
        >
          {t('console.store.loadBody')}
        </EmptyState>
      ) : !ready ? (
        <Skeleton rows={8} />
      ) : filtered.length === 0 ? (
        nothing()
      ) : (
        <div className="store-grid">
          {filtered.map((app) => {
            const up = updateById.get(app.id);
            return (
              <article key={app.id} className="c-card store-card">
                <AppHead app={app} as="h2" />
                {/* A move to the other channel can go to an older version, so it says what it is. */}
                {up?.reason === 'channel' && (
                  <p className="store-muted">
                    {up.channel === 'dev'
                      ? t('dashboard.appRowChannelToDev', { name: app.name, latest: up.latest })
                      : t('dashboard.appRowChannelToStable', { name: app.name, latest: up.latest })}
                  </p>
                )}
                <div className="store-card__foot">{footOf(app)}</div>
              </article>
            );
          })}
        </div>
      )}
    </Page>
  );
}

/** Asked when an install ends: by then its panel may be closed, or the page left. */
export function panelShows(page: string, id: string): boolean {
  return window.location.pathname === page && new URLSearchParams(window.location.search).get('panel') === id;
}

/** For a button that is disabled while it works, which drops the focus to the top of the page. Keeps it beside the button. */
export function keepFocus(e: MouseEvent<HTMLElement>) {
  e.currentTarget.closest<HTMLElement>('[tabindex="-1"]')?.focus({ preventScroll: true });
}

/** "/" goes to the search, as on the list pages. */
export function useSlash(box: RefObject<HTMLInputElement>) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if (!box.current || textBox(e)) return;
      if (document.querySelector('[role=dialog], [role=alertdialog], [role=menu]')) return;
      // Hidden with the rest of the page: on a phone the detail panel covers it all.
      if (getComputedStyle(box.current).visibility === 'hidden') return;
      e.preventDefault();
      box.current.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [box]);
}

/** An app's picture, name and one line. */
export function AppHead({ app, as: Name = 'p' }: { app: CatalogApp | CommunityApp; as?: 'h2' | 'p' }) {
  return (
    <div className="store-card__head">
      <AppIcon app={{ ...app, running: false }} size={56} />
      <div className="store-card__words">
        <Name className="store-strong">
          <bdi>{app.name}</bdi>
        </Name>
        {app.tagline && (
          <p className="store-muted">
            <bdi>{app.tagline}</bdi>
          </p>
        )}
      </div>
    </div>
  );
}

/** Open, or Settings for an engine the platform drives: that one is not somewhere to go. */
function OpenOrSettings({ app, size }: { app: InstalledApp; size?: 'sm' }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  if (app.managed) {
    return (
      <Link to="/settings/whatsapp" className={size ? 'c-btn c-btn--sm' : 'c-btn'} data-opens={app.id}>
        {t('nav.settings')}
      </Link>
    );
  }
  return (
    <Button
      size={size}
      kind={size ? 'outline' : 'solid'}
      icon={ExternalLink}
      data-opens={app.id}
      aria-label={t('store.openApp', { name: app.name })}
      onClick={() => launchApp(app, navigate)}
    >
      {t('actions.open')}
    </Button>
  );
}

interface Answers {
  settings: Record<string, string>;
  expose: boolean;
  stripeAccounts: string[];
}

function AppPanel({
  app,
  mine,
  installing,
  failed,
  onInstall,
}: {
  app: CatalogApp;
  mine?: InstalledApp;
  installing: boolean;
  failed?: unknown;
  onInstall: (answers: Answers) => void;
}) {
  const { t } = useTranslation();
  const fields = app.settings ?? [];
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(fields.map((f) => [f.key, f.default ?? ''])),
  );
  const put = (key: string, value: string) => setValues((v) => ({ ...v, [key]: value }));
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

  /** In place of the accounts to choose from: still asking, couldn't ask, or none yet. */
  const noAccounts = stripeAccounts.isLoading ? (
    <p className="store-muted">{t('common.loading')}</p>
  ) : stripeAccounts.isError ? (
    <Notice
      tone="bad"
      action={
        <button type="button" className="c-link" onClick={() => void stripeAccounts.refetch()}>
          {t('common.tryAgain')}
        </button>
      }
    >
      {t('console.store.stripeUnread')}
    </Notice>
  ) : stripeAccounts.data?.length === 0 ? (
    <p>
      {t('store.stripeNone')}
      <Link to="/settings/payments" className="c-link store-link">
        {t('store.stripeNoneLink')}
      </Link>
    </p>
  ) : null;

  function control(f: (typeof fields)[number]): ReactNode {
    if (f.type === 'stripe-account') {
      return (
        noAccounts ?? (
          <Select value={values[f.key] ?? ''} onChange={(e) => put(f.key, e.target.value)}>
            {stripeAccounts.data!.map((a) => (
              <option key={a.id} value={a.id}>{a.label}</option>
            ))}
          </Select>
        )
      );
    }
    if (f.type === 'select') {
      const options = f.options ?? [];
      return (
        <Select value={values[f.key] ?? ''} onChange={(e) => put(f.key, e.target.value)}>
          {/* The app set no default. Said out loud: the browser would show the first choice
              as if it had been made, and send nothing. */}
          {!options.includes(f.default ?? '') && <option value={f.default ?? ''}>{f.default || t('console.store.choose')}</option>}
          {options.map((o) => (
            <option key={o} value={o}>{o}</option>
          ))}
        </Select>
      );
    }
    return (
      <Input
        type={f.type === 'password' ? 'password' : f.type === 'number' ? 'number' : 'text'}
        autoComplete={f.type === 'password' ? 'new-password' : 'off'}
        value={values[f.key] ?? ''}
        onChange={(e) => put(f.key, e.target.value)}
      />
    );
  }

  const asks = !mine && !app.comingSoon && !installing;
  // Then Install comes after the last question. Always in reach, it could be pressed with the
  // share box still out of sight below, ticked: an app made public without anyone being asked.
  const unread = asks && !failed && (fields.length > 0 || takesPayments || wantsTunnel);
  return (
    <div className="store-stack">
      <Card panel>
        <div className="store-stack">
          <AppHead app={app} />
          {app.description && <About text={app.description} />}
        </div>
      </Card>

      {asks && fields.length > 0 && (
        <Card panel title={t('console.store.setup')}>
          {fields.map((f) => (
            <FormRow key={f.key} label={f.label}>
              {control(f)}
            </FormRow>
          ))}
        </Card>
      )}
      {asks && takesPayments && !hasStripeField && (
        <Card panel title={t('store.stripeUse')}>
          {noAccounts ?? (
            <div role="group" aria-label={t('store.stripeUse')} className="store-stack">
              {stripeAccounts.data!.map((a) => (
                <Checkbox
                  key={a.id}
                  label={<bdi>{a.label}</bdi>}
                  checked={mayUse.includes(a.id)}
                  onChange={(on) => setTicked(on ? [...mayUse, a.id] : mayUse.filter((id) => id !== a.id))}
                />
              ))}
            </div>
          )}
          <p className="store-hint">{t('store.stripeUseHint')}</p>
        </Card>
      )}
      {asks && wantsTunnel && (
        <ShareOnlineChoice value={expose} onChange={setExpose} hint={t('store.shareOnlineHint', { name: app.name })} />
      )}

      <div className={cn('store-acts', !unread && 'store-acts--stay')} tabIndex={-1}>
        {Boolean(failed) && asks && <Notice tone="bad">{errorText(failed, t('store.installError'))}</Notice>}
        {mine ? (
          <>
            <Notice>{t('console.store.installed', { name: app.name })}</Notice>
            <OpenOrSettings app={mine} />
          </>
        ) : app.comingSoon ? (
          <Button disabled>{t('store.comingSoon')}</Button>
        ) : (
          <>
            {installing && <p role="status">{t('store.installingHint')}</p>}
            <Button
              kind="solid"
              busy={installing}
              disabled={(hasStripeField || takesPayments) && stripeAccounts.isLoading}
              onClick={(e) => {
                keepFocus(e);
                onInstall({ settings: values, expose, stripeAccounts: hasStripeField ? [] : mayUse });
              }}
            >
              {t('store.installCta')}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * What an app says about itself. Written in Markdown and wrapped by hand, but it only ever
 * uses headings, paragraphs, lists and bold, so those are all that is drawn. Never as HTML:
 * the catalogue is outside data.
 */
function About({ text }: { text: string }) {
  const upright = (s: string) => s.replace(/\*(\S[^*]*)\*/g, '$1');
  const words = (s: string) =>
    s
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`/g, '')
      .split(/\*\*(.+?)\*\*/s)
      .map((part, i) => (i % 2 ? <strong key={i} className="store-strong">{upright(part)}</strong> : upright(part)));
  const blocks = text.trim().split(/\n\s*\n/).map((block) => block.split(/\n(?=\s*(?:[-*]|\d+\.)\s)/));
  return (
    <div className="store-about" dir="auto">
      {blocks.map((lines, i) => {
        const bullets = lines.filter((l) => /^\s*[-*]\s/.test(l));
        const before = lines.filter((l) => !bullets.includes(l));
        return (
          <div key={i} className="store-about">
            {before.map((l, j) => (
              <p key={j} className={/^#[^\n]*$/.test(l) ? 'store-strong' : undefined}>
                {words(l.replace(/^#+\s*/, ''))}
              </p>
            ))}
            {bullets.length > 0 && (
              <ul>
                {bullets.map((l, j) => (
                  <li key={j}>{words(l.replace(/^\s*[-*]\s+/, ''))}</li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}
