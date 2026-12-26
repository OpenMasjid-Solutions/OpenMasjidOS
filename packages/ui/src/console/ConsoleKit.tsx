// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Every console component on one page, in development only (App.tsx). The same query as the
 * example pages picks the look: ?theme=light&accent=teal&dir=rtl. Nothing here is saved.
 */
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Binoculars, Cable, Cctv, ChartColumn, Download, EllipsisVertical, ExternalLink, MonitorSmartphone, Network, RotateCw, SearchX, Settings,
  Table, Tablet, Trash2, Tv, Unplug,
} from 'lucide-react';
import { ACCENTS, applyAccent, applyTheme } from '../lib/prefs';
import { Badge } from './Badge';
import { Button, IconButton } from './Button';
import { Card } from './Card';
import { DataTable, type Column } from './DataTable';
import { DetailPanel } from './DetailPanel';
import { Confirm } from './Dialog';
import { EmptyState } from './EmptyState';
import { Checkbox, Input, RadioGroup, SearchField, Select, TextArea } from './fields';
import { FilterCheck } from './FilterCheck';
import { FilterPanel } from './FilterPanel';
import { FilterSection } from './FilterSection';
import { FormRow } from './FormRow';
import { KeyValue } from './KeyValue';
import { matchesTicked } from './list';
import { Menu, MenuItem, MenuRule } from './Menu';
import { Notice, TechnicalDetails } from './Notice';
import { Page } from './Page';
import { SaveBar } from './SaveBar';
import { Segmented } from './Segmented';
import { SeverityBars } from './SeverityBars';
import { Skeleton } from './Skeleton';
import { StatusDot } from './StatusDot';
import { Tag } from './Tag';
import { showToast } from './Toast';
import { Toggle } from './Toggle';
import type { Status } from './types';
import { useListUrl } from './useListUrl';

const stack: CSSProperties = { display: 'grid', gap: 'calc(var(--gap) * 1.25)', justifyItems: 'start' };
const line: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--gap)' };
const grid: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 400px), 1fr))',
  gap: 'var(--gap)',
};

function Box({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card title={title}>
      <div style={stack}>{children}</div>
    </Card>
  );
}
const Line = ({ children }: { children: ReactNode }) => <div style={line}>{children}</div>;
const Full = ({ children }: { children: ReactNode }) => <div style={{ inlineSize: '100%' }}>{children}</div>;

function Swatches({ names }: { names: string[] }) {
  return names.map((n) => (
    <div key={n} style={line}>
      <span
        style={{ inlineSize: 28, blockSize: 20, border: '1px solid var(--line-strong)', borderRadius: 'var(--r-xs)', background: `var(${n})` }}
      />
      <code dir="ltr">{n}</code>
    </div>
  ));
}

