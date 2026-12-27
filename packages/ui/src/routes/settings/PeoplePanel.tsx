// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Settings → Messaging → People: who may send commands, which accounts are theirs, and
 * what each may do. One list for every chat app, so a person has one set of permissions
 * wherever they write from.
 *
 * The matrix is TRANSPOSED relative to the alerts one: rows are scopes, columns are
 * people. The person axis is the small stable one (a masjid trusts a handful of people);
 * the scope axis grows with every app installed. Each row lists the commands it grants,
 * because an app can add a command in an update and the admin should be able to see what
 * a grant covers today.
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import { formatPhone, splitPhone } from '../../lib/phone';
import type { RouterOutputs } from '../../lib/types';
import { PhoneField } from '../../components/PhoneField';
import { Button } from '../../console/Button';
import { Confirm } from '../../console/Dialog';
import { Input, Select } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { Notice } from '../../console/Notice';
import { showToast } from '../../console/Toast';
import { Toggle } from '../../console/Toggle';
import { markUnsaved } from '../../console/unsaved';
import { Group, Loaded, Row } from './shared';

type Commands = RouterOutputs['commands']['get'];
type Person = Commands['people'][number];
type Channel = Commands['channels'][number]['channel'];

const identityOn = (p: Person, channel: Channel): string | null =>
  channel === 'whatsapp' ? p.phone : channel === 'discord' ? p.discordId : p.signalId;

export function PeoplePanel() {
  const cfg = trpc.commands.get.useQuery(undefined, {
    // While a code is out, somebody is waiting to see it work.
    refetchInterval: (q) => (q.state.data?.pairings.length ? 3_000 : false),
  });
  return <Loaded query={cfg}>{(data) => <People cfg={data} />}</Loaded>;
}

function People({ cfg }: { cfg: Commands }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const [confirmRemove, setConfirmRemove] = useState<{ id: string; label: string } | null>(null);
  const [newPhone, setNewPhone] = useState('');
  const [newName, setNewName] = useState('');

  const refresh = () => utils.commands.get.invalidate();
  const addPerson = trpc.commands.addPerson.useMutation({
    onSuccess: () => {
      setNewPhone('');
      setNewName('');
      void refresh();
    },
    onError: (e) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' }),
  });
  const removePerson = trpc.commands.removePerson.useMutation({ onSuccess: refresh });

  const { channels, people, pairings, adminPhone, adminName } = cfg;
  const isOn = (c: Channel) => channels.some((x) => x.channel === c && x.enabled);
  const anyOn = channels.some((c) => c.enabled);

  // The field starts on a country code, so "left empty" is an empty national number. A
  // number that was started but is too short is a mistake to see, not one to drop.
  const phoneGiven = isOn('whatsapp') && splitPhone(newPhone).national !== '';
  const canAdd = !addPerson.isPending && newName.trim() !== '' && (!phoneGiven || newPhone.length >= 8);
  const unsaved = newName.trim() !== '' || phoneGiven;
  useEffect(() => (unsaved ? markUnsaved() : undefined), [unsaved]);
  const add = () => canAdd && addPerson.mutate({ phone: phoneGiven ? newPhone : null, label: newName });

  return (
    <>
      <Group title={t('messaging.people.title')}>
        <p className="st-note">{t('messaging.people.hint')}</p>
        {!anyOn && (
          <Notice>
            <p className="st-strong">{t('messaging.people.allOffTitle')}</p>
            <p>{t('messaging.people.allOff')}</p>
          </Notice>
        )}
        {people.length > 0 && (
          <ul className="st-list">
            {people.map((p) => (
              <PersonRow
                key={p.id}
                person={p}
                pairings={pairings.filter((x) => x.personId === p.id)}
                isOn={isOn}
                onRemove={() => setConfirmRemove({ id: p.id, label: p.label })}
              />
            ))}
          </ul>
        )}
      </Group>

      <Group title={t('messaging.people.add')}>
        <FormRow label={t('messaging.people.name')}>
          <Input
            value={newName}
            maxLength={60}
            placeholder={t('messaging.people.namePlaceholder')}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
          />
        </FormRow>
        {isOn('whatsapp') && (
          <PhoneField
            label={t('messaging.people.phone')}
            hint={t('messaging.people.phoneHint')}
            value={newPhone}
            onChange={setNewPhone}
            disabled={addPerson.isPending}
          />
        )}
        <Row label="">
          <Button disabled={!canAdd} busy={addPerson.isPending} onClick={add}>
            {t('messaging.people.add')}
          </Button>
          {/* Offered, never automatic: the admin's number was collected as a place to send
              alerts, not as a way to authorise changes. Nothing is ticked for them. */}
          {isOn('whatsapp') && adminPhone && !people.some((p) => p.phone === adminPhone) && (
            <Button
              kind="quiet"
              disabled={addPerson.isPending}
              onClick={() => addPerson.mutate({ phone: adminPhone, label: adminName || t('messaging.people.me') })}
            >
              {t('messaging.people.addMe')}
            </Button>
          )}
        </Row>
      </Group>

      <Prefix prefix={cfg.prefix} />

      {people.length > 0 && <Grants cfg={cfg} onChanged={refresh} />}

      <Confirm
        open={confirmRemove !== null}
        onClose={() => setConfirmRemove(null)}
        title={t('messaging.people.removeTitle', { name: confirmRemove?.label ?? '' })}
        body={t('messaging.people.removeBody')}
        action={t('actions.remove')}
        danger
        onConfirm={async () => {
          if (confirmRemove) await removePerson.mutateAsync({ id: confirmRemove.id });
        }}
      />
    </>
  );
}

