function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Prefer the longest literal when two names share a prefix.
export function escapedNames(names: Iterable<string>): string[] {
  const values = Array.from(names).filter(Boolean);
  values.sort((a, b) => b.length - a.length);
  return values.map(escapeRegExp);
}
