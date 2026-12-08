import assert from 'node:assert/strict';
import { test } from 'node:test';
import { businessDate, fromToastDate, nextDate, toToastDate } from '../src/bridge/business-date.mjs';

const venue = { timeZone: 'America/New_York', closeoutHour: 4 };
const at = (iso) => businessDate(Date.parse(iso), venue);

test('cutoff and DST boundaries', () => {
  assert.equal(at('2026-12-09T08:58:00Z'), '2026-12-08'); // 03:58 EST
  assert.equal(at('2026-12-09T09:00:00Z'), '2026-12-09'); // 04:00 EST
  assert.equal(at('2026-03-08T07:30:00Z'), '2026-03-07'); // 03:30 EDT, after spring-forward
  assert.equal(at('2026-03-08T08:00:00Z'), '2026-03-08'); // 04:00 EDT
  assert.equal(at('2026-11-01T08:30:00Z'), '2026-10-31'); // 03:30 EST, after fall-back
  assert.equal(at('2026-11-01T05:30:00Z'), '2026-10-31'); // 01:30 EDT, the first 1:30
  assert.equal(at('2026-11-01T06:30:00Z'), '2026-10-31'); // 01:30 EST, the second 1:30
  assert.equal(at('2027-01-01T04:59:00Z'), '2026-12-31'); // 23:59 on New Year's Eve
  assert.equal(at('2027-01-01T08:59:00Z'), '2026-12-31'); // 03:59 on New Year's Day
  assert.equal(businessDate(Date.parse('2026-12-09T03:00:00Z'), { timeZone: 'UTC', closeoutHour: 0 }), '2026-12-09');
  assert.equal(nextDate('2026-12-31'), '2027-01-01');
  assert.equal(nextDate('2028-02-28'), '2028-02-29');
  assert.equal(toToastDate('2026-12-08'), '20261208');
  assert.equal(fromToastDate(20261208), '2026-12-08');
  assert.equal(fromToastDate('20261208'), '2026-12-08');
  assert.equal(fromToastDate(toToastDate('2027-01-01')), '2027-01-01');
});

test('business date rejects invalid venue settings', () => {
  assert.throws(() => businessDate(Date.now(), { timeZone: 'Mars/Olympus', closeoutHour: 4 }), RangeError);
  assert.throws(() => businessDate(Date.now(), { timeZone: 'UTC', closeoutHour: 24 }), RangeError);
  assert.throws(() => businessDate(Date.now(), { timeZone: 'UTC', closeoutHour: 1.5 }), RangeError);
  assert.throws(() => nextDate('2026-13-01'), RangeError);
  assert.throws(() => fromToastDate('2026128'), RangeError);
});
