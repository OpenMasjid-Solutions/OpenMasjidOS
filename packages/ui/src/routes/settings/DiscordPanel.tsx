// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ExternalLink } from 'lucide-react';
import { trpc } from '../../lib/trpc';
import { Toggle } from '../../components/Toggle';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useToast } from '../../components/ToastProvider';
import { errorText } from '../../lib/errors';
import { StatusDot, Field } from './shared';
import { AlertPerson } from './PeoplePanel';

/** Settings → Messaging → Discord: the masjid's own bot. The bot token is write-only here:
 *  the server says whether one is set, never what it is. */
export function DiscordPanel() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const utils = trpc.useUtils();
  const cfg = trpc.discord.get.useQuery(undefined, { refetchInterval: 10_000 });

  const [token, setToken] = useState('');
  const [channels, setChannels] = useState('');
  const [askEnable, setAskEnable] = useState(false);
  const [askRemove, setAskRemove] = useState(false);

  // Filled once, so a poll never overwrites what is being typed.
  const filled = useRef(false);
  useEffect(() => {
    if (cfg.data && !filled.current) {
      filled.current = true;
      setChannels(cfg.data.allowedChannels.join(', '));
    }
  }, [cfg.data]);

  const refresh = () => {
    void utils.discord.get.invalidate();
    void utils.commands.get.invalidate();
  };
  const onError = (e: unknown) => toast(errorText(e, t('errors.generic')), 'error');
  const save = trpc.discord.save.useMutation({
    onSuccess: (_, sent) => {
      // Choosing who gets alerts saves too, and must not empty a token still being pasted.
      if (sent.token) setToken('');
      refresh();
      toast(t('messaging.saved'), 'success');
    },
    onError,
  });
  const setEnabled = trpc.discord.setEnabled.useMutation({ onSuccess: refresh, onError, onSettled: () => setAskEnable(false) });
  const test = trpc.discord.test.useMutation({ onSuccess: () => toast(t('messaging.testSent'), 'success'), onError });
  const remove = trpc.discord.remove.useMutation({
    onSuccess: () => {
      setAskRemove(false);
      setChannels('');
      refresh();
    },
    onError,
  });

  if (!cfg.data) return null;
  const { enabled, tokenSet, botName, status, inviteUrl, alertPersonId } = cfg.data;

  return (
    <section className="glass-raised panel">
      <h2 className="panel-title" style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
        {enabled && <StatusDot online={status.state === 'connecting' ? undefined : status.state === 'connected'} />}
        {t('messaging.tab.discord')}
      </h2>
      <p className="setting-row__hint" style={{ marginBlockEnd: '0.6rem' }}>{t('messaging.discord.hint')}</p>

      {tokenSet && (
        <div className="setting-row">
          <div className="setting-row__text">
            <div className="setting-row__title">{t('messaging.discord.enable')}</div>
            <div className="setting-row__hint">
              {!enabled
                ? t('messaging.offHint')
                : status.state === 'connected'
                  ? t('messaging.discord.connectedAs', { bot: botName })
                  : status.detail}
            </div>
          </div>
          <Toggle
            checked={enabled}
            disabled={setEnabled.isPending}
            onChange={(v) => (v ? setAskEnable(true) : setEnabled.mutate({ enabled: false }))}
            label={t('messaging.discord.enable')}
          />
        </div>
      )}

      {!tokenSet && (
        <div className="glass-inset panel" style={{ marginBlock: '0.8rem', borderInlineStart: '3px solid var(--color-accent)' }}>
          <div className="setting-row__title">{t('messaging.discord.setupTitle')}</div>
          <ol className="setting-row__hint" style={{ listStyle: 'decimal', paddingInlineStart: '1.2rem' }}>
            <li>{t('messaging.discord.step1')}</li>
            <li>{t('messaging.discord.step2')}</li>
            <li>{t('messaging.discord.step3')}</li>
          </ol>
          <a className="btn btn--sm" href="https://discord.com/developers/applications" target="_blank" rel="noopener noreferrer" style={{ marginBlockStart: '0.5rem' }}>
            <ExternalLink size={14} /> {t('messaging.discord.openPortal')}
          </a>
        </div>
      )}

      <Field label={t('messaging.discord.token')} hint={t('messaging.discord.tokenHint')} style={{ maxInlineSize: '30rem', marginBlockStart: '0.8rem' }}>
        {(id) => (
          <input
            id={id}
            className="input glass-inset"
            type="password"
            autoComplete="off"
            placeholder={tokenSet ? t('messaging.discord.tokenKept') : ''}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        )}
      </Field>

      {tokenSet && (
        <Field label={t('messaging.discord.channels')} hint={t('messaging.discord.channelsHint')} style={{ maxInlineSize: '30rem' }}>
          {(id) => (
            <input id={id} className="input glass-inset" autoComplete="off" value={channels} onChange={(e) => setChannels(e.target.value)} />
          )}
        </Field>
      )}

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBlock: '0.6rem 1rem' }}>
        <button
          className="btn btn--primary"
          disabled={save.isPending || (!tokenSet && !token.trim())}
          onClick={() =>
            save.mutate({
              token: token.trim() || undefined,
              allowedChannels: tokenSet ? channels.split(/[\s,]+/).filter(Boolean) : undefined,
            })
          }
        >
          <Check size={15} /> {save.isPending ? t('messaging.discord.checking') : t('common.save')}
        </button>
        {inviteUrl && (
          <a className="btn" href={inviteUrl} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={14} /> {t('messaging.discord.invite')}
          </a>
        )}
      </div>
      {inviteUrl && <p className="setting-row__hint" style={{ marginBlock: '-0.4rem 1rem' }}>{t('messaging.discord.inviteHint')}</p>}

      {tokenSet && status.problems.length > 0 && (
        <div role="status" className="glass-inset panel" style={{ marginBlockEnd: '0.8rem', borderInlineStart: '3px solid var(--color-accent)' }}>
          <div className="setting-row__title">{t('messaging.discord.problemsTitle')}</div>
          {status.problems.map((p) => (
            <div key={p} className="setting-row__hint">{p}</div>
          ))}
        </div>
      )}

      {tokenSet && (
        <>
          <AlertPerson
            channel="discord"
            value={alertPersonId}
            busy={save.isPending || test.isPending}
            onChange={(id) => save.mutate({ alertPersonId: id })}
            onTest={(personId) => test.mutate({ personId })}
          />
          <button className="btn btn--sm btn--danger" style={{ marginBlockStart: '1rem' }} onClick={() => setAskRemove(true)}>
            {t('messaging.discord.remove')}
          </button>
        </>
      )}

      <ConfirmDialog
        open={askEnable}
        onClose={() => setAskEnable(false)}
        onConfirm={() => setEnabled.mutate({ enabled: true })}
        title={t('messaging.discord.riskTitle')}
        body={t('messaging.riskBody')}
        cost={t('messaging.riskCost')}
        confirmLabel={t('settings.commandsRiskAccept')}
        pending={setEnabled.isPending}
      />
      <ConfirmDialog
        open={askRemove}
        onClose={() => setAskRemove(false)}
        onConfirm={() => remove.mutate()}
        title={t('messaging.discord.removeTitle')}
        body={t('messaging.discord.removeBody')}
        confirmLabel={t('actions.remove')}
        pending={remove.isPending}
      />
    </section>
  );
}
