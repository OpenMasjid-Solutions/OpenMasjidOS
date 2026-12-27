<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Copyright (C) 2026 OpenMasjid-Solutions -->

# The Signal gateway: what the platform expects

OpenMasjidOS does not speak to Signal itself. It talks to a **gateway**: a small app that holds
the masjid's Signal account. This page is the contract between the two. It is for whoever builds
that app, and for anybody who runs a gateway of their own. How an admin uses Signal is in
[CHAT_CONTROL.md](CHAT_CONTROL.md#signal).

**Status: the platform's side is written. The app is not.** There is no OpenMasjidSignal
repository, no image and no App Store entry yet. The platform's side has only been tested against
a stand-in written from the upstream source, never against a real signal-cli or a real phone.

## Why there is a proxy in the middle

The gateway is two containers:

```
OpenMasjidOS ──key──▶ gateway (the proxy, one published port) ──▶ signal-cli-rest-api (not published)
```

[signal-cli-rest-api](https://github.com/bbernhard/signal-cli-rest-api) has no sign-in of any
kind. Whoever can reach it can read every message the account gets, send as the masjid, and link
the account to a device of their own. An app's port on this platform is open to everything on the
masjid's network, so publishing it directly would give all of that to anybody on the Wi-Fi.

The platform does not take this on trust. Before it uses a gateway, and at every new connection,
it asks `GET /v1/about` **without the key**. If that is answered, the gateway is refused, and
neither the key nor a message is ever sent to it. Only a clear `401` or `403` counts as "it asks
for a key": a timeout, a `404` or a `500` means it could not be checked, and it is tried again
later.

## The app's manifest

| Field | Value | Why |
| --- | --- | --- |
| `id` | `signal-gateway` | The platform looks for exactly this id (`apps/managed.ts`). It is kept out of the App Store until Signal is turned on, and off the dashboard's grid always. |
| `fabric` | `provides: [{ capability: signal }]` | The reason the app is given a secret. An app that asks for nothing gets none, and an empty `fabric:` block counts as nothing. No other app declares that it consumes this, and the proxy refuses `/fabric`, so it opens nothing. |
| `tunnel` | leave it out | It must never be on the internet. |
| `settings` | none | There is nothing to ask. |

The secret arrives as `OPENMASJID_APP_SECRET`. The platform sends the same value back as
`Authorization: Bearer <secret>`, so nobody types a key.

## The compose file

```yaml
services:
  signal-cli:
    image: bbernhard/signal-cli-rest-api:0.102@sha256:6b35b3527459aec9c459398de33f4f229239b3f17b0989d4bceb5191ad71fca9
    restart: unless-stopped
    environment:
      MODE: json-rpc
      JSON_RPC_RECEIVE_MODE: manual
      JSON_RPC_TRUST_NEW_IDENTITIES: on-first-use
      JSON_RPC_IGNORE_STORIES: "true"
      JSON_RPC_IGNORE_AVATARS: "true"
      JSON_RPC_IGNORE_STICKERS: "true"
    volumes:
      - signal-data:/home/.local/share/signal-cli
    security_opt:
      - no-new-privileges:true
    # No `ports:`. That is the point of the other service.

  gateway:
    image: ghcr.io/openmasjid-solutions/openmasjidsignal:0.1.0
    restart: unless-stopped
    depends_on:
      - signal-cli
    environment:
      OPENMASJID_APP_SECRET: ${OPENMASJID_APP_SECRET:-}
      UPSTREAM: http://signal-cli:8080
    ports:
      - "8093:8080"
    read_only: true
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true

volumes:
  signal-data:
```

It passes the platform's safety check as it stands (`apps/compose-validate.ts`), which any change
to it must go on doing.

- **`JSON_RPC_RECEIVE_MODE: manual`.** Messages are then only fetched from Signal while the
  platform is listening. In the default mode an account that signal-cli loads late (it started
  before the internet was there) is never listened to at all. It does not save a command sent
  during an update: whatever arrives in the first three seconds of a connection, or is more than
  two minutes old, is ignored on purpose, so an old command never runs late.
- **`JSON_RPC_TRUST_NEW_IDENTITIES: on-first-use`.** When somebody's key changes, their messages
  are refused rather than accepted. A changed key is a new phone, or somebody who has taken over
  the number, and these messages can restart a masjid's apps.
- **Do not set `JSON_RPC_IGNORE_ATTACHMENTS`.** It would also stop voice notes: a file that was
  not downloaded when the message came in cannot be fetched later. The files are cleared away
  instead, as below.
- **The volume** holds the account's own keys. The platform's backups include it, and removing
  Signal in Settings deletes it.
- **The digest** is there because `0.102` is a name somebody else can move. Change both together,
  after trying the new version.

## What the proxy must do

1. **Ask for the key on everything**, before looking at the path: every route, every address that
   is not a route, and the WebSocket's opening request. Without it the answer is `401` and nothing
   else. Compare it in constant time.
2. **Refuse to start when `OPENMASJID_APP_SECRET` is empty.** An empty key must not match an
   empty header.
3. **Pass on these requests and no others.** Everything else is `404`, even with the key. In
   particular nothing under `/v1/configuration`, `/v1/register` or `/v1/groups`.

   | Request | Used for |
   | --- | --- |
   | `GET /v1/about` | Is it there, and is it a Signal gateway |
   | `GET /v1/accounts` | Which accounts it holds |
   | `GET /v1/devices/{number}` | Is the account still linked |
   | `DELETE /v1/devices/{number}/local-data` | Unlinking; the body is `{"ignore_registered": true}` |
   | `GET /v1/qrcodelink/raw?device_name=OpenMasjidOS` | The code to scan |
   | `POST /v2/send` | One message to one person |
   | `GET /v1/receive/{number}` | The WebSocket the messages arrive on |
   | `GET /v1/attachments/{id}` | A voice note |
   | `DELETE /v1/attachments/{id}` | Clearing one away |

   `{number}` is the account exactly as `/v1/accounts` lists it, percent-encoded (`%2B1555…`), or
   the account id when it has no number.
4. **Leave the status, body and WebSocket frames alone**, and let the upstream's pings through.
   It pings every 54 seconds, and the platform opens the connection again after three minutes of
   silence. **When either side of a WebSocket closes, close the other at once.** The platform also
   closes and reopens it every fifteen minutes: if signal-cli has restarted, the upstream only asks
   it for messages again once the old connection is gone, and nothing else shows that it stopped.
5. **Never redirect.** The platform does not follow one, because it would take the key with it.
6. **Do not pass `Authorization` upstream**, and **log no body, key, number or address.** A link
   code lets whoever has it link the account, and a number is somebody's phone.
7. **Clear old files away every hour.** signal-cli keeps every file anybody has ever sent it. The
   platform deletes each one when it has finished with it, but it cannot delete what arrives while
   it is not listening, and it gives up on a long queue. Read `GET /v1/attachments` from the
   upstream and delete every name that was already there an hour ago. This is the proxy's own
   request: it is not on the list above.
8. **Check its own health from inside the container** against the upstream's `/v1/health`, not
   with a route that needs no key.

## What the platform relies on

Written from the source of signal-cli-rest-api 0.102 and signal-cli 0.14.10. Check these before
moving to a newer version.

- A sender is known by `envelope.sourceUuid` and nothing else. Signal hides phone numbers by
  default, and a number can change hands.
- `GET /v1/devices/{number}` asks Signal itself, so `200` means the link works. A lost link is
  `400` with `{"error":"Specified account does not exist"}` **and** the account missing from
  `/v1/accounts`, seen twice, five minutes apart. Any other answer is "could not ask", and nothing
  is recorded. A signal-cli that started without the internet gives the same `400`, and the two
  cannot be told apart from here, so the alert says that Signal has stopped working and where to
  look, not that the account was unlinked.
- Listening for an account the gateway does not have is accepted and then silent, so the account
  is looked up first.
- A link code works for about ninety seconds.
- The gateway cannot tell Signal to unlink a device. It only deletes its own copy, so the admin
  has to remove OpenMasjidOS under Linked devices on the phone as well.

## Using a gateway of your own

In Settings → Messaging → Signal, type its address and key. It has to meet everything above from
the proxy's side; signal-cli-rest-api on its own is refused.

- Over `http://` the key and the messages cross your network unencrypted. `https://` works with a
  certificate from a public authority, not with one you signed yourself.
- Changing the address asks for the key again, so the old key is never sent somewhere new.
- If it already holds exactly one account, that account is used. Unlinking then only forgets it
  here: its keys stay at your gateway.
- The platform never deletes an account it does not know at a gateway of yours. If unlinking
  failed there, delete that account at the gateway before linking the same phone again.

## Known limits

- Signal drops a linked device after roughly 30 to 45 days without a connection. A server that has
  been off that long has to be linked again; the admin gets an email or webhook alert.
- Restoring a backup on a second machine while the first is still running puts one account in two
  places, and every command runs twice. Turn Signal off on one of them.
- Use an account kept for the masjid. Every message it gets passes through the gateway, and any
  file somebody sends it is on this machine for a moment.
- Somebody on the list who sets Signal up on a new phone is ignored until the masjid unlinks
  Signal and links it again. Settings says so when it happens.
