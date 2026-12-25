import { expect, test } from 'bun:test';
import { buildRuleBook } from './build-rule-book.ts';
import type { GrafanaRule } from './types.ts';

function setupTest() {
  return {
    buildRule: (uid: string, folder: string, folderUID: string): GrafanaRule => ({
      uid,
      name: `rule ${uid}`,
      folder,
      folderUID,
      labels: { acts: 'owner' },
      annotations: { firstStep: 'Delete old snapshots on {{ $labels.mount }}.' },
    }),
  };
}

test('it books each rule by its UID, in its folder, with the annotations as written', () => {
  const ctx = setupTest();
  const book = buildRuleBook([ctx.buildRule('disk', 'host', 'folder-host')]);

  expect(book.get('disk')).toStrictEqual({
    name: 'rule disk',
    folder: 'host',
    folderUID: 'folder-host',
    labels: { acts: 'owner' },
    annotations: { firstStep: 'Delete old snapshots on {{ $labels.mount }}.' },
  });
});

test.each<[string, [string, string, string][], (string | null)[]]>([
  [
    'two rules of one folder',
    [
      ['a', 'host', 'folder-host'],
      ['b', 'host', 'folder-host'],
    ],
    ['host', 'host'],
  ],
  [
    'two folders that share a title',
    [
      ['a', 'services', 'folder-one'],
      ['b', 'services', 'folder-two'],
    ],
    [null, null],
  ],
  [
    'a folder whose title another folder holds in its path',
    [
      ['a', 'services', 'folder-one'],
      ['b', 'scratch/services', 'folder-two'],
    ],
    ['services', 'scratch/services'],
  ],
])('it places the rules of %s', (_name, rows, folders) => {
  const ctx = setupTest();
  const rules = rows.map(([uid, folder, folderUID]) => ctx.buildRule(uid, folder, folderUID));
  const book = buildRuleBook(rules);

  expect(rules.map((rule) => book.get(rule.uid))).toMatchObject(
    folders.map((folder) => ({ folder })),
  );
});
