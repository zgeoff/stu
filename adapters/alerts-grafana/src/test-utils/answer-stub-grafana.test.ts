import { expect, test } from 'bun:test';
import { answerStubGrafana } from './answer-stub-grafana.ts';
import type { StubGrafana, StubGrafanaOutage } from './answer-stub-grafana.ts';
import { buildMockGrafanaAlert } from './build-mock-grafana-alert.ts';

function setupTest(state: Partial<StubGrafana> = {}) {
  const grafana: StubGrafana = {
    token: 'glsa_test_token',
    outage: 'none',
    alerts: [],
    changes: [],
    ...state,
  };

  const base = 'https://grafana.example.invalid';

  return {
    grafana,
    base,
    ask: (path: string, headers?: Record<string, string>) =>
      answerStubGrafana(
        grafana,
        new Request(`${base}${path}`, {
          headers: headers ?? { authorization: 'Bearer glsa_test_token' },
        }),
      ),
  };
}

test('it answers the alert list with the alerts that match every matcher', async () => {
  const ctx = setupTest({
    alerts: [
      buildMockGrafanaAlert(),
      buildMockGrafanaAlert({ labels: { alertname: 'BoxxyDown', grafana_folder: 'alert-path' } }),
    ],
  });

  const body: unknown = await ctx
    .ask('/api/alertmanager/grafana/api/v2/alerts?filter=acts%3D%22owner%22')
    .json();

  expect(body).toMatchObject([{ labels: { alertname: 'DiskFull' } }]);
});

test('it answers the annotations in the window, newest first, up to the limit', async () => {
  const change = {
    alertId: 7,
    prevState: 'Normal',
    newState: 'Alerting',
    tags: ['alertname:DiskFull'],
  };

  const ctx = setupTest({
    changes: [
      { ...change, id: 1, time: 1000 },
      { ...change, id: 2, time: 2000 },
      { ...change, id: 3, time: 3000 },
      { ...change, id: 4, time: 9000 },
    ],
  });

  const body: unknown = await ctx
    .ask('/api/annotations?type=alert&from=1000&to=3000&limit=2')
    .json();

  expect(body).toMatchObject([
    { id: 3, alertName: 'DiskFull' },
    { id: 2, alertName: 'DiskFull' },
  ]);
});

test('it answers 404 to a path Grafana would not serve here', () => {
  const ctx = setupTest();

  expect(ctx.ask('/api/health').status).toBe(404);
});

test.each<[string, Record<string, string>]>([
  ['no authorization', {}],
  ['another token', { authorization: 'Bearer glsa_other_token' }],
  ['the token with no scheme', { authorization: 'glsa_test_token' }],
  ['the token as basic auth', { authorization: 'Basic glsa_test_token' }],
  ['a lowercase scheme', { authorization: 'bearer glsa_test_token' }],
  ['a prefix of the token', { authorization: 'Bearer glsa_test' }],
  ['the token and more', { authorization: 'Bearer glsa_test_token2' }],
  ['an empty bearer', { authorization: 'Bearer ' }],
])('it answers 401 to %s, before any outage', (_name, headers) => {
  const ctx = setupTest({ outage: 'down' });

  expect(ctx.ask('/api/alertmanager/grafana/api/v2/alerts', headers).status).toBe(401);
});

test.each<[StubGrafanaOutage, number, number, string]>([
  ['none', 200, 200, 'application/json;charset=utf-8'],
  ['down', 503, 503, 'text/plain'],
  ['history-down', 200, 503, 'application/json;charset=utf-8'],
  ['garbled', 200, 200, 'text/html'],
])(
  'it answers, while the outage is %s, the alert list with %i and the state history with %i',
  (outage, listStatus, historyStatus, listType) => {
    const ctx = setupTest({ outage });
    const list = ctx.ask('/api/alertmanager/grafana/api/v2/alerts');
    const history = ctx.ask('/api/annotations?type=alert');

    expect([list.status, history.status, list.headers.get('content-type')]).toStrictEqual([
      listStatus,
      historyStatus,
      listType,
    ]);
  },
);
