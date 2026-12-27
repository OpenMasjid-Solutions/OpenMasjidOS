// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import type { RouterOutputs } from '../../lib/types';
import { PhoneField } from '../../components/PhoneField';
import { Button } from '../../console/Button';
import { Input, Select } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { Notice } from '../../console/Notice';
import { SaveBar } from '../../console/SaveBar';
import { showToast } from '../../console/Toast';
import { Group, Loaded, Row } from './shared';

type Masjid = RouterOutputs['settings']['get']['masjid'];
type Option = [value: string, label: string];

const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const zone = (id: string): Option => [id, id.replace(/_/g, ' ')];
const ZONES = (Intl.supportedValuesOf?.('timeZone') ?? []).map(zone);
const moneyNames = new Intl.DisplayNames(undefined, { type: 'currency' });
const money = (code: string): Option => [code, `${moneyNames.of(code.toUpperCase())} (${code.toUpperCase()})`];
const CURRENCIES = (Intl.supportedValuesOf?.('currency') ?? [])
  .map((code) => money(code.toLowerCase()))
  .sort((a, b) => a[1].localeCompare(b[1]));

/** Who the masjid is, for the top of the dashboard and as the apps' starting values. Nothing about prayer times. */
export function ProfilePane() {
  const settings = trpc.settings.get.useQuery();
  return <Loaded query={settings}>{(data) => <Profile masjid={data.masjid} />}</Loaded>;
}

const formOf = (m: Masjid) => ({ ...m, latitude: m.latitude?.toString() ?? '', longitude: m.longitude?.toString() ?? '' });

/** JSON has no NaN: words typed here would arrive as "not filled in" and be dropped. 999 has the server say what is wrong. */
const degrees = (typed?: string) => {
  if (typed === undefined) return undefined;
  if (typed.trim() === '') return null;
  return Number.isFinite(Number(typed)) ? Number(typed) : 999;
};

