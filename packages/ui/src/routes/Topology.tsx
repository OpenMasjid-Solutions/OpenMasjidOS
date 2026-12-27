// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Tv, Unplug } from 'lucide-react';
import { Button } from '../console/Button';
import { pageDir } from '../console/dir';
import { EmptyState } from '../console/EmptyState';
import { FilterCheck } from '../console/FilterCheck';
import { FilterPanel } from '../console/FilterPanel';
import { FilterSection } from '../console/FilterSection';
import { matchesTicked } from '../console/list';
import { Notice, TechnicalDetails } from '../console/Notice';
import { Page } from '../console/Page';
import { lostContact } from '../console/shell/tabs';
import { Skeleton } from '../console/Skeleton';
import { Toggle } from '../console/Toggle';
import type { Status } from '../console/types';
import { useListUrl } from '../console/useListUrl';
import { launchApp } from '../lib/apps';
import { trpc } from '../lib/trpc';
import { hasGone, type Device, type DeviceKind } from '../topology/devices';
import { buildGraph, type MapNode } from '../topology/graph';
import { ADD_SOURCE, PAIR_KIOSK } from '../topology/links';
import { NodePanel, ToApp, TurnOn } from '../topology/panels';
import { shortName, TopologyMap, useNodeWords, useTunnel } from '../topology/TopologyMap';
import { useTopology } from '../topology/useTopology';
import '../topology/topology.css';

const STATUSES: Status[] = ['ok', 'attention', 'offline', 'idle', 'unknown'];
const KINDS: DeviceKind[] = ['screen', 'kiosk', 'reader', 'camera', 'encoder', 'timetable'];
/** In the address it is the kinds that are left off the map: all of them are on it to begin with. */
const FILTERS = { status: STATUSES, hide: KINDS };

export function Topology() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const list = useListUrl(FILTERS);
  const [showNow, setShowNow] = useState(true);
  const [showNext, setShowNext] = useState(true);
  const [spotlight, setSpotlight] = useState(true);

  const topology = useTopology();
  const installed = trpc.apps.list.useQuery().data;
  const info = trpc.system.info.useQuery().data;
  const tunnel = useTunnel();

  const { apps = [], devices = [], links = [] } = topology.data ?? {};
  // The map can hear that an app was turned off before the app list does. Until it has too, the
  // page would say both "turned off" and "isn't answering", with nothing to turn it on.
  const utils = trpc.useUtils();
  const behind = apps.some((app) => app.status === 'stopped' && installed?.find((a) => a.id === app.id)?.running);
  useEffect(() => {
    if (behind) void utils.apps.list.invalidate();
  }, [behind, topology.data]);

  const rtl = pageDir() === 'rtl';
  const graph = useMemo(() => buildGraph({ apps, devices, links, remote: tunnel?.status, rtl }), [topology.data, tunnel?.status, rtl]);
  const words = useNodeWords(links, devices, info?.network.addresses[0] ?? window.location.hostname, tunnel);

  const onMap = (d: Device) => matchesTicked({ status: list.ticked.status! }, { status: d.state }) && !list.ticked.hide!.includes(d.kind);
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

  const statusBox = (status: Status) => (
    <FilterCheck
      key={status}
      label={words.device.state(status)}
      count={topology.data && devices.filter((d) => d.state === status).length}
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
  const openIn = (id: string, to: string, label: string) => {
    const app = installed?.find((a) => a.id === id);
    return (
      app && (
        <button type="button" className="c-link" onClick={() => launchApp(app, navigate, to)}>
          {label}
        </button>
      )
    );
  };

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
        <EmptyState
          icon={Tv}
          title={t('console.map.emptyTitle')}
          action={<Button onClick={() => navigate('/store')}>{t('console.map.openStore')}</Button>}
        >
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
      flush
      filters={
        <FilterPanel
          id="topology"
          links={
            <>
              <button type="button" className="c-link" onClick={list.clear}>
                {t('console.lists.clearFilters')}
              </button>
              {openIn('display', ADD_SOURCE, t('console.map.addSource'))}
              {openIn('kiosk', PAIR_KIOSK, t('console.map.pairKiosk'))}
            </>
          }
        >
          {option(t('console.map.showNow'), showNow, setShowNow)}
          {option(t('console.map.showNext'), showNext, setShowNext)}
          {option(t('console.map.spotlight'), spotlight, setSpotlight)}
          <FilterSection title={t('console.map.status')}>{STATUSES.map(statusBox)}</FilterSection>
          <FilterSection title={t('console.map.kinds')}>{KINDS.map(kindBox)}</FilterSection>
        </FilterPanel>
      }
      panel={
        open && (
          <NodePanel node={open} devices={devices} links={links} installed={installed} words={words} onOpen={list.openPanel} onClose={list.closePanel} />
        )
      }
    >
      <div className="c-topo">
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
            {/* Remote access has a place on the map only once we know how it is doing. */}
            {list.panel && !open && tunnel && hasGone(list.panel, topology.data) && (
              <Notice tone="warn" action={<Button size="sm" kind="quiet" onClick={list.closePanel}>{t('common.close')}</Button>}>
                {t('console.devices.gone')}
              </Notice>
            )}
            {devices.length > 0 && !devices.some(onMap) && <Notice action={clear}>{t('console.lists.noMatch')}</Notice>}
          </TopologyMap>
        ) : (
          <div className="c-topo__wait">
            <Skeleton rows={8} />
          </div>
        )}
      </div>
    </Page>
  );
}
