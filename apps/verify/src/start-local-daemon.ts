import { runLocalDaemon } from './daemon/run-local-daemon.ts';

await runLocalDaemon(process.env, Bun.spawn);