/** The sign commands start with, one for every chat app, and what that looks like in each. */
function Prefix({ prefix }: { prefix: string }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  // Null = not being changed, so a change made elsewhere shows.
  const [typed, setTyped] = useState<string | null>(null);
  const save = trpc.commands.setPrefix.useMutation({
    onSuccess: async () => {
      await utils.commands.get.invalidate();
      setTyped(null);
      showToast(t('messaging.people.prefixSaved'));
    },
  });
  const value = typed ?? prefix;
  const changed = value !== prefix;
  useEffect(() => (changed ? markUnsaved() : undefined), [changed]);
  const press = () => changed && value !== '' && !save.isPending && save.mutate({ prefix: value });
  const shown = value || prefix;
  const say = (command: string) => (
    <code key={command} className="st-code" dir="ltr">
      {command}
    </code>
  );
  return (
    <Group title={t('messaging.people.prefixTitle')}>
      <FormRow
        label={t('messaging.people.prefix')}
        hint={t('messaging.people.prefixHint')}
        error={save.error ? errorText(save.error, t('errors.generic')) : undefined}
      >
        <Input
          dir="ltr"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={3}
          size={4}
          value={value}
          onChange={(e) => {
            save.reset();
            setTyped(e.target.value.trim());
          }}
          onKeyDown={(e) => e.key === 'Enter' && press()}
        />
        <Button disabled={!changed || value === ''} busy={save.isPending} onClick={press}>
          {t('common.save')}
        </Button>
      </FormRow>
      <Row label={t('messaging.tab.whatsapp')} hint={t('messaging.people.exampleWhatsapp')}>
        {say(`${shown}os stats`)}
      </Row>
      <Row label={t('messaging.tab.signal')} hint={t('messaging.people.exampleSignal')}>
        {say(`${shown}os stats`)}
      </Row>
      <Row label={t('messaging.tab.discord')} hint={t('messaging.people.exampleDiscord')}>
        {[`${shown}os stats`, `@${t('messaging.people.botExample')} os stats`, '/omos'].map(say)}
      </Row>
    </Group>
  );
}

interface PersonRowProps {
  person: Person;
  pairings: Commands['pairings'];
  isOn: (c: Channel) => boolean;
  onRemove: () => void;
}

