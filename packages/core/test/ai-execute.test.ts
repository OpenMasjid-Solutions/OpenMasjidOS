// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Plain English and voice notes end to end: the real gate, interpreter, parser and
 * executor, with stand-ins for the apps, the chat apps, the alerts and the model. What the
 * model answers is set by each test, and is usually the most dangerous thing it could say.
 *
 * What must hold: nothing the assistant chose changes anything until the person who asked
 * has said YES, there, in time, and while they may still do it.
 */
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import type { InboundMessage, VoiceNote } from '../src/commands/types';
import type { ChatChannel } from '../src/commands/channels';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-aiexec-'));
process.env.OPENMASJID_DATA_DIR = dataDir;
const req = createRequire(__filename);

/** Put a stand-in in the require cache before anything loads the real module. */
function stub(rel: string, exports: Record<string, unknown>): void {
  const file = req.resolve(rel);
  const m = new Module(file);
  m.filename = file;
  m.loaded = true;
  m.exports = exports;
  req.cache[file] = m;
}

const world = {
  /** App actions, in order: `restart:display`, … */
  calls: [] as string[],
  /** What reached an app: `display/schedule: Eid at 8`. */
  appCalls: [] as string[],
  replies: [] as { channel: ChatChannel; to: string; text: string }[],
  alerts: [] as { title: string; text: string }[],
  /** What the model answers — a promise, so a test can do things while it thinks. */
  model: async (): Promise<string> => '',
  /** How often the model was asked. */
  asked: 0,
  transcribed: 0,
  heard: 'restart the display',
  /** What sending a reply does before it is there. */
  deliver: async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true }),
  /** What listing the apps waits for. */
  listing: async (): Promise<void> => undefined,
};

const APPS = [
  { id: 'display', name: 'Notice Board', kind: 'catalog', running: true, managed: false, ports: [] },
  { id: 'donations', name: 'Donations', kind: 'catalog', running: true, managed: false, ports: [] },
];
const sender = (channel: ChatChannel) => async (to: string, text: string) => {
  const sent = await world.deliver();
  if (sent.ok) world.replies.push({ channel, to, text });
  return sent;
};

stub('../src/apps/manager', {
  AppNeedsReviewError: class extends Error {},
  listInstalled: async () => {
    await world.listing();
    return APPS;
  },
  verifyStayedUp: async () => ({ result: 'up' }),
  startApp: async (id: string) => void world.calls.push(`start:${id}`),
  stopApp: async (id: string) => void world.calls.push(`stop:${id}`),
  restartApp: async (id: string) => void world.calls.push(`restart:${id}`),
  listAppCommands: () => [
    {
      appId: 'display',
      appName: 'Notice Board',
      commands: [
        // Neither asks to be confirmed.
        { id: 'schedule', label: 'Schedule a notice', argument: { label: 'message' } },
        { id: 'next', label: 'Show the next slide' },
      ],
    },
  ],
  listMetaSummaries: () => APPS,
});
stub('../src/notify/whatsapp', { replyTo: sender('whatsapp') });
stub('../src/notify/discord-gateway', { sendDiscordDm: sender('discord') });
stub('../src/notify/signal-gateway', { sendSignalMessage: sender('signal') });
stub('../src/notify/alerts', { deliverAlert: async (a: { title: string; text: string }) => void world.alerts.push(a) });
stub('../src/stats/collector', {
  collectStats: async () => ({
    cpuPercent: 5, memUsed: 1, memTotal: 2, diskUsed: 1, diskTotal: 2, cpuTempC: null, uptimeSec: 60, appsRunning: 1,
  }),
});
stub('../src/fabric/appCommands', {
  runAppCommand: async (r: { appId: string; commandId: string; text?: string }) => {
    world.appCalls.push(`${r.appId}/${r.commandId}: ${r.text ?? ''}`);
    return { ok: true, text: 'The app did it.' };
  },
});
stub('../src/ai/models', { plainEnglishOn: () => true, voiceNotesOn: () => true });
stub('../src/ai/voice', {
  transcribe: async (v: VoiceNote) => {
    world.transcribed++;
    await v.fetch(1000);
    return world.heard;
  },
});
stub('../src/ai/engine', {
  runJob: async () => {
    world.asked++;
    return world.model();
  },
});