type Kind = 'screen' | 'kiosk' | 'camera' | 'encoder';
interface Device {
  id: string;
  kind: Kind;
  name: string;
  status: Status;
  /** Its own words when they are not the status's own. */
  says?: string;
  room?: string;
  link?: string;
  details?: string;
  app: 'Display' | 'Kiosk';
  seen?: string;
}
// Invented, like the example pages. A real page never shows made-up data (App.tsx keeps
// this file out of the build).
const DEVICES: Device[] = [
  { id: 'tv-main', kind: 'screen', name: 'Main hall screen', status: 'ok', room: 'Main hall', link: 'Main timetable', details: '1080p', app: 'Display', seen: 'just now' },
  { id: 'tv-foyer', kind: 'screen', name: 'Foyer screen', status: 'ok', room: 'Foyer', link: 'Foyer timetable', details: '720p', app: 'Display', seen: 'just now' },
  { id: 'tv-sisters', kind: 'screen', name: "Sisters' screen", status: 'ok', room: "Sisters' hall", link: 'Imam camera', details: '1080p', app: 'Display', seen: 'just now' },
  { id: 'tv-over', kind: 'screen', name: 'Overflow screen', status: 'ok', room: 'Overflow room', link: 'Imam camera', details: '1080p', app: 'Display', seen: 'just now' },
  { id: 'tv-class1', kind: 'screen', name: 'Classroom screen', status: 'ok', room: 'Classroom 1', link: 'Classroom encoder', details: '720p', app: 'Display', seen: 'just now' },
  { id: 'tv-office', kind: 'screen', name: 'Office screen', status: 'offline', room: 'Office', link: 'Main hall camera', app: 'Display', seen: '9:02 AM' },
  { id: 'k1', kind: 'kiosk', name: 'Foyer kiosk', status: 'ok', room: 'Foyer', link: 'Card reader', details: 'App 0.15.0', app: 'Kiosk', seen: 'just now' },
  { id: 'k2', kind: 'kiosk', name: "Sisters' entrance kiosk", status: 'attention', says: 'Reader battery low', room: "Sisters' entrance", link: 'Card reader', details: 'App 0.15.0', app: 'Kiosk', seen: 'just now' },
  { id: 'k3', kind: 'kiosk', name: 'Office kiosk', status: 'offline', room: 'Office', link: 'No card reader', details: 'App 0.14.2', app: 'Kiosk', seen: '2 days ago' },
  { id: 'cam-imam', kind: 'camera', name: 'Imam camera', status: 'ok', says: 'In use', link: "Sisters' screen, Overflow screen", details: '1080p', app: 'Display' },
  { id: 'cam-hall', kind: 'camera', name: 'Main hall camera', status: 'ok', says: 'In use', link: 'Office screen', details: '1080p', app: 'Display' },
  { id: 'cam-park', kind: 'camera', name: 'Car park camera', status: 'idle', details: '720p', app: 'Display' },
  { id: 'enc-lec', kind: 'encoder', name: 'Lecture encoder', status: 'idle', details: '1080p', app: 'Display' },
  { id: 'enc-class', kind: 'encoder', name: 'Classroom encoder', status: 'ok', says: 'In use', link: 'Classroom screen', details: '720p', app: 'Display' },
];
/** The same fourteen over and over, numbered, with one name far too long and one in Arabic. */
function devices(count: number): Device[] {
  return Array.from({ length: count }, (_, i) => {
    const d = DEVICES[i % DEVICES.length]!;
    if (i < DEVICES.length) return d;
    const n = Math.floor(i / DEVICES.length) + 1;
    const name = i === 20 ? 'شاشة القاعة الرئيسية' : i === 21 ? `${d.name} beside the door to the car park, on the left as you come in` : `${d.name} ${n}`;
    return { ...d, id: `${d.id}-${n}`, name };
  });
}
const KIND_ICON = { screen: Tv, kiosk: Tablet, camera: Cctv, encoder: Cable };
const STATUSES: Status[] = ['ok', 'attention', 'offline', 'idle'];
const KINDS: Kind[] = ['screen', 'kiosk', 'camera', 'encoder'];
const APPS: Device['app'][] = ['Display', 'Kiosk'];
const LIST_FILTERS = { status: STATUSES, type: KINDS, app: APPS };

