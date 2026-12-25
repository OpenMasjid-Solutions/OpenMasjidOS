// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Download } from 'lucide-react';
import { trpc } from '../../lib/trpc';
import type { RouterOutputs } from '../../lib/types';
import { Toggle } from '../../components/Toggle';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { CheckboxField } from '../../components/CheckboxField';
import { useToast } from '../../components/ToastProvider';
import { formatBytes, percent } from '../../lib/format';
import { errorText } from '../../lib/errors';
import { StatusDot, Field } from './shared';

type LlmId = RouterOutputs['ai']['status']['config']['model'];

/** Settings → Messaging → AI assistant: a language model on this machine that understands
 *  plain English and, optionally, voice notes. Everything stays off, and nothing is on the
 *  machine, until it is set up here. */
export function AssistantPanel() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const utils = trpc.useUtils();
  const status = trpc.ai.status.useQuery(undefined, {
    refetchInterval: (q) => (q.state.data?.setUp.state === 'running' ? 1_500 : 15_000),
  });
  const [choice, setChoice] = useState<LlmId | null>(null);
  const [voice, setVoice] = useState(false);
  const [askRemove, setAskRemove] = useState(false);
  const [words, setWords] = useState('');

  const refresh = () => void utils.ai.status.invalidate();
  const onError = (e: unknown) => toast(errorText(e, t('errors.generic')), 'error');
  const setUp = trpc.ai.setUp.useMutation({ onSuccess: refresh, onError });
  const cancel = trpc.ai.cancelSetUp.useMutation({ onSuccess: refresh, onError });
  const save = trpc.ai.save.useMutation({ onSuccess: refresh, onError });
  const remove = trpc.ai.remove.useMutation({ onSuccess: () => (setAskRemove(false), refresh()), onError });
  const tryIt = trpc.ai.tryIt.useMutation({ onError });

  const s = status.data;
  // Start on what suits this machine, once, and then leave the choice alone.
  useEffect(() => {
    if (!s || choice) return;
    setChoice(s.models.some((m) => m.id === s.config.model && m.ready) ? s.config.model : (s.recommended.id ?? s.config.model));
    setVoice(s.config.voice);
  }, [s, choice]);

  if (!s || !choice) return null;
  const { config, hardware, recommended } = s;
  const llms = s.models.filter((m) => m.engine === 'llm');
  const whisper = s.models.find((m) => m.engine === 'whisper');
  const chosen = llms.find((m) => m.id === choice);
  const running = s.setUp.state === 'running';
  const needed = (chosen?.downloadBytes ?? 0) + (voice ? (whisper?.downloadBytes ?? 0) : 0);

  return (
    <section className="glass-raised panel">
      <h2 className="panel-title" style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
        {config.enabled && <StatusDot online={s.plainEnglishOn} />} {t('messaging.tab.assistant')}
      </h2>
      <p className="setting-row__hint" style={{ marginBlockEnd: '0.6rem' }}>{t('messaging.assistant.hint')}</p>

      {s.unavailable ? (
        <div className="glass-inset panel" style={{ borderInlineStart: '3px solid var(--color-accent)' }}>
          <div className="setting-row__title">{t('messaging.assistant.unavailable')}</div>
          <div className="setting-row__hint">{s.unavailable}</div>
        </div>
      ) : (
        <>
          <p className="setting-row__hint">
            {t('messaging.assistant.machine', { total: formatBytes(hardware.totalRam), free: formatBytes(hardware.freeRam) })}
            {hardware.freeDisk !== null && ` ${t('messaging.assistant.disk', { free: formatBytes(hardware.freeDisk) })}`}
          </p>

          <h3 className="setting-row__title" style={{ marginBlockStart: '1rem' }}>{t('messaging.assistant.model')}</h3>
          <div role="radiogroup" aria-label={t('messaging.assistant.model')} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '0.5rem', marginBlock: '0.4rem 0.8rem' }}>
            {llms.map((m) => (
              <label key={m.id} className="glass-inset panel model-choice" data-checked={choice === m.id ? '' : undefined}>
                <input type="radio" name="ai-model" checked={choice === m.id} disabled={running} onChange={() => setChoice(m.id as LlmId)} />
                <span style={{ minInlineSize: 0 }}>
                  <span className="setting-row__title">
                    {m.name}
                    {recommended.id === m.id && <span className="tag tag--official" style={{ marginInlineStart: '0.5rem' }}>{t('messaging.assistant.recommended')}</span>}
                    {m.ready && <span className="tag" style={{ marginInlineStart: '0.5rem' }}>{t('messaging.assistant.here')}</span>}
                  </span>
                  <span className="setting-row__hint" style={{ display: 'block' }}>
                    {t('messaging.assistant.size', { disk: formatBytes(m.diskBytes), ram: formatBytes(m.ramBytes), licence: m.licence })}
                  </span>
                  {recommended.id === m.id && <span className="setting-row__hint" style={{ display: 'block' }}>{recommended.reason}</span>}
                  {m.warning && <Warning>{m.warning}</Warning>}
                </span>
              </label>
            ))}
          </div>
          {recommended.id === null && <Warning>{recommended.reason}</Warning>}

          {whisper && (
            <CheckboxField checked={voice} onChange={setVoice} disabled={running || !s.voiceSupported} align="start">
              <span>
                {t('messaging.assistant.voiceToo')}
                <span className="hint" style={{ display: 'block' }}>
                  {t('messaging.assistant.size', { disk: formatBytes(whisper.diskBytes), ram: formatBytes(whisper.ramBytes), licence: whisper.licence })}
                </span>
                {whisper.warning && <Warning>{whisper.warning}</Warning>}
              </span>
            </CheckboxField>
          )}

          {running ? (
            <div style={{ marginBlock: '0.9rem' }}>
              <div className="setting-row__hint">{s.setUp.message}</div>
              {s.setUp.totalBytes > 0 && (
                <>
                  <div
                    className="gauge-track"
                    role="progressbar"
                    aria-label={t('messaging.assistant.downloading')}
                    aria-valuenow={percent(s.setUp.receivedBytes, s.setUp.totalBytes)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    style={{ maxInlineSize: '30rem', marginBlock: '0.4rem' }}
                  >
                    <div className="gauge-fill" style={{ inlineSize: `${percent(s.setUp.receivedBytes, s.setUp.totalBytes)}%` }} />
                  </div>
                  <div className="setting-row__hint">
                    {t('messaging.assistant.progress', {
                      done: formatBytes(s.setUp.receivedBytes),
                      total: formatBytes(s.setUp.totalBytes),
                      percent: percent(s.setUp.receivedBytes, s.setUp.totalBytes),
                    })}
                  </div>
                </>
              )}
              <button className="btn btn--sm" disabled={cancel.isPending} onClick={() => cancel.mutate()}>{t('common.cancel')}</button>
            </div>
          ) : (
            needed > 0 && (
              <div style={{ marginBlock: '0.9rem' }}>
                {s.setUp.state === 'failed' && <Warning>{s.setUp.message}</Warning>}
                <button className="btn btn--primary" disabled={setUp.isPending} onClick={() => setUp.mutate({ model: choice, voice })}>
                  <Download size={15} /> {t('messaging.assistant.setUp', { size: formatBytes(needed) })}
                </button>
              </div>
            )
          )}
          {!running && needed === 0 && (choice !== config.model || voice !== config.voice) && (
            <button className="btn btn--primary" style={{ marginBlock: '0.9rem' }} disabled={save.isPending} onClick={() => save.mutate({ model: choice, voice })}>
              <Check size={15} /> {t('messaging.assistant.use')}
            </button>
          )}

          {(s.models.some((m) => m.downloaded) || config.enabled) && (
            <>
              <Row
                title={t('messaging.assistant.enable')}
                hint={t('messaging.assistant.enableHint')}
                checked={config.enabled}
                disabled={save.isPending || running}
                onChange={(enabled) => save.mutate({ enabled })}
              />
              <Row
                title={t('messaging.assistant.voice')}
                hint={t('messaging.assistant.voiceHint')}
                checked={config.voice}
                disabled={save.isPending || running || !config.enabled || !whisper?.ready}
                onChange={(v) => {
                  setVoice(v);
                  save.mutate({ voice: v });
                }}
              />
              <Row
                title={t('messaging.assistant.confirmReadOnly')}
                hint={t('messaging.assistant.confirmReadOnlyHint')}
                checked={config.confirmReadOnly}
                disabled={save.isPending || !config.enabled}
                onChange={(confirmReadOnly) => save.mutate({ confirmReadOnly })}
              />
            </>
          )}

          {s.plainEnglishOn && (
            <form
              style={{ marginBlockStart: '0.8rem' }}
              onSubmit={(e) => {
                e.preventDefault();
                if (words.trim()) tryIt.mutate({ text: words.trim() });
              }}
            >
              <Field label={t('messaging.assistant.try')} hint={t('messaging.assistant.tryHint')} style={{ maxInlineSize: '34rem' }}>
                {(id) => (
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <input
                      id={id}
                      className="input glass-inset"
                      style={{ flex: '1 1 14rem' }}
                      maxLength={512}
                      placeholder={t('messaging.assistant.tryPlaceholder')}
                      value={words}
                      onChange={(e) => setWords(e.target.value)}
                    />
                    <button className="btn" type="submit" disabled={tryIt.isPending || !words.trim()}>
                      {tryIt.isPending ? t('messaging.assistant.thinking') : t('messaging.assistant.tryButton')}
                    </button>
                  </div>
                )}
              </Field>
              {tryIt.data && !tryIt.isPending && (
                <p className="setting-row__hint" role="status">
                  {tryIt.data.kind === 'command'
                    ? t('messaging.assistant.wouldRun', { command: tryIt.data.command })
                    : tryIt.data.kind === 'clarify'
                      ? t('messaging.assistant.wouldAsk', { question: tryIt.data.question })
                      : t('messaging.assistant.wouldIgnore')}
                </p>
              )}
            </form>
          )}
        </>
      )}

      {s.anythingHere && (
        <button className="btn btn--sm btn--danger" style={{ marginBlockStart: '1rem' }} disabled={running} onClick={() => setAskRemove(true)}>
          {t('messaging.assistant.remove')}
        </button>
      )}
      <ConfirmDialog
        open={askRemove}
        onClose={() => setAskRemove(false)}
        onConfirm={() => remove.mutate()}
        title={t('messaging.assistant.removeTitle')}
        body={t('messaging.assistant.removeBody')}
        confirmLabel={t('actions.remove')}
        pending={remove.isPending}
      />
    </section>
  );
}

function Warning({ children }: { children: string }) {
  return (
    // The gold is a border, not the ink: as text it is too pale to read in the light theme.
    <span className="setting-row__hint" style={{ display: 'block', color: 'var(--color-ink)', borderInlineStart: '3px solid var(--color-gold)', paddingInlineStart: '0.5rem' }}>
      {children}
    </span>
  );
}

function Row({
  title,
  hint,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="setting-row">
      <div className="setting-row__text">
        <div className="setting-row__title">{title}</div>
        <div className="setting-row__hint">{hint}</div>
      </div>
      <Toggle checked={checked} disabled={disabled} onChange={onChange} label={title} />
    </div>
  );
}
