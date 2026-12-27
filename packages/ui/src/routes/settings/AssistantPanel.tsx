// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import { formatBytes, percent } from '../../lib/format';
import type { RouterOutputs } from '../../lib/types';
import { Badge } from '../../console/Badge';
import { Button } from '../../console/Button';
import { Confirm } from '../../console/Dialog';
import { Checkbox, Input } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { Notice } from '../../console/Notice';
import { StatusDot } from '../../console/StatusDot';
import { showToast } from '../../console/Toast';
import { Toggle } from '../../console/Toggle';
import { Group, Loaded, Row, useCommandPrefix } from './shared';

type Status = RouterOutputs['ai']['status'];
type LlmId = Status['config']['model'];

/** Settings → Messaging → AI assistant: a language model on this machine that understands
 *  plain English and, optionally, voice notes. Everything stays off, and nothing is on the
 *  machine, until somebody has read what it costs and said yes. */
export function AssistantPanel() {
  const status = trpc.ai.status.useQuery(undefined, {
    refetchInterval: (q) => (q.state.data?.setUp.state === 'running' ? 1_500 : 15_000),
  });
  return <Loaded query={status}>{(s) => <Assistant s={s} />}</Loaded>;
}

function Assistant({ s }: { s: Status }) {
  const { t } = useTranslation();
  const prefix = useCommandPrefix();
  const utils = trpc.useUtils();
  const { config, hardware, recommended } = s;
  // Starts on what suits this machine, once, and then the choice is left alone.
  const [choice, setChoice] = useState<LlmId>(() =>
    s.models.some((m) => m.id === config.model && m.ready) ? config.model : (recommended.id ?? config.model),
  );
  const [voice, setVoice] = useState(config.voice);
  /** What the warning is being shown for. Both of these go through it, and nothing else does either. */
  const [asking, setAsking] = useState<'setUp' | 'enable' | null>(null);
  const [askRemove, setAskRemove] = useState(false);
  const [words, setWords] = useState('');

  const refresh = () => utils.ai.status.invalidate();
  const onError = (e: unknown) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' });
  const setUp = trpc.ai.setUp.useMutation({ onSuccess: refresh });
  const cancel = trpc.ai.cancelSetUp.useMutation({ onSuccess: refresh, onError });
  const save = trpc.ai.save.useMutation({ onSuccess: refresh });
  const remove = trpc.ai.remove.useMutation({ onSuccess: refresh });
  const tryIt = trpc.ai.tryIt.useMutation({ onError });

  const llms = s.models.filter((m) => m.engine === 'llm');
  const whisper = s.models.find((m) => m.engine === 'whisper');
  const running = s.setUp.state === 'running';
  const total = (of: 'downloadBytes' | 'diskBytes' | 'ramBytes', id: LlmId, withVoice: boolean) =>
    s.models.reduce((n, m) => n + (m.id === id || (withVoice && m.id === whisper?.id) ? m[of] : 0), 0);
  const needed = total('downloadBytes', choice, voice);
  const changed = choice !== config.model || voice !== config.voice;
  // The switch turns on what is chosen below, once all of that is here, and otherwise what was set up.
  const use = asking === 'enable' && needed > 0 ? { model: config.model, voice: config.voice } : { model: choice, voice };
  const size = (m: Status['models'][number]) =>
    t('messaging.assistant.size', { disk: formatBytes(m.diskBytes), ram: formatBytes(m.ramBytes), licence: m.licence });

  return (
    <>
      <Group title={t('messaging.tab.assistant')}>
        <p className="st-note">{t('messaging.assistant.hint')}</p>
        <Notice tone="warn">
          <p className="st-strong">{t('messaging.assistant.optionalTitle')}</p>
          <p>{t('messaging.assistant.optional', { prefix })}</p>
        </Notice>
        {s.unavailable && (
          <Notice tone="bad">
            <p className="st-strong">{t('messaging.assistant.unavailable')}</p>
            <p>{s.unavailable}</p>
          </Notice>
        )}
        <Row
          label={t('messaging.assistant.machineName')}
          hint={hardware.freeDisk !== null && t('messaging.assistant.disk', { free: formatBytes(hardware.freeDisk) })}
        >
          <span className="st-value">
            {t('messaging.assistant.machine', { total: formatBytes(hardware.totalRam), free: formatBytes(hardware.freeRam) })}
          </span>
        </Row>
        {(config.enabled || (!s.unavailable && s.models.some((m) => m.downloaded))) && (
          <Row label={t('messaging.assistant.enable')} hint={t('messaging.assistant.enableHint', { prefix })}>
            <Toggle
              checked={config.enabled}
              disabled={running}
              onChange={(on) => (on ? setAsking('enable') : save.mutateAsync({ enabled: false }))}
              label={t('messaging.assistant.enable')}
            />
            <StatusDot
              showLabel
              status={!config.enabled ? 'idle' : s.plainEnglishOn ? 'ok' : 'attention'}
              label={!config.enabled ? t('console.settings.off') : s.plainEnglishOn ? t('console.settings.on') : t('console.alerts.notWorking')}
            />
          </Row>
        )}
      </Group>

      {!s.unavailable && (
        <Group title={t('messaging.assistant.model')}>
          <Row label={t('messaging.assistant.modelName')} hint={recommended.id === null && <span className="st-warn">{recommended.reason}</span>}>
            <div role="radiogroup" aria-label={t('messaging.assistant.model')} className="st-choices">
              {llms.map((m) => (
                <label key={m.id} className="c-check">
                  <input
                    type="radio"
                    name="ai-model"
                    checked={choice === m.id}
                    disabled={running}
                    onChange={() => setChoice(m.id as LlmId)}
                  />
                  <span>
                    <span className="st-acts">
                      {m.name}
                      {recommended.id === m.id && <Badge tone="accent">{t('messaging.assistant.recommended')}</Badge>}
                      {m.id === 'qwen3-4b' && <Badge tone="warn">{t('messaging.assistant.heavier')}</Badge>}
                      {m.ready && <Badge>{t('messaging.assistant.here')}</Badge>}
                    </span>
                    <span className="st-note">{size(m)}</span>
                    {recommended.id === m.id && <span className="st-note">{recommended.reason}</span>}
                    {m.warning && <span className="st-note st-warn">{m.warning}</span>}
                  </span>
                </label>
              ))}
            </div>
          </Row>
          {/* Once it is on this machine and the assistant is on, voice notes have a switch of their own below. */}
          {whisper && !(config.enabled && whisper.ready) && (
            <Row label={t('messaging.assistant.voiceName')} hint={t('messaging.assistant.voiceWhere')}>
              <Checkbox
                checked={voice}
                onChange={setVoice}
                disabled={running || !s.voiceSupported}
                label={
                  <>
                    {t('messaging.assistant.voiceToo')}
                    <span className="st-note">{size(whisper)}</span>
                    {whisper.warning && <span className="st-note st-warn">{whisper.warning}</span>}
                  </>
                }
              />
            </Row>
          )}
          {running ? (
            <Row label={t('messaging.assistant.settingUp')}>
              <div className="st-line">
                <p className="st-value">{s.setUp.message}</p>
                {s.setUp.totalBytes > 0 && (
                  <>
                    <progress
                      className="st-progress"
                      aria-label={t('messaging.assistant.downloading')}
                      max={100}
                      value={percent(s.setUp.receivedBytes, s.setUp.totalBytes)}
                    />
                    <p className="st-note">
                      {t('messaging.assistant.progress', {
                        done: formatBytes(s.setUp.receivedBytes),
                        total: formatBytes(s.setUp.totalBytes),
                        percent: percent(s.setUp.receivedBytes, s.setUp.totalBytes),
                      })}
                    </p>
                  </>
                )}
              </div>
              <Button busy={cancel.isPending} onClick={() => cancel.mutate()}>
                {t('common.cancel')}
              </Button>
            </Row>
          ) : (
            (needed > 0 || (config.enabled && changed)) && (
              <Row label="">
                {s.setUp.state === 'failed' && <Notice tone="bad">{s.setUp.message}</Notice>}
                {needed > 0 ? (
                  <Button icon={Download} onClick={() => setAsking('setUp')}>
                    {t('messaging.assistant.setUp', { size: formatBytes(needed) })}
                  </Button>
                ) : (
                  <Button busy={save.isPending} onClick={() => save.mutate({ model: choice, voice }, { onError })}>
                    {t('messaging.assistant.use')}
                  </Button>
                )}
              </Row>
            )
          )}
          {/* Always here, so that a screen reader says it when it comes. */}
          <p role="status" className="st-note">
            {s.setUp.state === 'done' && !config.enabled && s.setUp.message}
          </p>
        </Group>
      )}

      {!s.unavailable && config.enabled && (
        <Group title={t('messaging.assistant.options')}>
          {whisper?.ready && (
            <Row
              label={t('messaging.assistant.voiceName')}
              hint={
                <>
                  <p>{t('messaging.assistant.voiceHint')}</p>
                  <p>{t('messaging.assistant.voiceWhere')}</p>
                </>
              }
            >
              <Toggle
                checked={config.voice}
                disabled={running}
                onChange={async (v) => {
                  await save.mutateAsync({ voice: v });
                  setVoice(v);
                }}
                label={t('messaging.assistant.voice')}
              />
            </Row>
          )}
          <Row label={t('messaging.assistant.confirmReadOnly')} hint={t('messaging.assistant.confirmReadOnlyHint')}>
            <Toggle
              checked={config.confirmReadOnly}
              onChange={(confirmReadOnly) => save.mutateAsync({ confirmReadOnly })}
              label={t('messaging.assistant.confirmReadOnly')}
            />
          </Row>
          {s.plainEnglishOn && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (words.trim() && !tryIt.isPending) tryIt.mutate({ text: words.trim() });
              }}
            >
              <FormRow label={t('messaging.assistant.try')} hint={t('messaging.assistant.tryHint')}>
                <Input
                  maxLength={512}
                  placeholder={t('messaging.assistant.tryPlaceholder')}
                  value={words}
                  onChange={(e) => setWords(e.target.value)}
                />
                <Button type="submit" busy={tryIt.isPending} disabled={!words.trim()}>
                  {t('messaging.assistant.tryButton')}
                </Button>
              </FormRow>
              <Row label="">
                <p role="status" className="st-value">
                  {tryIt.isPending
                    ? t('messaging.assistant.thinking')
                    : tryIt.data &&
                      (tryIt.data.kind === 'command'
                        ? t('messaging.assistant.wouldRun', { command: tryIt.data.command })
                        : tryIt.data.kind === 'clarify'
                          ? t('messaging.assistant.wouldAsk', { question: tryIt.data.question })
                          : t('messaging.assistant.wouldIgnore'))}
                </p>
              </Row>
            </form>
          )}
        </Group>
      )}

      {s.anythingHere && (
        <div className="st-group">
          <Row label="">
            <Button kind="danger" disabled={running} onClick={() => setAskRemove(true)}>
              {t('messaging.assistant.remove')}
            </Button>
          </Row>
        </div>
      )}

      {/* Both ways to spend this machine's memory and disk ask here first, and the server
          refuses either without `accepted` (core trpc/routers/ai.ts). */}
      <Confirm
        open={asking !== null}
        onClose={() => setAsking(null)}
        title={t('messaging.assistant.heavyTitle')}
        body={
          <div className="st-stack">
            <p>{t('messaging.assistant.heavyBody', { prefix })}</p>
            <p>{t('messaging.assistant.heavyCost', { ram: formatBytes(total('ramBytes', use.model, use.voice)), disk: formatBytes(total('diskBytes', use.model, use.voice)) })}</p>
            {s.anythingHere && asking === 'setUp' && <p>{t('messaging.assistant.heavyStays')}</p>}
            <p>{t('messaging.assistant.heavyAfter')}</p>
          </div>
        }
        action={asking === 'enable' ? t('messaging.assistant.heavyEnable') : t('messaging.assistant.heavySetUp', { size: formatBytes(needed) })}
        onConfirm={() =>
          asking === 'enable'
            ? save.mutateAsync({ ...use, enabled: true, accepted: true })
            : setUp.mutateAsync({ ...use, accepted: true })
        }
      />
      <Confirm
        open={askRemove}
        onClose={() => setAskRemove(false)}
        title={t('messaging.assistant.removeTitle')}
        body={t('messaging.assistant.removeBody', { prefix })}
        action={t('actions.remove')}
        danger
        onConfirm={() => remove.mutateAsync()}
      />
    </>
  );
}
