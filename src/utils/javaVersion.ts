/**
 * Minecraft Java version requirement mapping.
 * Minecraft switched to year-based versions starting with 26.x, which target Java 25.
 */
export function getRequiredJavaMajor(mcVersion: string): number {
  const raw = String(mcVersion || '').trim();
  const snapMatch = raw.match(/^(\d{2})w\d{2}[a-z]?$/i);
  if (snapMatch && Number(snapMatch[1]) >= 26) return 25;
  const match = raw.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) return 21;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3] || 0);

  if (major >= 26) return 25;
  if (minor > 20 || (minor === 20 && patch >= 5)) return 21;
  if (minor === 17) return 16;
  if (minor >= 18) return 17;
  return 8;
}

export function getJavaRequirementSummary(mcVersion: string): string {
  const major = getRequiredJavaMajor(mcVersion);
  if (major >= 25) return 'Minecraft 26.x+ requires Java 25';
  if (major === 21) return 'Minecraft 1.20.5+ requires Java 21';
  if (major === 16) return 'Minecraft 1.17 requires Java 16';
  if (major === 17) return 'Minecraft 1.18 - 1.20.4 requires Java 17';
  return 'Minecraft 1.16.5 and below requires Java 8';
}
