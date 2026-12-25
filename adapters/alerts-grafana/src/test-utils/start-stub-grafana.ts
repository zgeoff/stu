import { startStubServer } from '@zgeoff/testing/server';
import { answerStubGrafana } from './answer-stub-grafana.ts';
import type { StubGrafana } from './answer-stub-grafana.ts';

// An HTTP server on a free local port that answers as a Grafana holding the state, which a test can
// change between runs. The kit releases it after the test.
export function startStubGrafana(state: Partial<StubGrafana> = {}) {
  const grafana: StubGrafana = {
    token: 'glsa_test_token',
    isDown: false,
    isHistoryDown: false,
    alerts: [],
    changes: [],
    ...state,
  };

  const server = startStubServer((request) => answerStubGrafana(grafana, request));

  return { url: server.url, grafana, stop: server.stop };
}
