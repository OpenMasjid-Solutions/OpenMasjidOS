<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Copyright (C) 2026 OpenMasjid-Solutions -->

# OpenMasjid app UI/UX spec

**Who this is for:** anyone — human or agent — building an app that runs on OpenMasjidOS.
Your app is its own container with its own web UI, on its own port. This is how to make it
look and feel like part of the masjid's dashboard instead of a website they happened to open.

**Your app is not part of OpenMasjidOS.** You keep your own licence and your own stack. Nothing
here is enforced by the platform — it is enforced by masjids noticing that your app looks wrong.

**One test.** A volunteer opens your app from the dashboard. Nothing about the transition should
feel like leaving. Same colours, same corners, same type, same warmth of language.

---

## 1. Get the masjid's look at runtime — do not hardcode it

The admin chooses a theme, an accent colour and a style, Plain or Colorful. **Two themes, five accents
and two styles are twenty looks**, and hardcoding one is wrong for almost everybody.

There are two ways in, and you should support both.

### 1a. The launch fragment (instant, no request)

When the dashboard opens your app it appends a URL fragment:

```
https://masjid.example/donations/#omos=eyJ2IjoxLCJ0aGVtZSI6ImRhcmsiLC4uLn0
```

It is **base64url of JSON**, and it is a fragment — never sent to a server, never logged.
Read it on first paint so there is no flash of the wrong theme.

```js
function omosAppearance() {
  const m = /[#&]omos=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (!m) return null;
  const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
  try { return JSON.parse(decodeURIComponent(escape(atob(b64)))); } catch { return null; }
}
// { v: 1, theme: 'dark'|'light'|'system', wallpaper: 'none', wallpaperImage: '', accent, s: 'colorful'|'plain', lang }
```

Apps that ignore the hash simply look like themselves — it is additive, never required.

### 1b. The public endpoint (live, CORS-enabled)

```
GET {OPENMASJID_BASE_URL}/api/public/appearance
```

```json
{ "v": 1, "theme": "dark", "wallpaper": "none", "wallpaperImage": "",
  "accent": "cyan", "lang": "en", "style": "colorful",
  "clock": { "show": true, "hour24": false, "timezone": "" }, "logo": "/api/public/logo" }
```

**The dashboard has no wallpapers any more: its background is plain.** Both always say `"none"` and
`""`, so an app that matches the dashboard shows one flat colour per theme, with no gradient, glow or
pattern, and clears an image it saved from an older version. If you could not read the answer at all,
keep the look you have.

`access-control-allow-origin: *` and `cache-control: no-store`, so your app's browser can poll
it and follow a theme change while open. `logo` is a **path** — resolve it against the same
origin you fetched appearance from. It is `""` when the masjid has set no logo; render their
name as a wordmark then, and never a broken image.

> **`OPENMASJID_BASE_URL` is injected into your container by the platform.** Never hardcode an
> address, and never assume `127.0.0.1` — inside a container that is *you*, not the platform.

**Apply the theme and the style before first paint**, on the root element:

```html
<html data-theme="dark" data-style="colorful">
```

`theme: 'system'` means follow `prefers-color-scheme`. Resolve it yourself to `dark` or `light`
and write the resolved value, so every selector has one thing to match on.

---

## 2. Tokens

Define these as CSS custom properties and use them everywhere. **Never write a raw hex in a
component.** They are the dashboard's own values (`packages/ui/src/styles/tokens.css`), and
`test/app-design-spec.test.ts` fails if this copy falls behind.