function PersonRow({ person, pairings, isOn, onRemove }: PersonRowProps) {
  const { t } = useTranslation();
  // A chat app that is off is left out, unless this person already has an account on it.
  const shown = (['whatsapp', 'discord', 'signal'] as const).filter((c) => isOn(c) || identityOn(person, c));
  return (
    <li>
      <div className="st-list__text">
        <bdi className="st-value st-strong">{person.label}</bdi>
        {person.scopes.length === 0 && <p className="st-note">{t('messaging.people.noGrants')}</p>}
      </div>
      <Button kind="quiet" size="sm" onClick={onRemove} aria-label={`${t('actions.remove')}: ${person.label}`}>
        {t('actions.remove')}
      </Button>
      <div className="st-line">
        {shown.map((c) => (
          <Identity key={c} person={person} channel={c} on={isOn(c)} code={pairings.find((x) => x.channel === c)?.code ?? null} />
        ))}
        {shown.length === 0 && <p className="st-note">{t('messaging.people.noChannels')}</p>}
      </div>
    </li>
  );
}

/** One account of one person: what is linked, or the way to link it. */
function Identity({ person, channel, on, code }: { person: Person; channel: Channel; on: boolean; code: string | null }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState('');
  const onSuccess = () => void utils.commands.get.invalidate();
  const onError = (e: unknown) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' });
  const pair = trpc.commands.pair.useMutation({ onSuccess, onError });
  const cancel = trpc.commands.cancelPair.useMutation({ onSuccess, onError });
  const setIdentity = trpc.commands.setIdentity.useMutation({
    onSuccess: () => {
      setTyping(false);
      setTyped('');
      onSuccess();
    },
    onError,
  });
  const bot = trpc.discord.get.useQuery(undefined, { enabled: channel === 'discord' && code !== null }).data?.botName;

  const name = { whatsapp: t('messaging.tab.whatsapp'), discord: t('messaging.tab.discord'), signal: t('messaging.tab.signal') }[channel];
  const where = {
    whatsapp: t('messaging.people.codeWhatsapp', { name: person.label }),
    discord: t('messaging.people.codeDiscord', { name: person.label, bot: bot || t('messaging.people.theBot') }),
    signal: t('messaging.people.codeSignal', { name: person.label }),
  }[channel];

  const identity = identityOn(person, channel);
  // Said once, when a code this screen was showing has just been used.
  const waiting = useRef(false);
  useEffect(() => {
    if (waiting.current && identity) showToast(t('messaging.people.linkedNow', { channel: name, name: person.label }));
    waiting.current = code !== null && !identity;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `t` is stable.
  }, [code, identity]);

  // Only while its box is there: a code that runs out takes the box with it.
  const unsaved = code !== null && !identity && typing && typed.trim() !== '';
  useEffect(() => (unsaved ? markUnsaved() : undefined), [unsaved]);

  const busy = pair.isPending || cancel.isPending || setIdentity.isPending;
  const save = () => !busy && typed.trim() && setIdentity.mutate({ id: person.id, channel, value: typed.trim() });
  const press = (words: string, act: () => void) => (
    // Which person's, for somebody who only hears the button.
    <Button size="sm" busy={busy} onClick={act} aria-label={`${words}: ${person.label}, ${name}`}>
      {words}
    </Button>
  );

  return (
    <>
      <Row label={name}>
        <span className={identity ? 'st-value' : 'st-note'}>
          {identity ? (
            channel === 'whatsapp' ? (
              <bdi dir="ltr">{formatPhone(identity)}</bdi>
            ) : (
              t('messaging.people.linked', { end: identity.slice(-4) })
            )
          ) : (
            t('messaging.people.notLinked')
          )}
          {identity && !on && ` · ${t('messaging.people.channelOff')}`}
        </span>
        {identity
          ? press(t('messaging.people.unlink'), () => setIdentity.mutate({ id: person.id, channel, value: null }))
          : code
            ? press(t('common.cancel'), () => cancel.mutate({ id: person.id, channel }))
            : press(t('messaging.people.link'), () => pair.mutate({ id: person.id, channel }))}
        {code && !identity && (
          <div className="st-line" role="status">
            <p className="st-note">{where}</p>
            <code className="st-pairing" dir="ltr">{`${code.slice(0, 4)}-${code.slice(4)}`}</code>
            <p className="st-note">{t('messaging.people.codeOnce')}</p>
          </div>
        )}
        {/* Nobody knows their Signal account id, so there is nothing to type for it. */}
        {code && !identity && channel !== 'signal' && !typing && (
          <button type="button" className="c-link" onClick={() => setTyping(true)}>
            {channel === 'whatsapp' ? t('messaging.people.typeNumber') : t('messaging.people.typeDiscordId')}
          </button>
        )}
      </Row>
      {code && !identity && typing && (
        <>
          {channel === 'whatsapp' ? (
            <PhoneField label={t('messaging.people.number')} value={typed} onChange={setTyped} disabled={busy} />
          ) : (
            <FormRow label={t('messaging.people.discordId')} hint={t('messaging.people.discordIdHint')}>
              <Input
                autoFocus
                dir="ltr"
                inputMode="numeric"
                autoComplete="off"
                maxLength={20}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && save()}
              />
            </FormRow>
          )}
          <Row label="">
            <Button size="sm" busy={setIdentity.isPending} disabled={!typed.trim()} onClick={save}>
              {t('common.save')}
            </Button>
          </Row>
        </>
      )}
    </>
  );
}