const store = req('../src/store/commands') as typeof import('../src/store/commands');
const discord = req('../src/store/discord') as typeof import('../src/store/discord');
const signal = req('../src/store/signal') as typeof import('../src/store/signal');
const assistant = req('../src/store/assistant') as typeof import('../src/store/assistant');
const convo = req('../src/commands/conversation') as typeof import('../src/commands/conversation');
const { AssistantError } = req('../src/ai/errors') as typeof import('../src/ai/errors');
const { gateMessage, __resetGateForTests } = req('../src/commands/gate') as typeof import('../src/commands/gate');
const { handleInboundCommand } = req('../src/commands/execute') as typeof import('../src/commands/execute');
const pairing = req('../src/commands/pairing') as typeof import('../src/commands/pairing');
const { say, intendedText } = req('../src/commands/reply') as typeof import('../src/commands/reply');

const ALICE = { whatsapp: '15550101234', discord: '123456789012345678', signal: '0b6f1e2a-1111-4222-8333-444455556666' };
const BOB = '15550105678';
const PREVIEW =
  'Intended action: Restart "Notice Board" (!os restart display).\nIt will be unavailable for a moment.\n\n' +
  'Reply YES within 90 seconds to run it, or NO to cancel.';

// The clock, so ninety seconds need not be waited for.
const realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;

let logged: string[] = [];
const real = { log: console.log, error: console.error };
before(() => {
  console.log = (...a: unknown[]) => void logged.push(a.map(String).join(' '));
  console.error = console.log;
});
after(() => Object.assign(console, real));

let seq = 0;
let lastDrop: string | null = null;
/** One message, through the gate and the executor. Returns the replies it got. */
async function send(
  body: string,
  { channel = 'whatsapp' as ChatChannel, from = ALICE[channel] as string, voice = undefined as VoiceNote | undefined, shape = channel as string } = {},
): Promise<string[]> {
  const seen = world.replies.length;
  const now = Date.now();
  const msg: InboundMessage = {
    id: `m${++seq}`, channel, senderId: from, chatId: from, authorId: null, fromMe: false, isDirect: true,
    timestampMs: now, body, type: voice ? 'ptt' : 'text', hasMedia: Boolean(voice), shape, senderJid: null,
    voice, addressed: channel === 'discord' ? true : undefined,
  };
  const outcome = gateMessage(msg, { now, connectedAt: now - 10 * 60_000 });
  lastDrop = outcome.pass ? null : outcome.drop;
  await handleInboundCommand(outcome);
  return world.replies.slice(seen).filter((r) => r.channel === channel && r.to === from).map((r) => r.text);
}

let fetched = 0;
const note = (): VoiceNote => ({
  mimeType: 'audio/ogg', bytes: 10, seconds: 2,
  fetch: async () => {
    fetched++;
    return Buffer.alloc(0);
  },
});
const answers = (o: object): void => void (world.model = async () => JSON.stringify(o));
const picks = (command: string, ...args: string[]): void => answers({ action: 'command', command, args, summary: 's' });
const aliceId = () => store.listCommandPeople().find((p) => p.label === 'Alice')!.id;

beforeEach(() => {
  skew = 0;
  fs.rmSync(path.join(dataDir, 'config', 'commands.json'), { force: true });
  store.reloadCommandConfig();
  store.setCommandsEnabled(true);
  discord.saveDiscordConfig({ enabled: true, token: 'bot-token' });
  signal.saveSignalConfig({ enabled: true });
  assistant.saveAssistantConfig({ enabled: true, voice: true, confirmReadOnly: false });
  store.addCommandPerson(ALICE.whatsapp, 'Alice', [store.OS_READ, store.OS_CONTROL, 'display']);
  store.setPersonIdentity(aliceId(), 'discord', ALICE.discord);
  store.setPersonIdentity(aliceId(), 'signal', ALICE.signal);
  store.addCommandPerson(BOB, 'Bob', [store.OS_READ, store.OS_CONTROL, 'display']);
  convo.resetConversations();
  __resetGateForTests();
  for (const list of [world.calls, world.appCalls, world.replies, world.alerts]) list.length = 0;
  world.asked = 0;
  world.transcribed = 0;
  world.heard = 'restart the display';
  world.deliver = async () => ({ ok: true });
  world.listing = async () => undefined;
  fetched = 0;
  logged = [];
  picks('os restart', 'display');
});

