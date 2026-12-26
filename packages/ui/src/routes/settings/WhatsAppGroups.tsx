// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pencil, RefreshCw } from 'lucide-react';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import type { RouterOutputs } from '../../lib/types';
import { Button, IconButton } from '../../console/Button';
import { Confirm } from '../../console/Dialog';
import { Input } from '../../console/fields';
import { Notice } from '../../console/Notice';
import { Tag } from '../../console/Tag';
import { showToast } from '../../console/Toast';
import { Group, Loaded } from './shared';

/**
 * Approved WhatsApp groups.
 *
 * The approval step is the security model, not a convenience: OpenWA's group list holds
 * EVERY group the linked phone is in, the imam's family chat included, so apps are never
 * shown it. They see only what an admin deliberately approves here.
 *
 * The list is fetched on demand rather than polled: it is a handful of clicks a masjid
 * makes once, and a background poll of someone's entire group membership every minute is
 * both wasteful and slightly grim.
 */
export function WhatsAppGroups({ approved }: { approved: RouterOutputs['whatsapp']['get']['groups'] }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const [browsing, setBrowsing] = useState(false);
  /** The group being renamed, and the text so far. */
  const [renaming, setRenaming] = useState<{ id: string; label: string } | null>(null);
  /** The group renamed last: its pencil takes the focus back when it returns. */
  const renamed = useRef('');
  /** The group a test is pending for: a message to a whole group cannot be unsent. */
  const [confirmTest, setConfirmTest] = useState<{ id: string; label: string } | null>(null);

  // Fetched only while the picker is open.
  const groups = trpc.whatsapp.groups.useQuery(undefined, { enabled: browsing, retry: false });

  const refresh = () => {
    void utils.whatsapp.get.invalidate();
    void utils.whatsapp.groups.invalidate();
  };
  const onError = (e: unknown) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' });
  const approve = trpc.whatsapp.approveGroup.useMutation({ onSuccess: refresh, onError });
  const unapprove = trpc.whatsapp.unapproveGroup.useMutation({ onSuccess: refresh, onError });
  const rename = trpc.whatsapp.renameGroup.useMutation({
    onSuccess: () => {
      setRenaming(null);
      refresh();
    },
    onError,
  });
  const testGroup = trpc.whatsapp.testGroup.useMutation();

  const approvedIds = new Set(approved.map((g) => g.id));

  return (
    <Group title={t('settings.whatsappGroups')}>
      <p className="st-note">{t('settings.whatsappGroupsHint')}</p>

      {approved.length > 0 && (
        <ul className="st-list">
          {approved.map((g) => (
            <li key={g.id}>
              <div className="st-list__text">
                {renaming?.id === g.id ? (
                  <span className="st-acts">
                    <Input
                      autoFocus
                      aria-label={t('settings.whatsappGroupRename')}
                      value={renaming.label}
                      maxLength={80}
                      onChange={(e) => setRenaming({ id: g.id, label: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && renaming.label.trim()) rename.mutate(renaming);
                        if (e.key === 'Escape') setRenaming(null);
                      }}
                    />
                    <Button
                      kind="solid"
                      size="sm"
                      busy={rename.isPending}
                      disabled={!renaming.label.trim()}
                      onClick={() => rename.mutate(renaming)}
                    >
                      {t('common.save')}
                    </Button>
                    <Button kind="quiet" size="sm" onClick={() => setRenaming(null)}>
                      {t('common.cancel')}
                    </Button>
                  </span>
                ) : (
                  <span className="st-acts">
                    <bdi className="st-value">{g.label}</bdi>
                    <IconButton
                      icon={Pencil}
                      label={t('settings.whatsappGroupRename')}
                      autoFocus={renamed.current === g.id}
                      onClick={() => {
                        renamed.current = g.id;
                        setRenaming({ id: g.id, label: g.label });
                      }}
                    />
                  </span>
                )}
                {/* The group's real WhatsApp subject, when the nickname differs, so the
                    admin can tell which group a nickname actually refers to. */}
                {g.name && g.name !== g.label && (
                  <p className="st-note">
                    <bdi>{t('settings.whatsappGroupRealName', { name: g.name })}</bdi>
                  </p>
                )}
                <p className="st-note">
                  {g.participants != null && (
                    <>
                      <bdi>{t('settings.whatsappGroupMembers', { count: g.participants })}</bdi> ·{' '}
                    </>
                  )}
                  {/* The id apps send to. Shown because it is the value that appears in an
                      app's own settings and its logs, and matching it up otherwise means
                      guessing. It is not a secret. */}
                  <code className="st-code" dir="ltr">
                    {g.id}
                  </code>
                </p>
              </div>
              <span className="st-acts">
                <Button size="sm" disabled={testGroup.isPending} onClick={() => setConfirmTest({ id: g.id, label: g.label })}>
                  {t('settings.whatsappGroupTest')}
                </Button>
                <Button kind="quiet" size="sm" disabled={unapprove.isPending} onClick={() => unapprove.mutate({ id: g.id })}>
                  {t('settings.whatsappGroupRemove')}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}

      {/* Confirmed, unlike the test to your own number: everyone in the group receives
          this, and a message cannot be unsent from two hundred phones. */}
      <Confirm
        open={confirmTest !== null}
        onClose={() => setConfirmTest(null)}
        title={t('settings.whatsappGroupTestTitle', { name: confirmTest?.label ?? '' })}
        body={t('settings.whatsappGroupTestBody')}
        action={t('settings.whatsappGroupTestConfirm')}
        onConfirm={async () => {
          if (!confirmTest) return;
          await testGroup.mutateAsync({ id: confirmTest.id });
          showToast(t('settings.whatsappGroupTestSent'));
        }}
      />

      {/* One button for both, so opening or closing the list keeps the focus on it. */}
      <Button className="st-gap" kind={browsing ? 'quiet' : 'outline'} icon={browsing ? undefined : RefreshCw} onClick={() => setBrowsing(!browsing)}>
        {browsing ? t('common.close') : t('settings.whatsappGroupsFind')}
      </Button>
      {browsing && (
        <>
          {/* Both warnings are real, non-obvious, and cheaper to read than to discover:
              a WhatsApp group shows every member's number to every other member, and a
              group that is not announcement-only lets 200 people reply to a notice. */}
          <Notice tone="warn">{t('settings.whatsappGroupsWarning')}</Notice>
          <Loaded query={groups} rows={4}>
            {(found) =>
              found.length === 0 ? (
                <p className="st-note">{t('settings.whatsappGroupsNone')}</p>
              ) : (
                <ul className="st-list">
                  {found.map((g) => (
                    <li key={g.id}>
                      <div className="st-list__text">
                        <span className="st-acts">
                          <bdi className="st-value">{g.name}</bdi>
                          {g.community && <Tag>{t('settings.whatsappGroupCommunity')}</Tag>}
                        </span>
                        <p className="st-note">
                          {[
                            g.participants != null && t('settings.whatsappGroupMembers', { count: g.participants }),
                            // Posting into an announcement-only group requires being an admin
                            // of it, and that is not something we can fix from here.
                            g.isAdmin === false && t('settings.whatsappGroupNotAdmin'),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        disabled={approve.isPending || approvedIds.has(g.id)}
                        onClick={() => approve.mutate({ id: g.id, label: g.name, participants: g.participants, name: g.name })}
                      >
                        {approvedIds.has(g.id) ? t('settings.whatsappGroupApproved') : t('settings.whatsappGroupApprove')}
                      </Button>
                    </li>
                  ))}
                </ul>
              )
            }
          </Loaded>
        </>
      )}
    </Group>
  );
}
