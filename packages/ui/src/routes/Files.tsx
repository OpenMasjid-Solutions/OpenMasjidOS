// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Files: browse the data directory (sandboxed server-side), with new folder, upload,
 * download, rename and delete. A file opens in the panel.
 */
import { Fragment, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, CloudOff, Download, File as FileIcon, FileText, Folder, FolderOpen, Home, Lock, Pencil, Trash2, Upload } from 'lucide-react';
import { trpc } from '../lib/trpc';
import { errorText } from '../lib/errors';
import { askBeforeUnload } from '../console/unload';
import { filesDownloadUrl, uploadFile, joinPath, FileTaken, TooBigFromOutside } from '../lib/files';
import { formatBytes } from '../lib/format';
import { usePrefs } from '../lib/prefs';
import type { RouterOutputs } from '../lib/types';
import { FileViewer } from '../components/FileViewer';
import { Badge } from '../console/Badge';
import { Button, IconButton } from '../console/Button';
import { Card } from '../console/Card';
import { DataTable, type Column } from '../console/DataTable';
import { DetailPanel } from '../console/DetailPanel';
import { Confirm, Dialog } from '../console/Dialog';
import { EmptyState } from '../console/EmptyState';
import { Input } from '../console/fields';
import { FormRow } from '../console/FormRow';
import { KeyValue } from '../console/KeyValue';
import { TechnicalDetails } from '../console/Notice';
import { Page } from '../console/Page';
import { Tip } from '../console/Tip';
import { showToast } from '../console/Toast';
import { useListUrl } from '../console/useListUrl';
import './store-files-signin.css';

type Entry = RouterOutputs['files']['list']['entries'][number];

/** The folder a file is in. */
const parentOf = (full: string) => full.slice(0, full.lastIndexOf('/')) || '/';

function when(iso: string, clock24h: boolean, tz: string): string {
  const opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short', hourCycle: clock24h ? 'h23' : 'h12' };
  try {
    return new Date(iso).toLocaleString(undefined, { ...opts, timeZone: tz || undefined });
  } catch {
    return new Date(iso).toLocaleString(undefined, opts); // a time zone this browser doesn't know
  }
}