```css
:root, [data-theme="dark"] {          /* DARK IS THE DEFAULT */
  color-scheme: dark;
  --bg: #131416;             /* the page, and in Plain a card or table with an outline */
  --surface-1: #1d2023;      /* a field, a panel card */
  --surface-2: #2a2d32;      /* the top bar, a tag */
  --surface-3: #3a3f45;      /* the chosen part of a segmented control */
  --row-hover: #1b1e21;

  --line: #3b4046;           /* round a card or a table, and between rows */
  --line-strong: #565d65;    /* under a table's head, round what floats */
  --control-line: #818a94;   /* the edge of a field, a quiet button, a checkbox: 3:1 */

  --text-1: #f9fafa;         /* headings and figures */
  --text-2: #dee0e3;         /* body */
  --text-3: #b7bcc2;         /* secondary */
  --text-4: #949ca6;         /* hints, times */

  --ok: #39cc64;  --warn: #f0a020;  --bad: #f4757a;   /* text and dots */
}

[data-theme="light"] {
  color-scheme: light;
  --bg: #ffffff;
  --surface-1: #f3f4f6;
  --surface-2: #e5e8eb;
  --surface-3: #ffffff;
  --row-hover: #f4f6f8;

  --line: #ced3d9;
  --line-strong: #a9b0b9;
  --control-line: #7a828c;

  --text-1: #14171a;
  --text-2: #2b3036;
  --text-3: #50565e;
  --text-4: #5f666f;

  --ok: #167a3a;  --warn: #9a5b00;  --bad: #c1272d;
}

:root {
  /* A block with white text on it, a delete button included. The same in both themes. */
  --ok-solid: #1f7f3e;  --warn-solid: #a5650a;  --bad-solid: #b8383e;  --on-solid: #ffffff;

  --r-sm: 4px;               /* fields, buttons, tags, outlined cards */
  --r-md: 8px;               /* panel cards, dialogs, menus */
  --t-fast: 120ms;           /* a hover or a press */
  --t-panel: 220ms;          /* a panel arriving */
  --ease: cubic-bezier(.2, .8, .2, 1);
}
```

**Colorful** sets some of them again. Cards are a step above the page, with a soft shadow and rounder
corners. Keep the outline: it is what tells a white card from a pale page.

```css
[data-theme="dark"][data-style="colorful"] {
  --bg: #111316;  --surface-1: #1a1e24;  --surface-2: #232830;  --surface-3: #2e3540;  --row-hover: #21262e;
  --line: #343b45;  --line-strong: #4d5663;  --control-line: #7b8694;
  --card-shadow: 0 1px 2px rgb(0 0 0 / .28), 0 4px 12px rgb(0 0 0 / .16);
  --accent-soft-mix: 14%;
}
[data-theme="light"][data-style="colorful"] {
  --bg: #f1f4f8;  --surface-1: #ffffff;  --surface-2: #e6ebf1;  --surface-3: #ffffff;  --row-hover: #f5f8fb;
  --line: #cdd4dd;  --line-strong: #a7b1be;  --control-line: #737f8e;
  --card-shadow: 0 1px 3px rgb(15 23 42 / .06), 0 2px 6px rgb(15 23 42 / .04);
  --accent-soft-mix: 11%;
}
[data-theme][data-style="colorful"] {
  --accent-soft: color-mix(in srgb, var(--accent) var(--accent-soft-mix), var(--surface-1));
  --raised: var(--surface-1);   /* a card, a table, a menu. In Plain: var(--bg) */
  --r-sm: 8px;  --r-md: 12px;
}
```

Use `--raised` for a card, so one rule is right in both. Put these after the ones above.

**A filled button needs ink chosen for its fill.** Dark's `--bad` is a light red for text; white on it
is 2.7:1, well under AA, and that is the *delete* button. Fill it with `--bad-solid` instead.

---

## 3. The accent is the admin's choice, and it moves at runtime

`appearance.accent` is one of five, and each has its own values **in each theme**: a bright cyan that is
right on black cannot be read on white. Each comes with its own ink.

```css
:root, [data-theme="dark"],
[data-accent="cyan"] { --accent: #22d3ee; --on-accent: #00131c; }
[data-accent="teal"] { --accent: #2dd4bf; --on-accent: #00201b; }
[data-accent="sky"] { --accent: #38bdf8; --on-accent: #001524; }
[data-accent="violet"] { --accent: #a78bfa; --on-accent: #140a2e; }
[data-accent="gold"] { --accent: #fbbf24; --on-accent: #241800; }

[data-theme="light"] { --accent: #0b6580; --on-accent: #ffffff; }
[data-theme="light"][data-accent="teal"] { --accent: #0c6860; }
[data-theme="light"][data-accent="sky"] { --accent: #0369a1; }
[data-theme="light"][data-accent="violet"] { --accent: #6d28d9; }
[data-theme="light"][data-accent="gold"] { --accent: #855505; }
```

```js
const root = document.documentElement.dataset;
root.theme = resolved;              // 'dark' or 'light', never 'system'
root.accent = appearance.accent;    // an unknown one simply stays cyan
root.style = appearance.style;      // `s` in the fragment; none from an older OpenMasjidOS: keep yours
```

These attributes, and the stylesheet does the rest. Do not set the colours from script: the ink then has to
be set in the same breath, and forgetting it is how you get white text on gold at 1.67:1.

The accent means *"you can press this"* or *"this is the one chosen"*. It is never decoration.

