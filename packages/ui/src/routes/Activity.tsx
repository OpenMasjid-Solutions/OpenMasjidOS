// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** What happened here, and when: apps, alerts, sign-ins, remote access, backups. */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Binoculars, CircleAlert, ScrollText, SearchX } from 'lucide-react';
import { AppIcon } from '../components/AppIcon';
import { Button } from '../console/Button';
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
import { Segmented } from '../console/Segmented';
import { SeverityBars } from '../console/SeverityBars';
import { Tip } from '../console/Tip';
import { useListUrl } from '../console/useListUrl';
import {
  CATEGORIES,
  IMPORTANCE,
  eventWords,
  everyPage,
  isolate,
  pieces,
  timeWords,
  toCsv,
  type ActivityItem,
} from '../lib/activity-rows';
import { shortName } from '../lib/device-rows';
import { usePrefs } from '../lib/prefs';
import { trpc } from '../lib/trpc';
import './activity.css';

const RANGES = ['1D', '3D', '1W', '1M'] as const;
const USUAL = '1W';
const LEVELS = [1, 2, 3, 4] as const;

/** An entry, with everything about it in words. */
interface Row {
  item: ActivityItem;
  category: string;
  event: string;
  /** Its names are marked: draw it with <Words>. */
  says: string;
  importance: string;
  time: string;
}

