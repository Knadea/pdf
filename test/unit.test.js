import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chunks, moveBefore, parseRanges } from '../src/ui/ranges.js';
import { toRanges } from '../src/engine/qpdf.js';

test('oldaltartományok értelmezése', () => {
  assert.deepEqual(parseRanges('1-3, 5; 7 – 8', 8), [[1, 3], [5, 5], [7, 8]]);
  for (const bad of ['', '0', '3-2', '9', '1-9', 'a', '1-2-3']) assert.throws(() => parseRanges(bad, 8), Error, bad);
});

test('egyenletes darabolás', () => {
  assert.deepEqual(chunks(5, 2), [[1, 2], [3, 4], [5, 5]]);
  assert.deepEqual(chunks(2, 0), [[1, 1], [2, 2]]);
});

test('több lap áthelyezése megtartja a sorrendet', () => {
  const pages = [1, 2, 3, 4, 5].map((id) => ({ id }));
  const move = (ids, target) => moveBefore(pages, new Set(ids), target).map((page) => page.id).join('');
  assert.equal(move([2, 4], 5), '13524');
  assert.equal(move([5], 0), '51234');
  assert.equal(move([2, 3], 2), '12345');
});

test('qpdf tartományok', () => {
  assert.equal(toRanges([1, 2, 3, 7, 6, 6, 7]), '1-3,7,6,6-7');
});
