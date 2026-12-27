<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Copyright (C) 2026 OpenMasjid-Solutions -->

<p align="center">
  <a href="https://openmasjidsolutions.org">
    <img src="assets/OS - rounded corners.png" alt="OpenMasjidOS" width="280"/>
  </a>
</p>

<h1 align="center"><b>OpenMasjidOS</b></h1>

<p align="center">
  <a href="#a-look-inside">A look inside</a> |
  <a href="#install">Install Guide</a> |
  <a href="#license">License</a>
</p>

<div align="center">
  <a href="https://github.com/OpenMasjid-Solutions/OpenMasjidOS/releases">
    <img src="https://img.shields.io/github/v/release/OpenMasjid-Solutions/OpenMasjidOS?style=flat-square&color=blue" alt="Latest Release" />
  </a>
  <a href="https://github.com/OpenMasjid-Solutions/OpenMasjidOS">
    <img src="https://img.shields.io/github/stars/OpenMasjid-Solutions/OpenMasjidOS?style=flat-square&color=blue" alt="Stars" />
  </a>
  <a href="https://discord.gg/MpPDbyQfaF">
    <img src="https://img.shields.io/badge/Discord-Join-blue?style=flat-square&logo=discord" alt="Discord" />
  </a>
</div>

<h5 align="center">
Leave a star if you like the project! ⭐️
</h5>

> **Free, open-source software platform for masjids.** Install in one command. Manage everything from a beautiful web dashboard. No technical knowledge required.

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/OpenMasjid-Solutions/OpenMasjidOS/master/install.sh || wget -qO- https://raw.githubusercontent.com/OpenMasjid-Solutions/OpenMasjidOS/master/install.sh)"
```

(Works whether your system has `curl` or `wget` — no need to install one first; the installer sets up `curl` for you.) When it finishes, open **`https://<your-server-ip>`** on the same network and create your admin account.

Running the same command again later opens a menu — **Update**, **Repair**, **Reset sign-in** or **Remove** — so there is never a second command to remember. It keeps your machine on whatever update channel it is already using, so a Repair never moves you between Stable and Development.

<details>
<summary>Installing the Development channel</summary>

