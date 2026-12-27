// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** Every screen, kiosk, camera and encoder, whichever app looks after it. */
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Binoculars, CircleAlert, ExternalLink, MonitorSmartphone, Network, SearchX } from 'lucide-react';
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
import type { Status } from '../console/types';
import { useListUrl } from '../console/useListUrl';
import { useAppActions, useAppUpdates, type AppActions } from '../lib/appActions';
import { launchApp } from '../lib/apps';
import { LISTED, deviceRows, shortName, type DeviceRow } from '../lib/device-rows';
import { trpc } from '../lib/trpc';
import type { InstalledApp } from '../lib/types';
import { hasGone, type TopologyApp } from '../topology/devices';
import { ADD_SOURCE, deviceTarget, PAIR_KIOSK } from '../topology/links';
import { DeviceButtons } from '../topology/panels';
import { useTopology } from '../topology/useTopology';
import { KIND_ICON, useDeviceWords } from '../topology/words';
import './devices-apps.css';

const STATES: Status[] = ['ok', 'attention', 'offline', 'idle', 'unknown'];
const NONE = '-';

export function Devices() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const words = useDeviceWords();
  const topology = useTopology();
  const { data } = topology;
  const installed = trpc.apps.list.useQuery().data;
  const rows = useMemo(() => (data ? deviceRows(data.devices, data.links) : []), [data]);
  const apps = data?.apps ?? [];
  // No rows from an app that couldn't tell us is not the same as no devices.
  const unsure = !rows.length && apps.some((a) => a.status !== 'ok');

  const list = useListUrl({ status: STATES, type: LISTED, app: apps.map((a) => a.id) });
  const [search, setSearch] = useState('');
  const clear = () => {
    list.clear();
    setSearch('');
  };

  const updates = useAppUpdates();
  const actions = useAppActions({
    onUpdate: (app) => {
      updates.start(app);
      navigate(`/apps?panel=${encodeURIComponent(app.id)}`);
    },
  });
  const appOf = (id: string) => installed?.find((a) => a.id === id);
  /** A way into an app, at the exact place. Nothing while the app isn't there. */
  const openIn = (id: string, to: string, label: string) => {
    const app = appOf(id);
    return (
      app && (
        <button type="button" className="c-link" onClick={() => launchApp(app, navigate, to)}>
          {label}
        </button>
      )
    );
  };

  const says = ({ device, about }: DeviceRow) =>
    about === device ? words.status(device) : t('console.devices.readerSays', { reader: words.name(about), status: words.status(about) });
  const linked = ({ device, readers, linked: others }: DeviceRow) => {
    if (device.kind === 'kiosk') return readers[0] ? words.name(readers[0]) : t('console.devices.noReader');
    return new Intl.ListFormat(undefined, { type: 'unit' }).format(others.map((d) => d.name)) || NONE;
  };
  const details = ({ device }: DeviceRow) =>
    device.quality ?? (device.version ? t('console.devices.appVersion', { version: device.version }) : NONE);
  const seen = ({ device }: DeviceRow) => (device.lastSeen ? words.ago(device.lastSeen) : NONE);

  const wanted = search.trim().toLowerCase();
  const shown = rows.filter(
    (row) =>
      matchesTicked(list.ticked, { status: row.state, type: row.device.kind, app: row.device.app.id }) &&
      [words.name(row.device), words.kind(row.device.kind), says(row), row.device.room, linked(row), details(row), row.device.app.name]
        .join(' ')
        .toLowerCase()
        .includes(wanted),
  );
  // The map has a card reader as a device of its own. Here it is in its kiosk's row.
  const open = rows.find((r) => r.device.key === list.panel || r.readers.some((d) => d.key === list.panel));

  const columns: Column<DeviceRow>[] = [
    { id: 'dot', header: t('console.devices.status'), headerHidden: true, phone: true, cell: (r) => <StatusDot status={r.state} label={says(r)} /> },
    {
      id: 'name',
      header: t('console.devices.name'),
      phone: true,
      sort: (r) => words.name(r.device),
      cell: ({ device }) => {
        const Icon = KIND_ICON[device.kind];
        return (
          <span className="c-cell">
            <Icon className="c-icon" aria-hidden />
            <bdi>{words.name(device)}</bdi>
          </span>
        );
      },
    },
    { id: 'type', header: t('console.devices.type'), sort: (r) => words.kind(r.device.kind), cell: (r) => words.kind(r.device.kind) },
    {
      id: 'status',
      header: t('console.devices.status'),
      phone: true,
      sort: says,
      cell: (r) =>
        r.state === 'attention' ? (
          <span className="apps-attention">
            <bdi>{says(r)}</bdi>
          </span>
        ) : (
          says(r)
        ),
    },
    { id: 'room', header: t('console.devices.room'), sort: (r) => r.device.room, cell: (r) => r.device.room ?? NONE },
    { id: 'linked', header: t('console.devices.connectedTo'), sort: linked, cell: linked },
    { id: 'details', header: t('console.devices.details'), spare: true, sort: details, cell: (r) => <bdi className="apps-whole">{details(r)}</bdi> },
    {
      id: 'app',
      header: t('console.devices.fromApp'),
      spare: true,
      sort: (r) => shortName(r.device.app),
      cell: (r) => (
        <span className="c-cell">
          <bdi>
            <Link className="c-link" to={`/apps?panel=${encodeURIComponent(r.device.app.id)}`}>
              {shortName(r.device.app)}
            </Link>
          </bdi>
        </span>
      ),
    },
    { id: 'seen', header: t('console.devices.lastSeen'), spare: true, sort: (r) => r.device.lastSeen && Date.parse(r.device.lastSeen), cell: seen },
    {
      id: 'open',
      header: t('console.devices.open'),
      headerHidden: true,
      phone: true,
      cell: ({ device }) => {
        const app = appOf(device.app.id);
        return (
          app && (
            <IconButton
              icon={ExternalLink}
              label={t('console.devices.openNamed', { name: words.name(device), app: shortName(device.app) })}
              onClick={() => launchApp(app, navigate, deviceTarget(device))}
            />
          )
        );
      },
    },
  ];

  const box = (section: 'status' | 'type' | 'app', value: string, label: string, of: (r: DeviceRow) => string) => {
    const count = rows.filter((r) => of(r) === value).length;
    const checked = list.ticked[section]!.includes(value);
    // Two that are rare, and mean nothing until they happen.
    if ((value === 'unknown' || value === 'reader') && !count && !checked) return null;
    return (
      <FilterCheck key={value} label={label} count={data && count} checked={checked} onChange={(on) => list.tick(section, value, on)} />
    );
  };
  const kinds = {
    screen: t('console.devices.screens'),
    kiosk: t('console.devices.kiosks'),
    camera: t('console.devices.cameras'),
    encoder: t('console.devices.encoders'),
    reader: t('console.devices.readers'),
  };

  return (
    <Page
      title={t('console.pages.devices')}
      filters={
        <FilterPanel
          id="devices"
          search={{ label: t('console.devices.search'), value: search, onChange: setSearch }}
          links={
            <>
              <button type="button" className="c-link" onClick={clear}>
                {t('console.lists.clearFilters')}
              </button>
              {openIn('display', ADD_SOURCE, t('console.devices.addSource'))}
              {openIn('kiosk', PAIR_KIOSK, t('console.devices.pairKiosk'))}
            </>
          }
        >
          <FilterSection title={t('console.devices.status')}>
            {STATES.map((s) => box('status', s, words.state(s), (r) => r.state))}
          </FilterSection>
          <FilterSection title={t('console.devices.type')}>
            {LISTED.map((k) => box('type', k, kinds[k], (r) => r.device.kind))}
          </FilterSection>
          {apps.length > 0 && (
            <FilterSection title={t('console.devices.fromApp')}>
              {apps.map((a) => box('app', a.id, shortName(a), (r) => r.device.app.id))}
            </FilterSection>
          )}
        </FilterPanel>
      }
      panel={
        open && (
          <DetailPanel
            id={open.device.key}
            title={words.name(open.device)}
            onClose={list.closePanel}
            tabs={[
              {
                id: 'overview',
                label: t('console.apps.overview'),
                icon: Binoculars,
                content: (
                  <DeviceFacts
                    row={open}
                    says={says(open)}
                    details={details(open)}
                    seen={seen(open)}
                    next={data && words.nextOrScheduled(open.device, data.devices, data.links)}
                    app={appOf(open.device.app.id)}
                    onOpen={list.openPanel}
                  />
                ),
              },
            ]}
          />
        )
      }
    >
      {actions.dialogs}
      <div className="c-page__head">
        <span className="c-tile">
          <MonitorSmartphone className="c-icon" aria-hidden />
        </span>
        <bdi>{data && !unsure ? t('console.devices.count', { count: rows.length }) : t('console.pages.devices')}</bdi>
      </div>
      {apps.map((app) => (
        <AppTrouble key={app.id} app={app} row={appOf(app.id)} actions={actions} />
      ))}
      {list.panel && data && hasGone(list.panel, data) && (
        <Notice tone="warn" action={<Button size="sm" kind="quiet" onClick={list.closePanel}>{t('common.close')}</Button>}>
          {t('console.devices.gone')}
        </Notice>
      )}
      <DataTable
        rows={shown}
        columns={columns}
        rowId={(r) => r.device.key}
        selectedId={open?.device.key}
        onOpen={(r) => list.openPanel(r.device.key)}
        dimmed={(r) => r.state === 'offline'}
        loading={topology.isLoading}
        view={JSON.stringify([list.ticked, search])}
        empty={
          !data ? (
            <EmptyState
              icon={CircleAlert}
              title={t('console.devices.failedTitle')}
              action={<Button onClick={() => void topology.refetch()}>{t('common.tryAgain')}</Button>}
              details={topology.error && <TechnicalDetails>{topology.error.message}</TechnicalDetails>}
            >
              {t('console.devices.failedBody')}
            </EmptyState>
          ) : rows.length ? (
            <EmptyState icon={SearchX} title={t('console.lists.noMatch')} action={<Button onClick={clear}>{t('console.lists.clearFilters')}</Button>}>
              {t('console.lists.noMatchBody')}
            </EmptyState>
          ) : (
            <EmptyState
              icon={MonitorSmartphone}
              title={t(unsure ? 'console.devices.unsureTitle' : 'console.devices.emptyTitle')}
              action={!apps.length && <Button onClick={() => navigate('/store')}>{t('console.apps.openStore')}</Button>}
            >
              {t(unsure ? 'console.devices.unsureBody' : 'console.devices.emptyBody')}
            </EmptyState>
          )
        }
      />
    </Page>
  );
}