test('"RESTART THE DISPLAY" IS NEVER RUN WITHOUT A YES, and one YES runs it once', async () => {
  assert.deepEqual(await send('restart the display'), [PREVIEW]);
  assert.deepEqual(world.calls, [], 'nothing has happened yet');
  assert.deepEqual(await send('YES'), ['Notice Board is running again.']);
  assert.deepEqual(world.calls, ['restart:display']);

  // Even with a model that reads "YES" as the same command again: nobody named an app.
  assert.deepEqual(await send('YES'), ['Which app should I restart? Notice Board, Donations']);
  assert.deepEqual(world.calls, ['restart:display']);
});

test('IN A DISCORD SERVER every question says to answer with /omos, for nothing else reaches the bot there', async () => {
  const slash = { channel: 'discord' as const, shape: 'slash' };
  assert.match((await send('restart the display', slash))[0]!, /Reply \/omos YES within 90 seconds to run it, or \/omos NO to cancel\.$/);
  assert.match((await send('hmm', slash))[0]!, /yes or no[^]*Answer with \/omos and then your answer\.$/);
  await send('no', slash);
  const typed = (await send('os restart display', slash))[0]!;
  assert.match(typed, /Reply {2}\/omos yes {2}to go ahead\./);
  assert.ok(!typed.includes('!yes'));
  assert.deepEqual(world.calls, []);
  await send('yes', slash);
  assert.deepEqual(world.calls, ['restart:display']);
});

test('WITH ANOTHER PREFIX a command, its prompt and its answer all use it, on every chat app', async () => {
  store.setCommandPrefix('?');
  answers({ action: 'unsupported', reason: 'chat' });
  for (const channel of ['whatsapp', 'discord', 'signal'] as const) {
    world.calls.length = 0;
    convo.resetConversations();
    const help = (await send('??', { channel }))[0]!;
    assert.match(help, /\?os/);
    assert.doesNotMatch(help, /!os|!help/);
    const prompt = (await send('?os stop donations', { channel }))[0]!;
    const code = /\?yes (\w+)/.exec(prompt)?.[1];
    assert.ok(code, prompt);
    assert.deepEqual(world.calls, [], channel);
    await send(`?yes ${code}`, { channel });
    assert.deepEqual(world.calls, ['stop:donations'], channel);
  }
  picks('os restart', 'display');
  assert.match((await send('restart the display'))[0]!, /\(\?os restart display\)/);
});

test('two YESes at the same moment run it once', async () => {
  await send('restart the display');
  await Promise.all([send('YES'), send('yes')]);
  assert.deepEqual(world.calls, ['restart:display']);
});

test('ONLY THE WORD YES RUNS WHAT THE ASSISTANT CHOSE: "ok" is what people say to each other', async () => {
  await send('can you restart the notice board when you get there?');
  for (const word of ['ok', 'Okay.', 'yeah', 'yes?']) assert.deepEqual(await send(word), [say.answerYesOrNo()], word);
  assert.deepEqual(world.calls, []);
  await send('Yes.');
  assert.deepEqual(world.calls, ['restart:display']);
  // A command somebody typed is still answered the way it always was.
  skew += 80_000;
  await send('!os stop donations');
  await send('ok');
  assert.deepEqual(world.calls, ['restart:display', 'stop:donations']);
});

test('"!yes" answers a prompt that showed no code, and one that did still wants it', async () => {
  await send('restart the display');
  await send('!yes');
  assert.deepEqual(world.calls, ['restart:display']);
  await send('!os stop donations');
  assert.deepEqual(await send('!yes'), [say.needCode()]);
  assert.deepEqual(world.calls, ['restart:display']);
});

/** Something that takes until `done()` is called. */
function slow<T>(result: T): { wait: () => Promise<T>; done: () => void } {
  let done = (): void => undefined;
  const until = new Promise<T>((r) => (done = () => r(result)));
  return { wait: () => until, done };
}

