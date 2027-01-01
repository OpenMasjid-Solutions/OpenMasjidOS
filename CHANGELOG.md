<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Copyright (C) 2026 OpenMasjid-Solutions -->

# What's new in OpenMasjidOS

Newest first. The dashboard reads this file (Settings → Advanced → **What's new**),
so keep the wording plain and friendly — a masjid volunteer is the reader, not a
sysadmin. One `## <version>` heading per release, then short bullets.

## Unreleased

> This section exists only on `dev` and is the full working record — fixes, internals, CI,
> docs, dependencies. At release time it is rewritten into a `## X.Y.Z` section holding only
> what a masjid would notice (CLAUDE.md §18).

### Chat apps and the AI assistant

- **Settings → WhatsApp is now Settings → Messaging**, with tabs for WhatsApp, Discord, Signal,
  People and the AI assistant. Old links to the WhatsApp page still work.
- **Run things from Discord.** Connect your own Discord bot and send it the same commands you can
  send over WhatsApp: in a direct message, or in a server with `/omos`, by naming the bot first
  (`@YourBot os stats`), or with the prefix (`!os stats`). The answer is always private: the bot
  never writes in a channel, and people who are not on your list hear nothing at all. The prefix
  in a server channel needs *Message Content Intent* switched on at Discord; Settings says how, and
  everything else works without it. The bot connects out, so nothing is opened on your network. Off
  until you turn it on.
- **Choose what commands start with.** `!` can be changed to `?`, `.` or any one to three signs, under
  Settings → Messaging → People. It is the same on WhatsApp, Discord and Signal.
- **Run things from Signal.** The same commands from a phone number kept for the masjid. The number is
  registered with Signal on this machine: solve Signal's puzzle, type the code it sends, set a PIN and
  a name. There is no code to scan and no phone to keep. Your backups hold the account, so a restore
  brings it back. When somebody on your list gets a new phone, Settings asks you to check it is really
  them before their commands work again. It needs a small Signal app, on the Development channel only
  for now. Off until you turn it on.
- **One list of people.** Each person has one set of permissions, whichever chat app they use. To
  link their Discord or Signal account, press Link and have them send the code. Everyone you had
  added for WhatsApp is still there with the same permissions.
- **Write in plain English, or send a voice note.** An optional assistant (Qwen3 and Whisper) runs
  on your own machine and turns ordinary words into one of the commands that person may already
  use. Anything that changes something is shown back to you and waits for a YES. It is off, and
  nothing is downloaded, until you set it up. It uses at most two processor threads, gives way to
  your apps, and uses no memory after five quiet minutes.
  - **It is optional and heavy.** It can slow a small server (an N100 or N150 with 8 to 16 GB of
    memory) while it works, so Settings says so and asks you to agree before anything is downloaded
    and again before it is turned on. Commands starting with `!` need none of it. The smaller model
    (Qwen3 1.7B) is the one recommended; the larger one is there if you want it.
  - Voice notes work on Discord and Signal. WhatsApp voice notes wait for a change in OpenWA.
- **Alerts can go to Discord and Signal** (on the Alerts page, off until you choose them). Two new
  alerts tell you by email or webhook when Discord or Signal stops working.
- *Something was changed from a chat app* now says who did it and on which chat app.
- Turning WhatsApp off with "delete everything" removes phone numbers from the list and keeps
  people who also have Discord or Signal linked.
- For developers: `commands.json` gains `prefix`; `COMMAND_PREFIX` is gone, use `getCommandPrefix()`.
  Discord intents are 37376, or 4608 without Message Content. The gateway contract in
  `docs/SIGNAL_GATEWAY.md` lists the register, verify, PIN, profile and unregister routes, and no
  linking ones.
- For developers: `commands/channels.ts`, `commands/pairing.ts`, `commands/receive.ts`, `ai/*`,
  `notify/{discord,signal}-gateway.ts`, `system/{discord,signal}-monitor.ts`,
  `store/{discord,signal,assistant}.ts`. No new dependencies, and no change for apps. Going back
  to an older version drops people who have no WhatsApp number.

### Security

- **Dependencies with known security holes are updated**: `vite` (critical), `react-router`,
  `systeminformation`, `ws`, `engine.io-client` and `zod` 3 → 4 (high), and `fastify`,
  `@fastify/static`, `nodemailer`, `protobufjs`, `glob`, `minimatch`, `semver` and `fast-uri`. The
  CI `audit` job passes again. Still reported, all moderate and all needing a major version or an
  override: `esbuild` (its development server, which we do not use), `i18next`, and `uuid` through
  `dockerode` (a function it does not call).
- **A malformed WebSocket request can no longer leave a connection open.** The router refuses some
  addresses (`/%zz`, an over-long name) before any of our checks run, and the connection stayed
  open for good, without signing in. They are closed now (`closeUpgradesTheRouterRefuses`).
- **The check every app's setup file goes through before it runs is now an allow-list**
  (`apps/compose-validate.ts`). It listed dangerous settings, so ones it had never heard of passed
  with no warning, and several gave an app full control of the machine: `use_api_socket`,
  `post_start`/`pre_stop` hooks with `privileged: true`, `provider`, `runtime`, `gpus`,
  `label_file`, `security_opt: label:disable`, the external network named `host`, `macvlan`
  networks, and volume `driver_opts` written with variables (`type: ${C:-none}`) or as `overlay`
  or `proc`. Now any service setting that is not on a reviewed list is flagged, along with any
  driver or driver option, any folder of the server (`/srv` and `/mnt` were let through), any
  existing network, an `env_file` under `~`, and a variable in the image name. All twelve official
  app setup files (Stable and Development) pass unchanged and are now a test fixture.
  - What a masjid may notice: a community or custom app that uses one of these asks for the "I
    understand the risk" tick where it did not before; one already installed keeps running, but a
    restore holds it until someone agrees on the dashboard, and it is no longer restarted
    automatically when the machine's address changes.
  - OpenMasjidAPPS `scripts/validate-compose.mjs` must carry the same rules.
- **The same check now also flags `container_name`, and labels that could pose as another app**: a
  variable in a label's name, or a `com.docker.compose.*` / `com.openmasjid.*` label, on services
  and on volumes, networks, secrets and configs. All official apps still pass. Many community apps
  set `container_name`, so more of those will ask for the "I understand the risk" tick.
- **A payments app can only read the Stripe accounts you gave it.** Any app that takes card payments
  could read every account's secret key. You now choose the accounts when you install the app, or
  under each account in Settings → Payments, and it cannot see or fetch any other. The apps need no
  change.
  - Apps already installed keep the accounts that exist when this update arrives, so donations go on
    working; an account you add later is only for the apps you tick. **With more than one account,
    open Settings → Payments once and untick the apps that should not use each one.**

### The new console

The whole dashboard has been drawn again. Every feature that was there is still there; most are in a
new place.

- **A plain background, and clearer boxes.** The wallpapers, your own wallpaper picture, the hidden
  scene and the welcome animation are gone, from the sign-in page too. Cards, tables and panels have
  outlines you can see, in dark and light and with all five accent colours. Apps set to match
  OpenMasjidOS are told there is no wallpaper, so they clear the picture they had saved.
- **Plain or Colorful** (Settings → Appearance → Style). Colorful has cards that stand off the page with
  softer corners, a coloured band with the page's name on every page, and more of your accent colour.
  Plain is the quiet look. OpenMasjidOS starts in Colorful, and an app that follows its look is told
  which one you chose, and how you like your clock (`style` and `clock`, for app authors). Both are kept
  on this server now, so every browser you sign in from gets them.
- **A bar across the top and a rail at the side** take the place of the dock. The bar has a tab for
  each app, one that is stopped too, with a grey dot (or only the ones you pin), your masjid's name (once it is in Settings → Masjid profile), the updates, and the
  search; the rail has Dashboard, Topology, Devices, Apps, App
  Store, Files, Activity, Alerts and Settings. On a phone the rail is along the bottom.
- **Search** (press `/`, or Ctrl or Cmd and K) goes straight to a screen, kiosk, card reader, camera,
  timetable, app or the very setting you named.
- **Dashboard**: the machine's processor, memory and storage over the last hour, day, week or month;
  what each app is using; the screens, kiosks and card readers. New: **whether the internet is
  working**, **money given** through your giving apps, **what needs attention**, each with a link to where it is put right, and **what each screen is
  showing and what it changes to next**.
- **Alerts**: on a phone or a narrow window each alert has its description and its switches under its
  name, so nothing slides off the side. An app's description of an alert is shown whole. It used to
  stop at 200 letters, in the middle of a word. (Apps you already have show it after their next
  update.)
- **Topology**: a map of the internet, this server, your apps and every device, and what each one says
  about itself.
- **Devices**: every screen, camera, encoder, kiosk and card reader in one list.
- **Links that go to the exact place.** A screen, camera, timetable or kiosk opens in its own app on that
  very one, at the masjid and from outside. A link only opens the place: nothing is changed, flashed or
  sent until somebody presses the button there. Apps can link to each other the same way
  (`/open/<app>?to=…`); from outside the masjid such a link asks you to press Open first.
- **Apps open in the same browser tab** as the dashboard, wherever you open them from. The Back button,
  or OpenMasjidOS in an app's own bar, brings you back. If you have unsaved changes, a file uploading or
  a terminal open, your browser asks first.
- **Our apps open inside the dashboard.** At the masjid, Display, Donations, Kiosk, Students and Companion
  open under the same top bar, with no page load. Once opened, each stays ready until you sign out: go to
  another page and come back, and it is there at once, where you left it, with anything you were typing. If
  something is not saved you are asked before you sign out or close the tab. Stopping or updating an app
  closes it here, so save first. From outside, and for every other app, nothing changes. If your browser has
  to be told once for each app that its page is safe (Firefox does), it says so, with a button for it. Each
  app needs its own update for this; one without it offers a button that opens it on its own.
- An app's panel is now at `/apps?panel=<app>`. Old `/apps/<app>` links, in emails too, still go there.
- **An app that is stopped says so**, under the same top bar, with a button that starts it and then opens
  it. It used to be a browser error when you came from another app. An app at the address `/app`, if you
  have one, moves to the next free address.
- **Activity**: sign-ins, installs, updates, restarts, backups and alerts for the last 30 days. It never
  holds an address, a donor, a family or an amount.
- **Settings → Masjid profile**: the masjid's name, address, time zone, currency, email, phone, website
  and place on the map, once, for the apps that can use them (`GET /api/fabric/masjid`, on the masjid's
  network only).
- For apps: `GET /api/fabric/shell` gives an app's own admin pages the masjid's name and the installed
  apps, to draw the same top bar as the dashboard. An app's own search can send somebody on to the
  dashboard's with `/?search=1&q=<words>`.
- **On a phone, every app is one tap away.** A row of their symbols sits under the top bar on every page,
  the top bar says which app you are in, and the Dashboard shows your apps before the server and its
  graphs. Every page and pop-up was checked on two sizes of phone: the Save bar no longer makes a page
  slide sideways, the backup destination fits, and a window no longer covers the apps.
- **On a phone, nothing floats over a page.** Filters is a button above the list instead of in the corner over
  it, the map's zoom buttons are in a row under the map, and the open tab along the bottom is shown by its
  colour alone.
- **Settings** has a list of sections with an Overview. Alerts are a page of their own.
- **Leaving with something unsaved asks first**, on every page with a Save button and in the windows
  where you paste a key, and so does signing out.
- **Our own apps have plain symbols**, easy to tell apart at a glance: a screen with a clock for Display,
  a card for Donations, a phone with a clock for Companion, a card being tapped for Kiosk and a book for
  Students. The App Store still shows their logos.
- **An update or a restart no longer loses the last few minutes** of Activity and of the graphs: they are
  saved before OpenMasjidOS stops (`saveOnStop`). It also stops at once now, not ten seconds later.

### Dashboard

- **App Store: an app you have has an Open button** instead of a dead "Already installed".
- **Settings → Remote access is calmer.** A working tunnel is one line, with the address, token and
  guide behind *Edit tunnel*. Two-step sign-in can be set up from that page. *Recently turned away*
  is now *Blocked requests*, folded away, with the technical parts under *Technical details*.
- **From outside, the tunnel's switch, address and Remove are locked** and say *Change at the
  masjid*, as the token box already did. Turning managing-from-outside off still works from there.
  Only the screen changed; the server's rules are the same.

### Fixes

- **A mistyped current password no longer breaks the next try.** Changing your password, or two-step
  sign-in, with the wrong current password made the page forget its key, so the right one was then
  refused with "Please sign in to continue".
- **The apps folder can't be renamed or deleted in Files**, however its name is written: `apps/`, with
  a slash after it, got past the check that was there.
- **A chargeback warning is no longer lost if it cannot be sent.** The dispute was marked as dealt
  with before the alert went out, so mail or a webhook that was down at that moment lost it for good.
  It is marked only once the alert has gone out, and tried again at the next check until then.
- **Renaming a Stripe account can no longer send payments to the wrong one.** An account was found by
  its id or its name, whichever came first. The id always wins now, and a name two accounts share
  matches neither.
- **Uploading a file no longer silently replaces one with the same name.** Files asks first, for each
  file, and the server refuses without that answer.
- **An app whose update will not start is running again afterwards.** Docker removes the old
  container before it starts the new one, and only the old FILES were put back, so the app stayed
  down while the window said "Nothing was changed" and the offline alert was held back. The previous
  version is now started again. If it will not start either, the update ends as stopped part-way,
  says the app is not running, and lets the alert through. An app that was off, or is held for
  review, is left off.
- **A backup of any size can be restored if the disk has room.** The upload stopped at 2 GiB and
  the restore at 8 GiB unpacked, with nothing said when such a backup was made. The free space on
  the disk is the only limit now, and the refusal says so.
- **"Share over the internet" no longer carries over from one community app to the next.** The tick
  stayed set when the install window was closed and opened for a different app.
- A WhatsApp gateway that is only rate-limiting the platform (HTTP 429), starting (409) or failing
  (5xx) is no longer read as "the phone was signed out", which paused the queue and asked for the
  phone to be linked again.
- A signed-out browser tab still asking for live stats is logged at debug, not as an error.
- Fastify's `maxParamLength` moved to `routerOptions`, ending the FSTDEP022 warning at every start.

### Docs

- The README, `docs/REMOTE_ADMIN.md` and `docs/SECURITY.md` said the tunnel never carries the
  dashboard, that managing from outside was only on Development, and that it had an address of its
  own. Since 0.51.2 it is on Stable too, off until an admin switches it on with two-step sign-in, at
  the apps' own address.

### CI

- `cla.yml`'s header now documents the repository Actions policy it depends on ("CLA Assistant:
  allow pull_request_target"). Since 2 December 2026 GitHub blocks `pull_request_target` on public
  repositories unless a policy allows it, and without one the `cla` check never reports. Comment
  only; the workflow is unchanged.

### Tests
- Our apps inside the dashboard are tested with the real daemon and in a real browser (Chrome, Chromium or Edge),
  with a page in the frame of each of the five apps that attacks the dashboard and the other four, and that
  tries to read what is typed while it is hidden. With no browser on the machine those tests are
  skipped; on CI they fail instead.

- `remote-update.test.ts` no longer assumes the running build is a Development build. Three tests
  took "switched back to Stable" and "a newer build" as fixed strings (master 0.51.1, dev
  0.51.2-dev.99), which held only while VERSION was a 0.51.2 prerelease, and failed on the 0.51.2
  release itself. They now pick the other channel from the running build and use a far-future
  version for "newer"; the suite passes as 0.51.2, 0.51.2-dev.22 and 0.51.3-dev.1.

## 0.51.2

A big release. The headline is something masjids asked for: you can now look after OpenMasjidOS
from home, safely. It also brings two-step sign-in, a security update to the software everything
runs on, and a long list of fixes to backups, restores and updates.

**Manage OpenMasjidOS from outside the masjid** (off until you turn it on)

- If you already share apps through remote access, your dashboard can now open at that same
  address — for example `omos.example.org` — from anywhere. There is nothing extra to set up in
  Cloudflare. Turn it on in **Settings → Remote access**.
- It only switches on once two-step sign-in is set up, and from outside every sign-in asks for your
  password *and* a code from your phone. At the masjid you sign in exactly as before.
- From outside, almost everything works as it does at the masjid: your apps (press **Open** and you
  are signed in), files, updates, backups and restores. A few things still need someone at the
  masjid — replacing the tunnel token, and uploads larger than 100 MB.
- Anything that would cut you off from outside asks first, and a restore or an update that would
  lock you out is refused rather than carried out.
- Your apps need their own updates for this: Display 0.71.0, Kiosk 0.13.0, Donations 0.45.0,
  Companion 0.3.0 and Students 0.52.0 all open properly from outside, and none of them accepts its
  own password from the internet any more.

**Two-step sign-in**

- Set it up in **Settings → Account**: scan the code with an authenticator app, and keep the ten
  backup codes somewhere safe. A code emailed to you can also be allowed, alongside the app.
- It is only asked for when you sign in from outside the masjid.
- Lost your phone and the backup codes? Run the install command again on the server and choose
  **Reset sign-in** — it can turn two-step sign-in off.

**Things you may have run into**

- **"It keeps asking for the control panel password."** Every restart or update used to sign you out
  without saying so, and your apps then asked for their own passwords. Signing in now survives
  restarts and updates.
- **Updates and restores now say how they really ended.** The windows used to announce "Update
  applied" or "Restore complete" even when nothing had changed. Now they say what happened, and
  after a restore the dashboard reminds you of any app that needs a look.
- **Backups.** Every backup now includes every app's data (an app restored earlier could be left out
  without a word), a backup that fails shows as a failed download, a restore that would fill the
  disk is refused before any app is stopped, and an off-site backup that loses its destination no
  longer blocks every backup after it.
