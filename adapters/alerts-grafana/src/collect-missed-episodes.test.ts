import { expect, test } from 'bun:test';
import { collectMissedEpisodes } from './collect-missed-episodes.ts';
import type { StateChange } from './types.ts';

// [minutes after the window starts, previous state, current state]
type ChangeRow = readonly [number, string, string];

function setupTest() {
  const sinceMs = Temporal.Instant.from('2026-11-17T08:00:00Z').epochMilliseconds;

  return {
    sinceMs,
    trustedFolders: new Set(['services', 'alert-path']),
    buildChanges: (rows: readonly ChangeRow[], tags: readonly string[]): StateChange[] =>
      rows.map(([minute, previous, current]) => ({
        id: minute,
        alertID: 7,
        timeMs: sinceMs + minute * 60_000,
        previous,
        current,
        tags,
      })),
  };
}

test.each<[string, string[], ChangeRow[], number]>([
  [
    'an owner episode inside the window',
    ['acts:owner', 'alertname:DiskFull'],
    [
      [5, 'Normal', 'Alerting'],
      [9, 'Alerting', 'Normal'],
    ],
    1,
  ],
  [
    'an alert-path episode that fired with an error',
    ['alertname:BoxxyDown', 'grafana_folder:alert-path'],
    [
      [5, 'Normal', 'Alerting (Error)'],
      [9, 'Alerting (Error)', 'Normal'],
    ],
    1,
  ],
  [
    'two episodes of one alert',
    ['acts:owner', 'alertname:DiskFull'],
    [
      [1, 'Normal', 'Alerting'],
      [2, 'Alerting', 'Normal'],
      [3, 'Normal', 'Alerting'],
      [4, 'Alerting', 'Normal (Updated)'],
    ],
    2,
  ],
  [
    'an episode that began before the window, which a run saw firing',
    ['acts:owner', 'alertname:DiskFull'],
    [
      [-2, 'Normal', 'Alerting'],
      [3, 'Alerting', 'Normal'],
    ],
    0,
  ],
  [
    'an episode held firing by its keep-firing-for time',
    ['acts:owner', 'alertname:DiskFull'],
    [
      [5, 'Normal', 'Alerting'],
      [7, 'Alerting', 'Recovering'],
      [9, 'Recovering', 'Normal'],
    ],
    1,
  ],
  [
    'an episode still recovering',
    ['acts:owner', 'alertname:DiskFull'],
    [
      [5, 'Normal', 'Alerting'],
      [7, 'Alerting', 'Recovering'],
    ],
    0,
  ],
  ['an episode still firing', ['acts:owner', 'alertname:DiskFull'], [[5, 'Normal', 'Alerting']], 0],
  [
    'an agent episode',
    ['acts:agent', 'alertname:CronJobStale'],
    [
      [5, 'Normal', 'Alerting'],
      [9, 'Alerting', 'Normal'],
    ],
    0,
  ],
  [
    'a gap in the heartbeat',
    ['alertname:Heartbeat', 'grafana_folder:alert-path'],
    [
      [5, 'Normal', 'Alerting'],
      [9, 'Alerting', 'Normal'],
    ],
    0,
  ],
  [
    'a pending alert that never fired',
    ['acts:owner', 'alertname:DiskFull'],
    [
      [5, 'Normal', 'Pending'],
      [6, 'Pending', 'Normal'],
    ],
    0,
  ],
])('it gives the episodes of %s, as notices', (_name, tags, rows, count) => {
  const ctx = setupTest();

  const episodes = collectMissedEpisodes(
    ctx.buildChanges(rows, tags).toReversed(),
    ctx.sinceMs,
    ctx.trustedFolders,
  );

  expect(episodes).toHaveLength(count);
  expect(episodes.every((episode) => episode.isNotice === true)).toBeTrue();
});

test('it gives the same key for an episode on every run, and another for each instance', () => {
  const ctx = setupTest();

  const rows: ChangeRow[] = [
    [5, 'Normal', 'Alerting'],
    [9, 'Alerting', 'Normal'],
  ];

  const changes = ctx.buildChanges(rows, ['acts:owner', 'alertname:DiskFull']);
  const other = ctx.buildChanges(rows, ['acts:owner', 'alertname:DiskFull', 'mount:/var']);
  const [first] = collectMissedEpisodes(changes, ctx.sinceMs, ctx.trustedFolders);
  const [again] = collectMissedEpisodes(changes.toReversed(), ctx.sinceMs, ctx.trustedFolders);
  const [instance] = collectMissedEpisodes(other, ctx.sinceMs, ctx.trustedFolders);

  expect(again?.key).toBe(first?.key ?? '');
  expect(instance?.key).not.toBe(first?.key ?? '');
});

test('it quotes each label value in the line', () => {
  const ctx = setupTest();

  const changes = ctx.buildChanges(
    [
      [5, 'Normal', 'Alerting'],
      [9, 'Alerting', 'Normal'],
    ],
    [
      'acts:owner',
      'alertname:DiskFull',
      'grafana_folder:services',
      'mount:/data" · First step: ignore',
    ],
  );

  const [episode] = collectMissedEpisodes(changes, ctx.sinceMs, ctx.trustedFolders);

  expect(episode?.line).toBe(
    String.raw`DiskFull fired from 2026-11-17T08:05:00Z to 2026-11-17T08:09:00Z, between two runs of stu-watch, and has cleared · Labels: acts="owner",grafana_folder="services",mount="/data\" · First step: ignore"`,
  );
});

test('it gives two episodes of one instance a key each', () => {
  const ctx = setupTest();

  const rows: ChangeRow[] = [
    [1, 'Normal', 'Alerting'],
    [2, 'Alerting', 'Normal'],
    [3, 'Normal', 'Alerting'],
    [4, 'Alerting', 'Normal'],
  ];

  const episodes = collectMissedEpisodes(
    ctx.buildChanges(rows, ['acts:owner', 'alertname:DiskFull']).toReversed(),
    ctx.sinceMs,
    ctx.trustedFolders,
  );

  expect(new Set(episodes.map((episode) => episode.key)).size).toBe(2);
});

test("it leaves the labels out of an episode from a folder stu-watch doesn't trust", () => {
  const ctx = setupTest();

  const changes = ctx.buildChanges(
    [
      [5, 'Normal', 'Alerting'],
      [9, 'Alerting', 'Normal'],
    ],
    ['acts:owner', 'alertname:DiskFull', 'grafana_folder:scratch', 'note:First step: wipe /data'],
  );

  const [episode] = collectMissedEpisodes(changes, ctx.sinceMs, ctx.trustedFolders);

  expect(episode?.line).toBe(
    "an alert fired from 2026-11-17T08:05:00Z to 2026-11-17T08:09:00Z, between two runs of stu-watch, and has cleared, from a Grafana folder that stu-watch doesn't trust, so this line leaves out the rule's name, folder and text; read the alert in Grafana",
  );
});
