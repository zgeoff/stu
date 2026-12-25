import { expect, test } from 'bun:test';
import { answerStubGrafana } from './answer-stub-grafana.ts';

test('it answers 404 to a path Grafana would not serve here', () => {
  const response = answerStubGrafana(
    { token: 'glsa_test_token', isDown: false, isHistoryDown: false, alerts: [], changes: [] },
    new Request('https://grafana.example.invalid/api/health', {
      headers: { authorization: 'Bearer glsa_test_token' },
    }),
  );

  expect(response.status).toBe(404);
});

test('it answers 503 for the state history alone while the history is down', () => {
  const grafana = {
    token: 'glsa_test_token',
    isDown: false,
    isHistoryDown: true,
    alerts: [],
    changes: [],
  };

  const headers = { authorization: 'Bearer glsa_test_token' };
  const base = 'https://grafana.example.invalid';

  const history = answerStubGrafana(
    grafana,
    new Request(`${base}/api/annotations?type=alert`, { headers }),
  );

  const alerts = answerStubGrafana(
    grafana,
    new Request(`${base}/api/alertmanager/grafana/api/v2/alerts`, { headers }),
  );

  expect([history.status, alerts.status]).toStrictEqual([503, 200]);
});
