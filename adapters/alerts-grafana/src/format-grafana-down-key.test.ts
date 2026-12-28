import { expect, test } from 'bun:test';
import { formatGrafanaDownKey } from './format-grafana-down-key.ts';

test.each([
  ['the same URL and token', 'https://a.example.invalid', 'glsa_a', true],
  ['another URL', 'https://b.example.invalid', 'glsa_a', false],
  ['another token', 'https://a.example.invalid', 'glsa_b', false],
])('it gives %s the same key: %p', (_name, base, token, isSame) => {
  const key = formatGrafanaDownKey({ base: 'https://a.example.invalid', token: 'glsa_a' });

  expect(formatGrafanaDownKey({ base, token }) === key).toBe(isSame);
});

test('it keeps the token out of the key', () => {
  const key = formatGrafanaDownKey({ base: 'https://a.example.invalid', token: 'glsa_secret' });

  expect([key.startsWith('grafana/'), key.includes('glsa_secret')]).toStrictEqual([true, false]);
});