- **App settings arrive exactly as you typed them.** A password containing `$` or `#` used to reach
  the app changed.
- **Phone numbers.** A 0 typed after the country code is dropped for you, and a number starting with
  0 is refused instead of being accepted and never delivered.
- **The disk and memory figures on the dashboard now match** what the machine itself reports.
- **Settings is split into sections**, so you can go straight to the one you need.
- **Messages say what to do**, not how things work inside.
- **The installer** now works on Fedora 41 and newer, Rocky, Alma and RHEL; Repair no longer moves
  you to a newer build; and Remove also turns off the remote-access tunnel.

**Keeping your server safe**

- **OpenMasjidOS now runs on Node.js 22.23.4,** which fixes ten security problems published on
  21 October, one of them serious. If Stripe emailed you about your Node.js version, this is the
  update it means — and please update your apps too.
- **An app restored from a backup can no longer be started without someone agreeing to it**, so a
  tampered backup cannot quietly run something dangerous.
- **Nothing can be changed while a backup is being restored**, so a change can't be silently undone
  when the restore finishes.
- The libraries OpenMasjidOS is built on were updated past published security problems — among them
  the web server itself and the part that sends your email.

## 0.51.1

A maintenance release. Most of it is work you will not see — a full review of the
whole project turned up a set of problems before any masjid ran into them — but a
few of the fixes are things you would have noticed.

