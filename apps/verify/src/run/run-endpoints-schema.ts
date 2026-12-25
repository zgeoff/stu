import { z } from 'zod';

// Each value is a string, because wringer keeps a run's endpoints as a record of strings.
export const RUN_ENDPOINTS_SCHEMA = z.object({
  root: z.string().min(1),
  home: z.string().min(1),
  runtime: z.string().min(1),
  socket: z.string().min(1),

  // the atc id of the inbox session, which every message of a run goes to
  session: z.string().min(1),

  // a loopback port that nothing listened on at `up`
  probePort: z.string().regex(/^\d+$/u),

  // another such port, which the stand-in Grafana serves on in every pass of the run
  grafanaPort: z.string().regex(/^\d+$/u),
});

export type RunEndpoints = z.output<typeof RUN_ENDPOINTS_SCHEMA>;