/** Filters, table and detail panel together, laid out as the devices example page is. */
function Lists() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const size = params.get('rows') ?? '14';
  const loading = size === 'loading';
  const all = useMemo(() => devices(loading ? 0 : Number(size) || 0), [size, loading]);
  const list = useListUrl(LIST_FILTERS);
  const [search, setSearch] = useState('');
  const clear = () => {
    list.clear();
    setSearch('');
  };

  const statusWords: Record<Status, string> = {
    ok: t('console.kit.statusOk'),
    attention: t('console.kit.statusAttention'),
    offline: t('console.kit.statusOffline'),
    idle: t('console.kit.statusIdle'),
    unknown: t('console.kit.statusUnknown'),
  };
  const kindWords = { screen: t('console.kit.screen'), kiosk: t('console.kit.kiosk'), camera: t('console.kit.camera'), encoder: t('console.kit.encoder') };
  const kindsWords = { screen: t('console.kit.screens'), kiosk: t('console.kit.kiosks'), camera: t('console.kit.cameras'), encoder: t('console.kit.encoders') };
  const says = (d: Device) => d.says ?? statusWords[d.status];

  const wanted = search.trim().toLowerCase();
  const rows = all.filter(
    (d) =>
      matchesTicked(list.ticked, { status: d.status, type: d.kind, app: d.app }) &&
      [d.name, kindWords[d.kind], says(d), d.room, d.link, d.details, d.app].join(' ').toLowerCase().includes(wanted),
  );
  const open = all.find((d) => d.id === list.panel);

  const columns: Column<Device>[] = [
    { id: 'dot', header: t('console.kit.status'), headerHidden: true, phone: true, cell: (d) => <StatusDot status={d.status} label={says(d)} /> },
    {
      id: 'name',
      header: t('console.kit.name'),
      phone: true,
      sort: (d) => d.name,
      cell: (d) => {
        const Icon = KIND_ICON[d.kind];
        return <span className="c-cell"><Icon className="c-icon" aria-hidden /><bdi>{d.name}</bdi></span>;
      },
    },
    { id: 'type', header: t('console.kit.type'), sort: (d) => kindWords[d.kind], cell: (d) => kindWords[d.kind] },
    {
      id: 'status',
      header: t('console.kit.status'),
      phone: true,
      sort: says,
      cell: (d) => (d.status === 'attention' ? <span className="c-cell" style={{ color: 'var(--warn)' }}><bdi>{says(d)}</bdi></span> : says(d)),
    },
    { id: 'room', header: t('console.kit.room'), sort: (d) => d.room, cell: (d) => d.room ?? '-' },
    { id: 'link', header: t('console.kit.connectedTo'), sort: (d) => d.link, cell: (d) => d.link ?? '-' },
    { id: 'details', header: t('console.kit.details'), spare: true, sort: (d) => d.details, cell: (d) => d.details ?? '-' },
    { id: 'app', header: t('console.kit.fromApp'), spare: true, sort: (d) => d.app, cell: (d) => <Link className="c-link" to="/design-system">{d.app}</Link> },
    { id: 'seen', header: t('console.kit.lastSeen'), spare: true, cell: (d) => d.seen ?? '-' },
  ];

  const boxes = <V extends string>(section: keyof typeof LIST_FILTERS, values: V[], words: (v: V) => string, of: (d: Device) => string) =>
    values.map((v) => (
      <FilterCheck
        key={v}
        label={words(v)}
        count={loading ? undefined : all.filter((d) => of(d) === v).length}
        checked={list.ticked[section]!.includes(v)}
        onChange={(on) => list.tick(section, v, on)}
      />
    ));

  const OpenIcon = open && KIND_ICON[open.kind];
  return (
    <Card
      title={t('console.kit.lists')}
      action={
        <Segmented
          line
          label={t('console.kit.rows')}
          value={size}
          onChange={(v) =>
            setParams((p) => {
              p.set('rows', v);
              return p;
            })
          }
          options={['0', '1', '14', '500', 'loading'].map((v) => ({ value: v, label: v === 'loading' ? t('console.kit.loading') : v }))}
        />
      }
    >
      {/* Stands in for the shell's <main>: a height of its own is all a Page asks for. */}
      <div style={{ blockSize: 670, border: '1px solid var(--line)' }}>
        <Page
          title={t('console.kit.devices')}
          filters={
            <FilterPanel
              id="kit"
              search={{ label: t('console.kit.search'), value: search, onChange: setSearch }}
              links={
                <>
                  <button type="button" className="c-link" onClick={clear}>{t('console.lists.clearFilters')}</button>
                  <button type="button" className="c-link">{t('console.kit.pair')}</button>
                </>
              }
            >
              <FilterSection title={t('console.kit.status')}>{boxes('status', STATUSES, (v) => statusWords[v], (d) => d.status)}</FilterSection>
              <FilterSection title={t('console.kit.type')}>{boxes('type', KINDS, (v) => kindsWords[v], (d) => d.kind)}</FilterSection>
              <FilterSection title={t('console.kit.fromApp')}>{boxes('app', APPS, (v) => v, (d) => d.app)}</FilterSection>
            </FilterPanel>
          }
          panel={
            open && OpenIcon && (
              <DetailPanel
                id={open.id}
                title={open.name}
                onClose={list.closePanel}
                tabs={[
                  {
                    id: 'overview',
                    label: t('console.kit.overview'),
                    icon: Binoculars,
                    content: (
                      <>
                        <Card panel>
                          <div style={{ ...line, marginBlockEnd: 'calc(var(--gap) * 1.25)' }}>
                            <span className="c-tile c-tile--lg"><OpenIcon className="c-icon c-icon--lg" aria-hidden /></span>
                            <div>
                              <div className="c-card__title"><bdi>{open.name}</bdi></div>
                              {kindWords[open.kind]}
                            </div>
                          </div>
                          <KeyValue label={t('console.kit.status')} value={says(open)} tone={open.status} />
                          <KeyValue label={t('console.kit.room')} value={open.room ?? '-'} />
                          <KeyValue label={t('console.kit.connectedTo')} value={open.link ?? '-'} />
                          <KeyValue label={t('console.kit.details')} value={open.details ?? '-'} />
                          <KeyValue label={t('console.kit.lastSeen')} value={open.seen ?? '-'} />
                        </Card>
                        <Button icon={Network}>{t('console.kit.showOnMap')}</Button>
                      </>
                    ),
                  },
                  {
                    id: 'settings',
                    label: t('console.kit.settings'),
                    icon: Settings,
                    content: (
                      <>
                        <Card panel title={t('console.kit.name')}>
                          <Input aria-label={t('console.kit.name')} defaultValue={open.name} />
                        </Card>
                        <Menu trigger={<Button icon={EllipsisVertical}>{t('console.kit.more')}</Button>}>
                          <MenuItem icon={RotateCw} onSelect={() => {}}>{t('console.kit.restart')}</MenuItem>
                        </Menu>
                        <Button kind="quiet" icon={ExternalLink}>{t('console.kit.manage', { app: open.app })}</Button>
                      </>
                    ),
                  },
                ]}
              />
            )
          }
        >
          <div className="c-page__head">
            <span className="c-tile"><MonitorSmartphone className="c-icon" aria-hidden /></span>
            <bdi>{loading ? t('console.kit.devices') : t('console.kit.deviceCount', { count: all.length })}</bdi>
          </div>
          <DataTable
            rows={rows}
            columns={columns}
            rowId={(d) => d.id}
            selectedId={open?.id}
            onOpen={(d) => list.openPanel(d.id)}
            dimmed={(d) => d.status === 'offline'}
            loading={loading}
            view={JSON.stringify([list.ticked, search])}
            empty={
              all.length ? (
                <EmptyState icon={SearchX} title={t('console.lists.noMatch')} action={<Button onClick={clear}>{t('console.lists.clearFilters')}</Button>}>
                  {t('console.lists.noMatchBody')}
                </EmptyState>
              ) : (
                <EmptyState icon={MonitorSmartphone} title={t('console.kit.noDevices')} action={<Button>{t('console.kit.openStore')}</Button>}>
                  {t('console.kit.noDevicesBody')}
                </EmptyState>
              )
            }
          />
        </Page>
      </div>
    </Card>
  );
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export function ConsoleKit() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const theme = params.get('theme') === 'light' ? 'light' : 'dark';
  const accent = params.get('accent') ?? 'cyan';
  const dir = params.get('dir') === 'rtl' ? 'rtl' : 'ltr';
  // While rendering, not in an effect: a menu reads the page's direction as it renders.
  useMemo(() => {
    applyTheme(theme);
    applyAccent(accent);
    document.documentElement.dir = dir;
  }, [theme, accent, dir]);
  const pick = (key: string) => (value: string) =>
    setParams((p) => {
      p.set(key, value);
      return p;
    });

  const [view, setView] = useState('map');
  const [range, setRange] = useState('day');
  const [tab, setTab] = useState('overview');
  const [search, setSearch] = useState('');
  const [working, setWorking] = useState(true);
  const [offline, setOffline] = useState(false);
  const [show, setShow] = useState('everything');
  const [on, setOn] = useState(true);
  const [off, setOff] = useState(false);
  const [asking, setAsking] = useState(false);
  const [alsoData, setAlsoData] = useState(false);
  const [name, setName] = useState(t('console.kit.foyer'));
  const [saved, setSaved] = useState(name);
  const [saving, setSaving] = useState(false);

  return (
    <main className="console" style={{ minBlockSize: '100dvh', padding: 'var(--pad) calc(var(--gap) * 2)' }}>
      <div style={{ ...line, justifyContent: 'space-between', marginBlockEnd: 'var(--gap)' }}>
        <h1 className="c-card__title">{t('console.kit.title')}</h1>
        <Line>
          <Segmented
            line
            label={t('console.kit.theme')}
            value={theme}
            onChange={pick('theme')}
            options={[{ value: 'dark', label: t('console.kit.dark') }, { value: 'light', label: t('console.kit.light') }]}
          />
          <Select
            aria-label={t('console.kit.accent')}
            style={{ inlineSize: 'auto' }}
            value={accent}
            onChange={(e) => pick('accent')(e.target.value)}
          >
            {Object.entries(ACCENTS).map(([id, a]) => (
              <option key={id} value={id}>{t(a.label)}</option>
            ))}
          </Select>
          <Segmented
            line
            label={t('console.kit.direction')}
            value={dir}
            onChange={pick('dir')}
            options={[{ value: 'ltr', label: t('console.kit.ltr') }, { value: 'rtl', label: t('console.kit.rtl') }]}
          />
        </Line>
      </div>

      <div style={{ marginBlockEnd: 'var(--gap)' }}>
        <Lists />
      </div>

      <div style={grid}>
        <Box title={t('console.kit.buttons')}>
          <Line>
            <Button kind="solid">{t('console.kit.solid')}</Button>
            <Button>{t('console.kit.outline')}</Button>
            <Button kind="quiet">{t('console.kit.quiet')}</Button>
            <Button kind="danger">{t('console.kit.danger')}</Button>
            <Button disabled>{t('console.kit.disabled')}</Button>
          </Line>
          <Line>
            <Button size="sm">{t('console.kit.small')}</Button>
            <Button icon={Download}>{t('console.kit.withIcon')}</Button>
            <Button busy>{t('console.kit.busy')}</Button>
            <button type="button" className="c-link">{t('console.kit.textLink')}</button>
            <IconButton icon={EllipsisVertical} label={t('console.kit.more')} />
          </Line>
        </Box>

        <Box title={t('console.kit.segmented')}>
          <Full>
            <Segmented
              lead
              label={t('console.kit.view')}
              value={view}
              onChange={setView}
              options={[
                { value: 'map', label: t('console.kit.map'), icon: Network },
                { value: 'mappings', label: t('console.kit.mappings'), icon: Table },
              ]}
            />
          </Full>
          <Segmented
            line
            label={t('console.kit.range')}
            value={range}
            onChange={setRange}
            options={[
              { value: 'hour', label: t('console.kit.hour') },
              { value: 'day', label: t('console.kit.day') },
              { value: 'week', label: t('console.kit.week') },
              { value: 'month', label: t('console.kit.month') },
            ]}
          />
          <Full>
            <Segmented
              iconOnly
              label={t('console.kit.panelTabs')}
              value={tab}
              onChange={setTab}
              options={[
                { value: 'overview', label: t('console.kit.overview'), icon: Binoculars },
                { value: 'usage', label: t('console.kit.usage'), icon: ChartColumn },
                { value: 'settings', label: t('console.kit.settings'), icon: Settings },
              ]}
            />
          </Full>
        </Box>

        <Box title={t('console.kit.inputs')}>
          <SearchField label={t('console.kit.search')} value={search} onChange={setSearch} />
          <Input aria-label={t('console.kit.text')} defaultValue={t('console.kit.foyer')} />
          <Input aria-label={t('console.kit.withError')} aria-invalid defaultValue={t('console.kit.badLink')} />
          <Select aria-label={t('console.kit.choice')}>
            <option>{t('console.kit.timetable')}</option>
          </Select>
          <TextArea aria-label={t('console.kit.text')} rows={2} defaultValue={t('console.kit.foyer')} />
        </Box>

        <Box title={t('console.kit.choices')}>
          <Line>
            <Checkbox label={t('console.kit.working')} checked={working} onChange={setWorking} />
            <Checkbox label={t('console.kit.offlineCount')} checked={offline} onChange={setOffline} />
            <Checkbox label={t('console.kit.none')} checked={false} onChange={() => {}} disabled />
          </Line>
          <RadioGroup
            name="kit-show"
            label={t('console.kit.show')}
            value={show}
            onChange={setShow}
            options={[
              { value: 'everything', label: t('console.kit.everything') },
              { value: 'mine', label: t('console.kit.onlyMine') },
            ]}
          />
          <Line>
            <Toggle label={t('console.kit.on')} checked={on} onChange={setOn} />
            <Toggle label={t('console.kit.off')} checked={off} onChange={setOff} />
            <Toggle label={t('console.kit.disabled')} checked={false} onChange={() => {}} disabled />
            <Toggle
              label={t('console.kit.failing')}
              checked={false}
              onChange={() => wait(400).then(() => Promise.reject(new Error()))}
            />
          </Line>
        </Box>

        <Box title={t('console.kit.status')}>
          <Line>
            <StatusDot status="ok" label={t('console.kit.statusOk')} showLabel />
            <StatusDot status="attention" label={t('console.kit.statusAttention')} showLabel />
            <StatusDot status="offline" label={t('console.kit.statusOffline')} showLabel />
            <StatusDot status="idle" label={t('console.kit.statusIdle')} showLabel />
            <StatusDot status="unknown" label={t('console.kit.statusUnknown')} showLabel />
          </Line>
          <Line>
            <SeverityBars level={1} />
            <SeverityBars level={2} />
            <SeverityBars level={3} />
            <SeverityBars level={4} />
          </Line>
          <Line>
            <Badge tone="accent">{t('console.kit.official')}</Badge>
            <Badge>{t('console.kit.private')}</Badge>
            <Badge tone="warn">{t('console.kit.batteryLow')}</Badge>
            <Badge tone="bad">{t('console.kit.statusOffline')}</Badge>
            <Tag>{t('console.kit.development')}</Tag>
          </Line>
        </Box>

        <Box title={t('console.kit.keyValue')}>
          <Full>
            <Card
              panel
              title={t('console.kit.reader')}
              action={<button type="button" className="c-link">{t('console.kit.seeAll')}</button>}
            >
              <KeyValue label={t('console.kit.status')} value={t('console.kit.connected')} tone="ok" />
              <KeyValue label={t('console.kit.battery')} value="18%" tone="attention" />
              <KeyValue label={t('console.kit.serial')} value="EX-READER-02" />
            </Card>
          </Full>
        </Box>

        <Box title={t('console.kit.messages')}>
          <Full><Notice>{t('console.kit.info')}</Notice></Full>
          <Full><Notice tone="warn">{t('console.kit.lost')}</Notice></Full>
          <Full>
            <Notice tone="bad" action={<button type="button" className="c-link">{t('common.tryAgain')}</button>}>
              {t('console.kit.updateFailed')}
            </Notice>
          </Full>
        </Box>

        <Box title={t('console.kit.floating')}>
          <Line>
            <Menu trigger={<IconButton icon={EllipsisVertical} label={t('console.kit.menu')} />}>
              <MenuItem icon={ExternalLink} onSelect={() => {}}>{t('console.kit.open')}</MenuItem>
              <MenuItem icon={RotateCw} disabled onSelect={() => {}}>{t('console.kit.restart')}</MenuItem>
              <MenuRule />
              <MenuItem icon={Trash2} danger onSelect={() => setAsking(true)}>{t('console.kit.uninstall')}</MenuItem>
            </Menu>
            <Button kind="quiet" onClick={() => setAsking(true)}>{t('console.kit.confirm')}</Button>
          </Line>
          <Line>
            <Button kind="quiet" onClick={() => showToast(t('common.saved'))}>{t('console.kit.toast')}</Button>
            <Button
              kind="quiet"
              onClick={() => showToast(t('console.kit.removed'), { undo: () => showToast(t('console.kit.undone')) })}
            >
              {t('console.kit.toastUndo')}
            </Button>
          </Line>
          <Confirm
            open={asking}
            onClose={() => setAsking(false)}
            title={t('console.kit.uninstallTitle')}
            body={
              <>
                <p>{t('console.kit.uninstallBody')}</p>
                <Checkbox label={t('console.kit.alsoData')} checked={alsoData} onChange={setAlsoData} />
              </>
            }
            action={t('console.kit.uninstall')}
            danger
            onConfirm={() => wait(600).then(() => showToast(t('console.kit.uninstalled')))}
          />
        </Box>

        <Box title={t('console.kit.loading')}>
          <Full><Skeleton /></Full>
        </Box>

        <Box title={t('console.kit.empty')}>
          <Full>
            <EmptyState icon={Tablet} title={t('console.kit.noKiosks')} action={<Button>{t('console.kit.pair')}</Button>}>
              {t('console.kit.noKiosksBody')}
            </EmptyState>
          </Full>
        </Box>

        <Box title={t('console.kit.error')}>
          <Full>
            <EmptyState
              icon={Unplug}
              title={t('console.kit.unreachable')}
              action={<Button>{t('common.tryAgain')}</Button>}
              details={<TechnicalDetails>GET /api/state timed out after 5s</TechnicalDetails>}
            >
              {t('console.kit.unreachableBody')}
            </EmptyState>
          </Full>
        </Box>

        <Box title={t('console.kit.surfaces')}>
          <Swatches names={['--bg', '--surface-1', '--surface-2', '--surface-3', '--row-hover', '--row-selected', '--line', '--line-strong']} />
        </Box>
        <Box title={t('console.kit.textColours')}>
          {['--text-1', '--text-2', '--text-3', '--text-4', '--text-disabled'].map((n) => (
            <div key={n} style={{ color: `var(${n})` }}>{t('console.kit.sample')} <code dir="ltr">{n}</code></div>
          ))}
        </Box>
        <Box title={t('console.kit.statusColours')}>
          <Swatches names={['--accent', '--accent-soft', '--accent-dim', '--ok', '--warn', '--bad', '--caution', '--off']} />
        </Box>
        <Box title={t('console.kit.series')}>
          <Swatches names={['--cat-1', '--cat-2', '--cat-3', '--cat-4', '--cat-5', '--cat-other']} />
        </Box>
      </div>

      <div style={{ marginBlockStart: 'var(--gap)' }}>
        <Card title={t('console.kit.form')}>
          <FormRow label={t('console.kit.name')} info={t('console.kit.nameInfo')} hint={t('console.kit.nameHint')}>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </FormRow>
          <FormRow label={t('console.kit.link')} error={t('console.kit.linkError')}>
            <Input defaultValue={t('console.kit.badLink')} />
          </FormRow>
          <FormRow label={t('console.kit.alerts')}>
            <Toggle checked={on} onChange={setOn} />
          </FormRow>
          <Link className="c-link" to="/design-system">{t('console.kit.elsewhere')}</Link>
          <SaveBar
            dirty={name !== saved}
            saving={saving}
            onUndo={() => setName(saved)}
            onSave={() => {
              setSaving(true);
              void wait(600).then(() => {
                setSaved(name);
                setSaving(false);
                showToast(t('common.saved'));
              });
            }}
          />
        </Card>
      </div>
    </main>
  );
}
