// Preserve the original spelling, including spaces and backslashes in URLs.
export function lastPathSegment(path: string): string {
  let end = path.length;
  while (end && path[end - 1] === '/') end--;
  return path.slice(path.lastIndexOf('/', end - 1) + 1, end);
}
