import { expect, test } from 'bun:test';
import { answerStubGrafana } from './answer-stub-grafana.ts';

test('it answers 404 to a path Grafana would not serve here', () => {
  const response = answerStubGrafana(
    { token: 'glsa_test_token', isDown: false, alerts: [], changes: [] },
    new Request('https://grafana.example.invalid/api/health', {
      headers: { authorization: 'Bearer glsa_test_token' },
    }),
  );

  expect(response.status).toBe(404);
});
