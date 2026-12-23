import { expect, test } from 'bun:test';
import { pickRunFaults } from './pick-run-faults.ts';

test('it gives a fault when one group of the newest run is open, whatever the order', () => {
  const faults = pickRunFaults({ id: 'mon_a1', name: 'API errors' }, [
    { timestamp: '2026-11-17T07:50:00Z', state: 'closed' },
    { timestamp: '2026-11-17T07:55:00Z', state: 'closed' },
    { timestamp: '2026-11-17T07:55:00Z', state: 'open' },
  ]);

  expect(faults).toStrictEqual([
    {
      key: 'mon_a1',
      line: 'Axiom monitor "API errors", which has no notifier, is firing as of 2026-11-17T07:55:00Z',
    },
  ]);
});

test('it gives no fault when the newest run is closed', () => {
  const faults = pickRunFaults({ id: 'mon_a1', name: 'API errors' }, [
    { timestamp: '2026-11-17T07:55:00Z', state: 'closed' },
    { timestamp: '2026-11-17T07:50:00Z', state: 'open' },
  ]);

  expect(faults).toStrictEqual([]);
});

test.each([
  { case: 'no run', runs: [], reason: 'Axiom lists no run of it' },
  {
    case: 'a newest run that failed',
    runs: [
      { timestamp: '2026-11-17T07:50:00Z', state: 'closed' as const },
      { timestamp: '2026-11-17T07:55:00Z', state: 'error' as const },
    ],
    reason: 'its newest run failed',
  },
])('it leaves the monitor unseen and says so for $case', (row) => {
  const faults = pickRunFaults({ id: 'mon_a1', name: 'API errors' }, row.runs);

  expect(faults).toStrictEqual([
    { key: 'mon_a1', isUnseen: true },
    {
      key: 'mon_a1:unseen',
      line: `cannot see whether Axiom monitor "API errors" is firing: it has no notifier, and ${row.reason}`,
    },
  ]);
});
