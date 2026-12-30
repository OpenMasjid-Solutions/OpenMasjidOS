<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Copyright (C) 2026 OpenMasjid-Solutions -->

# How the dashboard looks

The dashboard is a console: a plain background, clear boxes, small text that is easy to read, and very
little movement. This is the guide to its tokens and its rules. The values are in
`packages/ui/src/styles/tokens.css`, which is the only place a colour or a font is written down. They
are not copied here, because a copy goes out of date and somebody uses it.

See it all on one page at `/design-system`, in the style you are using, in both themes and both directions side by side.

---

## 1. Principles

- **Clear before clever.** One flat background per theme. No wallpaper, no pattern, no blur, no glow, and no
  welcome animation. They were taken out on purpose (*No wallpapers*, below).
- **A box looks like a box.** Cards, tables and panels are told apart by an outline and a step of
  surface. If a page looks bland, its lines are too weak: fix the token, not the page.
- **Dark is the default**, and light is not an afterthought. Every page has to be right in both.
- **The accent means "you can press this" or "this is the one chosen".** It is never decoration.
- **Good, warning and bad have colours of their own**, always beside a word or a shape. Never colour alone.
- **Left and right are the reader's.** Every layout works right-to-left.

---

## 2. How a colour gets on the page

Three attributes on `<html>` decide everything, and `lib/prefs.ts` is the only thing that writes them:

| Attribute | Values |
|---|---|
| `data-theme` | `dark`, `light` ("follow the system" is resolved to one of them first) |
| `data-accent` | `cyan` (default), `teal`, `sky`, `violet`, `gold` |
| `data-style` | `colorful` (default), `plain` |

The theme and the accent belong to each browser. The style, and the clock beside it in Settings →
Appearance, belong to the masjid: apps draw them too, so the server keeps them and every browser reads
them back (`components/AppearanceSync.tsx`).

They are set before the first paint, so there is no flash of the wrong theme. A component never asks
which theme it is in: it uses a token, and the stylesheet does the rest.

```css
.my-card {
  background: var(--raised);
  border: 1px solid var(--line);
  border-radius: var(--r-card);
  box-shadow: var(--card-shadow);
  color: var(--text-2);
}
```

Each accent has its own values in each theme, because a bright cyan that is right on black cannot be
read on white. The pair for a filled button, `--accent-fill` and `--on-accent`, is set together in the
same rule, so the text on a button can never belong to another accent.

### Plain and Colorful

Plain is flat: a card is the page's own colour with a line round it. Colorful lifts the card off the page
with a step of surface and a soft shadow, rounds its corners, and shows more of the accent: the page's
band, the open tab, the open page in the rail, the first line of a chart. The tab of a stopped app has
that app's own colour.

**A component never asks which style it is in.** It says what the thing *is* (`--raised`, `--inset`,
`--hover`, `--chosen`) and the token is right in both. Only what Plain does not draw at all is in
`styles/colorful.css`. So a new card needs no second rule, and changing Colorful cannot change Plain.

---

## 3. The tokens

| Group | Tokens | What they are for |
|---|---|---|
| Surfaces | `--bg`, `--surface-1`, `--surface-2`, `--surface-3`, `--row-hover`, `--row-selected` | the page, a card or field, the top bar and tags, the chosen segment, table rows |
| Roles | `--raised`, `--inset`, `--hover`, `--chosen`, `--card-shadow` | a card, a table, a menu; a block set into one; under the pointer; the open tab or section; a card's shadow. Use these before a surface: they differ between Plain and Colorful |
| Lines | `--line`, `--line-strong`, `--control-line`, `--grid-line` | round a card or a table and between rows; under a table's head, round what floats and round a map tile; the edge of a field, a quiet button or a checkbox (3:1); a chart's grid |
| Text | `--text-1` to `--text-4`, `--text-disabled` | headings and figures, body, secondary, hints; then what cannot be used |
| Status | `--ok`, `--warn`, `--bad`, `--off`, `--caution`; `-fill`; `-solid` with `--on-solid` | text and dots; thin bars and lines; a block with white text on it |
| Accent | `--accent`, `--accent-fill`, `--on-accent`, `--accent-soft`, `--accent-dim` | text and outlines; a filled button and its text; a chosen chip; the unlit part of a ring |
| Data | `--cat-1` to `--cat-5`, `--cat-other` | a chart's series, in this order. They were checked against each other for colour blindness. In a chart of apps, each of our own takes the one nearest its symbol |
| Charts of one or two lines | `--series-1`, `--series-2` | the accent and a colour apart from it in Colorful; the first two data colours in Plain |
| App symbols | `--app-display`, `--app-donations`, `--app-students`, `--app-kiosk`, `--app-companion` | the drawn symbol of each of our own apps, and its tab in Colorful |
| Type | `--font`, `--mono`, `--fs-micro` to `--fs-page` | 13px is the body; 20px is for the sign-in page and an empty page only |
| Sizes | `--topbar-h`, `--rail-w`, `--filter-w`, `--panel-w`, `--row-h`, `--control-h`, `--gap`, `--pad` | the shell and its rows. Rows and controls grow by themselves for a finger (`pointer: coarse`) |
| Shape | `--r-xs`, `--r-sm`, `--r-md`, `--r-card` | checkboxes; fields and buttons; panels and menus; outlined cards and tables |
| Motion | `--t-fast`, `--t-panel`, `--ease` | a hover or a press; a panel arriving |

