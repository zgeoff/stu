import { expect, test } from 'bun:test';
import { buildMockGrafanaAlert } from './build-mock-grafana-alert.ts';
import { startStubGrafana } from './start-stub-grafana.ts';

test('it serves the alert list of the state it holds, as the state stands at each request', async () => {
  const server = startStubGrafana({ token: 'glsa_test_token' });
  const init = { headers: { authorization: 'Bearer glsa_test_token' } };
  const url = `${server.url}/api/alertmanager/grafana/api/v2/alerts`;

  const emptyResponse = await fetch(url, init);
  const empty: unknown = await emptyResponse.json();

  server.grafana.alerts = [buildMockGrafanaAlert()];

  const firingResponse = await fetch(url, init);
  const firing: unknown = await firingResponse.json();

  expect(empty).toStrictEqual([]);
  expect(firing).toMatchObject([{ labels: { alertname: 'DiskFull' } }]);
});
