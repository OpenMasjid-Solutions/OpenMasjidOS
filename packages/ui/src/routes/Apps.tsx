// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** Every installed app: what it is doing, and everything that can be done to it. */
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Binoculars,
  CircleAlert,
  Download,
  EllipsisVertical,
  LayoutGrid,
  ScrollText,
  SearchX,
  Settings,
} from 'lucide-react';
import { AppIcon } from '../components/AppIcon';
import { AppLogs } from '../components/AppLogs';
import { REVIEW_BODY } from '../components/AppReviewDialog';
import { UpdateAllApps } from '../components/UpdateAllApps';
import { useWindows } from '../components/Windows';
import { Badge } from '../console/Badge';
import { Button, IconButton } from '../console/Button';
import { Card } from '../console/Card';
import { DataTable, type Column } from '../console/DataTable';
import { DetailPanel } from '../console/DetailPanel';
import { EmptyState } from '../console/EmptyState';
import { FilterCheck } from '../console/FilterCheck';
import { FilterPanel } from '../console/FilterPanel';
import { FilterSection } from '../console/FilterSection';
import { KeyValue } from '../console/KeyValue';
import { matchesTicked } from '../console/list';
import { Notice, TechnicalDetails } from '../console/Notice';
import { Page } from '../console/Page';
import { StatusDot } from '../console/StatusDot';
import { showToast } from '../console/Toast';
import { Toggle } from '../console/Toggle';
import type { Status } from '../console/types';
import { useListUrl } from '../console/useListUrl';
import { AppMenu, tagOf, useAppActions, useAppUpdates, type AppActions, type UpdateCheck } from '../lib/appActions';
import { isRemoteSession } from '../lib/apps';
import { formatBytes, formatUptime } from '../lib/format';
import { trpc } from '../lib/trpc';
import type { InstalledApp } from '../lib/types';
import './devices-apps.css';

const FILTERS = { status: ['on', 'off'], update: ['ready'], shared: ['yes', 'no'] } as const;

/** What `?status=on&update=ready` and the boxes go by. */
const facts = (app: InstalledApp, onlineAt: string | null, check?: UpdateCheck) => ({
  status: app.running ? 'on' : 'off',
  update: check?.updateAvailable ? 'ready' : '',
  shared: onlineAt ? 'yes' : 'no',
});

/** What each app is using. Not known is not nothing: a dash, and never 0. */
function useUsage() {
  const { t, i18n } = useTranslation();
  // Asked again only while the page is visible: each answer asks Docker about every app.
  const { data, isLoading } = trpc.apps.usage.useQuery(undefined, { refetchInterval: 10_000 });
  const of = (app: InstalledApp) => (app.running ? data?.find((u) => u.id === app.id) : undefined);
  const percent = new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 1 });
  function say<T>(value: T | null | undefined, words: (value: T) => string) {
    if (isLoading) return '';
    if (value != null) return <bdi>{words(value)}</bdi>;
    return (
      <>
        <span aria-hidden>–</span>
        <span className="visually-hidden">{t('console.apps.notReported')}</span>
      </>
    );
  }
  return {
    of,
    processor: (app: InstalledApp) => say(of(app)?.cpuPercent, (n) => percent.format(n / 100)),
    memory: (app: InstalledApp) => say(of(app)?.memBytes, formatBytes),
    // At least a minute: one that has only just started is not one we know nothing about.
    uptime: (app: InstalledApp) =>
      say(of(app)?.startedAt, (at) => formatUptime(Math.max(60, (Date.now() - Date.parse(at)) / 1000))),
  };
}

/** Whether a shared app has an internet address. Until Remote access is set up, being shared is only a choice. */
function useSharesOnline() {
  const cf = trpc.cloudflare.status.useQuery().data;
  return !cf || (cf.enabled && !!cf.domain);
}

/** `/apps/<id>`, from a bookmark or an alert's email, is that app's panel now. */
export function ToAppPanel() {
  const { id = '' } = useParams();
  const params = new URLSearchParams(useLocation().search);
  params.set('panel', id);
  return <Navigate to={`/apps?${params}`} replace />;
}

