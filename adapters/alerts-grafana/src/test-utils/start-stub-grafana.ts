import { startStubServer } from '@zgeoff/testing/server';
import { answerStubGrafana } from './answer-stub-grafana.ts';
import type { StubGrafana } from './answer-stub-grafana.ts';

// An HTTP server on a free local port that answers as a Grafana holding the state, which a test can
// change between runs. It records the path and query of each request. The kit releases it after the
// test.
export function startStubGrafana(state: Partial<StubGrafana> = {}) {
  const grafana: StubGrafana = {
    token: 'glsa_test_token',
    outage: 'none',
    alerts: [],
    changes: [],
    rules: 'from-alerts',
    ...state,
  };

  const requests: string[] = [];

  const stub = {
    grafana,
    requests,

    // a test can wrap the answer, such as to fail one request
    answer: (request: Request): Response => answerStubGrafana(grafana, request),
  };

  const server = startStubServer((request) => {
    const url = new URL(request.url);

    stub.requests.push(`${url.pathname}${url.search}`);

    return stub.answer(request);
  });

  return Object.assign(stub, { url: server.url, stop: server.stop });
}
