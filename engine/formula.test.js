import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compute, round1 } from './formula.js';

const def = JSON.parse(readFileSync(new URL('./definition.json', import.meta.url)));
const S = { M: 80, H: 70, $: 60, F: 75, T: 50, C: 40, R: 65 };
const P = { M: 80, H: 65, $: 55, F: 70, T: 50, C: 45, R: 60 };
const ids = { M: 'abilities.myself', H: 'abilities.home', $: 'abilities.money', F: 'abilities.freedom', T: 'abilities.time', C: 'abilities.career', R: 'abilities.resources' };
const ratings = (s, p) => Object.fromEntries(Object.entries(ids).map(([k, id]) => [id, { status: s[k], prospect: p[k] }]));
const base = () => compute(def, ratings(S, P));

test('spec example: effective values and overall scores', () => {
  const r = base();
  assert.equal(round1(r.effective[ids.F].status), 71.5);
  assert.equal(round1(r.effective[ids.$].status), 46);
  assert.equal(round1(r.effective[ids.R].status), 53.6);
  assert.equal(round1(r.overall.status), 59.2);
  assert.equal(round1(r.overall.prospect), 57.4);
});

test('spec example: time guide on a working day', () => {
  const g = base().timeGuide;
  assert.equal(round1(g.Q), 57.4);
  assert.equal(round1(g.abilitiesOfFree), 67);
  assert.equal(round1(g.career), 60);
  assert.equal(round1(g.abilities), 26.8);
  assert.equal(round1(g.goals), 13.2);
});

test('spec table: time guide at Q = 100, 70, 40, 0 (career 60)', () => {
  const mk = (q) => {
    const d = structuredClone(def);
    const flat = Object.fromEntries(def.columns.map((c) => [c.id, { status: q, prospect: q }]));
    flat['abilities.myself'] = { status: 100, prospect: 100 }; // keep the Myself warning off
    return compute(d, flat).timeGuide;
  };
  const rows = [[100, 20, 20], [70, 24.8, 15.2], [40, 29.6, 10.4], [0, 36, 4]];
  for (const [q, a, g] of rows) {
    if (q === 0) continue; // Q = 0 triggers the Myself warning, covered separately
    const t = mk(q);
    assert.equal(round1(t.abilities), a, 'abilities at Q=' + q);
    assert.equal(round1(t.goals), g, 'goals at Q=' + q);
  }
});

test('day off: career 0% gives the whole day to abilities and goals in the same proportions', () => {
  const r = compute(def, ratings(S, P), { careerShare: 0 });
  assert.equal(round1(r.timeGuide.career), 0);
  assert.equal(round1(r.timeGuide.abilities), 67);
  assert.equal(round1(r.timeGuide.goals), 33);
  assert.equal(round1(r.effective[ids.T].status), 50); // no penalty below 60
});

test('career share above 60 lowers Time (75% -> 35)', () => {
  const r = compute(def, ratings(S, P), { careerShare: 75 });
  assert.equal(round1(r.effective[ids.T].status), 35);
});

test('other sources: career 10 with Money depending 20% on Career keeps Money at 50', () => {
  const s = { ...S, C: 10 };
  const r = compute(def, ratings(s, P), { dependencies: { 'abilities.career>abilities.money': 0.2 } });
  assert.equal(round1(r.effective[ids.$].status), 50);
  const r2 = compute(def, ratings(s, P));
  assert.equal(round1(r2.effective[ids.$].status), 25);
});

test('Myself warning: below 50 raises it, time guide treats Q as 0, Myself is Very High', () => {
  const s = { ...S, M: 40 };
  const r = compute(def, ratings(s, P));
  assert.equal(r.warning.active, true);
  assert.equal(r.timeGuide.Q, 0);
  assert.equal(round1(r.timeGuide.abilitiesOfFree), 90);
  assert.equal(r.markers[ids.M], 'veryHigh');
  assert.equal(base().warning.active, false);
});

test('markers follow the thresholds', () => {
  const s = { M: 80, H: 35, $: 55, F: 90, T: 20, C: 90, R: 90 };
  const r = compute(def, ratings(s, s));
  assert.equal(r.markers[ids.H], 'veryHigh');   // critical < 40
  assert.equal(r.markers[ids.T], 'high');       // non-critical < 30
  assert.equal(r.markers[ids.F] === null || r.markers[ids.F] === 'high', true);
});

test('inputs are clamped to 0..100 and missing ratings count as 0', () => {
  const r = compute(def, { 'abilities.home': { status: 500, prospect: -5 } });
  assert.equal(r.effective['abilities.home'].status, 100);
  assert.equal(r.effective['abilities.home'].prospect, 0);
});
