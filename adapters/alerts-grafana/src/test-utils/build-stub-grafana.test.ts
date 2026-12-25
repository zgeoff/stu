import { expect, test } from 'bun:test';
import { buildMockGrafanaAlert } from './build-mock-grafana-alert.ts';
import { buildStubGrafana } from './build-stub-grafana.ts';

test('it answers the alert list with the alerts that match every matcher', async () => {
  const stub = buildStubGrafana({
    alerts: [
      buildMockGrafanaAlert(),
      buildMockGrafanaAlert({ labels: { alertname: 'BoxxyDown', grafana_folder: 'alert-path' } }),
    ],
  });

  const response = await stub.fetch(
    new URL(
      'https://grafana.example.invalid/api/alertmanager/grafana/api/v2/alerts?filter=acts%3D%22owner%22',
    ),
    { headers: { authorization: 'Bearer glsa_test_token' } },
  );

  const body: unknown = await response.json();

  expect(body).toMatchObject([{ labels: { alertname: 'DiskFull' } }]);

  expect(stub.requests).toStrictEqual([
    '/api/alertmanager/grafana/api/v2/alerts?filter=acts%3D%22owner%22',
  ]);
});

test('it answers the annotations in the window, newest first, up to the limit', async () => {
  const change = {
    alertId: 7,
    prevState: 'Normal',
    newState: 'Alerting',
    tags: ['alertname:DiskFull'],
  };

  const stub = buildStubGrafana({
    changes: [
      { ...change, id: 1, time: 1000 },
      { ...change, id: 2, time: 2000 },
      { ...change, id: 3, time: 3000 },
      { ...change, id: 4, time: 9000 },
    ],
  });

  const response = await stub.fetch(
    new URL('https://grafana.example.invalid/api/annotations?type=alert&from=1000&to=3000&limit=2'),
    { headers: { authorization: 'Bearer glsa_test_token' } },
  );

  const body: unknown = await response.json();

  expect(body).toMatchObject([
    { id: 3, alertName: 'DiskFull' },
    { id: 2, alertName: 'DiskFull' },
  ]);
});

test('it answers 401 to another token and 503 while it is down', async () => {
  const stub = buildStubGrafana({ isDown: true });

  const url = new URL('https://grafana.example.invalid/api/annotations');

  const refused = await stub.fetch(url, { headers: { authorization: 'Bearer glsa_other' } });
  const down = await stub.fetch(url, { headers: { authorization: 'Bearer glsa_test_token' } });

  expect([refused.status, down.status]).toStrictEqual([401, 503]);
});
