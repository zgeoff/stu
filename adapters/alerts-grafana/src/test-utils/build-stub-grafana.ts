import type { FetchHTTP } from '@stu/model';
import { answerStubGrafana } from './answer-stub-grafana.ts';
import type { StubGrafana } from './answer-stub-grafana.ts';

// A fetch that answers as a Grafana holding the state, which a test changes between runs. It records
// the path and query of each request.
export function buildStubGrafana(state: Partial<StubGrafana> = {}) {
  const grafana: StubGrafana = {
    token: 'glsa_test_token',
    isDown: false,
    isHistoryDown: false,
    alerts: [],
    changes: [],
    ...state,
  };

  const requests: string[] = [];

  const answerRequest: FetchHTTP = (url, init) => {
    requests.push(`${url.pathname}${url.search}`);

    const request = new Request(url.toString(), init);

    return Promise.resolve(answerStubGrafana(grafana, request));
  };

  return { grafana, fetch: answerRequest, requests };
}