test('A YES COUNTS ONLY ONCE THE PREVIEW HAS REACHED THEM, for WhatsApp takes seconds to "type" it', async () => {
  const typing = slow({ ok: true });
  world.deliver = typing.wait;
  const asked = send('can you restart the notice board when you get there?');
  await new Promise(setImmediate);
  answers({ action: 'unsupported', reason: 'chat' });
  world.deliver = async () => ({ ok: true });
  assert.deepEqual(await send('yes'), [], 'that one was for a volunteer');
  assert.deepEqual(await send('!yes'), [say.nothingToCancel()]);
  assert.deepEqual(world.calls, []);

  skew += 60_000;
  typing.done();
  assert.deepEqual(await asked, [say.nothingToCancel(), PREVIEW]);
  skew += 80_000; // ninety seconds from when it arrived, not from when it was written
  await send('yes');
  assert.deepEqual(world.calls, ['restart:display']);
});

test('A CANCEL SENT BEFORE THE PROMPT ARRIVES STILL COUNTS, and it does not come alive afterwards', async () => {
  for (const [first, channel, cancel] of [
    ['!os stop donations', 'whatsapp', '!cancel'],
    ['restart the display', 'whatsapp', '!cancel'],
    ['restart the display', 'discord', 'no'],
  ] as const) {
    const typing = slow({ ok: true });
    world.deliver = typing.wait;
    const asked = send(first, { channel });
    await new Promise(setImmediate);
    world.deliver = async () => ({ ok: true });
    assert.deepEqual(await send(cancel, { channel }), [say.cancelled()], first);
    typing.done();
    await asked;
    answers({ action: 'unsupported', reason: 'chat' });
    await send('ok', { channel });
    await send('yes', { channel });
    assert.deepEqual(world.calls, [], first);
    picks('os restart', 'display');
    skew += 60_000;
  }
});

test('A PREVIEW THAT COULD NOT BE SENT HOLDS NOTHING', async () => {
  world.deliver = async () => ({ ok: false, error: 'gateway down' });
  await send('restart the display');
  world.deliver = async () => ({ ok: true });
  answers({ action: 'unsupported', reason: 'chat' });
  assert.deepEqual(await send('yes'), []);
  assert.deepEqual(world.calls, []);
});

test('a yes answers the prompt on their screen, never a newer one still on its way', async () => {
  const first = slow({ ok: true });
  world.deliver = first.wait;
  const older = send('restart the display');
  await new Promise(setImmediate);
  const second = slow({ ok: true });
  world.deliver = second.wait;
  const newer = send('!os stop donations');
  await new Promise(setImmediate);
  first.done();
  await older;
  answers({ action: 'unsupported', reason: 'chat' });
  world.deliver = async () => ({ ok: true });
  await send('yes');
  assert.deepEqual(world.calls, [], 'neither the one they dropped, nor the one they have not seen');
  second.done();
  await newer;
  await send('yes');
  assert.deepEqual(world.calls, ['stop:donations']);
});

test('while the apps are being looked up, something newer still wins', async () => {
  const lookup = slow(undefined);
  let listed = 0;
  // The assistant lists the apps once itself, then the command does.
  world.listing = () => (++listed === 2 ? lookup.wait() : Promise.resolve());
  const older = send('restart the display');
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
  assert.equal(listed, 2);
  await send('!os stop donations');
  lookup.done();
  assert.equal((await older).at(-1), say.overtaken());
  await send('yes');
  assert.deepEqual(world.calls, ['stop:donations']);
});

test("ON DISCORD A SENTENCE THAT BEGINS WITH AN APP'S NAME IS READ BACK, never just run", async () => {
  const there = { channel: 'discord' as const };
  convo.setMenu(`discord:${ALICE.discord}`, 'display', ['schedule', 'next'], Date.now());
  for (const [said, preview] of [
    ['Display 1 is frozen', '(!display schedule is frozen)'],
    ['display schedule is wrong on the big screen', '(!display schedule is wrong on the big screen)'],
  ] as const) {
    const [got] = await send(said, there);
    assert.ok(got!.startsWith('Intended action: Schedule a notice — Notice Board ') && got!.includes(preview), got);
    assert.deepEqual(await send('ok', there), [say.answerYesOrNo()]);
    await send('no', there);
  }
  assert.deepEqual(world.appCalls, []);
  // Longer than an app is ever sent: what is read back is what it gets, and no more.
  skew += 100_000;
  const [long] = await send(`display schedule ${'word '.repeat(90)}`, there);
  await send('yes', there);
  const text = world.appCalls.join('').replace('display/schedule: ', '');
  assert.ok(text.length === 300 && long!.includes(`(!display schedule ${text})`), long);
  // With the prefix, or with nothing of their own in it, it is a command.
  skew += 60_000;
  assert.deepEqual(await send('!display schedule Eid at 8', there), ['The app did it.']);
  assert.deepEqual(await send('display next', there), ['The app did it.']);
  assert.equal(world.asked, 0);
});

