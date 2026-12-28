<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Copyright (C) 2026 OpenMasjid-Solutions -->

# The Signal gateway: what the platform expects

OpenMasjidOS does not speak to Signal itself. It talks to a **gateway**: a small app that holds
the masjid's Signal account. That account is its own, registered there with a phone number the
masjid keeps for it. It is not a second device on somebody's phone, and there is no way to make it
one. This page is the contract between the two. It is for whoever builds
that app, and for anybody who runs a gateway of their own. How an admin uses Signal is in
[CHAT_CONTROL.md](CHAT_CONTROL.md#signal).

**Status: the app is built in its own repository and is listed for the Development channel only.**
The platform's side has only been tested against a stand-in written from the upstream source,
never against a real signal-cli or a real phone number.

## Why there is a proxy in the middle

The gateway is two containers:

```
OpenMasjidOS ──key──▶ gateway (the proxy, one published port) ──▶ signal-cli-rest-api (not published)
```

[signal-cli-rest-api](https://github.com/bbernhard/signal-cli-rest-api) has no sign-in of any
kind. Whoever can reach it can read every message the account gets, send as the masjid, and take
the account for a device of their own. An app's port on this platform is open to everything on the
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
    # No `no-new-privileges` here: this image's /init uses s6-overlay-suexec, and with that
    # option set it exits with code 2.
    # No `ports:`. That is the point of the other service.

  gateway:
    image: ghcr.io/openmasjid-solutions/signal-gateway:0.1.0-dev.1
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
  the number, and these messages can restart a masjid's apps. An admin accepts one person's new
  key in Settings, after checking with them ([below](#somebodys-new-phone)).
- **Do not set `JSON_RPC_IGNORE_ATTACHMENTS`.** It would also stop voice notes: a file that was
  not downloaded when the message came in cannot be fetched later. The files are cleared away
  instead, as below.
- **The volume** (`omos-signal-gateway_signal-data`) holds the account's own keys, and they exist
  nowhere else. The platform's backups include it, so a restore brings the number back without
  registering it again. Removing Signal in Settings deletes it.
- **The digest** is there because `0.102` is a name somebody else can move. Change both together,
  after trying the new version.

## What the proxy must do

1. **Ask for the key on everything**, before looking at the path: every route, every address that
   is not a route, and the WebSocket's opening request. Without it the answer is `401` and nothing
   else. Compare it in constant time.
2. **Refuse to start when `OPENMASJID_APP_SECRET` is empty.** An empty key must not match an
   empty header.
3. **Pass on these requests and no others.** Everything else is `404`, even with the key. In
   particular nothing under `/v1/qrcodelink`, `/v1/configuration`, `/v1/groups` or `/fabric`.

   | Request | Used for |
   | --- | --- |
   | `GET /v1/about` | Is it there, and is it a Signal gateway |
   | `GET /v1/accounts` | Which accounts it holds, and whether ours is still one of them |
   | `POST /v1/register/{number}` | Have Signal send a code; the body is `{"captcha": "…", "use_voice": false}` |
   | `POST /v1/register/{number}/verify/{token}` | Prove the number with the code; `{"pin": "…"}` when it was locked before, otherwise `{}` |
   | `POST /v1/accounts/{number}/pin` | Lock the number with a PIN: `{"pin": "…"}` |
   | `DELETE /v1/accounts/{number}/pin` | Take the PIN off. Allowed, and not used yet |
   | `PUT /v1/profiles/{number}` | The name people see: `{"name": "…"}` |
   | `POST /v1/unregister/{number}` | Take the number off Signal. Sent with no body |
   | `DELETE /v1/devices/{number}/local-data` | Delete the account's keys afterwards; the body is `{"ignore_registered": true}` |
   | `GET /v1/identities/{number}` | The keys it knows, with their safety numbers. Asked only when an admin looks at somebody's new phone |
   | `PUT /v1/identities/{number}/trust/{recipient}` | Trust that person's new key: `{"verified_safety_number": "…"}`, or `{"trust_all_known_keys": true}` when there was no number to compare |
   | `POST /v2/send` | One message to one person |
   | `GET /v1/receive/{number}` | The WebSocket the messages arrive on |
   | `GET /v1/attachments/{id}` | A voice note |
   | `DELETE /v1/attachments/{id}` | Clearing one away |

   `{number}` is the account exactly as `/v1/accounts` lists it, percent-encoded (`%2B1555…`), or
   the account id when it has no number.

   **Give registering time.** Signal can take most of a minute over the register, verify and
   unregister requests. The platform waits 60 seconds, so the proxy must not give up sooner.
4. **Leave the status, body and WebSocket frames alone**, and let the upstream's pings through.
   It pings every 54 seconds, and the platform opens the connection again after three minutes of
   silence. **When either side of a WebSocket closes, close the other at once.** The platform also
   closes and reopens it every fifteen minutes: if signal-cli has restarted, the upstream only asks
   it for messages again once the old connection is gone, and nothing else shows that it stopped.
5. **Never redirect.** The platform does not follow one, because it would take the key with it.
6. **Do not pass `Authorization` upstream**, and **log no body, key, number or address.** The
   address of the verify request holds the code, a body can hold the captcha or the PIN, and a
   number is somebody's phone.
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
- **Health is `/v1/accounts` and nothing more.** The account missing from that list, seen twice,
  five minutes apart, is what raises the alert. Any other answer than a list is "could not ask",
  and nothing is recorded. A signal-cli that started without the internet leaves an account out of
  the list as well, until something asks for it. So the platform first opens `/v1/receive/{number}`
  for a moment, which makes signal-cli load the account, and only then believes the list. The two
  causes cannot be told apart from here, so the alert says that Signal has stopped working and
  where to look, not that the number was taken.
- Listening for an account the gateway does not have is accepted and then silent, so the account
  is looked up first.
- Registering a number the gateway registered before can succeed with no code at all. The platform
  looks at the list of accounts again after asking, rather than waiting for a code that is not
  coming.
- `POST /v1/unregister/{number}` with no body turns off sending to that number and leaves the
  account to lapse at Signal. Asking for the account itself to be deleted (`delete_account`) is
  never done: it cannot be undone. The PIN stays, so registering the number somewhere else within
  a week needs it.
- Signal's own words for what went wrong are read for their meaning and never shown or logged,
  because they can quote the request back.

## How a number is registered

1. The admin types the number, solves the puzzle on
   <https://signalcaptchas.org/registration/generate.html>, copies the `signalcaptcha://` link it
   ends on, and chooses a text message or a call.
2. The admin types the code, makes up a registration PIN, gives the PIN the number was locked with
   before if there was one, and checks the display name (the masjid's name, if it is set).

Once the code is accepted the number **is** registered. If the PIN or the name then fails, Settings
says so and asks for it again, and nothing is undone. The PIN is never stored, and the captcha, the
code, the PIN and the number are never logged. The number waiting for its code is held in memory
only: after a restart, ask for a new code.

**Unregister & remove** takes the number off Signal, then deletes the gateway's copy of the account.
If Signal does not confirm and the gateway still has the account, nothing is changed, because those
keys are the only ones there are.

## Using a gateway of your own

In Settings → Messaging → Signal, type its address and key. It has to meet everything above from
the proxy's side; signal-cli-rest-api on its own is refused.

- Over `http://` the key and the messages cross your network unencrypted. `https://` works with a
  certificate from a public authority, not with one you signed yourself.
- Changing the address asks for the key again, so the old key is never sent somewhere new.
- If it already holds exactly one account, that account is used. With several, type the number of
  the one to use. **Stop using this number** then only forgets it here: it stays registered at
  your gateway, with its keys.
- The platform never deletes an account at your gateway that it did not register itself.

## Somebody's new phone

When a listed person's key changes, signal-cli hands over an `UntrustedIdentityException` instead of
their message. Settings then names them, with **Trust new phone**:

1. The platform asks `GET /v1/identities/{number}` and finds that person's entry by its `uuid`. Its
   `status` has to be `UNTRUSTED`. signal-cli fetches a new key a moment after it refuses the message;
   until then it lists the old one, which is trusted, and the admin is asked to try again.
2. The admin compares the `safety_number` with the one on that person's phone.
3. `PUT /v1/identities/{number}/trust/{recipient}`, with the account id as the recipient and the
   number the admin was shown. If the key has changed again since, nothing is trusted.

`trust_all_known_keys` is sent only when the entry has no safety number and the admin was told so.
Strangers' keys are never listed or trusted, and no name, number or safety number is logged. Who is
waiting is kept in memory: after a restart, the next message they send brings the warning back. The
warning also goes when the person is unlinked, when a message of theirs gets through, and when the
masjid's number is unregistered.

A gateway that does not pass these two requests on still works. **Trust new phone** then says it
may need an update.

## Known limits

- **A number registered again on a phone may not be noticed at once.** Signal takes it off this
  machine, but the gateway can go on listing the account. Nothing arrives and nothing is sent
  until somebody looks. The PIN is what stops this being done by anybody else.
- Restoring a backup on a second machine while the first is still running puts one account in two
  places, and every command runs twice. Turn Signal off on one of them.
- Use a phone number kept for the masjid: registering it here takes it off any phone that uses it
  for Signal. Every message it gets passes through the gateway, and any
  file somebody sends it is on this machine for a moment.