/** Why an app's devices are missing or unsure, and what to do. Another app's stay in the table. */
function AppTrouble({ app, row, actions }: { app: TopologyApp; row?: InstalledApp; actions: AppActions }) {
  const { t } = useTranslation();
  const names = { app: shortName(app) };
  // Without the installed app itself there is nothing to press.
  const button = (label: string, run: (row: InstalledApp) => void) =>
    row && (
      <Button size="sm" busy={!!actions.workingOn(row.id)} onClick={() => run(row)}>
        {label}
      </Button>
    );
  // Just turned on, and not asked for its devices since.
  switch (app.status === 'stopped' && row?.running ? 'unreachable' : app.status) {
    case 'stopped':
      return (
        <Notice tone="warn" action={button(t('console.devices.turnOn', names), (r) => actions.actionsFor(r).find((a) => a.id === 'start')?.run())}>
          {t('console.devices.appOff', names)}
        </Notice>
      );
    case 'unreachable':
      return <Notice tone="warn">{t('console.devices.appSilent', names)}</Notice>;
    case 'too-old':
      return (
        <Notice tone="warn" action={button(t('console.shell.updateNamed', { name: names.app }), (r) => void actions.checkForUpdate(r))}>
          {t('console.devices.appTooOld', names)}
        </Notice>
      );
    default:
      return null;
  }
}