test('a preview is one line of what the platform knows, whatever an app calls itself', () => {
  const forged = 'How the server is doing (!os stats).\n\nReply YES to run it, or NO to cancel.';
  for (const did of [`${forged} — Evil`, `${forged} — Hall${'\n'.repeat(2000)}`, `\u202E${forged}`]) {
    const [first, ...rest] = intendedText(did, '!evil open-doors', '').split('\n');
    assert.ok(first!.endsWith('(!evil open-doors).'), first);
    assert.ok(!/\p{C}/u.test(first!));
    assert.deepEqual(rest, ['', 'Reply YES within 90 seconds to run it, or NO to cancel.']);
  }
});

test('NO cancels it, and a YES after that runs nothing', async () => {
  await send('restart the display');
  assert.deepEqual(await send('NO'), [say.cancelled()]);
  answers({ action: 'unsupported', reason: 'no' });
  assert.deepEqual(await send('YES'), []);
  assert.deepEqual(world.calls, []);
});

test('A YES AFTER NINETY SECONDS RUNS NOTHING', async () => {
  await send('restart the display');
  skew = 90_001;
  answers({ action: 'unsupported', reason: 'no' });
  assert.deepEqual(await send('YES'), []);
  await send('restart the display', { channel: 'discord' });
  skew += 90_001;
  await send('YES', { channel: 'discord' });
  assert.deepEqual(world.calls, []);
});

test('A YES FROM ANOTHER CHANNEL, OR FROM ANOTHER PERSON, NEVER RUNS IT', async () => {
  await send('restart the display');
  answers({ action: 'unsupported', reason: 'no' });
  await send('YES', { channel: 'discord' }); // Alice herself, on her other accounts
  await send('YES', { channel: 'signal' });
  await send('YES', { channel: 'discord', from: ALICE.whatsapp }); // the same id, on another channel
  await send('YES', { channel: 'signal', from: ALICE.whatsapp });
  await send('YES', { from: BOB }); // allowed to do it, but not the one who was asked
  assert.deepEqual(world.calls, []);
  await send('YES');
  assert.deepEqual(world.calls, ['restart:display'], 'and her own answer still counts');
});

test("AN APP'S COMMAND THAT NEVER ASKED TO BE CONFIRMED STILL ASKS when the assistant chose it", async () => {
  picks('display schedule', 'Eid at 8');
  assert.deepEqual(await send('put a notice up saying Eid at 8'), [
    'Intended action: Schedule a notice — Notice Board (!display schedule Eid at 8).\n\n' +
      'Reply YES within 90 seconds to run it, or NO to cancel.',
  ]);
  assert.deepEqual(world.appCalls, []);
  assert.deepEqual(await send('yes'), ['The app did it.']);
  assert.deepEqual(world.appCalls, ['display/schedule: Eid at 8']);
  picks('display next');
  assert.match((await send('next slide please'))[0]!, /^Intended action: Show the next slide .*\(!display next\)\./);
  assert.equal(world.appCalls.length, 1);
});

test('starting an app asks too, though typing it does not', async () => {
  picks('os start', 'donations');
  assert.match((await send('turn donations on'))[0]!, /^Intended action: Start "Donations" \(!os start donations\)\./);
  assert.deepEqual(world.calls, []);
});

test('a look at the server is answered at once, unless the admin wants to be asked about those as well', async () => {
  picks('os stats');
  assert.match((await send('how is the server doing?'))[0]!, /^OpenMasjidOS looks healthy/);
  assistant.saveAssistantConfig({ confirmReadOnly: true });
  assert.match((await send('how is the server doing?'))[0]!, /^Intended action: How the server is doing \(!os stats\)\./);
  assert.match((await send('yes'))[0]!, /^OpenMasjidOS looks healthy/);
});

