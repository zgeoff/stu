import { expect, test } from 'bun:test';
import { answerStubGrafana } from './answer-stub-grafana.ts';
import type { StubGrafana, StubGrafanaOutage } from './answer-stub-grafana.ts';
import { buildMockGrafanaAlert } from './build-mock-grafana-alert.ts';

function setupTest() {
  const grafana: StubGrafana = {
    token: 'glsa_test_token',
    outage: 'none',
    alerts: [],
    changes: [],
    rules: 'from-alerts',
  };

  const base = 'https://grafana.example.invalid';

  return {
    grafana,
    change: {
      alertId: 7,
      prevState: 'Normal',
      newState: 'Alerting',
      tags: ['acts:owner', 'alertname:DiskFull', 'grafana_folder:host'],
    },
    ask: (path: string, headers?: Record<string, string>) =>
      answerStubGrafana(
        grafana,
        new Request(`${base}${path}`, {
          headers: headers ?? { authorization: 'Bearer glsa_test_token' },
        }),
      ),
  };
}

test("it answers the alert list with every alert, each naming its rule's UID", async () => {
  const ctx = setupTest();

  ctx.grafana.alerts = [buildMockGrafanaAlert()];

  const body: unknown = await ctx.ask('/api/alertmanager/grafana/api/v2/alerts').json();

  expect(body).toMatchObject([
    { labels: { alertname: 'DiskFull', __alert_rule_uid__: 'rule-DiskFull' } },
  ]);
});

test('it answers the rule list with a rule for each rule its alerts and changes name', async () => {
  const ctx = setupTest();

  ctx.grafana.alerts = [buildMockGrafanaAlert()];

  ctx.grafana.changes = [
    {
      ...ctx.change,
      id: 1,
      time: 1000,
      tags: ['alertname:BoxxyDown', 'grafana_folder:alert-path'],
    },
  ];

  const body: unknown = await ctx.ask('/api/prometheus/grafana/api/v1/rules').json();

  expect(body).toMatchObject({
    data: {
      groups: [
        {
          file: 'host',
          folderUid: 'folder-host',
          rules: [{ uid: 'rule-DiskFull', labels: { acts: 'owner' } }],
        },
        { file: 'alert-path', folderUid: 'folder-alert-path', rules: [{ uid: 'rule-BoxxyDown' }] },
      ],
    },
  });
});

test('it answers the rule list with the rules it was given, grouped by folder', async () => {
  const ctx = setupTest();
  const rule = { name: 'DiskFull', folder: 'host', labels: {}, annotations: {} };

  ctx.grafana.rules = [
    { ...rule, uid: 'a', folderUid: 'one' },
    { ...rule, uid: 'b', folderUid: 'two' },
  ];

  const body: unknown = await ctx.ask('/api/prometheus/grafana/api/v1/rules').json();

  expect(body).toMatchObject({
    data: {
      groups: [
        { file: 'host', folderUid: 'one', rules: [{ uid: 'a' }] },
        { file: 'host', folderUid: 'two', rules: [{ uid: 'b' }] },
      ],
    },
  });
});

test('it answers the annotations in the window, newest first, up to the limit', async () => {
  const ctx = setupTest();

  ctx.grafana.changes = [
    { ...ctx.change, id: 1, time: 1000 },
    { ...ctx.change, id: 2, time: 2000 },
    { ...ctx.change, id: 3, time: 3000 },
    { ...ctx.change, id: 4, time: 9000 },
  ];

  const body: unknown = await ctx
    .ask('/api/annotations?type=alert&from=1000&to=3000&limit=2')
    .json();

  expect(body).toMatchObject([
    { id: 3, alertName: 'DiskFull', alertUID: 'rule-DiskFull' },
    { id: 2, alertName: 'DiskFull', alertUID: 'rule-DiskFull' },
  ]);
});

test('it answers the annotations of only the rule an alertUID names', async () => {
  const ctx = setupTest();

  ctx.grafana.changes = [
    { ...ctx.change, id: 1, time: 1000 },
    { ...ctx.change, id: 2, time: 2000, alertUID: 'other' },
  ];

  const body: unknown = await ctx.ask('/api/annotations?type=alert&alertUID=other').json();

  expect(body).toMatchObject([{ id: 2 }]);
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
  const ctx = setupTest();

  ctx.grafana.outage = 'down';

  expect(ctx.ask('/api/alertmanager/grafana/api/v2/alerts', headers).status).toBe(401);
});

test.each<[StubGrafanaOutage, [number, number, number], string]>([
  ['none', [200, 200, 200], 'application/json;charset=utf-8'],
  ['down', [503, 503, 503], 'text/plain'],
  ['history-down', [200, 200, 503], 'application/json;charset=utf-8'],
  ['alerts-down', [503, 200, 200], 'text/plain'],
  ['garbled', [200, 200, 200], 'text/html'],
])(
  'it answers, while the outage is %s, the alert list, the rule list and the state history with %p',
  (outage, statuses, listType) => {
    const ctx = setupTest();

    ctx.grafana.outage = outage;

    const list = ctx.ask('/api/alertmanager/grafana/api/v2/alerts');
    const rules = ctx.ask('/api/prometheus/grafana/api/v1/rules');
    const history = ctx.ask('/api/annotations?type=alert');

    expect([
      [list.status, rules.status, history.status],
      list.headers.get('content-type'),
    ]).toStrictEqual([statuses, listType]);
  },
);
