import { expect, test } from 'bun:test';
import { runWatch } from '@stu/faults';
import { buildStubNotifier } from '@stu/faults/test-utils/build-stub-notifier';
import type { CheckConfig, Reported } from '@stu/model';
import { buildMockKindContext } from '@stu/model/test-utils/build-mock-kind-context';
import { makeGrafanaAlertsKind } from './make-grafana-alerts-kind.ts';
import { buildMockGrafanaAlert } from './test-utils/build-mock-grafana-alert.ts';
import { buildStubGrafana } from './test-utils/build-stub-grafana.ts';

type Watch = 'path' | 'owner' | 'agent-backstop' | 'agent' | 'heartbeat' | 'missed';

function setupTest(
  watches: readonly Watch[] = ['path', 'owner', 'agent-backstop', 'agent', 'heartbeat', 'missed'],
) {
  const stub = buildStubGrafana();
  const file: { state: Reported } = { state: { faults: {}, lastRun: {} } };
  const notifier = buildStubNotifier([{ kind: 'sent' }]);

  const checks: CheckConfig[] = watches.map((watch) => ({
    id: watch,
    kind: 'alerts-grafana',
    grafanaURL: 'https://grafana.example.invalid/',
    token: 'glsa_test_token',
    watch,
  }));

  return {
    stub,
    notifier,
    heartbeat: buildMockGrafanaAlert({
      labels: { alertname: 'Heartbeat', grafana_folder: 'alert-path' },
      annotations: { summary: 'the alert path is alive', scrapedAt: '1794902400' },
      fingerprint: 'hb00000000000000',
    }),
    ownerTags: ['acts:owner', 'alertname:DiskFull', 'grafana_folder:host'],
    toMs: (time: string) => Temporal.Instant.from(time).epochMilliseconds,
    buildAgentAlert: (
      alertname: string,
      fingerprint: string,
      startsAt = '2026-11-17T07:59:30.000Z',
    ) =>
      buildMockGrafanaAlert({
        labels: { alertname, acts: 'agent', repo: 'zgeoff/cloud' },
        annotations: { summary: `${alertname} summary` },
        fingerprint,
        startsAt,
      }),
    file,
    texts: () => notifier.sent.map((message) => message.text),
    runAt: async (at: string) => {
      const result = await runWatch({
        checks,
        isEveryCheckListed: true,
        kinds: { 'alerts-grafana': makeGrafanaAlertsKind({ fetch: stub.fetch }) },
        state: file.state,
        at: Temporal.Instant.from(at),
        notifier,
        writeReported: () => Promise.resolve(),
      });

      file.state = result.state;
    },
  };
}

test('it sends stu one message when an owner alert opens and one when it clears', async () => {
  const ctx = setupTest(['owner']);

  ctx.stub.grafana.alerts = [buildMockGrafanaAlert()];

  await ctx.runAt('2026-11-17T08:00:00Z');
  await ctx.runAt('2026-11-17T08:01:00Z');

  ctx.stub.grafana.alerts = [];

  await ctx.runAt('2026-11-17T08:02:00Z');
  await ctx.runAt('2026-11-17T08:03:00Z');

  const line =
    'DiskFull has fired since 2026-11-17T07:50:00.000Z: /data is 97% full · What\'s wrong: Writes to /data fail once it fills. · First step: Delete old snapshots on /data. · Labels: acts="owner",grafana_folder="host" · Rule: http://grafana.example.invalid/alerting/grafana/disk-full/view';

  expect(ctx.texts()).toStrictEqual([
    `FAULT owner:DiskFull/6f2c0a1b2c3d4e5f: ${line}`,
    `RECOVERED owner:DiskFull/6f2c0a1b2c3d4e5f (failing since 2026-11-17T08:00:00.000Z): ${line}`,
  ]);
});

test('it sends stu one message when an alert-path alert opens and one when it clears, and none for the heartbeat', async () => {
  const ctx = setupTest(['path']);

  const boxxyDown = buildMockGrafanaAlert({
    labels: { alertname: 'BoxxyDown', grafana_folder: 'alert-path' },
    annotations: { summary: 'boxxy has had no ready replica for 5 minutes' },
    fingerprint: 'bd00000000000000',
  });

  ctx.stub.grafana.alerts = [ctx.heartbeat, boxxyDown];

  await ctx.runAt('2026-11-17T08:00:00Z');

  ctx.stub.grafana.alerts = [ctx.heartbeat];

  await ctx.runAt('2026-11-17T08:01:00Z');

  expect(ctx.texts().map((text) => text.split(':')[0])).toStrictEqual([
    'FAULT path',
    'RECOVERED path',
  ]);

  expect(ctx.texts()[0]).toContain('BoxxyDown has fired since');
});

