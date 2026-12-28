<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Copyright (C) 2026 OpenMasjid-Solutions -->

# Running things by message: WhatsApp, Discord, Signal and the AI assistant

**Settings → Messaging.** People you trust can look after the server by sending it a message:
`!os stats`, `!os restart 2`, `!display 1`. They can do it from WhatsApp, from a Discord bot, or
from Signal. With the optional AI assistant they can also say it in their own words, or in a
voice note.

Everything here is **off until you turn it on**, each chat app separately.

- [What people can send](#what-people-can-send)
- [Adding people](#adding-people)
- [Discord](#discord)
- [Signal](#signal)
- [The AI assistant](#the-ai-assistant)
- [Alerts](#alerts)
- [How it is kept safe](#how-it-is-kept-safe)
- [Honest limits](#honest-limits)

WhatsApp itself (linking a phone, groups, the risk to the number, the queue) is in
[WHATSAPP.md](WHATSAPP.md).

## What people can send

The commands are the same in every chat app, and the same list of permissions applies.
[WHATSAPP.md → Running things by message](WHATSAPP.md#running-things-by-message-commands) has
the full list and how confirmations work. In short: `!help` shows what you may do, and looking is
answered straight away. Stopping, restarting and updating an app ask first; starting one does not,
and an app's own commands ask when its author chose so.

| | WhatsApp | Discord | Signal |
|---|---|---|---|
| Where to write | The masjid's number, one to one | A direct message to the bot, or a server channel | The masjid's Signal number, one to one |
| Needs the prefix (`!`) | Yes | In a server channel, unless you use `/omos` or start with the bot's name. Not in a direct message | Yes |
| Groups and channels | Never read | Only what starts with the prefix or the bot's name. The answer is always private | Never read |
| Who you are | Your phone number | Your Discord user ID | Your Signal account ID, never your number |

### Changing what commands start with

`!` is only where it starts. **Settings → Messaging → People → How commands start** takes one to
three signs, such as `?`, `.` or `::`. Letters, numbers, spaces, quotes and backticks are not
allowed. There is one prefix for all three chat apps, and every example in a reply uses it. The
rest of this page writes `!`. With `?`, that is `?os stats`, and `?`, `??` or `?help` for help.

Choose another one if a different bot on your Discord server answers to the same sign, and tell
your people: the old one stops working at once.

While the AI assistant is on, the prefix is not needed one to one: a listed person's ordinary
message is read as a request. One that is not a request gets no answer on WhatsApp and Signal, where people
also just talk; the Discord bot says it can't do that.

## Adding people

**Settings → Messaging → People.** Add a person by name (and their WhatsApp number, if they use
it), then tick what they may do. A person has one set of permissions, whichever app they write
from.

To link a Discord or Signal account, press **Link** beside the person. You get an eight-letter
code. They send it to the bot as a direct message, or to the masjid's Signal number, from their own
account, and that account is linked. A code posted in a Discord server channel does nothing, because
anybody there could have used it. The code works once, for ten minutes, on the one app it was made for. A
wrong, late or already used code gets no answer at all, like any other message from a stranger.

You can type a Discord user ID in by hand instead. It is a long number, not a name: names can be
changed, and somebody else can take one.

Up to ten people. Removing somebody stops them everywhere at once. **Unlink** stops one account.
Removing Discord or Signal takes people who have no other chat app linked off the list; somebody
who has not linked anything yet stays.

## Discord

1. Open <https://discord.com/developers/applications>, create an application, and on its **Bot**
   page press **Reset Token** and copy the token.
2. Paste it in **Settings → Messaging → Discord** and save. OpenMasjidOS checks it with Discord
   before keeping it.
3. Press **Add the bot to your server**, and choose a server your people are in. Discord only lets
   somebody and a bot write to each other if they share one.
4. Turn Discord on, then link people under People.

The bot connects **out** to Discord. No port is opened, and it works without remote access.

There are three ways to call it:

| | Example | Where | The answer |
|---|---|---|---|
| Slash command | `/omos os stats` | A server channel, or a direct message | Only you see it, in the same place |
| Its name first | `@YourBot os stats` | A server channel, or a direct message | A direct message |
| The prefix | `!os stats` | A direct message, or a server channel with **Message Content Intent** on | A direct message |

**The bot never writes in a channel.** Whatever is asked there is answered by direct message. If you
do not accept direct messages from people in that server, you get no answer at all, rather than one
everybody can read. After `/omos`, answer a question the same way: `/omos yes`.

It pays no attention to anything else said in a channel, with the assistant on or off. You can limit
all three to certain channels in Settings. Somebody not on your list gets nothing back, in the
channel or by direct message. After `/omos`, Discord itself shows them "The application did not
respond".

### Message Content Intent

Discord does not show a bot what people write in a channel, unless the message names the bot, until
the bot's owner allows it. So the prefix works in a channel only with this on:

1. Open <https://discord.com/developers/applications> and choose your app.
2. Open **Bot**.
3. Under **Privileged Gateway Intents**, turn on **Message Content Intent**.
4. Press **Save**, then switch Discord off and on again in Settings.

Without it, `/omos`, the bot's name and direct messages all work as before, and Settings says what is
missing. With it on, the bot receives every message in the channels it can see. OpenMasjidOS lets go
of each one that is not meant for it without keeping or logging it. If you would rather it did not
receive them, leave it off.

You can use a bot you already have. Its other commands are left alone.

If the token is replaced or Discord refuses it, the bot stops trying and you get one alert by
email or webhook. Your internet being down is not an alert.

## Signal

Signal has no official way for a server to do this. OpenMasjidOS talks to
[signal-cli](https://github.com/AsamK/signal-cli) through a small separate app, the **Signal
app** (`signal-gateway`), which holds the account and asks for a key on every request.

> **That app is offered on the Development channel only for now.** On Stable, Signal can only be
> used with a gateway you run yourself, and Settings says so.
> [SIGNAL_GATEWAY.md](SIGNAL_GATEWAY.md) is the exact contract for both.

**Use a phone number kept for the masjid.** This server becomes that number's Signal, so registering
it here takes it off any phone or Signal app that uses it now. It only has to be able to get one
text message or call. No phone is needed afterwards.

1. Turn Signal on, press **Install now**, then come back to this page.
2. Type the number. Open Signal's captcha page, solve the puzzle, copy the link behind "Open Signal"
   and paste it. Choose a text message or a voice call and press **Send verification code**.
3. Type the code. Make up a **registration PIN** and write it down: it stops anybody else
   registering the number, and it is never shown again. If the number was locked with a PIN before,
   give that one too. Check the display name and press **Finish registration**.
4. Link people under People.

Afterwards the same page shows the number, lets you change its name and PIN, and sends a test
message. **Unregister & remove** takes the number off Signal and deletes the account from this
machine.

If you type the address of a gateway of your own that already holds one Signal account, that
account is used. With several, type the number of the one to use.

A gateway that answers **without** a key is refused, and is never sent one: anyone on the
masjid's network could read its messages and write as the masjid.

Your backups hold the account, so restoring one brings the number back with nothing to register.

If Signal stops working you get an alert by email or webhook.

**When somebody gets a new phone**, or installs Signal again, their messages are ignored until you
say it is really them, because it could also be somebody who has taken over their account. The Signal
page names them, with **Trust new phone**. Check with them in person or by calling them, and compare
the safety number shown there with the one on their phone: in their Signal chat with the masjid,
they tap its name, then **View safety number**. Then ask them to send their command again.

## The AI assistant

**Settings → Messaging → AI assistant.** Lets a listed person write "restart the notice board"
instead of `!os restart 2`, and optionally send a voice note.

It runs **on this machine**. No message, recording or transcript is sent to any company. Setting
it up downloads a language model (Qwen3) and, for voice notes, a speech model (Whisper), and two
small engines to run them. Until then nothing of it is on the machine.

**It is optional, and it is heavy.** Commands starting with `!` need none of this and use almost
nothing. The assistant uses a lot of processor, memory and disk space, and can noticeably slow a
small server such as an N100 or N150 with 8 to 16 GB of memory while it works. Settings says so
and asks you to agree twice: before anything is downloaded, and before it is turned on. Nothing
turns it on by itself, on a new install or after an update.

### What it needs

| | Memory while it is working | Download | For |
|---|---|---|---|
| Qwen3 1.7B (**recommended**) | up to 2.2 GB | 1.3 GB | Every machine with 6 GB or more, an N100 or N150 with 12 to 16 GB included |
| Qwen3 4B | up to 3.5 GB | 2.5 GB | Optional and heavier. It understands a little more and is about half as fast |
| Whisper small | up to 1.1 GB | 0.5 GB | Voice notes, in most languages |

A processor with AVX2 is needed for voice notes on a PC (an Intel N100 has it; Celerons from before
about 2023 do not). Settings says so.

The engines add about 0.3 GB (plain English) and 0.5 GB (voice notes) to the download. Settings
reads how much memory and storage the machine has, recommends the smaller model, and says so when
memory is tight.

**Your displays and card payments come first.** The engines may use at most two processor
threads, giving way to everything else, and a fixed amount of memory. They do one thing at a time.
After five minutes with nothing to do they are stopped, and use no memory at all. If there is not
enough free memory when a message arrives, nothing is started. The assistant says so on Discord,
after a voice note, and to a message that starts with `!`; an ordinary WhatsApp or Signal message
gets no answer, because it may only have been conversation.

The first message after a quiet spell takes longest, because the model has to be read from disk and
then read the list of commands. On a small mini PC expect a minute or more, and about twice that
for the larger model. (Estimated from tests on a faster PC, not yet measured on an N100.)

### What it does with a message

1. The message passes **every check a typed command does** first: is the chat app on, is this
   person on the list, are they allowed anything, are they sending too much. A stranger's message
   never reaches the model, and OpenMasjidOS never fetches a stranger's voice note.
2. The model is given only the commands **this person** may run, and may only answer with one of
   them, a question, or "that is not a command". It cannot answer with anything else.
3. OpenMasjidOS checks the answer again itself, without trusting any of it, and reads it exactly
   as if the person had typed that command.
4. **Anything that changes something waits for a YES**, every time:

   ```
   Intended action: Restart "Notice Board" (!os restart display).
   It will be unavailable for a moment.

   Reply YES within 90 seconds to run it, or NO to cancel.
   ```

   The wording comes from the command, never from the model. The YES only counts from the same
   person, on the same chat app, within 90 seconds, and once. It has to be the word *yes*: "ok"
   and "y" answer a command you typed, but not one the assistant worked out, because they may be
   meant for somebody else in the same chat. Looking at something (how the server is doing, the
   list of apps) is answered straight away, unless you choose to be asked for that too.
5. Permissions are checked again after the YES.

For a voice note the first reply is always `Heard: "…"`, so a misheard word is easy to spot. A
voice note can start something, and can answer the assistant's own "which app?", but it can never
confirm anything or answer an app's question: those have to be typed. Voice notes
are at most 60 seconds and 2 MB, are kept only in memory while they are being turned into words,
and are never written to disk or into a backup by OpenMasjidOS. (On Signal the gateway app has a
copy for a moment; see [How it is kept safe](#how-it-is-kept-safe).)

**Voice notes work on Discord and Signal, and not yet on WhatsApp.** OpenWA, the app that connects
WhatsApp, can only fetch every file anybody sends or none, and ours is set to none
(`MEDIA_DOWNLOAD_ENABLED=false`), so that a stranger's file is never fetched. WhatsApp voice notes
start working once OpenWA can fetch the one recording a listed person sent. Until then they are
answered with "I couldn't get that voice note. Please type it instead."

**Never offered to the assistant**, even to somebody who may type it: a command whose name, label
or description mentions payments, refunds, bills, fees, cards, passwords, PINs, keys, tokens,
two-step sign-in or the tunnel, or deleting, resetting or removing something. It goes by the
words an app uses for its command, so the YES still matters.

A command typed exactly (`!os restart 2`) never goes near the model, whether it is on or not.

## Alerts

**The Alerts page** gets a Discord and a Signal column once each is turned on. They start off.
Only OpenMasjidOS's own alerts can go to a chat app, to the one person you choose on that app's
tab. "Discord stopped working" and "Signal stopped working" are sent by email and webhook
only, because the chat app in question could not deliver them.

*Something was changed from a chat app* names the person and the app they used.

## How it is kept safe

- **Possession of an account is the only proof.** There is no password step. Whoever holds a
  linked phone, or is signed in to a linked Discord account, can do what you ticked for them.
  Two-step sign-in on their Discord account is worth asking for.
- **Strangers get silence**, on every chat app: no reply, and OpenMasjidOS fetches nothing they
  send. On Signal the gateway app receives every file sent to the account, a stranger's included,
  and keeps it until OpenMasjidOS has it deleted, normally at once. Nobody opens it. A backup made
  in that moment can contain it.
- **Every person on every chat app is kept apart.** A question asked on WhatsApp can only be
  answered on WhatsApp, by the same person.
- **Never offered at all:** restarting the machine, app logs, updating OpenMasjidOS itself,
  removing an app, or agreeing to run an app that is being held for review.
- **The bot token and the gateway key** are stored on this machine only, readable by nobody else,
  never shown again and never written to a log. They are in backups, like every other secret; keep
  backups private.
- **The assistant's engines** have no way in from the network, no way out to the internet, no
  access to your apps or files, and see the model files read-only.

## Honest limits

- **A backup restored on a second machine makes two bots.** Both sign in as the same Discord bot
  or Signal number, and both run every command. Turn the chat apps off on one of them.
- **The assistant can misunderstand.** In our own test the smaller model read about three requests
  in four as they were meant. That is what the YES is for: read the line before you send it. It is
  best at one plain request at a time, in English, and it reads "delete" or "uninstall" an app as
  stopping it.
- **A command sent while the server is restarting or reconnecting is usually ignored**, on every
  chat app. Send it again. The same goes for one more than two minutes old when it arrives, which
  is also what a server clock that is wrong looks like; the server log says so.
- **If Signal's own program restarts inside the gateway app**, commands can go missing for up to
  fifteen minutes, until OpenMasjidOS next connects afresh.
- **Going back to an older version** of OpenMasjidOS drops people who have no WhatsApp number from
  the list, because older versions only know phone numbers.
- Replies are in English.

## For app authors

Nothing changes. An app declares `commands:` and answers `POST /fabric/commands/run`
([APP_MANIFEST_SPEC.md](APP_MANIFEST_SPEC.md)) exactly as before, and is never told which chat app
a command came from or who sent it. A clear `label` and `description` help the assistant pick the
right command. A command whose name, label or description mentions payments, keys, deleting and so on is never
offered to it, and can still be typed.