**Things you may have run into**

- **Buttons showed no icon until you hovered over them.** The "Update now" icon was
  being drawn in exactly the button's own colour. Choosing any accent other than the
  default also made light mode's buttons hard to read, because the accent changed the
  button but not the writing on it.
- **Dialogs could open behind a window.** If you had a log, terminal or file window
  open and then confirmed something, the dialog appeared behind it — the screen
  dimmed and nothing else happened, which looked like a freeze. One press of Escape
  also used to close two things at once.
- **Renaming a file needed a mouse.** The rename box could not be reached with the
  keyboard. Escape now cancels a rename.
- **WhatsApp could not be told it was working again.** After OpenMasjidOS detected
  that your WhatsApp link had dropped, releasing your held messages simply had them
  held again a few minutes later, with nothing on screen explaining why.
- **Update emails could repeat.** If your internet was down when OpenMasjidOS checked
  for an update, it treated that as "nothing new" and forgot it had already told you
  — so the same update was emailed again once the connection returned.
- **A phone number that was not on WhatsApp when first checked stayed refused**, even
  after it joined.

**Keeping your server safe**

Several ways in were closed before anyone found them. In plain terms: the file
browser could reach the file that defines OpenMasjidOS itself, and could delete an
app's folder wholesale; an app could describe itself as official and be published to
the internet without being asked; and a stranger could hold connections open through
your remote-access link. None of this was reported by a masjid — it came out of a
review — and none of it needs anything from you beyond updating.