/** What each person may run, one row for each app and one column for each person. */
function Grants({ cfg, onChanged }: { cfg: Commands; onChanged: () => Promise<void> }) {
  const { t } = useTranslation();
  const setScope = trpc.commands.setScope.useMutation();
  const { people, grants } = cfg;
  // As the alerts are, so OpenMasjidOS's own rows sit under one heading.
  const groups = new Map<string, typeof grants>();
  for (const g of grants) groups.set(g.group, [...(groups.get(g.group) ?? []), g]);

  return (
    <Group title={t('messaging.people.whoCan')}>
      <div className="st-table">
        <table className="c-table">
          <thead>
            <tr>
              <th scope="col">{t('settings.commands')}</th>
              {people.map((p) => (
                <th key={p.id} scope="col" className="c-table__center">
                  <bdi>{p.label}</bdi>
                </th>
              ))}
            </tr>
          </thead>
          {[...groups].map(([group, rows]) => (
            <tbody key={group}>
              <tr>
                <th className="al-group" scope="rowgroup" colSpan={people.length + 1}>
                  <bdi>{group}</bdi>
                </th>
              </tr>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td>
                    <bdi>{r.label || `${cfg.prefix}${r.word}`}</bdi>
                    <p className="st-note">
                      {r.available ? r.commands.map((c) => c.label).join(' · ') : t('messaging.people.appNone')}
                    </p>
                  </td>
                  {people.map((p) => (
                    <td key={p.id} className="c-table__center">
                      {r.available ? (
                        <Toggle
                          checked={p.scopes.includes(r.key)}
                          onChange={async (allowed) => {
                            await setScope.mutateAsync({ id: p.id, scope: r.key, allowed });
                            await onChanged();
                          }}
                          label={`${p.label}: ${r.group} ${r.label}`}
                        />
                      ) : (
                        // A third state, not a dead switch: there is nothing to grant.
                        <span className="st-note">-</span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </Group>
  );
}

interface AlertPersonProps {
  channel: 'discord' | 'signal';
  /** Part of the tab's form: saved with the rest of it. */
  value: string | null;
  onChange: (personId: string | null) => void;
  onTest: (personId: string) => void;
  testing: boolean;
}

/** Which person gets the platform's alerts on a chat app, and a message to prove it works.
 *  Shared by the Discord and Signal tabs; WhatsApp's goes to the number in Account. */
export function AlertPerson({ channel, value, onChange, onTest, testing }: AlertPersonProps) {
  const { t } = useTranslation();
  const all = trpc.commands.get.useQuery().data?.people;
  if (!all) return null;
  const people = all.filter((p) => identityOn(p, channel));
  if (people.length === 0) {
    return (
      <Row label={t('messaging.alertsTo')} hint={t('messaging.nobodyLinkedHint')}>
        <span className="st-note">{t('messaging.nobodyLinked')}</span>
        <Link className="c-link" to="/settings/messaging/people">
          {t('messaging.goToPeople')}
        </Link>
      </Row>
    );
  }
  const chosen = people.find((p) => p.id === value)?.id ?? '';
  return (
    <FormRow label={t('messaging.alertsTo')} hint={t('messaging.alertsToHint')}>
      <Select value={chosen} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{t('messaging.alertsToNobody')}</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </Select>
      <Button busy={testing} disabled={!chosen} onClick={() => onTest(chosen)}>
        {t('messaging.sendTest')}
      </Button>
    </FormRow>
  );
}
