// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import assert from 'node:assert/strict';
import test from 'node:test';
import { throttledSave } from '../src/util/json-store';

test('a record is saved at once, then at most once per interval, and a refused save is tried again', async () => {
  let saves = 0;
  const save = throttledSave(() => {
    saves += 1;
    if (saves === 1) throw new Error('disk full');
  }, 60);
  save();
  assert.equal(saves, 1);
  save();
  save();
  assert.equal(saves, 1, 'two changes inside the interval wait for one save');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(saves, 2);
  save();
  assert.equal(saves, 3, 'the interval has passed, so this one is saved at once');
});