**Reading the documentation**

If you or a volunteer has ever read the project's own documentation, parts of it
described software that was never built — wrong colours, wrong addresses, features
listed as missing that have shipped for months, and settings that do not exist. It
has been checked line by line against the code and corrected.

## 0.51.0

**Run your masjid's server from WhatsApp**

- **An authorised phone can now do things by sending a message.** `!os stats` for how the
  server is doing, `!os apps` for what is running, `!os restart 2` to bring a stuck display
  back, `!os update 3` to update one app — and each app can offer its own commands under
  `!<app>`. This is for the box in the cupboard: fixing a wedged screen no longer means being
  at the masjid with a laptop.
- **Off until you turn it on, and nobody can use it until you add them.** Settings → WhatsApp →
  Commands. The warning there says it plainly: whoever holds one of those phones can start,
  stop and update your apps, with no password step. Each person gets a tick per app, plus a
  separate "view" and "control" for the server itself.
- **A number that is not on your list gets no reply at all** — not even a refusal. Answering
  would confirm to a stranger that this number runs your server.
- **Ordinary conversation is untouched.** Every command starts with `!`; anything else is not
  read as a command, not logged and not replied to. Commands sent in a group do nothing.
- **An app can ask you a question and you just reply.** `!display schedule-iqamah` → "Which
  prayer?" → `Maghrib` → "What time?". Send `exit` to leave it, or ignore it and it lapses on
  its own. Every mutating command also emails you, so you find out even if it wasn't you.

