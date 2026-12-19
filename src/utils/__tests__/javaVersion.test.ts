import { describe, expect, it } from 'vitest';
import { getRequiredJavaMajor } from '../javaVersion';

describe('getRequiredJavaMajor', () => {
  it('maps classic Minecraft versions to the required Java major version', () => {
    expect(getRequiredJavaMajor('1.8.9')).toBe(8);
    expect(getRequiredJavaMajor('1.12.2')).toBe(8);
    expect(getRequiredJavaMajor('1.16.5')).toBe(8);
    expect(getRequiredJavaMajor('1.17.1')).toBe(16);
    expect(getRequiredJavaMajor('1.18.2')).toBe(17);
    expect(getRequiredJavaMajor('1.20.4')).toBe(17);
    expect(getRequiredJavaMajor('1.20.5')).toBe(21);
    expect(getRequiredJavaMajor('1.21.4')).toBe(21);
  });

  it('maps year-based 26.x versions and 26w snapshots to Java 25', () => {
    expect(getRequiredJavaMajor('26.1')).toBe(25);
    expect(getRequiredJavaMajor('26.4')).toBe(25);
    expect(getRequiredJavaMajor('26w14a')).toBe(25);
    expect(getRequiredJavaMajor('Latest Release (Auto-Detect: 26.4)')).toBe(25);
  });
});