---

## 4. Type

```css
--font: 'Inter Variable', Inter, 'Noto Naskh Arabic Variable', system-ui, -apple-system, 'Segoe UI', sans-serif;
```

One face for everything, headings included, at a normal weight or 600. The dashboard's body text is 13px
and its card titles 14px. **An app's own page may be larger**: a screen across a prayer hall or a tablet in
a lobby is not a desk. **Self-host the font** (see §8 — no CDNs).

**`font-variant-numeric: tabular-nums` on every prayer time, countdown, money amount and
counter.** Proportional digits make a clock jitter as it ticks.

---

## 5. Surfaces, spacing, motion

- **The background is one flat colour**, `--bg`. No wallpaper, pattern, glow or blur, and one gradient
  only: the band at the top of a page in Colorful.
- **A box looks like a box.** A card or a table is `--raised` with a 1px `--line` round it, `--r-sm`. A panel
  card inside something is `--surface-1`, `--r-md`. If a page looks bland, its lines are too weak.
- A field, a quiet button and a checkbox have a `--control-line` edge, so people can see what to press.
- **Very little movement.** A colour changes on a hover (`--t-fast`); a panel slides in (`--t-panel`).
  Nothing bounces, lifts, or enters one after another.
- While something loads, show the shape of what is coming, not a bare spinner. Never redraw what is already
  on the screen because it was asked for again: prayer times refresh every minute, and a screen that
  re-animates each time never settles.
- A finger needs 44px. Rows and controls grow for one (`@media (pointer: coarse)`).

---

## 6. Right-to-left is not optional

Arabic and Urdu are first-class. **Use logical properties everywhere.** This is the single
easiest thing to get wrong and the single easiest to prevent.

| Never | Always |
|---|---|
| `margin-left` / `padding-right` | `margin-inline-start` / `padding-inline-end` |
| `left:` / `right:` | `inset-inline-start` / `inset-inline-end` |
| `text-align: left\|right` | `text-align: start\|end` |
| `border-left` | `border-inline-start` |
| Tailwind `ml-* pl-* left-* text-left border-l` | `ms-* ps-* start-* text-start border-s` |

**`transform: translateX()` is physical and has no logical form.** If you move something along
the inline axis, flip its sign under `[dir="rtl"]`. A toggle whose thumb travels with
`translateX(+1.2rem)` walks straight out of its own track in Arabic — that shipped here, in two
separate components, before a test caught it.

Set `dir` on the root from `appearance.lang`. Test by forcing `dir="rtl"` and looking.

---

## 7. Accessibility

- **WCAG AA in both themes.** Check ink on *filled* elements specifically — that is where it
  fails, and a delete button is the worst place for it to.
- Everything reachable and operable by keyboard. Visible focus:
  `outline: 2px solid var(--accent); outline-offset: 2px`.
