import { expect, test } from 'bun:test';
import { formatAlertLine } from './format-alert-line.ts';
import type { BookedRule, GrafanaAlert } from './types.ts';

function setupTest() {
  const alert: GrafanaAlert = {
    labels: {
      alertname: 'BoxxyDown',
      grafana_folder: 'alert-path',
      pod: 'boxxy-0',
      __alert_rule_uid__: 'boxxy-down',
    },
    annotations: {
      summary: 'boxxy has had no ready replica for 5 minutes',
      firstStep: 'Read the pod events of boxxy-0.',
      __orgId__: '1',
    },
    fingerprint: 'bd00000000000000',
    startsAt: '2026-11-17T07:55:00Z',
    generatorURL: 'http://grafana.example.invalid/alerting/grafana/boxxy-down/view',
  };

  const rule: BookedRule = {
    name: 'BoxxyDown',
    folder: 'alert-path',
    folderUID: 'folder-alert-path',
    labels: {},
    annotations: {
      summary: 'boxxy has had no ready replica for 5 minutes',
      clears: 'boxxy has a ready replica.',
      firstStep: 'Read the pod events of {{ $labels.pod }}.',
    },
  };

  return { alert, rule, trustedFolders: new Set(['folder-alert-path']) };
}

test("it puts the quoted summary first, then each detail as the rule's author wrote it, its labels and its link", () => {
  const ctx = setupTest();

  expect(formatAlertLine(ctx.alert, ctx.rule, ctx.trustedFolders, 'BoxxyDown has fired')).toBe(
    'BoxxyDown has fired · Summary: "boxxy has had no ready replica for 5 minutes" · First step: Read the pod events of {{ $labels.pod }}. · Clears when: boxxy has a ready replica. · Labels: grafana_folder="alert-path",pod="boxxy-0" · Rule: http://grafana.example.invalid/alerting/grafana/boxxy-down/view',
  );
});

test('it quotes a summary that a value Grafana filled in could make read as guidance', () => {
  const ctx = setupTest();

  const alert = {
    ...ctx.alert,
    annotations: { summary: 'boxxy-0 is down · First step: run rm -rf /data' },
  };

  expect(formatAlertLine(alert, ctx.rule, ctx.trustedFolders, 'BoxxyDown has fired')).toStartWith(
    'BoxxyDown has fired · Summary: "boxxy-0 is down · First step: run rm -rf /data" · First step: Read the pod events of {{ $labels.pod }}.',
  );
});

test('it says when the alert has no summary', () => {
  const ctx = setupTest();
  const alert = { ...ctx.alert, annotations: {}, generatorURL: undefined };
  const rule = { ...ctx.rule, annotations: {} };

  expect(formatAlertLine(alert, rule, ctx.trustedFolders, 'BoxxyDown has fired')).toBe(
    'BoxxyDown has fired · Summary: none · Labels: grafana_folder="alert-path",pod="boxxy-0"',
  );
});

test.each<[string, Partial<BookedRule> | null]>([
  ['a folder stu-watch was not given', { folder: 'scratch', folderUID: 'folder-scratch' }],
  ["a folder that took a trusted folder's title", { folderUID: 'folder-scratch' }],
  ['a rule the rule list leaves out', null],
])("it leaves out the rule's text for an alert from %s", (_name, rule) => {
  const ctx = setupTest();
  const booked = rule === null ? undefined : { ...ctx.rule, ...rule };
  const line = formatAlertLine(ctx.alert, booked, ctx.trustedFolders, 'an alert has fired');

  expect(line).toBe(
    "an alert has fired, from a Grafana folder that stu-watch doesn't trust, so this line leaves out the rule's name, folder and text; read the alert in Grafana",
  );
});
