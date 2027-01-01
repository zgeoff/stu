import { z } from 'zod';

// What the stand-in Grafana holds for one pass of the watcher: an owner alert firing beside a fresh
// Heartbeat alert, an agent alert that started a minute ago or seven hours ago beside it, the
// Heartbeat alert alone, or no answer but a 503 from the proxy in front of it.
export const STAND_IN_GRAFANA_SCHEMA = z.enum([
  'firing',
  'agent-new',
  'agent-old',
  'clear',
  'down',
]);