export function Files() {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const prefs = usePrefs();
  const url = useListUrl({});

  const [path, setPath] = useState(() => (url.panel ? parentOf(url.panel) : '/'));
  const [busy, setBusy] = useState(false);
  /** The name being typed: for a new folder, or for the thing called `from`. */
  const [naming, setNaming] = useState<{ from?: string } | null>(null);
  const [name, setName] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  /** An upload waiting to hear whether it may replace the file already there. */
  const [replacing, setReplacing] = useState<{ name: string; answer: (yes: boolean) => void } | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const crumbs = useRef<HTMLElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const keepOld = useRef<HTMLButtonElement>(null);
  const keepEditing = useRef<HTMLButtonElement>(null);
  const nameForm = useId();

  // The file on screen follows the address, except while it holds text that isn't saved:
  // then it stays, and we ask. That catches the Back button too, which nothing else can.
  const [openFile, setOpenFile] = useState(url.panel);
  const [dirty, setDirty] = useState(false);
  const leaving = dirty && url.panel !== openFile;
  if (!dirty && url.panel !== openFile) setOpenFile(url.panel);

  const list = trpc.files.list.useQuery({ path });
  const entries = list.data?.entries ?? [];
  const refresh = () => utils.files.invalidate();

  const mkdir = trpc.files.mkdir.useMutation({
    onSuccess: () => { setNaming(null); refresh(); },
  });
  const rename = trpc.files.rename.useMutation({
    onSuccess: () => { setNaming(null); refresh(); },
  });
  const remove = trpc.files.remove.useMutation({ onSuccess: () => { refresh(); } });

  // An app opens in this tab, which would cut the upload off.
  useEffect(() => (busy ? askBeforeUnload() : undefined), [busy]);

  async function onUpload(files: FileList | null) {
    if (!files || files.length === 0) return;
    setBusy(true);
    let sent = 0;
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
          else continue;
        }
        sent += 1;
        refresh();
      }
      if (sent > 0) showToast(t('console.files.uploaded', { count: sent }));
    } catch (e) {
      showToast(e instanceof TooBigFromOutside ? t('files.tooBigRemote') : errorText(e, t('files.uploadError')), { tone: 'bad' });
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  // Anywhere on the page. A file dropped beside a small target would otherwise take the
  // whole tab to that file.
  const canDrop = !busy && !naming && !confirmDelete && !leaving;
  useEffect(() => {
    const files = (e: DragEvent) => e.dataTransfer?.types.includes('Files') === true;
    const over = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      if (canDrop) setDragActive(true);
      else e.dataTransfer!.dropEffect = 'none';
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setDragActive(false);
    };
    const drop = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      setDragActive(false);
      if (canDrop) void onUpload(e.dataTransfer!.files);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  });

  function goTo(folder: string) {
    setPath(folder);
    // What was pressed goes away with the old list. This stays, and says where you are now.
    crumbs.current?.focus();
  }

  function openEntry(entry: Entry) {
    const full = joinPath(path, entry.name);
    if (entry.isDir) goTo(full);
    else url.openPanel(full);
  }

  /** Close the open file before it, or a folder it is in, gets another name or goes. */
  function letGo(full: string): boolean {
    if (openFile !== full && !openFile?.startsWith(`${full}/`)) return true;
    url.closePanel();
    return !dirty; // asks first
  }

  function askName(from?: string) {
    mkdir.reset();
    rename.reset();
    setName(from ?? '');
    setNaming({ from });
  }

  function saveName(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || mkdir.isPending || rename.isPending) return;
    if (naming?.from === undefined) mkdir.mutate({ path, name: name.trim() });
    else rename.mutate({ path: joinPath(path, naming.from), name });
  }

  const segments = path === '/' ? [] : path.replace(/^\//, '').split('/');
  const crumbPath = (i: number) => '/' + segments.slice(0, i + 1).join('/');
  const nameError = mkdir.error ?? rename.error;
  const shown = entries.find((e) => joinPath(path, e.name) === openFile);

  const columns: Column<Entry>[] = [
    {
      id: 'name',
      header: t('console.files.name'),
      phone: true,
      sort: (e) => e.name,
      cell: (e) => {
        // OpenMasjidOS's own settings, keys and per-app compose files. Shown as locked
        // rather than hidden: a volunteer should be able to see that the platform's data
        // lives here, but it is not opened or changed.
        const Icon = e.protected ? Lock : e.isDir ? Folder : FileIcon;
        return (
          <span className="c-cell" title={e.protected ? t('files.protectedHint') : undefined}>
            <Icon className="c-icon" aria-hidden />
            {e.protected ? (
              <bdi>{e.name}</bdi>
            ) : (
              <button type="button" className="c-link" data-opens={joinPath(path, e.name)} onClick={() => openEntry(e)}>
                <bdi>{e.name}</bdi>
              </button>
            )}
          </span>
        );
      },
    },
    {
      id: 'size',
      header: t('console.files.size'),
      sort: (e) => (e.isDir ? undefined : e.size),
      cell: (e) => (e.isDir ? '-' : formatBytes(e.size)),
    },
    {
      id: 'changed',
      header: t('console.files.changed'),
      sort: (e) => e.modified,
      cell: (e) => when(e.modified, prefs.clock24h, prefs.timezone),
    },
    {
      id: 'actions',
      header: t('console.files.actions'),
      phone: true,
      cell: (e) => {
        // No download / rename / delete on platform state. The server refuses all three
        // anyway; offering buttons that always fail would just look broken.
        if (e.protected) return <Badge>{t('files.protectedTag')}</Badge>;
        const full = joinPath(path, e.name);
        const download = t('console.files.downloadNamed', { name: e.name });
        return (
          <span className="files-acts">
            {!e.isDir && (
              <Tip text={download}>
                <a className="c-iconbtn" href={filesDownloadUrl(full)} download aria-label={download}>
                  <Download className="c-icon" aria-hidden />
                </a>
              </Tip>
            )}
            {!e.keep && (
              <>
                <IconButton
                  icon={Pencil}
                  label={t('console.files.renameNamed', { name: e.name })}
                  onClick={() => letGo(full) && askName(e.name)}
                />
                <IconButton
                  icon={Trash2}
                  className="files-delete"
                  label={t('console.files.deleteNamed', { name: e.name })}
                  onClick={() => letGo(full) && setConfirmDelete(e.name)}
                />
              </>
            )}
          </span>
        );
      },
    },
  ];

  return (
    <Page
      title={t('files.title')}
      panel={
        openFile && (
          <DetailPanel
            id={openFile}
            title={openFile.slice(openFile.lastIndexOf('/') + 1)}
            onClose={url.closePanel}
            tabs={[
              {
                id: 'file',
                label: t('files.title'),
                icon: FileText,
                content: (
                  <>
                    {shown && (
                      <Card panel>
                        <KeyValue label={t('console.files.size')} value={formatBytes(shown.size)} />
                        <KeyValue label={t('console.files.changed')} value={when(shown.modified, prefs.clock24h, prefs.timezone)} />
                      </Card>
                    )}
                    <FileViewer path={openFile} name={openFile.slice(openFile.lastIndexOf('/') + 1)} onDirty={setDirty} />
                  </>
                ),
              },
            ]}
          />
        )
      }
    >
      <div className="store-bar">
        <nav ref={crumbs} tabIndex={-1} className="files-crumbs" aria-label={t('files.breadcrumbs')}>
          <IconButton icon={Home} label={t('files.home')} onClick={() => goTo('/')} />
          {(segments.length ? segments : ['OpenMasjidOS']).map((seg, i, all) => (
            <Fragment key={i}>
              <ChevronRight className="c-icon flip-rtl" aria-hidden />
              {i === all.length - 1 ? (
                <bdi className="store-strong" aria-current="page">{seg}</bdi>
              ) : (
                <button type="button" className="c-link" onClick={() => goTo(crumbPath(i))}>
                  <bdi>{seg}</bdi>
                </button>
              )}
            </Fragment>
          ))}
        </nav>
        <div className="store-bar__end">
          {busy && <span role="status" className="store-muted">{t('files.uploading')}</span>}
          <Button kind="quiet" onClick={() => askName()}>
            {t('files.newFolder')}
          </Button>
          <Button icon={Upload} busy={busy} onClick={() => fileInput.current?.click()}>
            {t('files.upload')}
          </Button>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              crumbs.current?.focus(); // Upload is disabled while it works, and would drop the focus
              void onUpload(e.target.files);
            }}
          />
        </div>
      </div>

      {list.error && !list.data ? (
        <EmptyState
          icon={CloudOff}
          title={t('files.loadError')}
          action={
            <Button busy={list.isFetching} onClick={() => void list.refetch()}>
              {t('common.tryAgain')}
            </Button>
          }
          details={<TechnicalDetails>{list.error.message}</TechnicalDetails>}
        >
          {t('console.files.loadBody')}
        </EmptyState>
      ) : (
        <DataTable
          rows={entries}
          columns={columns}
          rowId={(e) => e.name}
          selectedId={shown?.name}
          dimmed={(e) => e.protected === true}
          loading={list.isLoading}
          view={path}
          empty={
            <EmptyState
              icon={FolderOpen}
              title={t('files.empty')}
              action={
                <Button icon={Upload} busy={busy} onClick={() => fileInput.current?.click()}>
                  {t('files.upload')}
                </Button>
              }
            >
              {t('console.files.emptyBody')}
            </EmptyState>
          }
        />
      )}
      {entries.some((e) => e.protected) && <p className="store-hint files-under">{t('console.files.privateNote')}</p>}
      {entries.some((e) => e.keep) && <p className="store-hint files-under">{t('console.files.keepNote')}</p>}

      {dragActive && (
        <div className="files-drop">
          <Upload className="c-icon c-icon--lg" aria-hidden />
          <span>{t('files.dropHint')}</span>
        </div>
      )}

      <Dialog
        open={naming !== null}
        onClose={() => setNaming(null)}
        title={naming?.from === undefined ? t('files.newFolder') : t('console.files.renameNamed', { name: naming.from })}
        initialFocus={nameInput}
        actions={
          <>
            <Button kind="quiet" onClick={() => setNaming(null)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" form={nameForm} kind="solid" busy={mkdir.isPending || rename.isPending} disabled={!name.trim()}>
              {naming?.from === undefined ? t('console.files.makeFolder') : t('files.rename')}
            </Button>
          </>
        }
      >
        <form id={nameForm} className="store-stack" onSubmit={saveName}>
          <FormRow
            label={naming?.from === undefined ? t('files.newFolderPrompt') : t('console.files.newName')}
            error={nameError ? errorText(nameError, t('files.genericError')) : undefined}
          >
            <Input ref={nameInput} dir="auto" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
          </FormRow>
        </form>
      </Dialog>

      <Dialog
        open={replacing !== null}
        onClose={() => replacing?.answer(false)}
        title={t('files.replaceTitle', { name: replacing?.name ?? '' })}
        initialFocus={keepOld}
        actions={
          <>
            <Button ref={keepOld} kind="quiet" onClick={() => replacing?.answer(false)}>
              {t('files.replaceKeep')}
            </Button>
            <Button kind="danger" onClick={() => replacing?.answer(true)}>
              {t('files.replaceConfirm')}
            </Button>
          </>
        }
      >
        <p>{t('files.replaceBody')}</p>
        <p>{t('files.replaceCost')}</p>
      </Dialog>

      <Dialog
        open={leaving}
        onClose={() => openFile && url.openPanel(openFile)}
        title={t('console.leave.title')}
        initialFocus={keepEditing}
        actions={
          <>
            <Button ref={keepEditing} kind="quiet" onClick={() => openFile && url.openPanel(openFile)}>
              {t('console.files.keepEditing')}
            </Button>
            <Button kind="danger" onClick={() => setDirty(false)}>
              {t('console.leave.action')}
            </Button>
          </>
        }
      >
        <p>{t('console.files.unsaved')}</p>
      </Dialog>

      <Confirm
        open={confirmDelete !== null}
        onClose={() => setConfirmDelete(null)}
        title={t('console.files.deleteNamed', { name: confirmDelete ?? '' })}
        body={t('files.deleteConfirm', { name: confirmDelete ?? '' })}
        action={t('files.delete')}
        danger
        onConfirm={() => (confirmDelete ? remove.mutateAsync({ path: joinPath(path, confirmDelete) }) : undefined)}
      />
    </Page>
  );
}
