import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVoice, voiceTask } from '../src/voice.js';
import { dispatch, emptyState, undo } from '../src/store.js';
import { DEFAULT_SETTINGS } from '../src/types.js';

test('голос: название, длительность, теги; добавление отменяется', () => {
  const p = parseVoice('купить молоко на 15 минут теги Дом и покупки.')!;
  assert.deepEqual(p, { title: 'Купить молоко', tags: ['дом', 'покупки'], durationMin: 15 });
  assert.equal(parseVoice('тег дом'), null);
  const ctx = { now: 0, events: [], settings: DEFAULT_SETTINGS };
  const added = dispatch(emptyState(), { type: 'addTask', task: voiceTask('v1', p) }, ctx);
  assert.ok(added.ok);
  const back = undo(added.state, ctx);
  assert.ok(back.ok);
  assert.equal(back.state.tasks.v1, undefined);
});
