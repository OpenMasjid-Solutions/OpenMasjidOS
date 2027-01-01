// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { LayoutGrid, Maximize, Minus, Plus, Server } from 'lucide-react';
import { AppIcon } from '../components/AppIcon';
import { IconButton } from '../console/Button';
import { pageDir } from '../console/dir';
import type { Status } from '../console/types';
import { cn } from '../lib/cn';
import { trpc } from '../lib/trpc';
import type { InstalledApp } from '../lib/types';
import { LANE_WIDTH, linePath, onPathOf, type MapEdge, type MapGraph, type MapNode } from './graph';
import type { Device, DeviceLink } from './devices';
import { KIND_ICON, useDeviceWords } from './words';

const phone = () => window.matchMedia('(max-width: 899.98px)').matches;
const within = (low: number, value: number, high: number) => Math.max(low, Math.min(high, value));

/**
 * Moving the map. It is moved by hand and not by React: following a finger must not draw two
 * hundred devices again.
 */
function useView(graph: MapGraph, selected: string | undefined) {
  const canvas = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const at = useRef({ zoom: 1, x: 0, y: 0 });
  /** How it was last fitted, to do that again when its space changes. Null once somebody moves it. */
  const fitted = useRef<'start' | 'all' | null>('start');

  function place(zoom: number, x: number, y: number, slide = false) {
    at.current = { zoom, x, y };
    const { style } = stage.current!;
    style.transition = slide ? 'transform var(--t-panel) var(--ease)' : '';
    style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
  }

  function fit(how: 'start' | 'all') {
    const { clientWidth: w, clientHeight: h } = canvas.current!;
    if (!w || !h) return;
    fitted.current = how;
    const small = phone();
    const side = small ? 8 : 20;
    const top = small ? 8 : 16;
    const whole = Math.min((w - side * 2) / graph.w, (h - top * 2) / graph.h, 1.25);
    // It opens at a size that can be read, even if that leaves some of it outside.
    const zoom = how === 'all' ? whole : small ? 0.9 : Math.max(0.45, whole);
    let x = (w - graph.w * zoom) / 2;
    const first = graph.nodes.find((n) => n.kind === 'app');
    if (how === 'start' && small && first) x = w / 2 - first.x * zoom;
    else if (x < side) x = pageDir() === 'rtl' ? w - side - graph.w * zoom : side;
    place(zoom, x, Math.max(top, (h - graph.h * zoom) / 2));
  }

  /** Around a point of the canvas: its middle, or the pointer. */
  function zoomBy(by: number, x = canvas.current!.clientWidth / 2, y = canvas.current!.clientHeight / 2) {
    const was = at.current;
    // "Fit everything" may have gone further out than hands can.
    const zoom = within(Math.min(0.35, was.zoom), was.zoom * by, 2.5);
    fitted.current = null;
    place(zoom, x - ((x - was.x) * zoom) / was.zoom, y - ((y - was.y) * zoom) / was.zoom);
  }

  function panBy(x: number, y: number) {
    fitted.current = null;
    place(at.current.zoom, at.current.x + x, at.current.y + y);
  }

  /** Move just enough to bring a device out from behind the panel, or in from outside. */
  function reveal(id: string, slide: boolean) {
    const node = graph.nodes.find((n) => n.id === id);
    if (!node) return;
    const { clientWidth: w, clientHeight: h } = canvas.current!;
    const { zoom, x, y } = at.current;
    const panel = canvas.current!.closest('.c-page')!.querySelector<HTMLElement>('.c-panel:not([inert])')?.offsetWidth ?? 0;
    // A phone's panel covers all of it.
    const cover = panel < w ? panel : 0;
    const rtl = pageDir() === 'rtl';
    const half = 52 * zoom + 12;
    const low = half + (rtl ? cover : 0);
    const high = w - half - (rtl ? 0 : cover);
    const across = x + node.x * zoom;
    const top = y + node.y * zoom;
    const bottom = top + (stage.current!.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`)?.offsetHeight ?? 0) * zoom;
    const dx = within(low, across, high) - across;
    const dy = top < 12 ? 12 - top : Math.min(0, h - 12 - bottom);
    if (dx || dy) place(zoom, x + dx, y + dy, slide);
  }

  const settle = useRef(() => {});
  settle.current = () => {
    if (fitted.current) fit(fitted.current);
    if (selected) reveal(selected, false);
  };
  useEffect(() => {
    const el = canvas.current!;
    const space = new ResizeObserver(() => settle.current());
    space.observe(el);
    // Not onWheel: React's can't stop the page from zooming along with a pinch.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const box = el.getBoundingClientRect();
      const step = e.deltaY * (e.deltaMode ? 33 : 1) * (e.ctrlKey ? 10 : 1); // lines, and a pinch on a trackpad
      zoomBy(1.12 ** -within(-1, step / 100, 1), e.clientX - box.left, e.clientY - box.top);
    };
    const map = el.parentElement!; // its buttons too
    map.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      space.disconnect();
      map.removeEventListener('wheel', onWheel);
    };
  }, []);
  // Something was added or taken away. A map somebody has moved stays where they put it.
  useEffect(() => settle.current(), [graph.w, graph.h]);
  useEffect(() => {
    if (selected) reveal(selected, true);
  }, [selected]);

  return { canvas, stage, fit, zoomBy, panBy, reveal };
}

/** One finger or the mouse moves the map, two zoom it. */
function useDrag({ canvas, zoomBy, panBy }: Pick<ReturnType<typeof useView>, 'canvas' | 'zoomBy' | 'panBy'>) {
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const dragged = useRef(false);

  const lift = (e: PointerEvent) => void fingers.current.delete(e.pointerId);
  return {
    onPointerDown(e: PointerEvent) {
      // Before anything else, or the first press of a button after a drag would do nothing.
      if (fingers.current.size === 0) dragged.current = false;
      if (e.button !== 0 || (e.target as Element).closest('.c-map__controls, .c-map__over')) return;
      if (fingers.current.size < 2) fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    },
    onPointerMove(e: PointerEvent) {
      const was = fingers.current.get(e.pointerId);
      if (!was) return;
      // Let go outside the map, which never heard of it.
      if (!e.buttons) return lift(e);
      const now = { x: e.clientX, y: e.clientY };
      const [other] = [...fingers.current].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
      if (!other && !dragged.current && Math.hypot(now.x - was.x, now.y - was.y) <= 4) return;
      dragged.current = true;
      canvas.current!.setPointerCapture(e.pointerId);
      fingers.current.set(e.pointerId, now);
      if (!other) return panBy(now.x - was.x, now.y - was.y);
      const box = canvas.current!.getBoundingClientRect();
      const apart = (p: typeof now) => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
      panBy((now.x - was.x) / 2, (now.y - was.y) / 2);
      zoomBy(apart(now) / apart(was), (now.x + other.x) / 2 - box.left, (now.y + other.y) / 2 - box.top);
    },
    onPointerUp: lift,
    onPointerCancel: lift,
    /** An app's picture and a link can be dragged by themselves, and that would end the map's own drag. */
    onDragStart: (e: DragEvent) => e.preventDefault(),
    /** The end of a drag is not a click on whatever was under it. Enter has no `detail`. */
    onClickCapture(e: MouseEvent) {
      if (!dragged.current || e.detail === 0) return;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}

interface TopologyMapProps {
  graph: MapGraph;
  /** What the filters leave of it. */
  nodes: MapNode[];
  showNow: boolean;
  showNext: boolean;
  spotlight: boolean;
  installed: InstalledApp[] | undefined;
  /** The node whose panel is open. */
  selected?: string;
  words: NodeWords;
  onOpen: (id: string) => void;
  onClose: () => void;
  /** Laid over the top of the map. */
  children: ReactNode;
}

export function TopologyMap({ graph, nodes, showNow, showNext, spotlight, installed, selected, words, onOpen, onClose, children }: TopologyMapProps) {
  const { t } = useTranslation();
  const view = useView(graph, selected);
  const drag = useDrag(view);

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = graph.edges.filter(
    (e) => byId.has(e.from) && byId.has(e.to) && (showNow || e.type !== 'shows') && (showNext || e.type !== 'scheduled'),
  );
  const lit = spotlight && selected ? onPathOf(graph.edges, selected) : null;
  const faded = (...ids: string[]) => lit && !ids.every((id) => lit.has(id)) && 'c-map__faded';

  // A line starts under the words of its device, and those can take one line or two.
  const [heights, setHeights] = useState<Record<string, number>>({});
  const measure = () => {
    const now = [...view.stage.current!.querySelectorAll<HTMLElement>('[data-node]')].map((el) => [el.dataset.node!, el.offsetHeight] as const);
    // Against what was drawn, never against `was`: with another update waiting, `was` is still the old one each time and this never ends.
    if (now.some(([id, h]) => heights[id] !== h)) setHeights((was) => ({ ...was, ...Object.fromEntries(now) }));
  };
  useLayoutEffect(measure);
  useEffect(() => {
    let here = true;
    void document.fonts.ready.then(() => here && measure());
    return () => {
      here = false;
    };
  }, []);

  function onKeyDown(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const act = {
      ArrowLeft: () => view.panBy(40, 0),
      ArrowRight: () => view.panBy(-40, 0),
      ArrowUp: () => view.panBy(0, 40),
      ArrowDown: () => view.panBy(0, -40),
      '+': () => view.zoomBy(1.2),
      '=': () => view.zoomBy(1.2), // the same key, without Shift
      '-': () => view.zoomBy(1 / 1.2),
      '0': () => view.fit('all'),
    }[e.key];
    if (!act) return;
    e.preventDefault();
    act();
  }

  function onFocus(e: FocusEvent) {
    const id = (e.target as HTMLElement).dataset.node;
    // Not one that is being pressed: it would move away from under the pointer.
    if (id && e.target.matches(':focus-visible')) view.reveal(id, true);
  }

  const lanes: Record<MapGraph['lanes'][number]['id'], string> = {
    apps: t('console.pages.apps'),
    sources: t('console.map.sources'),
    screens: t('console.map.screens'),
    kiosks: t('console.map.kiosks'),
    readers: t('console.map.readers'),
  };
  const legend: [MapEdge['look'], string][] = [
    ['live', t('console.map.showingNow')],
    ['sched', t('console.map.scheduled')],
    ['down', t('console.device.state.offline')],
  ];
  const move = (x: string, y: number): CSSProperties => ({ transform: `translate(${x}, ${y}px)` });

  return (
    <div
      className="c-map"
      role="group"
      aria-label={t('console.map.canvas')}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      onClick={(e) => !(e.target as Element).closest('button, a, .c-notice') && onClose()}
      {...drag}
    >
      <div ref={view.canvas} className="c-map__view">
        <div ref={view.stage} className="c-map__stage" style={{ inlineSize: graph.w, blockSize: graph.h }}>
          {/* Each device's panel, and the device list, say all of this to a screen reader. */}
          <svg className="c-map__lines" width={graph.w} height={graph.h} aria-hidden>
            {edges.map((e) => (
              <path
                key={e.id}
                className={cn('c-map__line', `c-map__line--${e.look}`, faded(e.from, e.to))}
                d={linePath(byId.get(e.from)!, byId.get(e.to)!, heights[e.from] ?? 0)}
              >
                <title>{words.line(e, byId.get(e.from)!, byId.get(e.to)!)}</title>
              </path>
            ))}
          </svg>
          {graph.lanes.map((lane) => (
            <span key={lane.id} className="c-map__lane" style={{ inlineSize: LANE_WIDTH, ...move(`${lane.x}px`, lane.y) }} aria-hidden>
              {lanes[lane.id]}
            </span>
          ))}
          {nodes.map((n) => {
            const name = words.name(n);
            const says = words.says(n);
            const look = {
              'data-node': n.id,
              className: cn('c-map__node', n.kind === 'remote' && 'c-map__node--wide', faded(n.id)),
              style: move(`calc(${n.x}px - 50%)`, n.y),
              'aria-label': t('console.map.node', { kind: words.kind(n), name, status: says }),
            };
            const inside = (
              <>
                <span className="c-map__tile">
                  <NodeIcon node={n} installed={installed} />
                  <i className={`c-dot c-dot--${n.status}`} />
                </span>
                <bdi className="c-map__name">{name}</bdi>
                <bdi className="c-map__says">{says}</bdi>
              </>
            );
            return n.kind === 'more' ? (
              <Link key={n.id} to={words.moreTo(n)} {...look}>
                {inside}
              </Link>
            ) : (
              <button key={n.id} type="button" data-opens={n.id} aria-expanded={n.id === selected} onClick={() => onOpen(n.id)} {...look}>
                {inside}
              </button>
            );
          })}
        </div>
        <div className="c-map__over">{children}</div>
      </div>
      <div className="c-map__controls">
        <IconButton icon={Maximize} label={t('console.map.fit')} onClick={() => view.fit('all')} />
        <IconButton icon={Plus} label={t('console.map.zoomIn')} onClick={() => view.zoomBy(1.2)} />
        <IconButton icon={Minus} label={t('console.map.zoomOut')} onClick={() => view.zoomBy(1 / 1.2)} />
      </div>
      <div className="c-map__legend">
        {legend.map(([look, label]) => (
          <span key={look}>
            <svg width="26" height="4" aria-hidden>
              <path className={`c-map__line c-map__line--${look}`} d="M0 2H26" />
            </svg>
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

/** "OpenMasjid" says nothing on a map where every app is one. */
export const shortName = (name: string) => name.replace(/^OpenMasjid\s+/, '');

export type NodeWords = ReturnType<typeof useNodeWords>;

/** How the tunnel is doing. Nothing until we know, and its address only while that works. */
export function useTunnel(): { status: Status; says: string; domain?: string } | undefined {
  const { t } = useTranslation();
  const { data, isError } = trpc.cloudflare.status.useQuery(undefined, { refetchInterval: 30_000 });
  if (!data) return isError ? { status: 'unknown', says: t('console.device.state.unknown') } : undefined;
  if (!data.hasToken) return { status: 'idle', says: t('console.map.notSetUp') };
  if (!data.enabled) return { status: 'idle', says: t('console.device.reason.off') };
  if (!data.running) return { status: 'offline', says: t('console.map.notConnecting') };
  return { status: 'ok', says: t('console.map.connected'), domain: data.domain };
}

/** What a node is called and says, the same on the map, on its lines and in its panel. */
export function useNodeWords(links: DeviceLink[], devices: Device[], address: string, tunnel: ReturnType<typeof useTunnel>) {
  const { t } = useTranslation();
  const words = useDeviceWords();
  const shows = links.filter((l) => l.type === 'shows');

  function deviceSays(d: Device): string {
    if (d.state !== 'ok') return words.status(d);
    if (d.kind === 'reader') return d.battery == null ? words.status(d) : t('console.device.reason.battery', { n: d.battery / 100 });
    if (d.kind === 'kiosk') return words.status(d);
    if (d.kind === 'screen') {
      const { why } = shows.find((l) => l.to === d.key) ?? {};
      if (!why) return words.status(d);
      return why === 'schedule' ? t('console.device.why.onSchedule') : why === 'override' ? t('console.device.why.byHand') : t('console.device.why.usual');
    }
    const count = shows.filter((l) => l.from === d.key).length;
    return count ? t('console.map.onScreens', { count }) : t('console.device.reason.notMapped');
  }

  function name(n: MapNode): string {
    switch (n.kind) {
      case 'remote':
        return t('console.map.remote');
      case 'server':
        return 'OpenMasjidOS';
      case 'app':
        return shortName(n.app.name);
      case 'more':
        return t('console.map.more', { count: n.folded.length });
      case 'device':
        return words.name(n.device);
    }
  }

  return {
    device: words,
    tunnel,
    name,
    kind(n: MapNode): string {
      if (n.kind === 'device') return words.kind(n.device.kind);
      if (n.kind === 'more') return words.kind(n.folded[0]!.kind);
      return n.kind === 'app' ? t('console.map.app') : n.kind === 'server' ? t('console.map.server') : t('console.map.tunnel');
    },
    says(n: MapNode): string {
      switch (n.kind) {
        case 'remote':
          return tunnel?.domain || (tunnel?.says ?? '');
        case 'server':
          return address;
        case 'more':
          return words.state(n.status);
        case 'device':
          return deviceSays(n.device);
        case 'app': {
          if (n.app.status === 'stopped') return t('console.device.reason.off');
          if (n.app.status === 'unreachable') return t('console.map.notAnswering');
          if (n.app.status === 'too-old') return t('console.map.needsUpdate');
          const own = devices.filter((d) => d.app === n.app);
          const count = (kind: Device['kind']) => own.filter((d) => d.kind === kind).length;
          if (count('screen')) return t('console.map.screenCount', { count: count('screen') });
          if (count('kiosk')) return t('console.map.kioskCount', { count: count('kiosk') });
          return own.length ? t('console.map.deviceCount', { count: own.length }) : t('console.map.noDevices');
        }
      }
    },
    /** "Imam camera to Overflow screen", and for a schedule when that will be. */
    line(edge: MapEdge, from: MapNode, to: MapNode): string {
      const names = { from: name(from), to: name(to) };
      const when = edge.type === 'scheduled' && edge.links.flatMap((l) => words.when(l) ?? []).join('; ');
      return when ? t('console.map.lineWhen', { ...names, when }) : t('console.map.line', names);
    },
    /** The device list, showing only what was folded away. */
    moreTo({ app, folded }: Extract<MapNode, { kind: 'more' }>): string {
      const to = new URLSearchParams({ app: app.id });
      for (const type of new Set(folded.map((d) => d.kind))) to.append('type', type);
      for (const status of new Set(folded.map((d) => d.state))) to.append('status', status);
      return `/devices?${to}`;
    },
  };
}

/** Also in the panels, a little bigger. */
export function NodeIcon({ node, installed, large }: { node: MapNode; installed: InstalledApp[] | undefined; large?: boolean }) {
  const app = node.kind === 'app' && installed?.find((a) => a.id === node.app.id);
  if (app) return <AppIcon app={app} size={large ? 36 : 24} />;
  const look = cn('c-icon', large && 'c-icon--lg');
  if (node.kind === 'remote')
    return (
      // Cloudflare's mark, from Simple Icons (simpleicons.org, CC0).
      <svg className={look} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
        <path d="M16.5088 16.8447c.1475-.5068.0908-.9707-.1553-1.3154-.2246-.3164-.6045-.499-1.0615-.5205l-8.6592-.1123a.1559.1559 0 0 1-.1333-.0713c-.0283-.042-.0351-.0986-.021-.1553.0278-.084.1123-.1484.2036-.1562l8.7359-.1123c1.0351-.0489 2.1601-.8868 2.5537-1.9136l.499-1.3013c.0215-.0561.0293-.1128.0147-.168-.5625-2.5463-2.835-4.4453-5.5499-4.4453-2.5039 0-4.6284 1.6177-5.3876 3.8614-.4927-.3658-1.1187-.5625-1.794-.499-1.2026.119-2.1665 1.083-2.2861 2.2856-.0283.31-.0069.6128.0635.894C1.5683 13.171 0 14.7754 0 16.752c0 .1748.0142.3515.0352.5273.0141.083.0844.1475.1689.1475h15.9814c.0909 0 .1758-.0645.2032-.1553l.12-.4268zm2.7568-5.5634c-.0771 0-.1611 0-.2383.0112-.0566 0-.1054.0415-.127.0976l-.3378 1.1744c-.1475.5068-.0918.9707.1543 1.3164.2256.3164.6055.498 1.0625.5195l1.8437.1133c.0557 0 .1055.0263.1329.0703.0283.043.0351.1074.0214.1562-.0283.084-.1132.1485-.204.1553l-1.921.1123c-1.041.0488-2.1582.8867-2.5527 1.914l-.1406.3585c-.0283.0713.0215.1416.0986.1416h6.5977c.0771 0 .1474-.0489.169-.126.1122-.4082.1757-.837.1757-1.2803 0-2.6025-2.125-4.727-4.7344-4.727" />
      </svg>
    );
  const Icon =
    node.kind === 'device'
      ? KIND_ICON[node.device.kind]
      : node.kind === 'more'
        ? KIND_ICON[node.folded[0]!.kind]
        : node.kind === 'app'
          ? LayoutGrid
          : Server;
  return <Icon className={look} aria-hidden />;
}