**Fixed — light mode is readable again**

- **Light mode was putting dark text on a dark background, whichever wallpaper you picked.**
  The light theme had its own pale backdrop all along, but every wallpaper was defined as a
  dark one and quietly overrode it. Each wallpaper now has a light version that keeps its
  colour — Ocean is still blue, Forest still green — so the picker means the same thing in
  either theme.

**Fixed — being told the truth about updates**

- **Updating an app said "Done" even when the new version could not start.** Docker counts an
  app as started the moment its container is created, so an app that boots, fails, and
  restarts for ever looked like a clean update. It now waits to see whether the app stayed
  running, and if it didn't, says so and shows the last thing the app printed.
- **Returning to Stable no longer says your apps are "moving to the Development version"** —
  the exact opposite of what it was about to do.
- **`!os update` no longer refuses with "I've hit today's WhatsApp limit".** It was checking a
  sending allowance that replies never use, which blocked real work for no benefit. Asking to
  update an app that is already current now simply says so.
- **After typing a pairing code, the page tells you the moment your phone links** — with a
  confirmation, instead of leaving you to reload and guess.

**Fixed — accessibility**

- **"Reduce motion" is now honoured everywhere.** Panels, dialogs and the opening animation
  respected the setting in some places and ignored it in others; if you have asked your phone
  or computer for less movement, the dashboard now listens throughout.

