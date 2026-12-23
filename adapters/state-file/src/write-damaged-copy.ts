import { copyFile } from 'node:fs/promises';

// Keeps a copy of a reported file that can't be read, for a person to look at, and gives its path. It
// replaces the copy kept before. The file itself stays until a save replaces it, so a run that ends
// early leaves the next one to find the damage.
export async function writeDamagedCopy(path: string): Promise<string> {
  const copyPath = `${path}.damaged`;

  await copyFile(path, copyPath);

  return copyPath;
}