export function Apps() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const windows = useWindows();
  const installed = trpc.apps.list.useQuery();
  // An app the platform runs itself (the WhatsApp gateway) is Settings' business, so it has no
  // row. An alert about one still links to its panel.
  const apps = installed.data?.filter((a) => !a.managed) ?? [];
  // shortcut: one question per app, batched, because apps.list says nothing about versions.
  // Read them from there once the server adds them.
  const checks = trpc.useQueries((q) => apps.map((a) => q.apps.checkUpdate({ id: a.id })));
  const checkOf = (app: InstalledApp) => checks[apps.indexOf(app)]?.data;
  const sharesOnline = useSharesOnline();
  const onlineAt = (app: InstalledApp) => (app.exposed && sharesOnline ? `/${app.path}` : null);

  const usage = useUsage();

  // `tab=logs` in a link to an app's panel opens it on its logs.
  const list = useListUrl({ ...FILTERS, tab: ['logs'] });
  const [search, setSearch] = useState('');
  const clear = () => {
    list.clear();
    setSearch('');
  };

  const updates = useAppUpdates();
  const update = (app: InstalledApp) => {
    updates.start(app);
    list.openPanel(app.id);
  };
  const [logsOf, setLogsOf] = useState(list.ticked.tab?.length ? list.panel : undefined);
  // Used once and taken out, or the next app opened here would have it in its address too.
  useEffect(() => {
    if (list.ticked.tab?.length) list.tick('tab', 'logs', false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const actions = useAppActions({
    webTerminal: trpc.settings.get.useQuery().data?.webTerminal,
    onUpdate: update,
    onLogs: (app) => {
      setLogsOf(app.id);
      list.openPanel(app.id);
    },
    onUninstalled: (app) => app.id === list.panel && list.closePanel(),
  });
  // From the platform's own list as it says on `apps`, so not from `rows` or `apps`.
  const open = installed.data?.find((a) => a.id === list.panel);
  // shortcut: DetailPanel can't be told which tab to open on, so its second one is pressed.
  // Give it a `tab` when a page has more than one to open on.
  useEffect(() => {
    if (!logsOf || logsOf !== open?.id) return;
    document.querySelectorAll('.c-panel [role=tab]')[1]?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    setLogsOf(undefined);
  }, [logsOf, open?.id]);

  /** What it is doing now, in a word or two. */
  function says(app: InstalledApp): { status: Status; words: string } {
    const doing = actions.workingOn(app.id);
    if (doing) return { status: app.running ? 'ok' : 'idle', words: doing };
    if (app.review) return { status: 'attention', words: t(app.review.kind === 'refusal' ? 'appReview.badgeRefused' : 'appReview.badge') };
    return app.running ? { status: 'ok', words: t('console.apps.running') } : { status: 'idle', words: t('console.apps.off') };
  }

  const wanted = search.trim().toLowerCase();
  const rows = apps.filter(
    (app) =>
      matchesTicked(list.ticked, facts(app, onlineAt(app), checkOf(app))) &&
      [app.name, t(tagOf(app).key), says(app).words, checkOf(app)?.current, onlineAt(app)].join(' ').toLowerCase().includes(wanted),
  );

  // Moving an app to the other channel is Settings' job, which brings the platform across too.
  const newer = apps.filter((a) => checkOf(a)?.reason === 'version');
  function updateAll() {
    // Locked until it finishes: closed and started again, one run goes over the other.
    let winId = -1;
    winId = windows.open({
      title: t('updateAll.title'),
      dedupeKey: 'update:all-apps',
      wide: true,
      locked: true,
      icon: <Download size={15} />,
      node: <UpdateAllApps apps={newer} onDone={() => windows.setLocked(winId, false)} />,
    });
  }

  const columns: Column<InstalledApp>[] = [
    {
      id: 'dot',
      header: t('console.apps.status'),
      headerHidden: true,
      phone: true,
      cell: (app) => <StatusDot status={says(app).status} label={says(app).words} />,
    },
    {
      id: 'name',
      header: t('console.apps.name'),
      phone: true,
      sort: (app) => app.name,
      cell: (app) => (
        <span className="c-cell apps-name">
          <AppIcon app={app} size={28} />
          <bdi>{app.name}</bdi>
          <Badge tone={app.kind === 'catalog' ? 'accent' : 'neutral'}>{t(tagOf(app).key)}</Badge>
        </span>
      ),
    },
    {
      id: 'status',
      header: t('console.apps.status'),
      sort: (app) => says(app).words,
      cell: (app) =>
        says(app).status === 'attention' ? (
          <span className="c-cell apps-attention">
            <bdi>{says(app).words}</bdi>
          </span>
        ) : (
          says(app).words
        ),
    },
    {
      id: 'version',
      header: t('console.apps.version'),
      sort: (app) => checkOf(app)?.current,
      cell: (app) => {
        const check = checkOf(app);
        const version = check?.current || '-';
        if (!check?.updateAvailable || updates.runs[app.id]?.ending === null) return version;
        return (
          <span className="apps-version">
            <bdi>{version}</bdi>
            <button
              type="button"
              className="c-link"
              aria-label={t('console.shell.updateNamed', { name: app.name })}
              onClick={() => actions.askUpdate(app, check)}
            >
              {t('console.shell.update')}
            </button>
          </span>
        );
      },
    },
    {
      id: 'processor',
      header: t('console.apps.processor'),
      align: 'end',
      spare: true,
      sort: (app) => usage.of(app)?.cpuPercent,
      cell: usage.processor,
    },
    {
      id: 'memory',
      header: t('console.apps.memory'),
      align: 'end',
      spare: true,
      sort: (app) => usage.of(app)?.memBytes,
      cell: usage.memory,
    },
    {
      id: 'uptime',
      header: t('console.apps.uptime'),
      spare: true,
      // The later it started, the shorter it has been up.
      sort: (app) => -Date.parse(usage.of(app)?.startedAt ?? ''),
      cell: usage.uptime,
    },
    {
      id: 'shared',
      header: t('console.apps.shared'),
      sort: onlineAt,
      cell: (app) => onlineAt(app) ?? '-',
    },
    {
      id: 'actions',
      header: t('console.apps.actions'),
      phone: true,
      cell: (app) => {
        // The one most likely wanted: open it, or start it.
        const first = actions.actionsFor(app).find((a) => a.id === 'open' || a.id === 'start');
        return (
          <span className="apps-actions">
            {first && (
              <IconButton
                icon={first.icon}
                label={t('console.apps.actionNamed', { action: first.label, name: app.name })}
                disabled={actions.waits(app, first)}
                onClick={first.run}
              />
            )}
            <AppMenu
              app={app}
              actions={actions}
              trigger={<IconButton icon={EllipsisVertical} label={t('console.apps.moreNamed', { name: app.name })} />}
            />
          </span>
        );
      },
    },
  ];

  const box = (section: keyof typeof FILTERS, value: string, label: string) => (
    <FilterCheck
      label={label}
      count={installed.data && apps.filter((a) => facts(a, onlineAt(a), checkOf(a))[section] === value).length}
      checked={list.ticked[section]!.includes(value)}
      onChange={(on) => list.tick(section, value, on)}
    />
  );

  return (
    <Page
      title={t('console.pages.apps')}
      filters={
        <FilterPanel
          id="apps"
          search={{ label: t('console.apps.search'), value: search, onChange: setSearch }}
          links={
            <>
              {newer.length > 1 && (
                <button type="button" className="c-link" onClick={updateAll}>
                  {t('updateAll.button', { count: newer.length })}
                </button>
              )}
              <Link className="c-link" to="/store">
                {t('console.apps.findMore')}
              </Link>
            </>
          }
        >
          <FilterSection title={t('console.apps.status')}>
            {box('status', 'on', t('console.apps.running'))}
            {box('status', 'off', t('console.apps.off'))}
          </FilterSection>
          <FilterSection title={t('console.shell.updates')}>{box('update', 'ready', t('console.apps.updateAvailable'))}</FilterSection>
          <FilterSection title={t('console.apps.shared')}>
            {box('shared', 'yes', t('console.apps.shared'))}
            {box('shared', 'no', t('console.apps.notShared'))}
          </FilterSection>
        </FilterPanel>
      }
      panel={
        open && (
          <DetailPanel
            id={open.id}
            title={open.name}
            onClose={list.closePanel}
            tabs={[
              {
                id: 'overview',
                label: t('console.apps.overview'),
                icon: Binoculars,
                content: (
                  <Overview
                    app={open}
                    says={says(open)}
                    check={checkOf(open)}
                    usage={usage}
                    actions={actions}
                    updates={updates}
                    onUpdate={update}
                  />
                ),
              },
              { id: 'logs', label: t('appDetail.logs'), icon: ScrollText, content: <AppLogs id={open.id} /> },
              { id: 'settings', label: t('console.apps.settings'), icon: Settings, content: <AppSettings app={open} actions={actions} /> },
            ]}
          />
        )
      }
    >
      {actions.dialogs}
      <div className="c-page__head">
        <span className="c-tile">
          <LayoutGrid className="c-icon" aria-hidden />
        </span>
        <bdi>{installed.data ? t('console.apps.count', { count: apps.length }) : t('console.pages.apps')}</bdi>
      </div>
      {list.panel && installed.data && !open && (
        <Notice tone="warn" action={<Button size="sm" kind="quiet" onClick={list.closePanel}>{t('common.close')}</Button>}>
          {t('appDetail.notFound')}
        </Notice>
      )}
      <DataTable
        rows={rows}
        columns={columns}
        rowId={(app) => app.id}
        selectedId={open?.id}
        onOpen={(app) => list.openPanel(app.id)}
        loading={installed.isLoading}
        view={JSON.stringify([list.ticked, search])}
        empty={
          !installed.data ? (
            <EmptyState
              icon={CircleAlert}
              title={t('console.apps.failedTitle')}
              action={<Button onClick={() => void installed.refetch()}>{t('common.tryAgain')}</Button>}
              details={installed.error && <TechnicalDetails>{installed.error.message}</TechnicalDetails>}
            >
              {t('console.apps.failedBody')}
            </EmptyState>
          ) : apps.length ? (
            <EmptyState icon={SearchX} title={t('console.lists.noMatch')} action={<Button onClick={clear}>{t('console.lists.clearFilters')}</Button>}>
              {t('console.lists.noMatchBody')}
            </EmptyState>
          ) : (
            <EmptyState icon={LayoutGrid} title={t('console.apps.emptyTitle')} action={<Button onClick={() => navigate('/store')}>{t('console.apps.openStore')}</Button>}>
              {t('console.apps.emptyBody')}
            </EmptyState>
          )
        }
      />
    </Page>
  );
}

function Overview({
  app,
  says,
  check,
  usage,
  actions,
  updates,
  onUpdate,
}: {
  app: InstalledApp;
  says: { status: Status; words: string };
  check?: UpdateCheck;
  usage: ReturnType<typeof useUsage>;
  actions: AppActions;
  updates: ReturnType<typeof useAppUpdates>;
  onUpdate: (app: InstalledApp) => void;
}) {
  const { t } = useTranslation();
  const tagline = trpc.store.catalog.useQuery(undefined, { enabled: app.kind === 'catalog' }).data?.find((a) => a.id === app.id)?.tagline;
  const publicUrl = trpc.cloudflare.routes.useQuery().data?.apps.find((r) => r.id === app.id)?.publicUrl;
  const first = actions.actionsFor(app).find((a) => a.id === 'open' || a.id === 'start');
  const run = updates.runs[app.id];
  // From outside, an app's port is not there to be reached: only a shared app has an address.
  const address = app.openPort === null ? null : isRemoteSession() ? publicUrl : `${window.location.hostname}:${app.openPort}`;

  return (
    <div className="apps-panel">
      {app.review && (
        <Card panel title={t(app.review.kind === 'refusal' ? 'appReview.panelTitleRefused' : 'appReview.panelTitle')}>
          <p>{t(REVIEW_BODY[app.review.kind])}</p>
          <ul className="app-review__reasons">
            {app.review.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <p>{t(app.review.kind === 'refusal' ? 'appReview.refusedNext' : 'appReview.provenance')}</p>
        </Card>
      )}
      <Card panel>
        <div className="apps-who">
          <AppIcon app={app} size={56} />
          <div>
            <div className="c-card__title">
              <bdi>{app.name}</bdi>
            </div>
            {tagline && <bdi>{tagline}</bdi>}
          </div>
        </div>
        {first && (
          <Button kind="solid" icon={first.icon} busy={actions.waits(app, first)} onClick={first.run}>
            {first.label}
          </Button>
        )}
      </Card>
      {check?.updateAvailable && run?.ending !== null && (
        <Card panel title={t('console.apps.updateReady')}>
          <p>
            {check.reason === 'version' ? (
              // An arrow means "newer", and a move between channels can go to an older number.
              <bdi dir="ltr">
                {check.current} → {check.latest}
              </bdi>
            ) : check.channel === 'dev' ? (
              t('console.apps.toDevelopment', { name: app.name, current: check.current, latest: check.latest })
            ) : (
              t('console.apps.toStable', { name: app.name, current: check.current, latest: check.latest })
            )}
          </p>
          {check.reason === 'version' && <p>{t('console.apps.updateKeeps')}</p>}
          <Button icon={Download} onClick={() => onUpdate(app)}>
            {t('appCard.updateNow')}
          </Button>
        </Card>
      )}
      {run && (
        <Card panel title={run.ending === null ? t('appUpdate.title', { name: app.name }) : t('console.apps.lastUpdate')}>
          {run.ending !== null && (
            <Notice tone={run.ending === 'updated' ? 'info' : 'warn'}>{updates.ended(app, run.ending)}</Notice>
          )}
          <UpdateLines>{run.lines || (run.ending === null ? t('common.starting') : '')}</UpdateLines>
          {run.ending === null && <p>{t('console.apps.updateGoesOn')}</p>}
        </Card>
      )}
      <Card panel>
        <KeyValue label={t('console.apps.status')} value={says.words} tone={says.status} />
        <KeyValue label={t('console.apps.uptime')} value={usage.uptime(app)} />
        <KeyValue label={t('console.apps.processor')} value={usage.processor(app)} />
        <KeyValue label={t('console.apps.memory')} value={usage.memory(app)} />
        <KeyValue label={t('console.apps.version')} value={check?.current || '-'} />
        <KeyValue label={t('console.apps.from')} value={t(tagOf(app).key)} />
        <KeyValue label={t('console.apps.address')} value={address || '-'} />
      </Card>
    </div>
  );
}

/** What an update has said, following its newest line. */
function UpdateLines({ children }: { children: string }) {
  const { t } = useTranslation();
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [children]);
  if (!children) return null;
  return (
    <pre ref={box} className="app-logs app-logs--short" dir="ltr" tabIndex={0} aria-label={t('console.apps.updateLines')}>
      {children}
    </pre>
  );
}

function AppSettings({ app, actions }: { app: InstalledApp; actions: AppActions }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  // Asked again until it is answered: nothing can be shared before.
  const routes = trpc.cloudflare.routes.useQuery(undefined, { refetchInterval: (q) => !q.state.data && 8_000 }).data;
  const route = routes?.apps.find((r) => r.id === app.id);
  const setExposed = trpc.cloudflare.setExposed.useMutation();
  const sharesOnline = useSharesOnline();
  const doing = actions.workingOn(app.id);

  async function share(exposed: boolean) {
    await setExposed.mutateAsync({ id: app.id, exposed });
    showToast(t(!exposed ? 'settings.cfExposedOff' : sharesOnline ? 'settings.cfExposedOn' : 'appDetail.internetPending'));
    await Promise.all([utils.cloudflare.routes.invalidate(), utils.apps.list.invalidate()]);
  }

  return (
    <div className="apps-panel">
      {/* Only an app with a web page has anything to share, and one that is off doesn't say
          whether it has: changing this would also turn it on. */}
      <Card panel title={t('settings.nav.remote')}>
        <div className="c-kv">
          <span>{t('console.apps.shared')}</span>
          <Toggle label={t('console.apps.shared')} checked={app.exposed} disabled={!route} onChange={share} />
        </div>
        <KeyValue label={t('console.apps.path')} value={app.exposed ? `/${app.path}` : t('console.apps.notSharedPath')} />
        {routes && (
          <p>
            {!route
              ? t(app.running ? 'console.apps.nothingToShare' : 'console.apps.shareWhenOn')
              : !app.exposed
                ? t('appDetail.internetOff')
                : route.publicUrl
                  ? t('appDetail.internetAt', { url: route.publicUrl })
                  : t('appDetail.internetPending')}
          </p>
        )}
        <Link className="c-link" to="/settings/remote">
          {t('appDetail.internetSettingsLink')}
        </Link>
      </Card>
      <Card panel title={t('console.apps.actions')}>
        <div className="apps-stack">
          {actions
            .actionsFor(app)
            .filter((a) => a.id !== 'open' && a.id !== 'logs')
            .map((a) => (
              <Button
                key={a.id}
                kind={a.id === 'uninstall' ? 'danger' : 'quiet'}
                icon={a.icon}
                disabled={actions.waits(app, a)}
                onClick={a.run}
              >
                {a.label}
              </Button>
            ))}
        </div>
        {doing && <p role="status">{doing}</p>}
      </Card>
    </div>
  );
}