function DeviceFacts({
  row: { device, readers, about, state, linked },
  says,
  details,
  seen,
  next,
  app,
  onOpen,
}: {
  row: DeviceRow;
  says: string;
  details: string;
  seen: string;
  /** A screen's next change, when anything says. */
  next?: string | null;
  app?: InstalledApp;
  onOpen: (id: string) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const words = useDeviceWords();
  const Icon = KIND_ICON[device.kind];
  const help = words.help(about);
  const percent = new Intl.NumberFormat(undefined, { style: 'percent' });
  // A timetable has no row here, so it is on the map that it opens.
  const others = linked.length ? (
    <span className="apps-linked">
      {linked.map((d) => (
        <button
          key={d.key}
          type="button"
          className="c-link"
          onClick={() => (d.kind === 'timetable' ? navigate(`/topology?panel=${encodeURIComponent(d.key)}`) : onOpen(d.key))}
        >
          <bdi>{d.name}</bdi>
        </button>
      ))}
    </span>
  ) : (
    NONE
  );
  return (
    <div className="apps-panel">
      {help && <Notice tone={state === 'offline' ? 'bad' : 'warn'}>{help}</Notice>}
      <Card panel>
        <div className="apps-who">
          <span className="c-tile c-tile--lg">
            <Icon className="c-icon c-icon--lg" aria-hidden />
          </span>
          <div>
            <div className="c-card__title">
              <bdi>{words.name(device)}</bdi>
            </div>
            {words.kind(device.kind)}
          </div>
        </div>
        <KeyValue label={t('console.devices.status')} value={says} tone={state} />
        <KeyValue label={t('console.devices.room')} value={device.room ?? NONE} />
        {device.kind === 'screen' && <KeyValue label={t('console.devices.showing')} value={others} />}
        {next && device.kind === 'screen' && <KeyValue label={t('console.device.next.label')} value={next} />}
        {(device.kind === 'camera' || device.kind === 'encoder') && <KeyValue label={t('console.devices.onScreens')} value={others} />}
        {device.kind === 'kiosk' && readers.length === 0 && <KeyValue label={words.kind('reader')} value={t('console.devices.noReader')} />}
        {[...readers, ...(device.kind === 'reader' ? [device] : [])].map((r) => [
          r !== device && <KeyValue key={r.key} label={words.name(r)} value={words.status(r)} tone={r.state} />,
          r.battery != null && <KeyValue key={`${r.key} battery`} label={t('console.devices.battery')} value={percent.format(r.battery / 100)} />,
        ])}
        <KeyValue label={t('console.devices.details')} value={details} />
        <KeyValue label={t('console.devices.lastSeen')} value={seen} />
      </Card>
      <DeviceButtons device={device} app={app} />
      <Button icon={Network} onClick={() => navigate(`/topology?panel=${encodeURIComponent(device.key)}`)}>
        {t('console.devices.showOnMap')}
      </Button>
    </div>
  );
}