**Security**

- A full audit of the whole project. Nothing here was known to have been used against a
  masjid, and none of it was reachable from the internet without remote access switched on —
  but four ways of slipping past a check have been closed, including one that let a specially
  written web address skip the dashboard's protection against requests from other sites, and
  one that let anything on your network choose the visitor address your apps recorded.
- **Worth knowing if you use more than one Stripe account:** an app you install can currently
  read the keys for *all* of them, not only its own. Everything involved stays on your local
  network, but if you keep separate accounts for, say, school fees and general donations,
  treat each Stripe app as having access to both. Fixing it properly needs the apps updated at
  the same time, so it is deliberately not in this release.

**Documentation**

- A sweep of every page. Several described things that were never built — the setup guide
  promised an `openmasjidos.local` address and an installer that configures a fixed IP, and
  the networking page gave the wrong address for the dashboard entirely. All corrected to what
  actually ships, and the 0.50.4 release notes, which were missing from the Development
  channel, are back.

## 0.50.4

- **Coming back to Stable now finishes.** Returning from Development builds could get stuck in a loop: your apps and OpenMasjidOS would update, the dashboard would restart, and after signing in the whole thing would start over. It now runs once and stops.
- **OpenMasjidOS no longer reinstalls the version it is already running.** Asking it to update when there is nothing new tells you so instead of restarting the dashboard for no reason.

## 0.50.3

- **Fixed a fault that could stop a new version from being published at all.** The build for Raspberry Pi hardware could stall indefinitely, so an update could be announced and then fail to download. Both kinds of hardware are now built directly, and a stalled build fails quickly instead of hanging.
- **Security updates to two libraries OpenMasjidOS is built on** — the dashboard's page router and an internal id generator. Neither problem could be reached the way OpenMasjidOS uses them, but we keep these current rather than waiting until one can be.

## 0.50.2