test('it reads each watch from the alert list with its own matchers, leaving out silenced and inhibited alerts', async () => {
  const ctx = setupTest(['path', 'owner', 'agent', 'heartbeat']);

  ctx.stub.grafana.alerts = [ctx.heartbeat];

  await ctx.runAt('2026-11-17T08:00:00Z');

  const base =
    '/api/alertmanager/grafana/api/v2/alerts?active=true&silenced=false&inhibited=false&filter=';

  expect(ctx.stub.requests).toStrictEqual([
    `${base}grafana_folder%3D%22alert-path%22`,
    `${base}acts%3D%22owner%22`,
    `${base}acts%3D%22agent%22`,
    `${base}alertname%3D%22Heartbeat%22&filter=grafana_folder%3D%22alert-path%22`,
  ]);
});

test('it sends stu one message, from the heartbeat check, while Grafana is down', async () => {
  const ctx = setupTest();

  ctx.stub.grafana.alerts = [ctx.heartbeat, buildMockGrafanaAlert()];

  await ctx.runAt('2026-11-17T08:00:00Z');

  ctx.stub.grafana.isDown = true;

  await ctx.runAt('2026-11-17T08:01:00Z');
  await ctx.runAt('2026-11-17T08:02:00Z');

  expect(ctx.texts()).toStrictEqual([
    expect.stringMatching(/^FAULT owner:DiskFull\/6f2c0a1b2c3d4e5f: /u),
    "FAULT heartbeat:grafana: Grafana answered 503 for the alert list, so no check can read Grafana's alerts",
  ]);
});

test('it tells stu when the heartbeat is missing, and when its scrapedAt is over 5 minutes old', async () => {
  const ctx = setupTest(['heartbeat']);

  await ctx.runAt('2026-11-17T08:00:00Z');

  ctx.stub.grafana.alerts = [ctx.heartbeat];

  await ctx.runAt('2026-11-17T08:01:00Z');
  await ctx.runAt('2026-11-17T08:06:00Z');

  expect(ctx.texts()).toStrictEqual([
    "FAULT heartbeat:heartbeat: Grafana's alert list holds no firing Heartbeat alert, so Grafana may have stopped evaluating its rules",
    "RECOVERED heartbeat:heartbeat (failing since 2026-11-17T08:00:00.000Z): Grafana's alert list holds no firing Heartbeat alert, so Grafana may have stopped evaluating its rules",
    "FAULT heartbeat:heartbeat: the Heartbeat alert's newest node-exporter sample is 6 minutes old (scrapedAt 2026-11-17T08:00:00Z), so Grafana's evaluation or its Prometheus scrape has stalled",
  ]);
});

test('it sends stu one summary of the agent alerts that started since the last run', async () => {
  const ctx = setupTest(['agent', 'agent-backstop']);

  ctx.stub.grafana.alerts = [ctx.buildAgentAlert('CronJobStale', 'aa00000000000000')];

  await ctx.runAt('2026-11-17T08:00:00Z');

  ctx.stub.grafana.alerts = [
    ctx.buildAgentAlert('CronJobStale', 'aa00000000000000'),
    ctx.buildAgentAlert('PodCrashLooping', 'bb00000000000000', '2026-11-17T08:00:40.000Z'),
    ctx.buildAgentAlert('VolumeFull', 'cc00000000000000', '2026-11-17T08:00:50.000Z'),
  ];

  await ctx.runAt('2026-11-17T08:01:00Z');
  await ctx.runAt('2026-11-17T08:02:00Z');

  expect(ctx.texts()).toStrictEqual([
    expect.stringMatching(
      /^NOTICE agent: CronJobStale started firing at 2026-11-17T07:59:30.000Z: /u,
    ),
    expect.stringMatching(
      /^NOTICE agent, 2 of them:\n- PodCrashLooping started firing at .*\n- VolumeFull started firing at /u,
    ),
  ]);
});

test('it tells stu of an agent alert once it has fired for over 6 hours', async () => {
  const ctx = setupTest(['agent-backstop']);

  ctx.stub.grafana.alerts = [
    buildMockGrafanaAlert({
      labels: { alertname: 'CronJobStale', acts: 'agent', repo: 'zgeoff/cloud' },
      startsAt: '2026-11-17T02:00:00.000Z',
    }),
  ];

  await ctx.runAt('2026-11-17T08:00:00Z');
  await ctx.runAt('2026-11-17T08:01:00Z');

  expect(ctx.texts()).toStrictEqual([
    expect.stringMatching(
      /^FAULT agent-backstop:CronJobStale\/6f2c0a1b2c3d4e5f: CronJobStale has fired for over 6 hours, since 2026-11-17T02:00:00.000Z, and no agent has cleared it: /u,
    ),
  ]);
});

