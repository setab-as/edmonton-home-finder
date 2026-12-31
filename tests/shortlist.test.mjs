import test from 'node:test';
import assert from 'node:assert/strict';
import { betterThan, buildIndex, find, gap, needsUnit, parseLink, parsePrice, suggest } from '../site/shortlist.js';

const house = { address: '20408 51 Avenue NW', value: 498000 };
const pair = { address: '2007 Hope Road NW', homes: [['2007 Hope Road NW', '', 448000], ['2009 Hope Road NW', '', 477500]] };
const condo = { address: '1520 Hammond Gate NW', homes: [['1520 Hammond Gate NW', '321', 154000], ['1520 Hammond Gate NW', '207', 201000]] };
const lettered = { address: '5122 213A Street NW', value: 400000 };
const index = buildIndex([house, pair, condo, lettered]);

test('addresses are found however they are written', () => {
  for (const text of ['20408 51 Avenue NW', '20408 51 ave', '20408 - 51 Av. N.W.', '20408 51 AVENUE NW, Edmonton, Alberta']) {
    assert.equal(find(index, text)?.entry.place, house, text);
  }
  assert.equal(find(index, '5122 213a st nw').entry.place, lettered);
});

test('an address inside a listing link is found', () => {
  const link = 'https://example.com/real-estate/28712345/20408-51-av-nw-edmonton-the-hamptons';
  assert.equal(find(index, link).entry.place, house);
});

test('near misses are not matched', () => {
  assert.equal(find(index, '2040 51 Avenue NW'), null);
  assert.equal(find(index, '20408 52 Avenue NW'), null);
  assert.equal(find(index, ''), null);
});

test('each half of a pair keeps its own value', () => {
  assert.equal(find(index, '2009 Hope Rd').entry.units.get(''), 477500);
  assert.equal(needsUnit(find(index, '2009 Hope Rd').entry), false);
});

test('condo units are picked up from the address when they exist', () => {
  assert.equal(find(index, '321-1520 Hammond Gate NW').unit, '321');
  assert.equal(find(index, '#999, 1520 Hammond Gate NW').unit, '');
  assert.equal(needsUnit(find(index, '1520 Hammond Gate').entry), true);
});

test('suggestions start with what was typed', () => {
  assert.deepEqual(suggest(index, '20'), ['20408 51 Avenue NW', '2007 Hope Road NW', '2009 Hope Road NW']);
  assert.deepEqual(suggest(index, ''), []);
});

test('prices', () => {
  assert.equal(parsePrice('$479,900'), 479900);
  assert.equal(parsePrice('479.9k'), 479900);
  assert.equal(parsePrice('1.2M'), 1200000);
  assert.equal(parsePrice(' '), null);
  for (const bad of ['abc', '479', '-5', '4 bed']) assert.ok(Number.isNaN(parsePrice(bad)), bad);
});

test('only web links are accepted', () => {
  assert.equal(parseLink('www.realtor.ca/x'), 'https://www.realtor.ca/x');
  assert.equal(parseLink(''), '');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'not a link']) assert.equal(parseLink(bad), null, bad);
});

test('comparisons', () => {
  assert.equal(gap(479000, 498000), -4);
  assert.equal(betterThan(80, [[50, 1], [80, 1], [90, 2]]), 25);
});