Development builds are what we are still working on, not a tested release. To start a new machine on that channel, add `--channel=dev`:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/OpenMasjid-Solutions/OpenMasjidOS/master/install.sh || wget -qO- https://raw.githubusercontent.com/OpenMasjid-Solutions/OpenMasjidOS/master/install.sh)" -- --channel=dev
```

On a machine that is already installed, switch channels in **Settings → Advanced** instead — it checks the Development catalogue is reachable before moving you, which the installer cannot do.
</details>

**Think of it as umbrelOS, but built for masjids** — it runs on your own hardware (a mini-PC, a Proxmox server, or a Raspberry Pi), entirely under your control. No subscriptions, no cloud, no data sharing.

---

## Acknowledgements

Created by **Hasan Ismail**, with immense help from **Qari Ijaz** and **Osman Sayed**.

<div align="center">
  <table>
    <tr>
      <td align="center">
        <a href="https://github.com/hasan-ismail">
          <img src="https://github.com/hasan-ismail.png?size=100" width="100px;" alt="Hasan Ismail"/><br />
          <sub><b>Hasan Ismail</b></sub>
        </a>
      </td>
      <td align="center">
        <a href="https://github.com/ijazshare">
          <img src="https://github.com/ijazshare.png?size=100" width="100px;" alt="Qari Ijaz"/><br />
          <sub><b>Qari Ijaz</b></sub>
        </a>
      </td>
      <td align="center">
        <a href="https://github.com/osayed0001">
          <img src="https://github.com/osayed0001.png?size=100" width="100px;" alt="Osman Sayed"/><br />
          <sub><b>Osman Sayed</b></sub>
        </a>
      </td>
    </tr>
  </table>
</div>

Resources for this project were generously sponsored by **[An-Noor Institute](https://www.annoorusa.org/)**, **[Rihlatul Ilm Foundation](https://rifusa.org/)**, and **[AsmaTec Inc.](https://asmatec.com/)**.

<div align="center">
  <table>
    <tr>
      <td align="center">
        <a href="https://www.annoorusa.org/">
          <img src="assets/An-noor2.png" width="120px;" alt="An-Noor Institute"/><br />
          <sub><b>An-Noor Institute</b></sub>
        </a>
      </td>
      <td align="center">
        <a href="https://rifusa.org/">
          <img src="assets/RIFbetter.png" width="120px;" alt="Rihlatul Ilm Foundation"/><br />
          <sub><b>Rihlatul Ilm Foundation</b></sub>
        </a>
      </td>
      <td align="center">
        <a href="https://asmatec.com/">
          <img src="assets/Asmatec.png" width="120px;" alt="AsmaTec Inc."/><br />
          <sub><b>AsmaTec Inc.</b></sub>
        </a>
      </td>
    </tr>
  </table>
</div>

May Allah reward everyone who made it possible.

---

## A look inside

<p align="center"><img src="docs/screenshots/01-dashboard.png" alt="OpenMasjidOS dashboard: server health, what needs attention and what is on the screens" width="100%"></p>
<p align="center"><sub>The dashboard for an example masjid: how the server is doing, what needs attention, and what is on the screens.</sub></p>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/02-login.png" alt="Login screen"><br><sub><b>Always behind a login.</b> First run creates your admin account.</sub></td>
    <td width="50%"><img src="docs/screenshots/03-app-store.png" alt="App Store"><br><sub><b>App Store.</b> Browse the catalog and install with one click.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/04-install-dialog.png" alt="App install dialog"><br><sub><b>One-click install.</b> Each app collects the details it needs up front.</sub></td>
    <td width="50%"><img src="docs/screenshots/05-community.png" alt="Community apps"><br><sub><b>Community stores.</b> Add CasaOS-compatible repositories (advanced, opt-in).</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/06-compose.png" alt="Paste a Docker Compose file"><br><sub><b>Bring your own app.</b> Paste a Docker Compose file, risk-checked first.</sub></td>
    <td width="50%"><img src="docs/screenshots/07-app-menu.png" alt="An app's menu on the Apps page"><br><sub><b>Your apps, your way.</b> Open, restart, shut down, pin, or remove.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/08-logs.png" alt="An app's logs in its panel"><br><sub><b>Live logs</b> beside your apps, which you can pause and copy.</sub></td>
    <td width="50%"><img src="docs/screenshots/09-terminal.png" alt="App shell terminal"><br><sub><b>A terminal</b> into any app, or into the platform itself. Off until you turn it on.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/10-files.png" alt="File manager"><br><sub><b>File manager.</b> Browse, upload, download — drag &amp; drop included.</sub></td>
    <td width="50%"><img src="docs/screenshots/11-file-editor.png" alt="File editor / viewer"><br><sub><b>Edit &amp; view files</b> beside the list: text, images and video.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/12-settings.png" alt="Settings — customise"><br><sub><b>Make it yours.</b> Theme, accent colour, your logo, clock, and more.</sub></td>
    <td width="50%"><img src="docs/screenshots/13-light-mode.png" alt="The map of screens, cameras and kiosks, in light"><br><sub><b>A map of your screens, cameras and kiosks</b>, in light or dark. Dark is the default.</sub></td>
  </tr>
</table>

---

## What it does

Everything lives behind a login on a single, polished dashboard.

### Your apps

- **An App Store** — browse the [OpenMasjidAPPS](https://github.com/OpenMasjid-Solutions/OpenMasjidAPPS) catalog and install with one click. Each app collects the details it needs (a prayer-calculation method, say) at install time, so the platform itself stays generic.
- **Full app control** — open, restart, shut down, update, or remove any app; each one has a tab at the top; watch its live logs beside the list.
- **Port conflicts handled for you** — if an app wants a port something else is using, you're offered a free one instead of a failed install.
- **Every app is its own isolated Docker container**, so **updating OpenMasjidOS never touches your apps or their data.**

### Keeping it up to date

- **One-click updates** for the platform, from the dashboard — it pulls the new version, restarts itself, and reconnects the page automatically. No terminal.
- **Update channels** — choose **Stable** (tested, the default) or **Development** (what we're still building). The choice covers OpenMasjidOS, the App Store and every app together, so you're never running a mix. Switching is confirmed in both directions, and coming back to Stable warns you first, because Development can move ahead in ways that don't reverse cleanly.
- **What's new** — release notes in the dashboard, straight from the account menu, so you can see what changed without leaving for GitHub.
- **Update alerts** — you're told when a new version of the platform or any app is available.

### Staying informed

- **Live system status** — CPU, memory, storage and temperature, live and over the last month, and whether your internet is working.
- **A map of your devices** — every screen, camera, timetable, kiosk and card reader your apps look after, what is showing where, and which one needs a hand. Click one to go straight to it in its app.
- **What needs attention** — a short list on the dashboard of things you can actually fix, each opening the right place.
- **Money coming in** — if you run an app that takes donations, its totals for the day and the month, clearly marked when it is only test money. Totals only: no names, no single gifts.
- **Find anything** — press `/` to jump to a device, an app or a setting.
- **Email** — configure SMTP or Resend once, send yourself a test, and apps can send mail through it without ever handling your credentials.
- **Notifications** — one webhook for Slack, Discord or anything generic.
- **WhatsApp** — an optional third channel, through a gateway you install from the App Store and link to a phone the masjid owns. Apps can send through it too — a fee reminder to a parent, a receipt to a donor, an announcement to a group you've approved — with an image if they need one, and without ever seeing the credentials. **Off by default**, and worth reading the warning first: it's an unofficial WhatsApp client, so the linked number can be restricted or banned. Everything is sent through one carefully paced queue that behaves like a person rather than a bulk sender, and nothing you need to sign in with ever depends on it. Full details, including the pacing and the risks, in [`docs/WHATSAPP.md`](docs/WHATSAPP.md).
- **A granular alert matrix** — every alert type, from the platform and from each app, routed per channel: **email**, **webhook**, **WhatsApp**, **Discord**, **Signal**, any combination, or off. Email and the webhook start on; the chat apps start off everywhere, so upgrading can never quietly begin messaging a phone. Built-in alerts cover an app going offline, updates being available, and **card payments being disputed** (chargebacks — the platform polls Stripe and tells you the amount, the reason and the deadline, because an unanswered dispute is lost by default).

### Running it from your phone

People you choose can look after the server by sending it a message, from **WhatsApp**, your own
**Discord bot**, or **Signal** — which matters most when the machine is wall-mounted, in a
cupboard, or in an office nobody is in. One list of people and permissions covers all three.
Full details in [`docs/CHAT_CONTROL.md`](docs/CHAT_CONTROL.md).

- **Ask it things** — `!os stats` for how the server is doing, `!os apps` for what's running,
  `!os updates` for what's waiting.
- **Fix things** — `!os restart 2` to bring a stuck display back, `!os start 3` / `!os stop 3`,
  and `!os update 3` to update a single app. Send one without a number and it lists your apps so
  you can pick. Stopping, restarting and updating ask you to confirm first; starting an app does
  not, because turning something back on is the safe direction. All of them raise an alert
  afterwards through your usual channels, so you find out even if it wasn't you.
- **Each app can add its own commands** under `!<app>` — send the app's name on its own to see
  a numbered menu of what it offers. An app can also ask you a question and take a plain reply,
  so a multi-step job (scheduling an iqamah change, say) is just a short conversation. Send
  `exit` to leave one, or ignore it and it lapses on its own.
- **Off until you turn it on, and nobody can use it until you add them.** Each person gets a
  tick per app, plus a separate "view" and "control" for the server itself, so a volunteer can
  be allowed to check on one screen and nothing else.
- **Someone who isn't on your list gets no reply at all** — not even a refusal, because
  answering would confirm to a stranger that this account runs your server. Ordinary WhatsApp and
  Signal conversation is untouched: every command starts with `!` (or another sign you choose) — the one exception being a
  reply to a question it has just asked you — and messages in group chats never do anything.
- **Or just say it, if you turn on the AI assistant.** "Restart the notice board", typed or in a
  voice note (Discord and Signal; not yet WhatsApp). It runs entirely on your own machine (nothing is sent to an AI company), can only
  choose from what that person is already allowed to do, and always shows you what it understood
  and waits for your YES before changing anything. Optional, off by default, and heavy: it needs
  6 GB of memory or more and can slow a small server while it works. Settings warns you before
  anything is downloaded.
- **Deliberately limited.** It won't reboot the machine, show you an app's logs, update
  OpenMasjidOS itself, or remove an app — each of those either exposes private information in a
  chat that keeps it forever, or cuts off the very connection carrying the command. Those stay
  in the dashboard.

> Read this before switching it on: whoever holds one of those phones, or is signed in to a linked
> account, can start, stop and update your apps by sending a message, with no password step. If a
> phone is lost or a number changes hands, remove it in Settings straight away.

### Money, safely

- **A Stripe vault** — save your keys once and let several apps share one account. The secret keys never leave the server and are never returned to the browser.
- **Chargeback monitoring** — see above. The platform creates no charges and moves no money; it stays payment-agnostic.

### Reaching it

- **Forced HTTPS** — the dashboard is served over TLS with a self-signed certificate generated on first boot, or bring your own. A damaged certificate can't stop the box starting: it's replaced automatically and the dashboard stays reachable.
- **Reached by address** — open `https://<your-server-ip>` from any device on the same network. To stop that address changing, give the machine a DHCP reservation in your router's settings. (A `.local` name and installer-managed static IP are planned, not built.) See [`docs/NETWORKING.md`](docs/NETWORKING.md).
- **Remote access** — an optional Cloudflare Tunnel publishes chosen apps on your own domain. **Per-app and off by default.**
- **Look after it from home** — optional, and **off until you turn it on**: Settings → Remote access → *Manage OpenMasjidOS from outside* opens the dashboard itself at that same address. It needs two-step sign-in, and from outside every sign-in takes your password *and* a code; while it is off, the tunnel does not carry the dashboard at all. See [`docs/REMOTE_ADMIN.md`](docs/REMOTE_ADMIN.md).
- **If your server has a public IP** (a VPS, or a router forwarding ports to it), put a firewall in front of it. OpenMasjidOS listens on ports 80 and 443 for everyone on the network it can see, and it cannot tell "my LAN" apart from "the internet" — so on a directly-reachable machine the dashboard's login page is reachable from outside, and a few internal routes with it. The dashboard is still behind your password, but a firewall allowing only your own network is the thing that makes "local only" actually local. See [`docs/SECURITY.md`](docs/SECURITY.md).
- **Follows the box** — move the machine to a different network and your apps find the dashboard again by themselves.