export function Activity() {
  const { t } = useTranslation();
  const { client } = trpc.useUtils();
  const { clock24h, timezone } = usePrefs();
  const installed = trpc.apps.list.useQuery().data;

  const list = useListUrl({ range: RANGES, importance: LEVELS.map(String), category: Object.keys(CATEGORIES) });
  const { range: asked, ...ticked } = list.ticked;
  const range = RANGES.find((r) => asked?.includes(r)) ?? USUAL;
  const [search, setSearch] = useState('');
  function setRange(next: string) {
    for (const r of asked ?? []) list.tick('range', r, false);
    if (next !== USUAL) list.tick('range', next, true);
  }
  function clear() {
    list.clear();
    setRange(range); // how far back to look is not one of the filters
    setSearch('');
  }

  // All of it at once, so that the counts are right and a search finds the words on screen.
  const log = useQuery({
    queryKey: ['activity', range],
    queryFn: ({ signal }) => everyPage((cursor) => client.activity.list.query({ range, cursor }, { signal })),
    refetchInterval: (q) => (q.state.status === 'error' ? 8_000 : 60_000),
    refetchOnWindowFocus: true,
  });

  const times = useMemo(() => timeWords(clock24h, timezone), [clock24h, timezone]);
  const today = times.day(new Date(log.dataUpdatedAt || Date.now()));
  const rows = useMemo(
    () =>
      (log.data ?? []).map((item): Row => {
        const { name, says } = eventWords(item, t);
        return {
          item,
          category: t(CATEGORIES[item.category] ?? 'console.activity.other'),
          event: name,
          says,
          importance: t(IMPORTANCE[item.importance] ?? 'console.activity.other'),
          time: times.short(new Date(item.at), today),
        };
      }),
    [log.data, t, times, today],
  );

  const plain = (r: Row) => pieces(r.says).join('');
  const wanted = search.trim().toLowerCase();
  const shown = rows.filter(
    (r) =>
      matchesTicked(ticked, { importance: String(r.item.importance), category: r.item.category }) &&
      [r.category, r.event, plain(r), r.importance, r.time].join(' ').toLowerCase().includes(wanted),
  );

  // The open one stays open when the list moves on without it, or while another range loads.
  const found = rows.find((r) => r.item.id === list.panel);
  const [held, setHeld] = useState(found);
  if (found && found !== held) setHeld(found);
  const open = found ?? (held?.item.id === list.panel ? held : undefined);

  function download() {
    const head = [t('console.activity.category'), t('console.activity.event'), t('console.activity.description'), t('console.activity.importance'), t('console.activity.when')];
    const cells = shown.map((r) => [r.category, r.event, plain(r), r.importance, times.full(new Date(r.item.at))]);
    const url = URL.createObjectURL(new Blob([toCsv([head, ...cells])], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'openmasjidos-activity.csv';
    a.click();
    // Not straight away: some browsers stop a download whose address has gone.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  const columns: Column<Row>[] = [
    { id: 'category', header: t('console.activity.category'), spare: true, sort: (r) => r.category, cell: (r) => r.category },
    { id: 'event', header: t('console.activity.event'), phone: true, sort: (r) => r.event, cell: (r) => r.event },
    {
      id: 'description',
      header: t('console.activity.description'),
      sort: plain,
      cell: (r) => (
        <span className="c-cell">
          <bdi>
            <Words>{r.says}</Words>
          </bdi>
        </span>
      ),
    },
    {
      id: 'importance',
      header: t('console.activity.importance'),
      phone: true,
      sort: (r) => r.item.importance,
      cell: (r) => <SeverityBars level={r.item.importance} />,
    },
    {
      id: 'time',
      header: t('console.activity.when'),
      phone: true,
      sort: (r) => Date.parse(r.item.at),
      cell: (r) => <bdi className="act-when">{r.time}</bdi>,
    },
  ];

  const rangeNames = {
    '1D': t('console.activity.ranges.day'),
    '3D': t('console.activity.ranges.days'),
    '1W': t('console.activity.ranges.week'),
    '1M': t('console.activity.ranges.month'),
  };
  const apps = installed?.filter((a) => !a.managed) ?? [];

  return (
    <Page
      title={t('console.pages.activity')}
      filters={
        <FilterPanel
          id="activity"
          search={{ label: t('console.activity.search'), value: search, onChange: setSearch }}
          links={
            <>
              <button type="button" className="c-link" onClick={clear}>
                {t('console.lists.clearFilters')}
              </button>
              <Link className="c-link" to="/alerts">
                {t('console.activity.alertSettings')}
              </Link>
              <button type="button" className="c-link" disabled={!shown.length} onClick={download}>
                {t('console.activity.download')}
              </button>
            </>
          }
        >
          <div className="act-top">
            <Segmented
              line
              label={t('console.activity.range')}
              value={range}
              onChange={setRange}
              options={RANGES.map((value) => ({ value, label: rangeNames[value] }))}
            />
            <div className="act-top__levels" role="group" aria-label={t('console.activity.importance')}>
              {LEVELS.map((level) => {
                const pressed = ticked.importance?.includes(String(level)) ?? false;
                return (
                  <Tip key={level} text={t(IMPORTANCE[level])}>
                    <Button
                      kind="quiet"
                      aria-pressed={pressed}
                      disabled={!pressed && !!log.data && !rows.some((r) => r.item.importance === level)}
                      onClick={() => list.tick('importance', String(level), !pressed)}
                    >
                      <SeverityBars level={level} />
                    </Button>
                  </Tip>
                );
              })}
            </div>
          </div>
          <FilterSection title={t('console.activity.category')}>
            {Object.entries(CATEGORIES).map(([id, name]) => (
              <FilterCheck
                key={id}
                label={t(name)}
                count={log.data && rows.filter((r) => r.item.category === id).length}
                checked={ticked.category?.includes(id) ?? false}
                onChange={(on) => list.tick('category', id, on)}
              />
            ))}
          </FilterSection>
          {apps.length > 0 && (
            <FilterSection title={t('console.activity.appLogs')}>
              {apps.map((app) => (
                <Link key={app.id} className="c-check c-link act-app" to={`/apps?panel=${encodeURIComponent(app.id)}&tab=logs`}>
                  <AppIcon app={app} size={20} />
                  <bdi>{shortName(app)}</bdi>
                </Link>
              ))}
            </FilterSection>
          )}
        </FilterPanel>
      }
      panel={
        open && (
          <DetailPanel
            id={open.item.id}
            title={open.event}
            onClose={list.closePanel}
            tabs={[
              {
                id: 'overview',
                label: t('console.apps.overview'),
                icon: Binoculars,
                content: <Entry row={open} time={times.full(new Date(open.item.at))} app={installed?.find((a) => a.id === open.item.subject?.id)} />,
              },
            ]}
          />
        )
      }
    >
      {list.panel && log.data && !open && (
        <Notice
          tone="warn"
          action={
            <Button size="sm" kind="quiet" onClick={() => (range === '1M' ? list.closePanel() : setRange('1M'))}>
              {range === '1M' ? t('common.close') : t('console.activity.showMonth')}
            </Button>
          }
        >
          {t('console.activity.notFound')}
        </Notice>
      )}
      <DataTable
        dense
        rows={shown}
        columns={columns}
        rowId={(r) => r.item.id}
        selectedId={open?.item.id}
        onOpen={(r) => list.openPanel(r.item.id)}
        loading={log.isLoading}
        view={JSON.stringify([range, ticked, search])}
        empty={
          !log.data ? (
            <EmptyState
              icon={CircleAlert}
              title={t('console.activity.failedTitle')}
              action={<Button onClick={() => void log.refetch()}>{t('common.tryAgain')}</Button>}
              details={log.error && <TechnicalDetails>{log.error.message}</TechnicalDetails>}
            >
              {t('console.activity.failedBody')}
            </EmptyState>
          ) : rows.length ? (
            <EmptyState icon={SearchX} title={t('console.lists.noMatch')} action={<Button onClick={clear}>{t('console.lists.clearFilters')}</Button>}>
              {t('console.lists.noMatchBody')}
            </EmptyState>
          ) : range === '1M' ? (
            <EmptyState icon={ScrollText} title={t('console.activity.emptyTitle')}>
              {t('console.activity.emptyBody')}
            </EmptyState>
          ) : (
            <EmptyState
              icon={ScrollText}
              title={t('console.activity.quietTitle')}
              action={<Button onClick={() => setRange('1M')}>{t('console.activity.showMonth')}</Button>}
            >
              {t('console.activity.emptyBody')}
            </EmptyState>
          )
        }
      />
    </Page>
  );
}

/** A sentence with somebody else's names in it: each keeps to its own reading direction. */
function Words({ children }: { children: string }) {
  return <>{pieces(children).map((piece, i) => (i % 2 ? <bdi key={i}>{piece}</bdi> : piece))}</>;
}

function Entry({ row: { item, category, says, importance }, time, app }: { row: Row; time: string; app?: { id: string; name: string } }) {
  const { t } = useTranslation();
  const settings = (what: string) => t('console.activity.seeIn', { what, page: t('nav.settings') });
  /** Where to go about it. An app may have been removed since. */
  const place = app
    ? { to: `/apps?panel=${encodeURIComponent(app.id)}`, label: t('console.activity.seeIn', { what: isolate(shortName(app)), page: t('console.pages.apps') }) }
    : item.category === 'remote'
      ? { to: '/settings/remote', label: settings(t('settings.nav.remote')) }
      : item.category === 'account'
        ? { to: '/settings/account', label: settings(t('settings.nav.account')) }
        : item.category === 'backups' || item.event === 'system.updated'
          ? { to: '/settings/advanced', label: settings(t('settings.nav.advanced')) }
          : null;
  return (
    <>
      <Card panel>
        <p className="act-says">
          <Words>{says}</Words>
        </p>
        <KeyValue label={t('console.activity.category')} value={category} />
        <KeyValue
          label={t('console.activity.importance')}
          value={
            <span className="act-level">
              <span aria-hidden>
                <SeverityBars level={item.importance} />
              </span>
              {importance}
            </span>
          }
        />
        <KeyValue label={t('console.activity.when')} value={time} />
      </Card>
      {place && (
        <Link className="c-btn" to={place.to}>
          <span className="c-btn__body">
            <span>
              <Words>{place.label}</Words>
            </span>
          </span>
        </Link>
      )}
    </>
  );
}
