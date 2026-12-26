// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Network, SearchX, Table2, Tv, Unplug } from 'lucide-react';
import { Button } from '../console/Button';
import { DataTable, type Column } from '../console/DataTable';
import { pageDir } from '../console/dir';
import { EmptyState } from '../console/EmptyState';
import { FilterCheck } from '../console/FilterCheck';
import { FilterPanel } from '../console/FilterPanel';
import { FilterSection } from '../console/FilterSection';
import { matchesTicked } from '../console/list';
import { Notice, TechnicalDetails } from '../console/Notice';
import { Page } from '../console/Page';
import { Segmented } from '../console/Segmented';
import { lostContact } from '../console/shell/tabs';
import { Skeleton } from '../console/Skeleton';
import { StatusDot } from '../console/StatusDot';
import { Toggle } from '../console/Toggle';
import type { Status } from '../console/types';
import { useListUrl } from '../console/useListUrl';
import { launchApp } from '../lib/apps';
import { errorText } from '../lib/errors';
import { usePrefs } from '../lib/prefs';
import { trpc } from '../lib/trpc';
import { worstFirst, type Device, type DeviceKind } from '../topology/devices';
import { buildGraph, mapping, nextStart, type MapNode } from '../topology/graph';
import { NodePanel, OpenIn, ToApp, TurnOn } from '../topology/panels';
import { shortName, TopologyMap, useNodeWords } from '../topology/TopologyMap';
import { useTopology } from '../topology/useTopology';
import { KIND_ICON } from '../topology/words';
import '../topology/topology.css';

const STATUSES: Status[] = ['ok', 'attention', 'offline', 'idle', 'unknown'];
const KINDS: DeviceKind[] = ['screen', 'kiosk', 'reader', 'camera', 'encoder', 'timetable'];
/** In the address it is the kinds that are left off the map: all of them are on it to begin with. */
const FILTERS = { status: STATUSES, hide: KINDS };

/** The masjid's day and time, for which schedule comes next. */
function weekTime(zone: string) {
  let local = new Date();
  try {
    local = new Date(local.toLocaleString('sv-SE', { timeZone: zone || undefined }).replace(' ', 'T'));
  } catch {
    /* not a zone this browser knows: its own will do, as in components/Clock */
  }
  return { day: local.getDay(), minutes: local.getHours() * 60 + local.getMinutes() };
}

