import test from 'node:test';
import assert from 'node:assert/strict';
import { FACTORS, closeness, matchScore, homesInBudget, rank, step } from '../site/score.js';

const transit = FACTORS.find((f) => f.key === 'transit');
const home = (o) => ({ transit: 100, bike: 50, park: 100, playground: 150, school: 250, ...o });

test('closeness falls evenly from full marks to nothing', () => {
  assert.equal(closeness(20, transit), 1);
  assert.equal(closeness(475, transit), 0.5);
  assert.equal(closeness(900, transit), 0);
  assert.equal(closeness(null, transit), 0);
});

test('only the things that matter count towards the score', () => {
  assert.equal(matchScore(home({ school: 5000 }), { transit: 2 }), 100);
  assert.equal(matchScore(home({ school: 5000 }), { transit: 1, school: 1 }), 50);
  assert.equal(matchScore(home({ school: 5000 }), { transit: 1, school: 3 }), 25);
});

test('no score until something matters', () => assert.equal(matchScore(home(), {}), null));

test('a condo building counts only the units inside the budget', () => {
  assert.equal(homesInBudget({ prices: [150e3, 200e3, 250e3] }, [180e3, 250e3]), 2);
});

test('ties go to the closer home', () => {
  const near = home({ transit: 10 }), far = home({ transit: 90 });
  assert.equal(rank([far, near], { transit: 1 })[0].home, near);
});

test('colour steps include their lower edge', () => {
  assert.deepEqual([399, 400, 799, 800].map((v) => step(v, [400, 500, 600, 800])), [0, 1, 3, 4]);
});
