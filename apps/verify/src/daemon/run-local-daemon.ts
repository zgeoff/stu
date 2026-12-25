import { closeSync, openSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { SPAWN_ANSWER_SCHEMA } from '@atcx/contract';
import { resolveAtcPaths } from '@atcx/contract/light';
import type { AtcClient } from '@stu/notifier-atc';
import type { Subprocess } from 'bun';
import { openRunAtc } from '../run/open-run-atc.ts';
import { parseAtcBody } from '../run/parse-atc-body.ts';
import type { RunEndpoints } from '../run/run-endpoints-schema.ts';
import { registerStopSignals } from './register-stop-signals.ts';
import { removeRun } from './remove-run.ts';

export async function runLocalDaemon(
  env: Readonly<Record<string, string | undefined>>,
  spawn: typeof Bun.spawn,
) {
  // A Unix socket path holds at most 108 bytes, so the root goes under /tmp, never under the
  // caller's TMPDIR or the repo's .wringer folder, either of which can be long.
  const root = await mkdtemp('/tmp/stu-verify-');

  const home = join(root, 'home');
  const runtime = join(root, 'run');
  const daemonEnv = { PATH: env['PATH'] ?? '', HOME: home, XDG_RUNTIME_DIR: runtime };
  const socket = resolveAtcPaths(daemonEnv).daemonSocketPath;
  let daemon: Subprocess;

  try {
    daemon = await startDaemon(root, daemonEnv, spawn);
  } catch (error) {
    await rm(root, { recursive: true, force: true });

    throw error;
  }

  // The group SIGTERM ends the daemon too, so the signal handler and the wait on the daemon's exit
  // both stop the run; one removal serves both, since two at once race on the same files.
  let removal: Promise<void> | null = null;

  const stop = () => {
    removal ??= removeRun({ root, home, daemon });

    return removal;
  };

  registerStopSignals(process, stop);

  let run: RunEndpoints;

  try {
    const atc = openRunAtc(socket);

    await waitForDaemon(atc, daemon);

    const session = await createInboxSession(atc, root);

    const ports = readFreePorts();

    run = {
      root,
      home,
      runtime,
      socket,
      session,
      probePort: String(ports.probePort),
      grafanaPort: String(ports.grafanaPort),
    };
  } catch (error) {
    await stop();

    throw error;
  }

  process.stdout.write(`${JSON.stringify({ event: 'ready', ...run })}\n`);

  const exitCode = await daemon.exited;

  await stop();

  process.exitCode = exitCode;
}

interface DaemonEnv {
  readonly PATH: string;
  readonly HOME: string;
  readonly XDG_RUNTIME_DIR: string;
}

async function startDaemon(
  root: string,
  daemonEnv: DaemonEnv,
  spawn: typeof Bun.spawn,
): Promise<Subprocess> {
  await mkdir(daemonEnv.HOME);
  await mkdir(daemonEnv.XDG_RUNTIME_DIR);
  await chmod(daemonEnv.XDG_RUNTIME_DIR, 0o700);

  const log = openSync(join(root, 'daemon.log'), 'a');

  // Only these three variables: the session's claude inherits the daemon's environment, and the
  // caller's holds ATC_* variables and agent credentials.
  try {
    return spawn(['atc', 'daemon'], {
      env: { ...daemonEnv },
      stdin: 'ignore',
      stdout: log,
      stderr: log,
    });
  } finally {
    closeSync(log);
  }
}

const DAEMON_READY_TIMEOUT_MS = 30_000;
const DAEMON_POLL_INTERVAL_MS = 100;

async function waitForDaemon(atc: AtcClient, daemon: Subprocess) {
  const deadlineMs = performance.now() + DAEMON_READY_TIMEOUT_MS;

  while (performance.now() < deadlineMs) {
    if (daemon.exitCode !== null) {
      throw new Error(`atc daemon exited ${String(daemon.exitCode)} before it answered`);
    }

    const answer = await atc.read((procedures) => procedures.session.list({}));

    if (answer.kind === 'answered') {
      return;
    }

    await sleep(DAEMON_POLL_INTERVAL_MS);
  }

  throw new Error(`atc daemon gave no answer in ${String(DAEMON_READY_TIMEOUT_MS)} ms`);
}

async function createInboxSession(atc: AtcClient, root: string): Promise<string> {
  const answer = await atc.write((procedures) =>
    procedures.session.spawn({ cwd: root, name: 'stu-inbox', agent: 'claude' }),
  );

  return parseAtcBody('/session/spawn', answer, SPAWN_ANSWER_SCHEMA).session.id;
}

// Holds both listeners open until both are bound, so the OS hands out two different ports.
function readFreePorts(): { probePort: number; grafanaPort: number } {
  const probe = listenOnFreePort();
  const grafana = listenOnFreePort();
  const ports = { probePort: probe.port, grafanaPort: grafana.port };

  probe.stop(true);
  grafana.stop(true);

  return ports;
}

function listenOnFreePort(): Bun.TCPSocketListener {
  return Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      data: (socket) => {
        socket.end();
      },
    },
  });
}
