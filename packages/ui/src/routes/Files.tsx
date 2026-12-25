// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * File explorer: browse the data directory (sandboxed server-side), with new
 * folder, upload, download, rename, and delete. Glass-styled, RTL-safe.
 */
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Folder,
  File as FileIcon,
  FolderPlus,
  Upload,
  Download,
  Pencil,
  Trash2,
  ChevronRight,
  Home,
  Check,
  X,
  Lock,
} from 'lucide-react';
import { trpc } from '../lib/trpc';
import { errorText } from '../lib/errors';
import { filesDownloadUrl, uploadFile, joinPath, fileKind, FileTaken, TooBigFromOutside } from '../lib/files';
import { formatBytes } from '../lib/format';
import { Page } from '../components/Page';
import { Modal } from '../components/Modal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { FileViewer } from '../components/FileViewer';
import { useWindows } from '../components/Windows';
import { useToast } from '../components/ToastProvider';

export function Files() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const utils = trpc.useUtils();
  const windows = useWindows();

  const [path, setPath] = useState('/');
  const [busy, setBusy] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  /** An upload waiting to hear whether it may replace the file already there. */
  const [replacing, setReplacing] = useState<{ name: string; answer: (yes: boolean) => void } | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const list = trpc.files.list.useQuery({ path });
  const refresh = () => utils.files.list.invalidate();

  const mkdir = trpc.files.mkdir.useMutation({
    onSuccess: () => { setNewFolderOpen(false); setNewFolderName(''); refresh(); },
    onError: (e) => toast(errorText(e, t('files.genericError')), 'error'),
  });
  const rename = trpc.files.rename.useMutation({
    onSuccess: () => { setRenaming(null); refresh(); },
    onError: (e) => toast(errorText(e, t('files.genericError')), 'error'),
  });
  const remove = trpc.files.remove.useMutation({
    onSuccess: () => { setConfirmDelete(null); refresh(); },
    onError: (e) => toast(errorText(e, t('files.genericError')), 'error'),
  });

  async function onUpload(files: FileList | null) {
    if (!files || files.length === 0) return;
    setBusy(true);
    const mayReplace = async (name: string) => {
      const yes = await new Promise<boolean>((answer) => setReplacing({ name, answer }));
      setReplacing(null);
      return yes;
    };
    try {
      // Asked before anything is sent, from a fresh listing: a large file refused at the end
      // would have to be sent twice. The server refuses a taken name whatever this finds.
      const { entries } = await utils.files.list.fetch({ path }, { staleTime: 0 });
      const taken = new Set(entries.filter((e) => !e.isDir).map((e) => e.name));
      for (const f of Array.from(files)) {
        const replace = taken.has(f.name);
        if (replace && !(await mayReplace(f.name))) continue;
        try {
          await uploadFile(path, f, replace);
        } catch (e) {
          // It appeared there in the meantime.
          if (!(e instanceof FileTaken)) throw e;
          if (await mayReplace(f.name)) await uploadFile(path, f, true);
        }
        refresh();
      }
    } catch (e) {
      toast(e instanceof TooBigFromOutside ? t('files.tooBigRemote') : errorText(e, t('files.uploadError')), 'error');
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  function openEntry(entry: { name: string; isDir: boolean }) {
    if (entry.isDir) {
      setPath(joinPath(path, entry.name));
      return;
    }
    const full = joinPath(path, entry.name);
    const kind = fileKind(entry.name);
    windows.open({
      title: entry.name,
      dedupeKey: `file:${full}`,
      wide: kind !== 'audio',
      icon: <FileIcon size={15} />,
      node: <FileViewer path={full} name={entry.name} kind={kind} />,
    });
  }

  const segments = path === '/' ? [] : path.replace(/^\//, '').split('/');
  const crumbPath = (i: number) => '/' + segments.slice(0, i + 1).join('/');

  return (
    <Page>
      <header className="page-head">
        <h1 className="page-title">{t('files.title')}</h1>
        <p className="page-sub">{t('files.subtitle')}</p>
      </header>

      {/* Breadcrumbs */}
      <nav className="breadcrumbs" aria-label={t('files.breadcrumbs')}>
        <button className="crumb" onClick={() => setPath('/')} aria-label={t('files.home')}>
          <Home size={15} />
        </button>
        {segments.map((seg, i) => (
          <span key={i} style={{ display: 'inline-flex', alignItems: 'center' }}>
            <ChevronRight size={14} className="crumb-sep flip-rtl" />
            <button className="crumb" onClick={() => setPath(crumbPath(i))}>{seg}</button>
          </span>
        ))}
      </nav>

      {/* Toolbar */}
      <div style={{ display: 'flex', gap: '0.5rem', margin: '0.5rem 0 1rem' }}>
        <button className="btn btn--sm" onClick={() => setNewFolderOpen(true)}>
          <FolderPlus size={15} /> {t('files.newFolder')}
        </button>
        <button className="btn btn--sm btn--primary" disabled={busy} onClick={() => fileInput.current?.click()}>
          <Upload size={15} /> {busy ? t('files.uploading') : t('files.upload')}
        </button>
        <input ref={fileInput} type="file" multiple className="visually-hidden" onChange={(e) => onUpload(e.target.files)} />
      </div>

      <div
        className={`glass panel${dragActive ? ' drop-active' : ''}`}
        style={{ padding: 0, overflow: 'hidden', position: 'relative' }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            setDragActive(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragActive(false);
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setDragActive(false);
          void onUpload(e.dataTransfer.files);
        }}
      >
        {dragActive && (
          <div className="drop-overlay">
            <Upload size={28} />
            <span>{t('files.dropHint')}</span>
          </div>
        )}
        {list.isLoading ? (
          <div style={{ padding: '1rem' }}>
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="skeleton" style={{ height: 40, marginBottom: 8 }} />
            ))}
          </div>
        ) : list.error ? (
          <div className="empty-state"><p>{t('files.loadError')}</p></div>
        ) : (list.data?.entries.length ?? 0) === 0 ? (
          <div className="empty-state"><p>{t('files.empty')}</p></div>
        ) : (
          <ul className="file-list">
            {list.data!.entries.map((entry) => (
              <li key={entry.name} className="file-row">
                {/* The rename editor is a SIBLING of the open-button, never a child of
                    it. An <input> and two <button>s nested inside a <button> is invalid
                    HTML, and browsers do not reliably focus interactive content inside a
                    button — so the confirm and cancel controls could not be reached by
                    keyboard at all, and the whole row was one big click target that
                    swallowed clicks meant for the text field. */}
                {renaming === entry.name ? (
                  <div className="file-main" style={{ display: 'flex', gap: '0.3rem', alignItems: 'center' }}>
                    <span className="file-icon">
                      {entry.isDir ? <Folder size={18} /> : <FileIcon size={18} />}
                    </span>
                    <input
                      className="input glass-inset"
                      style={{ padding: '0.2rem 0.4rem', width: '12rem' }}
                      value={renameValue}
                      autoFocus
                      onChange={(e) => setRenameValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') rename.mutate({ path: joinPath(path, entry.name), name: renameValue });
                        if (e.key === 'Escape') setRenaming(null);
                      }}
                    />
                    <button
                      className="icon-btn"
                      type="button"
                      aria-label={t('files.renameConfirm')}
                      onClick={() => rename.mutate({ path: joinPath(path, entry.name), name: renameValue })}
                    >
                      <Check size={15} />
                    </button>
                    <button
                      className="icon-btn"
                      type="button"
                      aria-label={t('files.renameCancel')}
                      onClick={() => setRenaming(null)}
                    >
                      <X size={15} />
                    </button>
                  </div>
                ) : (
                  <button
                    className="file-main"
                    type="button"
                    onClick={() => openEntry(entry)}
                    disabled={entry.protected}
                    title={entry.protected ? t('files.protectedHint') : undefined}
                    style={{ cursor: entry.protected ? 'not-allowed' : 'pointer', opacity: entry.protected ? 0.6 : 1 }}
                  >
                    <span className="file-icon">
                      {/* OpenMasjidOS's own settings, keys and per-app compose files. Shown
                          as locked rather than hidden — a volunteer should be able to see
                          that the platform's data lives here — but not opened or changed. */}
                      {entry.protected ? <Lock size={18} /> : entry.isDir ? <Folder size={18} /> : <FileIcon size={18} />}
                    </span>
                    <span className="file-name">{entry.name}</span>
                  </button>
                )}

                <span className="file-size">{entry.isDir ? '—' : formatBytes(entry.size)}</span>

                <span className="file-actions">
                  {entry.protected ? (
                    // No download / rename / delete on platform state. The server
                    // refuses all three anyway; offering buttons that always fail
                    // would just look broken.
                    <span className="setting-row__hint" style={{ fontSize: '0.8em' }}>{t('files.protectedTag')}</span>
                  ) : (
                    <>
                      {!entry.isDir && (
                        <a className="icon-btn" href={filesDownloadUrl(joinPath(path, entry.name))} aria-label={t('files.download')}>
                          <Download size={16} />
                        </a>
                      )}
                      <button className="icon-btn" aria-label={t('files.rename')} onClick={() => { setRenaming(entry.name); setRenameValue(entry.name); }}>
                        <Pencil size={16} />
                      </button>
                      <button className="icon-btn" aria-label={t('files.delete')} style={{ color: 'var(--color-danger)' }} onClick={() => setConfirmDelete(entry.name)}>
                        <Trash2 size={16} />
                      </button>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <Modal open={newFolderOpen} onClose={() => setNewFolderOpen(false)} title={t('files.newFolder')}>
        <input
          className="input glass-inset"
          placeholder={t('files.newFolderPrompt')}
          value={newFolderName}
          autoFocus
          onChange={(e) => setNewFolderName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && newFolderName.trim()) mkdir.mutate({ path, name: newFolderName.trim() }); }}
        />
        <div style={{ display: 'flex', gap: '0.6rem', justifyContent: 'flex-end', marginTop: '1rem' }}>
          <button className="btn" onClick={() => setNewFolderOpen(false)}>{t('common.cancel')}</button>
          <button className="btn btn--primary" disabled={!newFolderName.trim() || mkdir.isPending} onClick={() => mkdir.mutate({ path, name: newFolderName.trim() })}>
            {t('files.newFolder')}
          </button>
        </div>
      </Modal>

      <ConfirmDialog
        open={replacing !== null}
        onClose={() => replacing?.answer(false)}
        onConfirm={() => replacing?.answer(true)}
        title={t('files.replaceTitle', { name: replacing?.name ?? '' })}
        body={t('files.replaceBody')}
        cost={t('files.replaceCost')}
        confirmLabel={t('files.replaceConfirm')}
        cancelLabel={t('files.replaceKeep')}
      />

      <Modal open={!!confirmDelete} onClose={() => setConfirmDelete(null)} title={t('files.delete')}>
        <p>{t('files.deleteConfirm', { name: confirmDelete ?? '' })}</p>
        <div style={{ display: 'flex', gap: '0.6rem', justifyContent: 'flex-end', marginTop: '1rem' }}>
          <button className="btn" onClick={() => setConfirmDelete(null)}>{t('common.cancel')}</button>
          <button className="btn btn--danger" disabled={remove.isPending} onClick={() => confirmDelete && remove.mutate({ path: joinPath(path, confirmDelete) })}>
            {t('files.delete')}
          </button>
        </div>
      </Modal>
    </Page>
  );
}
