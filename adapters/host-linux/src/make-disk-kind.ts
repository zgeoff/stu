import type { HostPort, Kind } from '@stu/model';
import invariant from 'tiny-invariant';
import { z } from 'zod';
import { parseDiskUsage } from './parse-disk-usage.ts';

const DISK_PARAMS = z.strictObject({
  paths: z.array(z.string().min(1)).min(1),

  // a fault above this share of a filesystem in use
  maxUsedPct: z.number().min(0).max(100),

  // true: each path is a mount point, and the check cannot run while one has nothing mounted on it.
  // df answers for the filesystem above such a folder, which would read as a full disk's recovery.
  mustBeMounted: z.boolean().optional(),
});

export function makeDiskKind(host: HostPort): Kind {
  return async (params) => {
    const limits = DISK_PARAMS.parse(params);

    const dfText = await host.readDiskUsage(limits.paths);

    const usage = parseDiskUsage(dfText);

    return limits.paths.flatMap((path, index) => {
      const disk = usage[index];

      // df prints one line for each path it is given, or fails
      invariant(disk !== undefined, `df gave no line for ${path}`);

      if (limits.mustBeMounted === true && disk.mountPoint !== path) {
        throw new Error(`${path} is not a mount point: its filesystem is ${disk.mountPoint}`);
      }

      return disk.usedPct > limits.maxUsedPct
        ? [
            {
              key: path,
              line: `${path} is ${disk.usedPct}% full (${(disk.availableKB / 1024 / 1024).toFixed(1)} GiB free), over ${limits.maxUsedPct}%`,
            },
          ]
        : [];
    });
  };
}
