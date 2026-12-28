import { expect, test } from 'bun:test';
import { REPORTED_SCHEMA } from './reported-schema.ts';
import { toReportedFile } from './to-reported-file.ts';

test('it writes the version first, and reads back the state it wrote', () => {
  const reported = { faults: {}, lastRun: { tunnel: '2026-11-17T08:00:00.000Z' } };
  const file = toReportedFile(reported);

  expect(Object.keys(file)[0]).toBe('version');

  const text = JSON.stringify(file);
  const read: unknown = JSON.parse(text);

  expect(REPORTED_SCHEMA.parse(read)).toStrictEqual(reported);
});

test('it reads a file with no version as the state it holds', () => {
  const legacy = { faults: {}, lastRun: { tunnel: '2026-11-17T08:00:00.000Z' } };

  expect(REPORTED_SCHEMA.parse(legacy)).toStrictEqual(legacy);
});

test('it refuses a file of a later version', () => {
  expect(REPORTED_SCHEMA.safeParse({ version: 3, faults: {}, lastRun: {} }).success).toBeFalse();
});
