// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * One file, in the Files page's panel: a picture, a film or a sound as it is, or text to
 * read and change. Saving is guarded server-side.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import { trpc } from '../lib/trpc';
import { errorText } from '../lib/errors';
import { filesRawUrl, filesDownloadUrl, fileKind } from '../lib/files';
import { TextArea } from '../console/fields';
import { Notice } from '../console/Notice';
import { SaveBar } from '../console/SaveBar';
import { Skeleton } from '../console/Skeleton';
import { showToast } from '../console/Toast';

export function FileViewer({
  path,
  name,
  onDirty,
}: {
  path: string;
  name: string;
  /** Told when there is text here that has not been saved, and when there no longer is. */
  onDirty: (dirty: boolean) => void;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const kind = fileKind(name);
  const media = { className: 'files-media', src: filesRawUrl(path), onError: () => setFailed(true) };
  return (
    <>
      <p>
        <a className="c-btn" href={filesDownloadUrl(path)} download>
          <span className="c-btn__body">
            <Download className="c-icon" aria-hidden />
            {t('files.download')}
          </span>
        </a>
      </p>
      {kind === 'text' ? (
        <TextEditor path={path} name={name} onDirty={onDirty} />
      ) : failed ? (
        <Notice tone="bad">{t('console.files.cantShow')}</Notice>
      ) : kind === 'image' ? (
        <img {...media} alt={name} />
      ) : kind === 'video' ? (
        // eslint-disable-next-line jsx-a11y/media-has-caption -- user media, no captions available
        <video {...media} controls />
      ) : (
        // eslint-disable-next-line jsx-a11y/media-has-caption -- user media, no captions available
        <audio {...media} controls />
      )}
    </>
  );
}

function TextEditor({ path, name, onDirty }: { path: string; name: string; onDirty: (dirty: boolean) => void }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const read = trpc.files.read.useQuery({ path }, { retry: false });
  const [draft, setDraft] = useState<string | null>(null);
  const dirty = draft !== null && draft !== read.data?.content;

  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);

  const write = trpc.files.write.useMutation({
    onSuccess: (_r, vars) => {
      // The cached copy is what this editor opens with next time: left alone, reopening
      // the file showed the old text, and saving again put it back over this save.
      utils.files.read.setData({ path: vars.path }, (old) => (old ? { ...old, content: vars.content } : old));
      void utils.files.list.invalidate();
      showToast(t('files.saved'));
    },
    onError: (e) => showToast(errorText(e, t('files.genericError')), { tone: 'bad' }),
  });

  if (read.isLoading) return <Skeleton rows={6} />;
  // With the text already here, a later read that failed must not take what was typed with it.
  if (read.error && !read.data) return <Notice tone="bad">{errorText(read.error, t('files.genericError'))}</Notice>;
  return (
    <>
      <TextArea
        className="store-code files-text"
        aria-label={t('console.files.textOf', { name })}
        dir="auto"
        spellCheck={false}
        value={draft ?? read.data?.content ?? ''}
        onChange={(e) => setDraft(e.target.value)}
      />
      <SaveBar
        dirty={dirty}
        saving={write.isPending}
        onSave={() => draft !== null && write.mutate({ path, content: draft })}
        onUndo={() => setDraft(null)}
      />
    </>
  );
}