function Profile({ masjid }: { masjid: Masjid }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  // Only what was typed is kept here, and sent: the rest may have been changed on another device since.
  const [typed, setTyped] = useState<Partial<ReturnType<typeof formOf>>>({});
  const saved = formOf(masjid);
  const form = { ...saved, ...typed };
  const [wrong, setWrong] = useState<Record<string, string>>({});
  const keys = Object.keys(form) as (keyof typeof form)[];
  const set = (part: typeof typed) => {
    setTyped((now) => ({ ...now, ...part }));
    setWrong((now) => Object.fromEntries(Object.entries(now).filter(([k]) => !(k in part))));
  };
  // They are one place: half of it from here and half from another device would be somewhere else.
  const place = (part: typeof typed) => set({ latitude: form.latitude, longitude: form.longitude, ...part });

  const save = trpc.settings.saveMasjid.useMutation({
    onMutate: () => typed,
    onSuccess: (stored, _sent, pressed) => {
      // The top bar has the name from here. What was typed since Save was pressed stays.
      utils.settings.get.setData(undefined, (all) => all && { ...all, masjid: stored });
      setTyped((now) => (now === pressed ? {} : now));
      showToast(t('common.saved'));
    },
    onError: (e) => {
      const text = errorText(e, t('errors.generic'));
      if (e.data?.code !== 'BAD_REQUEST') return void showToast(text, { tone: 'bad' });
      const fields = e.data.fields;
      // Refused with no field named is half a pair: say so beside the half that is empty.
      setWrong(Object.keys(fields).length > 0 ? fields : { [form.latitude.trim() ? 'longitude' : 'latitude']: text });
    },
  });

  // Save is at the bottom, and the box it was refused for can be off the top of a phone.
  useEffect(() => {
    if (save.error) document.querySelector<HTMLElement>('.settings-pane [aria-invalid]')?.focus();
  }, [save.error]);

  return (
    <>
      <Notice>{t('console.profile.about')}</Notice>

      <Group title={t('console.profile.masjid')}>
        <FormRow label={t('console.profile.name')} error={wrong.name}>
          <Input dir="auto" autoComplete="organization" value={form.name} onChange={(e) => set({ name: e.target.value })} />
        </FormRow>
        <FormRow label={t('console.profile.address')} error={wrong.address}>
          <Input dir="auto" value={form.address} onChange={(e) => set({ address: e.target.value })} />
        </FormRow>
        <Logo />
      </Group>

      <Group title={t('console.profile.contact')}>
        <FormRow label={t('console.profile.email')} error={wrong.email}>
          <Input type="email" dir="ltr" value={form.email} onChange={(e) => set({ email: e.target.value })} />
        </FormRow>
        <PhoneField value={form.phone} onChange={(phone) => set({ phone })} label={t('console.settings.phone')} error={wrong.phone} />
        <FormRow label={t('console.profile.website')} error={wrong.website}>
          <Input type="url" dir="ltr" placeholder="https://example.org" value={form.website} onChange={(e) => set({ website: e.target.value })} />
        </FormRow>
      </Group>

      <Group title={t('console.profile.region')}>
        <FormRow label={t('settings.timezone')} error={wrong.timezone}>
          <Choice value={form.timezone} onChange={(timezone) => set({ timezone })} from={ZONES} named={zone} />
          {HERE && form.timezone !== HERE && (
            <Button kind="quiet" onClick={() => set({ timezone: HERE })}>
              {t('console.profile.useHere', { zone: zone(HERE)[1] })}
            </Button>
          )}
        </FormRow>
        <FormRow label={t('console.profile.currency')} error={wrong.currency}>
          <Choice value={form.currency} onChange={(currency) => set({ currency })} from={CURRENCIES} named={money} />
        </FormRow>
        <FormRow label={t('console.profile.latitude')} info={t('console.profile.placeInfo')} error={wrong.latitude}>
          <Input dir="ltr" placeholder="51.5074" value={form.latitude} onChange={(e) => place({ latitude: e.target.value })} />
        </FormRow>
        <FormRow label={t('console.profile.longitude')} hint={t('console.profile.placeHint')} error={wrong.longitude}>
          <Input dir="ltr" placeholder="-0.1278" value={form.longitude} onChange={(e) => place({ longitude: e.target.value })} />
        </FormRow>
      </Group>

      <SaveBar
        dirty={keys.some((k) => form[k] !== saved[k])}
        saving={save.isPending}
        onSave={() => save.mutate({ ...typed, latitude: degrees(typed.latitude), longitude: degrees(typed.longitude) })}
        onUndo={() => {
          setTyped({});
          setWrong({});
        }}
      />
    </>
  );
}

interface ChoiceProps {
  value: string;
  onChange: (value: string) => void;
  from: Option[];
  /** Names a saved value this browser doesn't list. */
  named: (value: string) => Option;
}

function Choice({ value, onChange, from, named }: ChoiceProps) {
  const { t } = useTranslation();
  const options = !value || from.some(([v]) => v === value) ? from : [named(value), ...from];
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t('console.profile.notChosen')}</option>
      {options.map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </Select>
  );
}

function Logo() {
  const { t } = useTranslation();
  const [logo, setLogo] = useState('');
  // Asked first, as in AppearancePane: a logo that isn't there is an error in the browser's console.
  useEffect(() => {
    fetch('/api/public/appearance')
      .then((r) => r.json())
      // Browsers keep the picture for five minutes, and it may have just been replaced.
      .then((a: { logo?: string }) => setLogo(a.logo ? `${a.logo}?v=${Date.now()}` : ''))
      .catch(() => {});
  }, []);
  return (
    <Row label={t('settings.logo')}>
      {logo ? <img className="st-logo" src={logo} alt={t('settings.logo')} /> : <span className="st-value">{t('settings.logoNone')}</span>}
      <Link className="c-link" to="/settings/appearance" state={{ find: t('settings.logo') }}>
        {t('console.profile.chooseLogo')}
      </Link>
    </Row>
  );
}
