import test from 'node:test';
import assert from 'node:assert/strict';
import { searchAreas } from '../site/areas.js';

const areas = [
  { id: 1090, name: 'Downtown' }, { id: 2550, name: 'Hampton Lane' }, { id: 6213, name: 'Summerside' },
  { id: 4461, name: 'The Hamptons' }, { id: 1151, name: 'Wîhkwêntôwin' }, { id: 5570, name: 'Windermere' },
];
const names = (text, limit) => searchAreas(areas, text, limit).map((a) => a.name);

test('a name can be typed without its accents or capitals', () => {
  for (const text of ['wihk', 'WIHKWENTOWIN', 'Wîhkwêntôwin', ' wîhk ']) assert.deepEqual(names(text), ['Wîhkwêntôwin'], text);
});

test('an old name still finds the neighbourhood', () => {
  assert.deepEqual(names('oliver'), ['Wîhkwêntôwin']);
});

test('names that start with the text come first, then words, then anywhere', () => {
  assert.deepEqual(names('ham'), ['Hampton Lane', 'The Hamptons']);
  assert.deepEqual(names('w'), ['Wîhkwêntôwin', 'Windermere', 'Downtown']);
});

test('blank or unknown text finds nothing', () => {
  for (const text of ['', '   ', '-', 'zzz']) assert.deepEqual(names(text), [], text);
});

test('the list stops at the limit', () => {
  assert.equal(names('e', 2).length, 2);
});