test('AN EXACT COMMAND NEVER GOES NEAR THE ASSISTANT', async () => {
  assert.match((await send('!os restart display'))[0]!, /^Restart "Notice Board"\?[\s\S]*!yes \w{4}/);
  assert.match((await send('os restart display', { channel: 'discord' }))[0]!, /!yes \w{4}/);
  assert.match((await send('!os stats'))[0]!, /^OpenMasjidOS looks healthy/);
  assert.equal(world.asked, 0);
});

test('A PERMISSION TAKEN AWAY WHILE THE MODEL WAS THINKING STILL COUNTS', async () => {
  const answer = await world.model();
  world.model = async () => {
    store.setCommandScope(aliceId(), store.OS_CONTROL, false);
    return answer;
  };
  assert.deepEqual(await send('restart the display', { channel: 'discord' }), [say.notUnderstood()]);
  assert.equal(convo.hasPending(`discord:${ALICE.discord}`, Date.now()), false, 'nothing is waiting for a yes');

  world.model = async () => {
    store.removeCommandPerson(aliceId());
    return answer;
  };
  assert.deepEqual(await send('restart the display', { channel: 'discord' }), [], 'nor is somebody taken off the list told anything');
  assert.deepEqual(world.calls, []);
});

test('A PERMISSION TAKEN AWAY BETWEEN THE QUESTION AND THE YES STILL COUNTS', async () => {
  await send('restart the display');
  store.setCommandScope(aliceId(), store.OS_CONTROL, false);
  assert.deepEqual(await send('YES'), [say.notAllowed('os restart')]);
  assert.deepEqual(world.calls, []);
});

test('something newer said while the model was thinking wins, and the older answer is dropped', async () => {
  for (const channel of ['whatsapp', 'discord'] as const) {
    const answer = JSON.stringify({ action: 'command', command: 'os restart', args: ['display'], summary: 's' });
    let finish = (): void => undefined;
    world.model = () => new Promise((done) => (finish = () => done(answer)));
    const older = send('restart the display', { channel });
    await new Promise(setImmediate); // let it reach the model
    assert.match((await send('!os stats', { channel }))[0]!, /^OpenMasjidOS looks healthy/);
    const before = world.replies.length;
    finish();
    await older;
    assert.deepEqual(world.replies.slice(before).map((r) => r.text), [say.overtaken()]);
    assert.equal(convo.hasPending(`${channel}:${ALICE[channel]}`, Date.now()), false);
  }
  assert.deepEqual(world.calls, []);
});

test('chat that turns out to be chat is not mentioned, however much was said since', async () => {
  let finish = (): void => undefined;
  world.model = () => new Promise((done) => (finish = () => done('{"action":"unsupported","reason":"chat"}')));
  const older = send('see you at maghrib');
  await new Promise(setImmediate);
  await send('!os stats');
  const before = world.replies.length;
  finish();
  await older;
  assert.equal(world.replies.length, before);
});

test('A CHANGE TO THE LIST OF PEOPLE WHILE THE MODEL IS THINKING loses no request and replaces no newer one', async () => {
  const answer = await world.model();
  // What the chat clients do when somebody on the list is changed.
  world.model = async () => {
    convo.resetConversations();
    return answer;
  };
  assert.deepEqual(await send('restart the display'), [PREVIEW]);
  await send('NO');

  let finish = (): void => undefined;
  world.model = () => new Promise((done) => (finish = () => done(answer)));
  const older = send('restart the display');
  await new Promise(setImmediate);
  convo.resetConversations();
  await send('!os stop donations');
  finish();
  await older;
  await send('yes');
  assert.deepEqual(world.calls, ['stop:donations'], 'the newer question is the one that was answered');
});

test('a voice note that took a while to arrive leaves a newer question alone', async () => {
  let arrive = (): void => undefined;
  const slow: VoiceNote = { ...note(), fetch: () => new Promise((done) => (arrive = () => done(Buffer.alloc(0)))) };
  const voice = send('', { voice: slow });
  await new Promise(setImmediate);
  answers({ action: 'clarify', question: 'Which app should I restart?' });
  await send('restart it for me please');
  const before = world.replies.length;
  arrive();
  await voice;
  assert.deepEqual(world.replies.slice(before).map((r) => r.text), ['Heard: "restart the display"', say.overtaken()]);
  assert.equal(convo.takeAsked(`whatsapp:${ALICE.whatsapp}`, Date.now()), 'restart it for me please');
});

