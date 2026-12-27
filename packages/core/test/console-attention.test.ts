// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What the dashboard's "Needs attention" leaves out, and which alerts nobody would ever read.
 * In the core's suite because packages/ui has no test runner.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const { reach, worstOf } = createRequire(__filename)(path.join(__dirname, '..', '..', 'ui', 'src', 'lib', 'attention.ts')) as typeof import('../../ui/src/lib/attention');

const IDS = ['email', 'webhook', 'whatsapp', 'discord', 'signal'] as const;
type Id = (typeof IDS)[number];
/** Discord and Signal are ways only once they are switched on, so most of these have three. */
const ways = (...on: (boolean | undefined)[]) => on.map((o, i) => ({ id: IDS[i]!, on: o }));
const alert = (id: string, ...on: Id[]) => ({
  id,
  channels: Object.fromEntries(IDS.map((c) => [c, on.includes(c)])) as Record<Id, boolean>,
});
const lost = (...args: Parameters<typeof reach<ReturnType<typeof alert>, ReturnType<typeof ways>[number]>>) => reach(...args).lost.map((a) => a.id);

test('AN ALERT IS LOST ONLY WHEN EVERY WAY IT IS SENT IS KNOWN TO BE OFF', () => {
  const both = alert('both', 'email', 'webhook');
  const phone = alert('phone', 'whatsapp');
  const none = alert('none');
  assert.deepEqual(lost([both, phone, none], ways(false, false, false)), ['both', 'phone'], 'one the admin switched off everywhere is a choice');
  assert.deepEqual(lost([both, phone], ways(true, false, false)), ['phone']);
  assert.deepEqual(lost([both, phone], ways(false, undefined, undefined)), [], 'not known yet is not a problem');
  assert.equal(reach([both], ways(false, undefined, false)).nothing, false);
  const { off, nothing } = reach([both], ways(false, false, false));
  assert.deepEqual([off.map((w) => w.id), nothing], [['email', 'webhook'], true], 'nothing goes to WhatsApp, so that is not one of them');
  const chat = alert('chat', 'discord', 'signal');
  assert.deepEqual(lost([chat], ways(true, true, true, false, false)), ['chat'], 'a chat app that is down counts like any other way');
  assert.deepEqual(lost([chat], ways(true, true, true, false, true)), []);
});

test('WORST FIRST, AND ONLY DEVICES ARE EVER LEFT OUT, because only they have a page that lists them all', () => {
  const row = (id: string, tone: 'offline' | 'attention', device = false) => ({ id, tone, device });
  const devices = Array.from({ length: 5 }, (_, i) => row(`d${i}`, i < 3 ? 'offline' : 'attention', true));
  const { shown, more } = worstOf([row('backup', 'attention'), row('disk', 'offline'), ...devices, row('app', 'attention')]);
  assert.deepEqual(shown.map((r) => r.id), ['disk', 'd0', 'd1', 'd2', 'backup', 'app']);
  assert.equal(more, 2);
  const many = Array.from({ length: 8 }, (_, i) => row(`n${i}`, 'offline'));
  assert.deepEqual([worstOf(many).shown.length, worstOf(many).more], [8, 0]);
  assert.deepEqual(worstOf([]), { shown: [], more: 0 });
  const late = { ...row('alerts', 'offline'), late: true };
  assert.deepEqual(worstOf([late, row('backup', 'attention'), row('disk', 'offline')]).shown.map((r) => r.id), ['disk', 'backup', 'alerts'], 'what is known later never moves a row that is there');
});
