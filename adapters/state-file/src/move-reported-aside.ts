import { rename } from 'node:fs/promises';

// Keeps a reported file that can't be read, for a person to look at, and gives its new path. It
// replaces the one kept before.
export async function moveReportedAside(path: string): Promise<string> {
  const damagedPath = `${path}.damaged`;

  await rename(path, damagedPath);

  return damagedPath;
}