- **Updates now install the exact version they told you about.** OpenMasjidOS was fetching whichever build was newest at that moment, which on rare occasions was a different one — so an update could appear to succeed while leaving you on the previous version, and keep offering itself. It now downloads the precise version named in the update, and says plainly if that build is still being prepared.

## 0.50.1

- **The "no apps yet" panel now shows the OpenMasjidOS logo** instead of a generic masjid drawing, so it matches the mark on your dock, login screen and splash.
- Behind the scenes: a build fix so a released version number always points at the exact build that was published. Nothing you'll notice.

## 0.50.0

- **Development builds now have version numbers, and updates work exactly like Stable.** Before this, a Development build carried the same version number as the Stable release it came from, so there was nothing to compare and nothing to tell you about — no notification, and an update button with nowhere to go. Development builds are now numbered (like the `0.50.0-dev.1` above), so you get the same "a new version is available" message, the same email, and the same one-click update as on Stable.
- **You are told when a new Development build is ready.** Properly, and only when there genuinely is one.
- **An update installs the exact version you were told about.** Previously it fetched whichever Development build happened to be newest at that moment, which could be a different one from the version in the message.
- **If a build is still being prepared, it now says so** instead of blaming your internet connection.

## 0.49.3

- **Development mode now actually runs Development builds.** Switching to Development downloaded the new version but then started the old one again, so the box stayed on Stable while the dashboard said Development — which meant none of the Development fixes could ever reach you, including the one that makes app updates work.
- **App updates on Development work again.** They were reporting "nothing was changed" even when a new build was waiting.

## 0.49.2

- **You are told when a new Development build is ready** — but only when there genuinely is one, not on a guess. On Development the version number never changes, so OpenMasjidOS compares the actual app image instead.
- **App update messages now say what they actually mean.** Moving an app to another channel was being shown as a version upgrade with an arrow, which produced nonsense like "v0.66.1 → v0.66.0". A channel move now says it is a channel move, and a Development build check says that, instead of pretending a version changed.
- **No more emails about updates that are not updates.** You are only emailed when an app genuinely has a newer version. Switching channel, and the constant "there might be a new Development build", are shown in the dashboard where they belong rather than sent to your inbox.

## 0.49.1

- **Switching to Development no longer means deleting and reinstalling your apps.** Each app now offers an Update that moves it to the Development version, keeping all its data and settings. Before this, because both versions carry the same number, the app said it was already up to date and there was no way across.
- **You choose which apps come with you.** Nothing moves until you press Update, so an app you would rather leave alone stays exactly as it is.
- **Coming back to Stable now puts everything back on its own.** Your apps are returned to their Stable versions one at a time, keeping their data, and OpenMasjidOS follows them back — no checklist to work through.
- **No more pestering about updates on Development.** There is no release to install on Development, so the dashboard now simply tells you that is where you are, and Settings offers to pull the newest build when you actually want it.

## 0.49.0

- **You can now choose between Stable and Development versions.** In Settings, under Advanced, pick which version of OpenMasjidOS and your apps this masjid runs. **Stable** is tested and is what we recommend — it is what you are on unless you change it.
- **Development** is what we are still building. It changes every day, it is not tested, and it can stop your apps working. We ask you to confirm before switching, and we tell you plainly what can go wrong.
- The choice covers everything together — OpenMasjidOS, the App Store and every app — so you are never running a mix.
- After switching, your apps stay as they are until you press update. Nothing restarts behind your back, so a prayer times screen will not go blank while you are reading the page.
- Coming back to Stable puts your apps back to their Stable versions and keeps their data. We warn you first: a Development version can change things in ways that do not go backwards cleanly, so restore a backup if something looks wrong afterwards.
- If we cannot reach the Development app list, nothing changes and you stay where you are.

## 0.48.1

- You can now open "What's new" straight from the account menu in the top-right, instead of going into Settings to find it.
- Added the release notes for everything since 0.47.1 — the last few updates shipped without an entry here.

## 0.48.0

