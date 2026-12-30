// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The design-system gallery — every shared primitive on one page.
 *
 * WHY IT EXISTS. Three of the four things that break when adopting a component
 * library are invisible in the source and only show up on screen: a utility
 * that is physically rather than logically directed, a `dark:` variant wired to
 * the wrong signal, and ink that fails contrast on one theme but not the other.
 * The gates catch the first mechanically; this page is how a person checks the
 * rest in about ten seconds instead of clicking through the whole product.
 *
 * WHAT THE FOUR PANES DO AND DO NOT PROVE — read this before trusting them.
 * An earlier version of this comment claimed a `data-theme` on each pane made
 * everything resolve per pane. Half of that was wrong, and stating it as proven
 * was worse than not testing it:
 *
 *  - TOKENS do resolve per pane. `tokens.css` scopes every value to
 *    `[data-theme=...]`, so a light pane really does paint light surfaces and
 *    light ink, and a contrast problem is visible here.
 *  - TAILWIND'S `dark:` VARIANT DOES NOT. `index.css` defines it as
 *    `:root:not([data-theme="light"])` — it reads <html>, not the nearest
 *    ancestor — so a light pane inside a dark document still has `dark:`
 *    utilities switched ON. Only the root toggle below exercises that, and it
 *    is the real mechanism, which is the point.
 *  - PORTALLED CONTENT ESCAPES THE PANES ENTIRELY. A dropdown or dialog renders
 *    at `document.body`, outside every pane's `dir` and `data-theme`. Radix
 *    takes an explicit `dir`, so the menus below are told their pane's
 *    direction; dialogs are full-screen by nature and follow the root, so they
 *    are driven from the root controls instead of from a pane.
 */
import { useId, useState } from 'react';
import { ExternalLink, RotateCw, Trash2 } from 'lucide-react';
import { Checkbox } from '../components/ui/checkbox';
import { Label } from '../components/ui/label';
import { Switch } from '../components/ui/switch';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu';
import { Button } from '../console/Button';
import { Dialog } from '../console/Dialog';
import { usePrefs } from '../lib/prefs';
import { Page } from '../console/Page';

type Dir = 'ltr' | 'rtl';

/** One primitive, shown with a short note on what to look at. */
function Row({ name, note, children }: { name: string; note: string; children: React.ReactNode }) {
  return (
    <div className="ds-row">
      <div className="ds-row__meta">
        <code className="ds-row__name">{name}</code>
        <span className="ds-row__note">{note}</span>
      </div>
      <div className="ds-row__demo">{children}</div>
    </div>
  );
}

/** The primitives, rendered once per pane. */
function Specimens({ dir }: { dir: Dir }) {
  const [on, setOn] = useState(true);
  const [checked, setChecked] = useState(true);
  const id = useId();

  return (
    <>
      <Row name="Switch" note="thumb at the INLINE END when on — mirrored in RTL">
        <div className="ds-demo-line">
          <Switch checked={on} onCheckedChange={setOn} id={`${id}-switch`} />
          <Label htmlFor={`${id}-switch`}>Share over the internet</Label>
        </div>
        <div className="ds-demo-line">
          <Switch checked={false} disabled id={`${id}-off`} />
          <Label htmlFor={`${id}-off`}>Off, disabled</Label>
        </div>
      </Row>

      <Row name="Checkbox" note="tick visible in both themes; label is clickable">
        <div className="ds-demo-line">
          <Checkbox
            checked={checked}
            onCheckedChange={(v) => setChecked(v === true)}
            id={`${id}-check`}
          />
          <Label htmlFor={`${id}-check`}>Also delete this app&rsquo;s data</Label>
        </div>
      </Row>

      <Row name="DropdownMenu" note="arrow keys + Escape; portalled, so it is told this pane's dir">
        {/* `dir` is passed explicitly because the content renders at
            document.body, outside this pane's dir attribute. Without it the
            RTL pane would show an LTR menu and the pane would prove nothing. */}
        <DropdownMenu dir={dir}>
          <DropdownMenuTrigger asChild>
            <Button>Open menu</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem>
              <ExternalLink size={16} /> Open
            </DropdownMenuItem>
            <DropdownMenuItem>
              <RotateCw size={16} /> Restart
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive">
              <Trash2 size={16} /> Remove
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </Row>
    </>
  );
}

/** One pane: a theme and a direction, isolated from the page around it. */
function Pane({ theme, dir }: { theme: 'dark' | 'light'; dir: Dir }) {
  const { style } = usePrefs();
  return (
    <section className="ds-pane console" data-theme={theme} data-style={style} dir={dir}>
      <header className="ds-pane__head">
        <strong>{theme}</strong>
        <span className="ds-pane__dir">{dir.toUpperCase()}</span>
      </header>
      <Specimens dir={dir} />
    </section>
  );
}

export function DesignSystem() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [lockedOpen, setLockedOpen] = useState(false);

  // Flips the REAL root attributes, which is the only way to exercise the
  // `dark:` variant and to see a portalled dialog in the other direction.
  const root = document.documentElement;
  const flipTheme = () =>
    root.setAttribute('data-theme', root.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
  const flipDir = () => root.setAttribute('dir', root.getAttribute('dir') === 'rtl' ? 'ltr' : 'rtl');

  return (
    <Page title="Design system">
      <p className="ds-intro">
        Every shared primitive, in both themes and both writing directions. The panes cover
        tokens and layout; the two buttons below flip the real root, which is what the{' '}
        <code>dark:</code> variant and any full-screen dialog actually follow.
      </p>

      <div className="ds-controls">
        <Button onClick={flipTheme}>Flip root theme</Button>
        <Button onClick={flipDir}>Flip root direction</Button>
        <Button onClick={() => setDialogOpen(true)}>Open dialog</Button>
        <Button kind="danger" onClick={() => setLockedOpen(true)}>
          Open LOCKED dialog
        </Button>
      </div>

      <div className="ds-grid">
        <Pane theme="dark" dir="ltr" />
        <Pane theme="dark" dir="rtl" />
        <Pane theme="light" dir="ltr" />
        <Pane theme="light" dir="rtl" />
      </div>

      <Dialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title="An ordinary dialog"
        actions={
          <>
            <Button kind="quiet" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button kind="solid" onClick={() => setDialogOpen(false)}>
              Confirm
            </Button>
          </>
        }
      >
        Escape and a click outside both close this. Tab should stay inside it, and closing it
        should put the focus ring back on the button that opened it.
      </Dialog>

      {/* The one dialog that must refuse every way out: the only one is this button, which
          stands in for "the update finished". */}
      <Dialog
        open={lockedOpen}
        onClose={() => setLockedOpen(false)}
        locked
        title="A locked dialog"
        actions={
          <Button kind="solid" onClick={() => setLockedOpen(false)}>
            Pretend the update finished
          </Button>
        }
      >
        This is what an update in progress looks like. Escape and a click outside do nothing,
        and Tab must not reach the page behind it.
      </Dialog>
    </Page>
  );
}