### Files and the machine

- **A built-in file manager** — browse, upload (drag & drop), download, rename, edit text, and preview images and video. OpenMasjidOS's own settings and keys are kept private and can't be opened or changed from here.
- **Backups** — download everything (settings and app data) as one archive, or schedule off-site backups to Google Drive, SFTP, SMB or WebDAV with automatic pruning. Restore from the login screen when moving to a new machine.
- **Housekeeping** — reclaim disk space from unused images, and reboot the server, from the dashboard.

### Making it yours

- **Dark or light**, with five accent colours, on a plain background that keeps text easy to read — and with `prefers-reduced-motion` respected.
- **Your masjid's details in one place** — name, address, time zone, currency and contacts, once, in Settings → Masjid profile. Apps can fill their own forms in from it, and never write over what you already told them.
- **Your masjid's logo** — appears on the emails OpenMasjidOS sends and on your notification messages, and apps can use it to brand their own pages.
- **Right-to-left and translation-ready** — every string goes through i18next.

### The OpenMasjidOS Fabric

- Apps can inherit the dashboard's theme, colour and logo, and — when they opt in — **share its login**, so opening one feels like part of the dashboard.
- Apps can **securely ask each other** for information through a broker that only permits pairings both sides declared.
- Apps can send **email** and **WhatsApp** messages, and raise alerts, through the platform
  **without ever seeing a credential** — and WhatsApp goes through the same single paced queue as
  everything else, so two apps can't between them turn the masjid's number into a bulk sender.