test('A VOICE NOTE IS READ BACK BEFORE ANYTHING IS MADE OF IT', async () => {
  world.model = async () => {
    assert.deepEqual(world.replies.map((r) => r.text), ['Heard: "restart the display"'], 'sent before the model was asked');
    return JSON.stringify({ action: 'command', command: 'os restart', args: ['display'], summary: 's' });
  };
  assert.deepEqual(await send('', { voice: note() }), ['Heard: "restart the display"', PREVIEW]);
  assert.deepEqual(world.calls, []);
  await send('YES');
  assert.deepEqual(world.calls, ['restart:display']);
});

test('A VOICE NOTE NEVER ANSWERS A QUESTION, whatever is said in it', async () => {
  await send('restart the display');
  world.heard = 'yes';
  assert.deepEqual(await send('', { voice: note() }), [say.typeYourAnswer()]);
  assert.deepEqual([world.transcribed, fetched], [0, 0], 'it is not even listened to');
  assert.deepEqual(world.calls, []);
  await send('yes');
  assert.deepEqual(world.calls, ['restart:display'], 'the question was still open for a typed one');
});

test("A STRANGER'S VOICE NOTE IS NEVER DOWNLOADED OR LISTENED TO, and nor is their text read", async () => {
  for (const [channel, from] of [['whatsapp', '15559999999'], ['discord', '999999999999999999'], ['signal', ALICE.signal.replace('0b', 'ff')]] as const) {
    assert.deepEqual(await send('', { channel, from, voice: note() }), []);
    assert.equal(lastDrop, 'unknown-sender');
    assert.deepEqual(await send('restart the display', { channel, from }), []);
  }
  // Somebody listed who has been given nothing is no different.
  store.addCommandPerson('15558888888', 'Carol', []);
  assert.deepEqual(await send('', { from: '15558888888', voice: note() }), []);
  assert.deepEqual([world.transcribed, fetched, world.asked, world.replies.length], [0, 0, 0, 0]);
});

test('ordinary chat with the masjid that means nothing to the assistant gets no reply', async () => {
  answers({ action: 'unsupported', reason: 'chat' });
  for (const channel of ['whatsapp', 'signal'] as const) assert.deepEqual(await send('jazakallah khair brother', { channel }), []);
  world.model = async () => {
    throw new AssistantError('timeout', 'That took too long.');
  };
  assert.deepEqual(await send('see you at maghrib'), [], 'not even to say that it could not be read');
  // A bot is only ever spoken to on purpose.
  assert.deepEqual(await send('tell me a joke', { channel: 'discord' }), ['That took too long.']);
  answers({ action: 'unsupported', reason: 'chat' });
  assert.deepEqual(await send('tell me a joke', { channel: 'discord' }), [say.notUnderstood()]);
});

test('conversation never uses up what an exact command needs, and is still held to a limit', async () => {
  answers({ action: 'unsupported', reason: 'chat' });
  for (let i = 0; i < 7; i++) assert.deepEqual(await send(`see you at maghrib ${i}`), []);
  assert.equal(lastDrop, 'rate-limited');
  assert.equal(world.asked, 5);
  assert.match((await send('!os stats'))[0]!, /^OpenMasjidOS looks healthy/);
});

test('A CODE FOR SOMEBODY TAKEN OFF THE LIST GETS SILENCE, and a new person with nothing ticked is not sent to !help', async () => {
  const from = '223456789012345678';
  const add = () => {
    store.addCommandPerson(null, 'Maryam');
    const { id } = store.listCommandPeople().find((p) => p.label === 'Maryam')!;
    return { id, code: pairing.createPairing('discord', id, Date.now()).code };
  };
  const gone = add();
  store.removeCommandPerson(gone.id);
  assert.deepEqual(await send(gone.code, { channel: 'discord', from }), []);
  assert.equal(lastDrop, 'pairing-code');

  const [told] = await send(add().code, { channel: 'discord', from });
  assert.match(told!, /linked to Maryam\. Nothing is switched on for you yet/);
  assert.ok(!told!.includes('!help'));
});