Missing one? Add it there and use it. Never write the value where you needed it: `test/ui-design-gates.test.ts`
counts raw colours and fonts outside this file and fails when there is a new one.

The **shadcn names** (`--primary`, `--border`, `--ring`…) at the end of the file are pointers onto these,
for the few primitives in `components/ui/`. Don't use them in a page.

---

## 4. No wallpapers

There used to be nine wallpapers, an upload, a hidden scene and a welcome animation. The owner asked for
all of them to go: text is easier to read on a plain page, and a frosted panel over a moving picture was
the most expensive thing a Raspberry Pi had to draw.

Apps that match the dashboard need telling. `/api/public/appearance` and the `#omos=` part of an app's
address therefore always say `wallpaper: "none"` and `wallpaperImage: ""`, and must go on saying so. If
the two fields were simply dropped, an app would keep the last picture it was sent.

---

## 5. Type

One family, **Inter**, for everything, headings included. **Noto Naskh Arabic** is bundled behind it, so
an Arabic name in the middle of an English page is drawn properly. Both come with the build: nothing is
fetched from another site. Figures that change or line up use `font-variant-numeric: tabular-nums`.

---

## 6. Movement

Movement says "this changed". A panel slides in, a row lights up under the pointer, a switch crosses
over. That is all: nothing lifts, bounces, tilts or arrives in a stagger.

**Reduced motion is not optional.** `tokens.css` turns every CSS animation and transition off when the
system asks for it. The Motion library animates from JavaScript, where that rule cannot reach, so
`App.tsx` wraps everything in `<MotionConfig reducedMotion="user">`. Keep both, and never work round
either for "just this one".

While something loads, show grey shapes the size of what is coming. A spinner on its own is only for a
button that is busy.

---

## 7. Right-to-left

- Logical properties only: `margin-inline-start`, `inset-inline-end`, `text-align: start`. Never `left`
  or `right`. The gate test counts these too.
- Names, addresses, versions and codes go in `<bdi>`, or an Arabic sentence scrambles them.
- A chart's time still runs from left to right in both directions, as its readers expect.
- An arrow that means "onwards" is turned round; a clock, a tick and a logo are not.

English is the only language that ships, so no masjid sees this yet. `/design-system` shows every part
in both directions, and that is where to check.

---

## 8. Contrast

- Text: at least **4.5:1**, whatever its size, on every surface it can sit on.
- The outline of a field, a checkbox, a focus ring: at least **3:1**.

`test/theme-tokens.test.ts` measures the token pairs in both themes, both styles and all five accents, and fails under
those figures. It cannot see a pair you invent on a page, so check those in the browser.

The focus ring is always visible for the keyboard (`:focus-visible`). Never remove it.

---

## 9. Never

- **No Quran, hadith or sacred Arabic** as decoration, sample text, a placeholder or a loading message,
  or anywhere it can be cut off, covered or dismissed. If religious text is ever right for a page, ask
  the maintainer first.
- **No raw error on screen.** Say what happened and what to do; the detail goes under "Technical details".
- **No raw colour, font or physical direction in a component.**
- **No sentence written into a component.** Every string goes through `t()`.