- Apps can offer their own **chat commands** (WhatsApp, Discord, Signal); the platform decides who
  is allowed to run them, and the app only ever does the work.
- All of it is LAN-only, least-privilege, and authenticated with a per-app key. What an app can read about your masjid is the profile you filled in, and nothing else.

### Advanced (opt-in, off by default)

- **Community app stores** — add CasaOS-compatible repositories by URL.
- **Paste a Docker Compose file** to run any container, risk-checked before it starts.
- **Terminals** — a shell into any app, or into the platform itself.
- **SSH key access** to the host.

> **On safety:** every app — from the store, from a community repo, or pasted in — passes the same install-time risk check, and it runs again on update and after a restore. Anything that would reach the platform's own state or another app's data is refused outright.

---

## Install

| | Minimum | Recommended |
|---|---|---|
| **CPU** | 4 Cores | 8 Cores |
| **RAM** | 4 GB | 8 GB |
| **Storage** | 16 GB free | 32 GB |

Docker is installed automatically if it isn't already present. The installer detects your OS/architecture, creates `/opt/openmasjid/` for settings and app files (each app's own data lives in Docker volumes — use a backup to move machines), starts the core as a service that survives reboots, and prints your access URL.

On most Linux machines (Ubuntu 20.04+/Debian 11+/Raspberry Pi OS 64-bit/Fedora/Rocky/Alma), just SSH in and run the one-liner at the top. Detailed, copy-paste guides for specific setups:

<details>
<summary><b>Bare-metal Linux (mini-PC, old laptop, server)</b></summary>

SSH in with a `sudo`-capable account (or as root) and run the one-liner at the top. Verify with:

```bash
sudo docker ps   # look for "openmasjid-core", status "Up ..."
```
</details>

<details>
<summary><b>Proxmox VE (LXC container)</b></summary>

From the Proxmox node **Shell**, run the Community Scripts **All Templates** helper:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/community-scripts/ProxmoxVE/main/tools/addon/all-templates.sh)"
```

From the menu:

- Select **debian-12-standard** (RECOMMENDED)
- or any other template of choice

When provisioning completes, **copy the generated root password** displayed by the script.

## First Login

Open the container **Console** in Proxmox and log in as:

- **Username:** `root`
- **Password:** *(the password generated by the helper script)*

Immediately change the password:

```bash
passwd
```

## Install OpenMasjidOS

Run the one-liner at the top.

When installation completes, open: `https://<container-ip>`
</details>

<details>
<summary><b>Raspberry Pi (Ubuntu Server 22.04 LTS)</b></summary>

A Pi 4/5 runs OpenMasjidOS silently 24/7. Use **Raspberry Pi Imager** ([raspberrypi.com/software](https://www.raspberrypi.com/software/)) to flash **Ubuntu Server 22.04 LTS (64-bit)**. In the gear/Advanced settings before writing: set hostname `openmasjid`, enable SSH (password auth), set username/password, configure Wi-Fi only if you have no ethernet, and set your timezone.

Boot the Pi (ethernet recommended), wait ~90 seconds, then:

```bash
ssh openmasjid@openmasjid.local
sudo apt update && sudo apt upgrade -y && sudo apt install -y curl
curl -fsSL https://raw.githubusercontent.com/OpenMasjid-Solutions/OpenMasjidOS/master/install.sh | sudo bash
```

Open the Pi's IP. For a stable address, add a DHCP reservation in your router.
</details>

---

## Day-to-day

- **First run** — create an admin account: your name, an email, and a password (12+ chars). You sign in with the name; the email is only where OpenMasjidOS sends alerts. That is the whole setup — you go straight to the dashboard. Prayer times and location are collected by each app, never by the platform.
- **Manage** — run the same install command again for a menu: **Update** (latest version, apps/data untouched), **Repair** (re-apply config and restart), **Reset sign-in** (a new admin password and re-linked apps, keeping all data — the way back in if nobody knows the password), or **Remove**. Update/Repair only ever touch the core, never your apps.
- **Update from the dashboard** — Settings → Advanced → Check for updates → Update now, with live progress. No terminal needed.
- **Choose your channel** — Settings → Advanced → Update channel. **Stable** is tested and is what you get by default; **Development** is what we are still building and can break your apps. It covers the platform and all your apps together.
- **Set up WhatsApp** (optional) — Settings → Messaging → WhatsApp. Turn it on, install the gateway app it offers you, then press **Get a code**: OpenMasjidOS shows you a pairing code, and you type it into WhatsApp on the masjid's phone under *Settings → Linked devices → Link with phone number*. Once it's linked you can add the numbers allowed to send commands, and choose which alerts go by message. Read [`docs/WHATSAPP.md`](docs/WHATSAPP.md) first — it's an unofficial client, so use a number the masjid can afford to lose.
- **How it's kept secure** — what's exposed, what never leaves the server, and what to do if you think something's wrong: [`docs/SECURITY.md`](docs/SECURITY.md).
- **Reset the admin password** (from the machine's terminal — no data lost):
  ```bash
  docker exec -it openmasjid-core node packages/core/dist/reset-password.js
  ```
- **Backups** — Settings → Advanced → Download a backup (or restore one), or schedule off-site backups to Google Drive, SFTP, SMB or WebDAV. Settings live under `/opt/openmasjid/` (`config/` = settings + hashed admin account, `apps/<id>/` = each app's compose and env); each app's own data is in Docker volumes, so move to a new machine with a backup, not by copying that folder.

---

## Apps

Each app lives in its **own** repository and is catalogued by **[OpenMasjidAPPS](https://github.com/OpenMasjid-Solutions/OpenMasjidAPPS)**, which OpenMasjidOS fetches to populate the App Store and to handle install, update, and removal. Advanced users can also add CasaOS-compatible community stores or paste a Docker Compose file (enable *Allow custom apps* in Settings → Advanced). To build an app, start with [OpenMasjidAPPS](https://github.com/OpenMasjid-Solutions/OpenMasjidAPPS) (its `CLAUDE.md` + `docs/BUILDING_AN_APP.md`); the platform-side contract is in [`docs/APP_MANIFEST_SPEC.md`](docs/APP_MANIFEST_SPEC.md).

---

## Development

TypeScript monorepo (npm workspaces): a Node + Fastify + tRPC daemon (`packages/core`) and a React + Vite + Tailwind dashboard (`packages/ui`). Requires Node 22 (the version the image runs) and Docker.

```bash
git clone https://github.com/OpenMasjid-Solutions/OpenMasjidOS.git && cd OpenMasjidOS
npm install     # install all workspaces
npm run dev     # daemon + UI with hot reload (UI at http://localhost:5173)
npm run build   # build UI + bundle daemon
npm run image   # build & tag the runtime Docker image
```

In production the dashboard is served over **HTTPS on 443**, with a plain-HTTP front door on **80** that redirects browsers and keeps the app-facing API reachable. In dev the daemon uses **8723** with the Vite dev server on **5173** (proxying `/trpc` and `/api`). See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

```bash
npm run lint    # typecheck both workspaces
npm run test    # the test suite
```

### Branches

| Branch | Role |
|--------|------|
| **`master`** | Stable / release. What masjids run. Updated only at release time. |
| **`dev`** | Active development. **Open pull requests against `dev`.** |

`dev` is also the **Development** update channel. A push to `dev` publishes both a `:dev` alias and an immutable version tag read from `VERSION` (e.g. `:0.51.0-dev.3`), and **that exact version tag is what a Development box pulls** — never the moving alias, so an update can't land on different bytes than the version it just announced. `:latest` is published **only** by a non-prerelease `v*` release tag, not by a push to `master`. So a release is: push `master`, then push the `v*` tag. Full policy in [`CLAUDE.md`](CLAUDE.md#branching-policy).

---

## License

GNU Affero General Public License v3.0 (AGPL-3.0) — see [LICENSE](LICENSE). You're free to use, modify, and distribute it; if you deploy a modified version as a network service, you must publish your modified source under the same license, so improvements by one masjid benefit all masjids.

**Contributing:** contributions are made under AGPL-3.0 and a **Contributor License Agreement** ([CLA.md](CLA.md)) that lets the project also offer commercial/dual licenses to organisations that can't accept AGPL — the public tree always stays AGPL-3.0. The CLA is signed automatically on your first pull request. See [CONTRIBUTING.md](CONTRIBUTING.md).
