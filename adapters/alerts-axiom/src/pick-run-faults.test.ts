import { expect, test } from 'bun:test';
import { pickRunFaults } from './pick-run-faults.ts';

test('it gives a fault when one group of the newest run is open, whatever the order', () => {
  const faults = pickRunFaults({ id: 'mon_a1', name: 'API errors' }, [
    { timestamp: '2026-11-17T07:50:00Z', state: 'closed', run: { runId: 'run_1' } },
    { timestamp: '2026-11-17T07:55:00Z', state: 'closed', run: { runId: 'run_2' } },
    { timestamp: '2026-11-17T08:55:00+01:00', state: 'open', run: { runId: 'run_2' } },
  ]);

  expect(faults).toStrictEqual([
    {
      key: 'mon_a1',
      line: 'Axiom monitor "API errors" is firing as of 2026-11-17T08:55:00+01:00',
    },
  ]);
});

test('it gives no fault when every group of the newest run is closed', () => {
  const faults = pickRunFaults({ id: 'mon_a1', name: 'API errors' }, [
    { timestamp: '2026-11-17T07:55:00Z', state: 'closed', run: { runId: 'run_2' } },
    { timestamp: '2026-11-17T07:55:00Z', state: 'closed', run: { runId: 'run_2' } },
    { timestamp: '2026-11-17T07:54:59.9999Z', state: 'open', run: { runId: 'run_1' } },
  ]);

  expect(faults).toStrictEqual([]);
});

test.each([
  { case: 'no run', items: [], reason: 'Axiom lists no recent run of it' },
  {
    case: 'a newest run that failed',
    items: [
      { timestamp: '2026-11-17T07:50:00Z', state: 'closed' as const, run: { runId: 'run_1' } },
      { timestamp: '2026-11-17T07:55:00Z', state: 'error' as const, run: { runId: 'run_2' } },
    ],
    reason: 'its newest run failed',
  },
])('it leaves the monitor unseen and says so for $case', (row) => {
  const faults = pickRunFaults({ id: 'mon_a1', name: 'API errors' }, row.items);

  expect(faults).toStrictEqual([
    { key: 'mon_a1', isUnseen: true },
    {
      key: 'mon_a1:unseen',
      line: `cannot see whether Axiom monitor "API errors" is firing: ${row.reason}`,
    },
  ]);
});
