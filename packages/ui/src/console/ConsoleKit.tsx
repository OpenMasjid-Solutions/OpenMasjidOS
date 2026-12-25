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
  Binoculars, ChartColumn, Download, EllipsisVertical, ExternalLink, Network, RotateCw, Settings, Table, Tablet, Trash2, Unplug,
} from 'lucide-react';
import { ACCENTS, applyAccent, applyTheme } from '../lib/prefs';
import { Badge } from './Badge';
import { Button, IconButton } from './Button';
import { Card } from './Card';
import { Confirm } from './Dialog';
import { EmptyState } from './EmptyState';
import { Checkbox, Input, RadioGroup, SearchField, Select, TextArea } from './fields';
import { FormRow } from './FormRow';
import { KeyValue } from './KeyValue';
import { Menu, MenuItem, MenuRule } from './Menu';
import { Notice, TechnicalDetails } from './Notice';
import { SaveBar } from './SaveBar';
import { Segmented } from './Segmented';
import { SeverityBars } from './SeverityBars';
import { Skeleton } from './Skeleton';
import { StatusDot } from './StatusDot';
import { Tag } from './Tag';
import { showToast } from './Toast';
import { Toggle } from './Toggle';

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
