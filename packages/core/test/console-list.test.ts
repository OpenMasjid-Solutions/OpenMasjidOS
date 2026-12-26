// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What a console list page works out for itself: which rows its ticked filters let through,
 * how a column sorts, which rows are on a page, and how the ticks are written in the address.
 *
 * A filter or a page number that is wrong hides a device from the person looking for it, and
 * nothing on screen says so. In the core's suite because packages/ui has no test runner, which
 * is why list.ts is React-free (see phone-format.test.ts).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';

const req = createRequire(__filename);
const list = req(
  path.join(__dirname, '..', '..', 'ui', 'src', 'console', 'list.ts'),
) as typeof import('../../ui/src/console/list');

const OPTIONS = { status: ['ok', 'attention', 'offline'], type: ['screen', 'kiosk'] };
const ROWS = [
  { id: 'a', status: 'ok', type: 'screen' },
  { id: 'b', status: 'offline', type: 'screen' },
  { id: 'c', status: 'offline', type: 'kiosk' },
  { id: 'd', status: 'attention', type: 'kiosk' },
];
const shown = (address: string) => {
  const ticked = list.readTicked(new URLSearchParams(address), OPTIONS);
  return ROWS.filter((r) => list.matchesTicked(ticked, r)).map((r) => r.id).join('');
};

test('nothing ticked shows everything', () => {
  assert.equal(shown(''), 'abcd');
});

test('any of the ticks inside a section, and every section', () => {
  assert.equal(shown('status=offline'), 'bc');
  assert.equal(shown('status=offline&status=attention'), 'bcd');
  assert.equal(shown('status=offline&type=kiosk'), 'c');
  assert.equal(shown('status=ok&type=kiosk'), '');
});

test('A VALUE NO BOX OFFERS IS IGNORED: nobody could untick it to get their list back', () => {
  assert.equal(shown('status=broken'), 'abcd');
  assert.equal(shown('status=broken&status=ok'), 'a');
  assert.equal(shown('colour=red&status='), 'abcd');
});

test('a row that says nothing about a section is not shown by a tick in it', () => {
  assert.equal(list.matchesTicked({ status: ['ok'] }, {}), false);
  assert.equal(list.matchesTicked({ status: [] }, {}), true);
});

test('ticking and unticking leaves the rest of the address alone', () => {
  const params = new URLSearchParams('panel=k2&status=offline&type=kiosk');
  list.setTick(params, 'status', 'ok', true);
  assert.deepEqual(params.getAll('status'), ['offline', 'ok']);
  list.setTick(params, 'status', 'ok', true);
  assert.deepEqual(params.getAll('status'), ['offline', 'ok'], 'the same tick twice is one tick');
  list.setTick(params, 'status', 'offline', false);
  list.setTick(params, 'status', 'ok', false);
  assert.equal(params.toString(), 'panel=k2&type=kiosk');
});

const sorted = (values: (string | number | null | undefined)[], descending = false, language = 'en') =>
  list.sortRows(values, (v) => v, descending, language);

test('words sort by language, with numbers inside them by size', () => {
  assert.deepEqual(sorted(['Room 10', 'room 2', 'Room 1']), ['Room 1', 'room 2', 'Room 10']);
  assert.deepEqual(sorted(['Zawiya', 'École', 'Hall']), ['École', 'Hall', 'Zawiya']);
  assert.deepEqual(sorted([10, 9, 100]), [9, 10, 100]);
});

test("the reader's language decides, not English", () => {
  assert.deepEqual(sorted(['z', 'ä'], false, 'de'), ['ä', 'z']);
  assert.deepEqual(sorted(['ä', 'z'], false, 'sv'), ['z', 'ä']);
});

test('in a mixed column numbers come before words', () => {
  assert.deepEqual(sorted(['b', 2, 'a', 1]), [1, 2, 'a', 'b']);
  assert.deepEqual(sorted(['b', 2, 'a', 1], true), ['b', 'a', 2, 1]);
});

test('NOTHING TO SORT BY GOES LAST, whichever way round', () => {
  assert.deepEqual(sorted(['b', undefined, 'a', '', 'c']), ['a', 'b', 'c', undefined, '']);
  assert.deepEqual(sorted(['b', undefined, 'a', '', 'c'], true), ['c', 'b', 'a', undefined, '']);
  assert.deepEqual(sorted([2, NaN, null, 1], true), [2, 1, NaN, null]);
});

test('equal rows keep the order they were given in, both ways, and the list given is not changed', () => {
  const rows = [
    { id: 1, by: 'x' },
    { id: 2, by: 'a' },
    { id: 3, by: 'x' },
  ];
  const ids = (descending: boolean) => list.sortRows(rows, (r) => r.by, descending, 'en').map((r) => r.id);
  assert.deepEqual(ids(false), [2, 1, 3]);
  assert.deepEqual(ids(true), [1, 3, 2]);
  assert.deepEqual(rows.map((r) => r.id), [1, 2, 3]);
});

test('a page number past the end shows the last page, not an empty one', () => {
  assert.deepEqual(list.pageOf(0, 500, 100), { page: 0, last: 4, from: 0, to: 100 });
  assert.deepEqual(list.pageOf(4, 450, 100), { page: 4, last: 4, from: 400, to: 450 });
  assert.deepEqual(list.pageOf(4, 120, 100), { page: 1, last: 1, from: 100, to: 120 });
  assert.deepEqual(list.pageOf(4, 14, 100), { page: 0, last: 0, from: 0, to: 14 });
});

test('there is one page up to the page size, and none missing when there are no rows', () => {
  assert.equal(list.pageOf(0, 100, 100).last, 0);
  assert.equal(list.pageOf(0, 101, 100).last, 1);
  assert.deepEqual(list.pageOf(3, 0, 100), { page: 0, last: 0, from: 0, to: 0 });
});