- **OpenMasjidOS now tells you when someone disputes a card payment.** If a donor asks their bank to reverse a payment (a chargeback), you get an email and, if you use one, a message in Slack or Discord. It says how much, why, and the date the bank needs a reply by — because if nobody replies, the money is lost automatically.
- You choose how you hear about it, like every other alert: email, your chat app, both, or not at all, under Settings → Alerts.
- Nothing to set up. It works with whatever donation app you already have, and does nothing until you've added your Stripe details in Settings.
- Amounts are shown correctly for every currency, including ones without pence, like the Japanese yen, and ones with three decimal places, like the Kuwaiti dinar.
- If several disputes arrive at once — which can happen when a stolen card is used repeatedly — you get one message about all of them rather than a flooded inbox.

## 0.47.5

- The "What's new" panel has been redesigned to match the one in OpenMasjid Kiosk, so it looks and reads the same in both. It now opens in a window you can move and keep open beside the page.

## 0.47.4

- Updated two building blocks of the software to close published security problems. Nothing about how OpenMasjidOS looks or behaves changes.

## 0.47.3

- **The Files app no longer shows OpenMasjidOS's own private files.** The folder holding your password, your email and Stripe keys, and the certificate for this dashboard is now kept private, and the file that describes how each app runs can no longer be edited there. Your own files, and everything belonging to your apps, are untouched and work exactly as before.
- This closed a way for anyone already signed in to read those keys, or to change how an app starts up.
- Your backups still include all of it, and restoring still puts everything back — that was checked carefully, because a backup missing your settings would be far worse than the problem being fixed.

## 0.47.2

- **A damaged security certificate no longer stops OpenMasjidOS from starting.** If the file that secures this dashboard gets corrupted — after a power cut, or on a tired SD card — OpenMasjidOS now replaces it and carries on, instead of failing to start and leaving you with no dashboard to fix it from.
- If the certificate you uploaded yourself was the one that broke, Settings → Security now tells you so and asks you to add it again, rather than leaving you wondering why your browser started complaining.
- A healthy certificate is never touched, so your devices won't be asked to trust it again for no reason.

## 0.47.1

- Your logo is no longer squashed in emails. It now keeps its proper shape whether it's square, wide, or tall.

## 0.47.0

- Emails from OpenMasjidOS look properly designed now, and no longer arrive with your logo as a file attached to them.
- Alert emails say what happened in one clear line, show the details at a glance, and give you a button that opens the right page — instead of asking you to hunt through menus.
- Subject lines are plain English. They no longer start with "[OpenMasjidOS]", and the same words are no longer repeated three times in one email.
- Your masjid's logo appears in emails when remote access is set up. Without it, your masjid's name appears instead — email programs can only load pictures from the internet, not from your own network.

## 0.46.0

- Apps now find the dashboard again after you move the box to a different network. Before this, an app kept trying the old address forever and quietly stopped talking to OpenMasjidOS.
- Third-party apps are no longer shared over the internet unless you ask. Community and Docker Compose apps now have the same "share this online" question that App Store apps have, and it starts switched off.
- Apps can no longer reach into another app's private network. This joins the existing protection that stops them reaching another app's data.
- Fixed a case where a backup could report success even though part of it failed to save — for example when the disk filled up.
- Closed a gap where a specially written web address could reach parts of OpenMasjidOS that are meant to stay on your network only.
- Added this "What's new" page.

## 0.45.0

- Apps that need a public web address now ask you during install instead of silently going without one, and the "Shared online" switch is easier to find — it's on the app's own page and always visible in Settings.
- Backups are now honest: if any part of a backup can't be saved, the whole backup fails instead of quietly leaving something out. Older backups are no longer deleted after a failed run.
- Restoring a backup now pauses your apps first, so their data can't be damaged while it's being put back, and tells you if any app's data couldn't be restored.
- Apps can no longer be installed, updated, or restored if they try to open another app's data.
- App updates are now safety-checked the same way installs are.

## 0.44.0

- You now get an alert when a new version of OpenMasjidOS or one of your apps is available.

## 0.43.0

- You can upload your masjid's logo in Settings → Customize. It appears on emails OpenMasjidOS sends and on your notification messages.

## 0.42.0

- Alerts can now be sent to email, to your webhook, or both — choose per alert in Settings → Alerts.

## 0.41.0

- OpenMasjidOS can send email. Set up SMTP or Resend in Settings → Email, send yourself a test, and apps can send mail through it without ever handling your password.
- Alerts let you know when something needs attention, such as an app going offline.

## 0.40.0

- Apps can now securely ask each other for information, and you choose which apps are shared over the internet.