export function Topology() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { timezone } = usePrefs();
  const list = useListUrl(FILTERS);
  const [params, setParams] = useSearchParams();
  const mappings = params.get('view') === 'mappings';
  const [showNow, setShowNow] = useState(true);
  const [showNext, setShowNext] = useState(true);
  const [spotlight, setSpotlight] = useState(true);

  const topology = useTopology();
  const installed = trpc.apps.list.useQuery().data;
  const info = trpc.system.info.useQuery().data;
  const tunnel = trpc.cloudflare.status.useQuery(undefined, { refetchInterval: 30_000 }).data;

  const { apps = [], devices = [], links = [] } = topology.data ?? {};
  // The map can hear that an app was turned off before the app list does. Until it has too, the
  // page would say both "turned off" and "isn't answering", with nothing to turn it on.
  const utils = trpc.useUtils();
  const behind = apps.some((app) => app.status === 'stopped' && installed?.find((a) => a.id === app.id)?.running);
  useEffect(() => {
    if (behind) void utils.apps.list.invalidate();
  }, [behind, topology.data]);

  const remote = !tunnel?.hasToken ? undefined : tunnel.running ? 'ok' : tunnel.enabled ? 'offline' : 'idle';
  const rtl = pageDir() === 'rtl';
  const graph = useMemo(() => buildGraph({ apps, devices, links, remote, rtl }), [topology.data, remote, rtl]);
  const words = useNodeWords(links, devices, info?.network.addresses[0] ?? window.location.hostname);

  const hasStatus = (d: Device) => matchesTicked({ status: list.ticked.status! }, { status: d.state });
  const onMap = (d: Device) => hasStatus(d) && !list.ticked.hide!.includes(d.kind);
  const nodes = graph.nodes.flatMap((n): MapNode[] => {
    if (n.kind === 'device') return onMap(n.device) ? [n] : [];
    if (n.kind !== 'more') return [n];
    const folded = n.folded.filter(onMap);
    return folded.length ? [{ ...n, folded }] : [];
  });

  // A device that was folded away can still be opened, from a link: its panel is about the device,
  // and the map points at the node it is in.
  const folded = devices.find((d) => d.key === list.panel);
  const open: MapNode | undefined =
    graph.nodes.find((n) => n.id === list.panel && n.kind !== 'more') ??
    (folded && { id: folded.key, kind: 'device', device: folded, status: folded.state, x: 0, y: 0 });
  const selected = open && (graph.nodes.find((n) => n.kind === 'more' && n.folded.some((d) => d.key === open.id))?.id ?? open.id);

  const screens = devices.filter((d) => d.kind === 'screen').sort(worstFirst);
  const counted = mappings ? screens : devices;
  const now = weekTime(timezone);
  const row = (d: Device) => {
    const at = mapping(links, d.key, now);
    const find = (key: string | undefined) => devices.find((x) => x.key === key);
    return { ...at, source: find(at.now?.from), then: find(at.next?.from) };
  };
  const cell = (d: Device | undefined) => {
    if (!d) return '-';
    const Icon = KIND_ICON[d.kind];
    return (
      <span className="c-cell">
        <Icon className="c-icon" aria-hidden />
        <bdi>{words.device.name(d)}</bdi>
      </span>
    );
  };
  const why = (d: Device) => {
    const link = row(d).now;
    return link && words.device.why(link);
  };
  const next = (d: Device) => {
    const { next: link, then } = row(d);
    if (!link || !then) return '-';
    const when = words.device.when(link);
    return (
      <>
        <bdi>{words.device.name(then)}</bdi>
        {when && (
          <>
            , <bdi>{when}</bdi>
          </>
        )}
      </>
    );
  };
  const type = (d: Device) => {
    const { source } = row(d);
    return source && words.device.kind(source.kind);
  };
  const columns: Column<Device>[] = [
    { id: 'dot', header: t('console.map.status'), headerHidden: true, phone: true, cell: (d) => <StatusDot status={d.state} label={words.device.status(d)} /> },
    { id: 'screen', header: words.device.kind('screen'), phone: true, sort: (d) => d.name, cell },
    { id: 'room', header: t('console.map.room'), sort: (d) => d.room, cell: (d) => d.room ?? '-' },
    { id: 'now', header: t('console.map.showingNow'), phone: true, sort: (d) => row(d).source?.name, cell: (d) => cell(row(d).source) },
    { id: 'type', header: t('console.map.type'), spare: true, sort: type, cell: (d) => type(d) ?? '-' },
    { id: 'why', header: t('console.map.why'), sort: why, cell: (d) => why(d) ?? '-' },
    {
      id: 'next',
      header: t('console.map.nextChange'),
      sort: (d) => {
        const { next: link } = row(d);
        return link && nextStart(link, now);
      },
      cell: next,
    },
  ];

  const statusBox = (status: Status) => (
    <FilterCheck
      key={status}
      label={words.device.state(status)}
      count={topology.data && counted.filter((d) => d.state === status).length}
      checked={list.ticked.status!.includes(status)}
      onChange={(on) => list.tick('status', status, on)}
    />
  );
  const kindNames: Record<DeviceKind, string> = {
    screen: t('console.map.screens'),
    kiosk: t('console.map.kiosks'),
    reader: t('console.map.readers'),
    camera: t('console.map.cameras'),
    encoder: t('console.map.encoders'),
    timetable: t('console.map.timetables'),
  };
  const kindBox = (kind: DeviceKind) => (
    <FilterCheck
      key={kind}
      label={kindNames[kind]}
      count={topology.data && devices.filter((d) => d.kind === kind).length}
      checked={!list.ticked.hide!.includes(kind)}
      onChange={(on) => list.tick('hide', kind, !on)}
    />
  );
  const option = (label: string, checked: boolean, onChange: (on: boolean) => void) => (
    <div className="c-topo__option">
      <span aria-hidden>{label}</span>
      <Toggle label={label} checked={checked} onChange={onChange} />
    </div>
  );
  const view = (
    <Segmented
      lead
      label={t('console.map.view')}
      value={mappings ? 'mappings' : 'map'}
      onChange={(to) =>
        setParams(
          (p) => {
            if (to === 'map') p.delete('view');
            else p.set('view', to);
            return p;
          },
          { replace: true },
        )
      }
      options={[
        { value: 'map', label: t('console.map.map'), icon: Network },
        { value: 'mappings', label: t('console.map.mappings'), icon: Table2 },
      ]}
    />
  );
  const openIn = (id: string, label: string) => {
    const app = installed?.find((a) => a.id === id);
    return (
      app && (
        <button type="button" className="c-link" onClick={() => launchApp(app, navigate)}>
          {label}
        </button>
      )
    );
  };

  const display = installed?.find((a) => a.id === 'display');
  const store = <Button onClick={() => navigate('/store')}>{t('console.map.openStore')}</Button>;

  const title = t('console.pages.topology');
  if (!topology.data && topology.isError)
    return (
      <Page title={title}>
        <EmptyState
          icon={Unplug}
          title={t('console.map.errorTitle')}
          action={
            <Button busy={topology.isFetching} onClick={() => void topology.refetch()}>
              {t('common.tryAgain')}
            </Button>
          }
          details={<TechnicalDetails>{topology.error.message}</TechnicalDetails>}
        >
          {t('console.map.errorBody')}
        </EmptyState>
      </Page>
    );
  if (topology.data && apps.length === 0)
    return (
      <Page title={title}>
        <EmptyState icon={Tv} title={t('console.map.emptyTitle')} action={store}>
          {t('console.map.emptyBody')}
        </EmptyState>
      </Page>
    );

  const notices = (
    <>
      {/* The shell says it when it is the server that has gone quiet. */}
      {topology.isError && !lostContact(topology) && (
        <Notice
          tone="warn"
          action={
            <Button size="sm" busy={topology.isFetching} onClick={() => void topology.refetch()}>
              {t('common.tryAgain')}
            </Button>
          }
        >
          {t('console.map.stale')}
        </Notice>
      )}
      {apps.map((app) => {
        const mine = installed?.find((a) => a.id === app.id);
        const names = { app: shortName(app.name) };
        if (app.status === 'too-old')
          return (
            <Notice key={app.id} tone="warn" action={<ToApp id={app.id}>{t('console.map.goToUpdate')}</ToApp>}>
              {t('console.map.appOld', names)}
            </Notice>
          );
        // Already turned on again, and still coming up.
        if (app.status === 'unreachable' || (app.status === 'stopped' && mine?.running))
          return <Notice key={app.id}>{t('console.map.appQuiet', names)}</Notice>;
        return (
          app.status === 'stopped' && (
            <Notice key={app.id} tone="warn" action={mine && <TurnOn app={mine} />}>
              {t('console.map.appOff', names)}
            </Notice>
          )
        );
      })}
    </>
  );
  const clear = <Button size="sm" onClick={list.clear}>{t('console.lists.clearFilters')}</Button>;

  return (
    <Page
      title={title}
      flush={!mappings}
      filters={
        <FilterPanel
          id="topology"
          lead={<div className="c-topo__lead">{view}</div>}
          links={
            <>
              <button type="button" className="c-link" onClick={list.clear}>
                {t('console.lists.clearFilters')}
              </button>
              {openIn('display', t('console.map.addSource'))}
              {openIn('kiosk', t('console.map.pairKiosk'))}
            </>
          }
        >
          {!mappings && option(t('console.map.showNow'), showNow, setShowNow)}
          {!mappings && option(t('console.map.showNext'), showNext, setShowNext)}
          {!mappings && option(t('console.map.spotlight'), spotlight, setSpotlight)}
          <FilterSection title={t('console.map.status')}>{STATUSES.map(statusBox)}</FilterSection>
          {!mappings && <FilterSection title={t('console.map.kinds')}>{KINDS.map(kindBox)}</FilterSection>}
        </FilterPanel>
      }
      panel={
        open && (
          <NodePanel node={open} devices={devices} links={links} installed={installed} words={words} onOpen={list.openPanel} onClose={list.closePanel} />
        )
      }
    >
      {mappings ? (
        <>
          <div className="c-topo__bar c-topo__bar--list">{view}</div>
          <div className="c-topo__notices">{notices}</div>
          <DataTable
            rows={screens.filter(hasStatus)}
            columns={columns}
            rowId={(d) => d.key}
            selectedId={open?.id}
            onOpen={(d) => list.openPanel(d.key)}
            dimmed={(d) => d.state === 'offline' || d.state === 'unknown'}
            loading={!topology.data}
            view={list.ticked.status!.join()}
            empty={
              screens.length ? (
                <EmptyState icon={SearchX} title={t('console.lists.noMatch')} action={clear}>
                  {t('console.lists.noMatchBody')}
                </EmptyState>
              ) : apps.every((a) => a.status === 'ok') ? (
                <EmptyState
                  icon={Tv}
                  title={t('console.map.noScreens')}
                  action={display ? <OpenIn app={display}>{t('console.map.openApp', { app: shortName(display.name) })}</OpenIn> : installed && store}
                >
                  {t('console.map.noScreensBody')}
                </EmptyState>
              ) : (
                <EmptyState icon={Tv} title={words.device.state('unknown')}>
                  {t('console.map.screensLater')}
                </EmptyState>
              )
            }
          />
        </>
      ) : (
        <div className="c-topo">
          <div className="c-topo__bar">{view}</div>
          {topology.data ? (
            <TopologyMap
              graph={graph}
              nodes={nodes}
              showNow={showNow}
              showNext={showNext}
              spotlight={spotlight}
              installed={installed}
              selected={selected}
              words={words}
              onOpen={list.openPanel}
              onClose={() => list.panel && list.closePanel()}
            >
              {notices}
              {devices.length > 0 && !devices.some(onMap) && <Notice action={clear}>{t('console.lists.noMatch')}</Notice>}
            </TopologyMap>
          ) : (
            <div className="c-topo__wait">
              <Skeleton rows={8} />
            </div>
          )}
        </div>
      )}
    </Page>
  );
}
