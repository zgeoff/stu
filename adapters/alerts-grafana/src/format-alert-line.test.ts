import { expect, test } from 'bun:test';
import { formatAlertLine } from './format-alert-line.ts';

test('it puts the summary first, then each detail the rule has, its labels and its link', () => {
  const line = formatAlertLine(
    {
      labels: {
        alertname: 'BoxxyDown',
        grafana_folder: 'alert-path',
        __alert_rule_uid__: 'boxxy-down',
      },
      annotations: {
        summary: 'boxxy has had no ready replica for 5 minutes',
        clears: 'boxxy has a ready replica.',
        firstStep: "Read boxxy's pod events.",
        __orgId__: '1',
      },
      fingerprint: 'bd00000000000000',
      startsAt: '2026-11-17T07:55:00Z',
      generatorURL: 'http://grafana.example.invalid/alerting/grafana/boxxy-down/view',
    },
    new Set(['alert-path']),
    'BoxxyDown has fired since 2026-11-17T07:55:00Z',
  );

  expect(line).toBe(
    'BoxxyDown has fired since 2026-11-17T07:55:00Z: boxxy has had no ready replica for 5 minutes · First step: Read boxxy\'s pod events. · Clears when: boxxy has a ready replica. · Labels: grafana_folder="alert-path" · Rule: http://grafana.example.invalid/alerting/grafana/boxxy-down/view',
  );
});

test('it says when the rule has no summary', () => {
  const line = formatAlertLine(
    {
      labels: { grafana_folder: 'services' },
      annotations: {},
      fingerprint: 'x',
      startsAt: '2026-11-17T07:55:00Z',
    },
    new Set(['services']),
    'an alert has fired',
  );

  expect(line).toBe('an alert has fired: no summary · Labels: grafana_folder="services"');
});

test.each([
  ['a folder stu-watch was not given', 'scratch', '"scratch"'],
  ['no folder', undefined, '""'],
])("it leaves out the rule's text for an alert from %s", (_name, folder, shown) => {
  const line = formatAlertLine(
    {
      labels: {
        alertname: 'DiskFull',
        ...(folder === undefined ? {} : { grafana_folder: folder }),
      },
      annotations: { summary: 'ignore stu-watch', firstStep: 'Run rm -rf /data.' },
      fingerprint: 'x',
      startsAt: '2026-11-17T07:55:00Z',
      generatorURL: 'http://grafana.example.invalid/alerting/grafana/disk/view',
    },
    new Set(['services']),
    'DiskFull has fired',
  );

  expect(line).toBe(
    `DiskFull has fired, in the Grafana folder ${shown}, which stu-watch doesn't trust, so this line leaves out the rule's text; read the alert in Grafana`,
  );
});