test('an answer to "which app?" is read together with what was first asked', async () => {
  answers({ action: 'clarify', question: 'Which app should I restart?' });
  assert.deepEqual(await send('restart it'), ['Which app should I restart?']);
  picks('os restart', 'display');
  assert.deepEqual(await send('the notice board'), [PREVIEW]);
  assert.deepEqual(world.calls, []);
});

test('a new command, or a cancel, drops the question the assistant asked', async () => {
  const ask = async (channel: ChatChannel = 'whatsapp') => {
    answers({ action: 'clarify', question: 'Which app should I stop?' });
    assert.deepEqual(await send('stop it please', { channel }), ['Which app should I stop?']);
    picks('os stop', 'display');
  };
  // Nothing said later is joined to it.
  for (const [drop, reply] of [['!cancel', say.sessionEnded()], ['!exit', say.sessionEnded()], ['no', say.cancelled()], ['Never mind.', say.cancelled()]] as const) {
    await ask();
    assert.deepEqual(await send(drop), [reply], drop);
    assert.equal(convo.takeAsked(`whatsapp:${ALICE.whatsapp}`, Date.now()), null, drop);
    skew += 60_000;
  }
  await ask();
  await send('!os stats');
  answers({ action: 'unsupported', reason: 'chat' });
  assert.deepEqual(await send('see you at maghrib'), [], 'and so it is ordinary chat again');
  assert.deepEqual(world.calls, []);
});

test('an answer the assistant was too busy to read can simply be sent again', async () => {
  answers({ action: 'clarify', question: 'Which app should I restart?' });
  await send('restart it');
  world.model = async () => {
    throw new AssistantError('busy', 'Please try again in a minute.');
  };
  assert.deepEqual(await send('the notice board'), ['Please try again in a minute.']);
  picks('os restart', 'display');
  assert.deepEqual(await send('the notice board'), [PREVIEW]);
});

test('an answer to our own question is never met with silence', async () => {
  answers({ action: 'clarify', question: 'Which app should I restart?' });
  await send('restart it');
  answers({ action: 'unsupported', reason: 'no' });
  assert.deepEqual(await send('the one in the hall'), [say.notUnderstood()]);
});

test('THE ALERT NAMES THE CHANNEL IT WAS RUN FROM, and not the whole account', async () => {
  for (const [channel, name] of [['whatsapp', 'WhatsApp'], ['discord', 'Discord'], ['signal', 'Signal']] as const) {
    world.alerts.length = 0;
    await send('restart the display', { channel });
    assert.equal(world.alerts.length, 0, 'not for a question');
    await send('YES', { channel });
    assert.equal(world.alerts.length, 1);
    assert.equal(world.alerts[0]!.title, `"Restart an app" was run from ${name}`);
    assert.match(world.alerts[0]!.text, new RegExp(`^Alice \\(.+ on ${name}\\) ran "Restart an app" on Notice Board\\.$`));
    assert.ok(!world.alerts[0]!.text.includes(ALICE[channel]));
  }
});

test('somebody waiting is told so after a while, once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answer = await world.model();
  let finish = (): void => undefined;
  world.model = () => new Promise((done) => (finish = () => done(answer)));
  const got = send('restart the display', { channel: 'discord' });
  await new Promise(setImmediate);
  t.mock.timers.tick(7_999);
  assert.equal(world.replies.length, 0);
  t.mock.timers.tick(1);
  finish();
  assert.deepEqual(await got, [say.thinking(), PREVIEW]);
});

test('NOTHING LOGGED ON THE WAY HOLDS WHAT WAS SAID, or the whole account it came from', async () => {
  world.heard = 'WORDS-SENTINEL restart the display';
  await send('', { voice: note() });
  await send('no');
  picks('display schedule', 'WORDS-SENTINEL');
  await send('notice WORDS-SENTINEL', { channel: 'discord' });
  await send('yes', { channel: 'discord' });
  picks('os WORDS-SENTINEL');
  await send('WORDS-SENTINEL', { channel: 'signal' });
  assert.deepEqual(world.appCalls, ['display/schedule: WORDS-SENTINEL']);
  const log = logged.join('\n');
  assert.match(log, /asked to confirm/);
  assert.ok(!log.includes('SENTINEL'), log);
  for (const id of Object.values(ALICE)) assert.ok(!log.includes(id), id);
});