test('it tells stu, on the first run after the PC wakes, of an owner episode that fired and cleared while it slept', async () => {
  const ctx = setupTest(['missed']);

  await ctx.runAt('2026-11-17T08:00:00Z');

  ctx.stub.grafana.changes = [
    {
      id: 1,
      alertId: 7,
      time: ctx.toMs('2026-11-17T09:00:00Z'),
      prevState: 'Normal',
      newState: 'Alerting',
      tags: ctx.ownerTags,
    },
    {
      id: 2,
      alertId: 7,
      time: ctx.toMs('2026-11-17T09:20:00Z'),
      prevState: 'Alerting',
      newState: 'Normal',
      tags: ctx.ownerTags,
    },
  ];

  await ctx.runAt('2026-11-17T15:00:00Z');
  await ctx.runAt('2026-11-17T15:01:00Z');

  expect(ctx.texts()).toStrictEqual([
    'NOTICE missed: DiskFull fired from 2026-11-17T09:00:00Z to 2026-11-17T09:20:00Z, between two runs of stu-watch, and has cleared · Labels: acts="owner",grafana_folder="host"',
  ]);
});

test('it reads the state history from a few minutes before the last run that read Grafana, past runs while Grafana was down', async () => {
  const ctx = setupTest(['missed']);

  await ctx.runAt('2026-11-17T08:00:00Z');

  ctx.stub.grafana.isDown = true;

  await ctx.runAt('2026-11-17T08:01:00Z');

  ctx.stub.grafana.isDown = false;

  await ctx.runAt('2026-11-17T08:02:00Z');

  expect(ctx.stub.requests.at(-1)).toBe(
    `/api/annotations?type=alert&from=${ctx.toMs('2026-11-17T07:55:00Z')}&to=${ctx.toMs('2026-11-17T08:02:00Z')}&limit=5000`,
  );

  expect(ctx.texts()).toStrictEqual([]);
});

test('it opens the cannot-run fault of the missed check when only the state history is down', async () => {
  const ctx = setupTest(['missed']);

  ctx.stub.grafana.isHistoryDown = true;

  await ctx.runAt('2026-11-17T08:00:00Z');

  expect(ctx.texts()).toStrictEqual([
    'FAULT missed: cannot run: Grafana answered 503 for the alert state history',
  ]);
});

test('it tells stu when the PC slept past the week the missed check reads back', async () => {
  const ctx = setupTest(['missed']);

  await ctx.runAt('2026-11-01T08:00:00Z');
  await ctx.runAt('2026-11-17T08:00:00Z');

  expect(ctx.texts()).toStrictEqual([
    "NOTICE missed: stu-watch last read Grafana's alert state history at 2026-11-01T08:00:00Z, and reads back only to 2026-11-10T07:59:30Z; look in Grafana for episodes between the two",
  ]);
});

test('it opens the cannot-run fault of the missed check when Grafana refuses its token', async () => {
  const ctx = setupTest(['missed']);

  ctx.stub.grafana.token = 'glsa_other_token';

  await ctx.runAt('2026-11-17T08:00:00Z');

  expect(ctx.texts()).toStrictEqual([
    'FAULT missed: cannot run: Grafana answered 401 for the alert state history',
  ]);
});

test('it throws on a param its schema does not list', async () => {
  const stub = buildStubGrafana();
  const kind = makeGrafanaAlertsKind({ fetch: stub.fetch });

  const params = {
    grafanaURL: 'https://grafana.example.invalid',
    token: 'glsa_test_token',
    watch: 'owner',
    datasourceUID: 'prometheus',
  };

  await expect(kind(params, buildMockKindContext())).rejects.toThrow();
});

test('it sends the token to Grafana as a bearer token', async () => {
  const requests: Headers[] = [];

  const kind = makeGrafanaAlertsKind({
    fetch: (_url, init) => {
      requests.push(new Headers(init.headers));

      return Promise.resolve(Response.json([]));
    },
  });

  await kind(
    { grafanaURL: 'https://grafana.example.invalid', token: 'glsa_test_token', watch: 'owner' },
    buildMockKindContext(),
  );

  expect(requests.map((headers) => headers.get('authorization'))).toStrictEqual([
    'Bearer glsa_test_token',
  ]);
});