- Dialogs trap focus, close on Escape, and **return focus to whatever opened them**. Prefer a
  real primitive (Radix, or your framework's) over hand-rolling this — every hand-rolled one we
  have audited was missing at least two of the three.
- **Honour `prefers-reduced-motion` unconditionally.** Collapse to instant or opacity-only. Not
  a setting, not a toggle — the OS already told you.
- Live regions for anything that changes on its own (a prayer time rolling over).

---

## 8. Constraints that come from where this runs

- **No CDNs. None.** Fonts, icons, scripts, analytics. A masjid may be LAN-only with no route
  to the internet at all, and the dashboard itself ships zero external requests. Bundle it.
- **A Raspberry Pi is a target, not an edge case.** Lazy-load heavy routes. Watch your bundle.
  Continuous GPU animation and stacked `backdrop-filter` are what kill these boxes.
- **Multi-arch image, `amd64` + `arm64`.** An arm64-less image cannot be installed on a Pi.
- **Publish your web port** in your compose file — the platform reads it to build the "Open" link.
- **Never write into another app's data**, and never mount the Docker socket. The install-time
  gate refuses both outright, and no amount of agreeing will change it.

---

## 9. Voice — the part most apps get wrong

**Your user is a masjid volunteer, not a sysadmin.** Often a trustee in their sixties doing this
on a Sunday. Write for them.

| Don't | Do |
|---|---|
| "Deploy container" | "Install" |
| "Exited (0)" / "SIGTERM" | "This app isn't running" |
| "Invalid input at field 3" | "That date doesn't look right — try 12/04/2026" |
| "Operation failed" | "We couldn't save that. Check your internet and try again." |

- Errors say **what happened and what to do next**, in one or two sentences.
- **Never show a raw stack trace.** Log it; show a tidy message with a "view technical details"
  expander if someone needs it.
- Say what a button will do: "Send receipts", not "Submit".
- Never report success you cannot verify. "Queued to send" is honest; "Sent" is a claim about
  something you did not watch happen. This project has been bitten by exactly that wording.

---

## 10. Dates, times, money, names

- **Show Hijri and Gregorian together** wherever a date appears.
- Prayer and iqamah times in `tabular-nums`; respect the masjid's 12h/24h choice.
- **Never assume the browser's locale is the masjid's.** Take the timezone from your own
  settings, not from the device — a trustee checking on holiday must not see shifted times.
- Money via `Intl.NumberFormat` with the masjid's currency. **Never hardcode `$`.** Mind
  zero-decimal and three-decimal currencies (JPY, KWD): dividing minor units by 100 regardless
  misreports a Gulf masjid's KWD by 10×.
- Render names as given. Do not title-case, truncate or transliterate them.

---

## 11. Religious content — read this before you decorate

- **Do not put Quranic verses or sacred Arabic text into decorative chrome** — loading
  spinners, empty states, watermarks, throwaway UI. If sacred text appears it must be
  intentional, correct, complete and dignified. When unsure, ask the masjid; do not improvise.
- Decoration means **geometric and architectural** motifs: girih tessellation, arches, domes,
  minarets, the crescent.
- **No figurative or human imagery** in default assets, illustrations or empty states.
- Bundle a proper Naskh face for Arabic. Do not let it fall back to a system serif.

---

## 12. Your app owns its own settings

What your app does is **yours**: calculation method, Asr madhab, schedules, amounts, wording. Collect
it in your own `settings:` block or your own screens, and store it yourself. Nothing is ever injected.

The masjid's own facts are different. Its name, address, time zone, currency, contacts, logo and
(optionally) coordinates can be filled in once, in the dashboard's **Settings → Masjid profile**, and
your backend can read them (`GET /api/fabric/masjid`,
[`APP_MANIFEST_SPEC.md`](APP_MANIFEST_SPEC.md) → *The masjid's profile*). Use them so nobody types the
same address into five apps:

- **As a starting value, never as an order.** Fill an empty field and mark it "From OpenMasjidOS". What
  the admin typed in your app always wins, and when the two differ offer a "Use OpenMasjidOS's" button.
- **Don't freeze it.** Saving some other field must not turn an inherited value into your own copy.
- **Currency, time zone and coordinates never change by themselves** on an app that is already in use.
  Old donations are in the old currency, and prayer times follow the coordinates: ask first.
- **Every field may be empty**, and an older OpenMasjidOS answers 404. Your app works without it.

### Links from the dashboard

The dashboard opens your app at an exact place: this screen, that kiosk. Such a link **opens and
highlights, and never does anything**: showing something else, flashing, pairing, saving and sending
wait for a person to press the button. The rules are in `APP_MANIFEST_SPEC.md` → *Links into an app*.

---

## Checklist

Before you call an app done:

- [ ] Reads the launch fragment, and applies the theme **before first paint**
- [ ] A plain background when it says `wallpaper: "none"`, and any saved image cleared
- [ ] Links into it survive sign-in, and only ever open or highlight
- [ ] Polls `/api/public/appearance`, or at minimum re-reads on focus
- [ ] All five accents look right, in **both** themes and both styles — including the ink on filled buttons
- [ ] `dir="rtl"` renders correctly; no physical properties; `translateX` signs flipped
- [ ] AA contrast measured, not eyeballed, in both themes
- [ ] Keyboard-complete; dialogs trap focus and return it
- [ ] `prefers-reduced-motion` kills every animation
- [ ] Zero external network requests in the built output
- [ ] Multi-arch image; web port published
- [ ] Hijri + Gregorian; `tabular-nums`; `Intl.NumberFormat` for money
- [ ] Every string readable by a volunteer, with no jargon and no raw errors
- [ ] No sacred text used as decoration

---

## Reference

- `docs/APP_MANIFEST_SPEC.md` — the catalogue contract and the Fabric (SSO, email, alerts,
  WhatsApp, app-to-app calls)
- `docs/FABRIC_APP_LINK_AND_TUNNEL.md` — app-to-app calls and per-app internet exposure
- `docs/design-system/CONSUMING.md` — for apps that are themselves React and want the
  platform's own components rather than matching them by hand
