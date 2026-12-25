import { expect, test } from 'bun:test';
import { z } from 'zod';
import { answerStandInGrafana } from './answer-stand-in-grafana.ts';
import type { StandInGrafana } from './answer-stand-in-grafana.ts';

function setupTest() {
  const nowMs = Date.parse('2026-11-17T08:00:00Z');
  const base = 'http://127.0.0.1:40124';
  const alertsURL = `${base}/api/alertmanager/grafana/api/v2/alerts`;

  return {
    nowMs,
    base,
    alertsURL,
    ask: (grafana: StandInGrafana, url: string, token = 'verify-grafana-token') =>
      answerStandInGrafana(
        grafana,
        new Request(url, { headers: { authorization: `Bearer ${token}` } }),
        nowMs,
      ),
    readAlerts: async (response: Response) => {
      const body: unknown = await response.json();

      const labels = z.object({ alertname: z.string() });
      const annotations = z.record(z.string(), z.string());

      return z.array(z.object({ labels, annotations })).parse(body);
    },
  };
}

test.each([
  ['firing', ['Heartbeat', 'VerifyDiskFull']],
  ['clear', ['Heartbeat']],
] as const)('it lists the alerts a %s Grafana holds', async (grafana, names) => {
  const setup = setupTest();

  const alerts = await setup.readAlerts(setup.ask(grafana, setup.alertsURL));

  expect(alerts.map((alert) => alert.labels.alertname)).toStrictEqual([...names]);
});

test("it filters the alert list by the request's matchers", async () => {
  const setup = setupTest();
  const url = `${setup.alertsURL}?filter=${encodeURIComponent('acts="owner"')}`;

  const alerts = await setup.readAlerts(setup.ask('firing', url));

  expect(alerts.map((alert) => alert.labels.alertname)).toStrictEqual(['VerifyDiskFull']);
});

test("it gives the Heartbeat alert a scrapedAt of the pass's time, in epoch seconds", async () => {
  const setup = setupTest();

  const alerts = await setup.readAlerts(setup.ask('clear', setup.alertsURL));

  expect(alerts[0]?.annotations['scrapedAt']).toBe(String(setup.nowMs / 1000));
});

test('it answers an empty alert state history', async () => {
  const setup = setupTest();

  const changes: unknown = await setup
    .ask('firing', `${setup.base}/api/annotations?type=alert`)
    .json();

  expect(changes).toStrictEqual([]);
});

test.each([
  ['down', 'verify-grafana-token', 503],
  ['firing', 'wrong-token', 401],
] as const)('it answers a %s Grafana asked with %s with a %i', (grafana, token, status) => {
  const setup = setupTest();

  expect(setup.ask(grafana, setup.alertsURL, token).status).toBe(status);
});
