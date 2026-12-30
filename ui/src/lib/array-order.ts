// The paired web client targets ES2022. Accept iterators as well as arrays
// so ordering a Map or Set only allocates the result array.
export function sortedCopy<T>(items: Iterable<T>, compare?: (a: T, b: T) => number): T[] {
  const copy = Array.from(items);
  copy.sort(compare);
  return copy;
}

export function reversedCopy<T>(items: Iterable<T>): T[] {
  const copy = Array.from(items);
  copy.reverse();
  return copy;
}

export function findLastMatching<T>(items: readonly T[], matches: (item: T) => unknown): T | undefined {
  for (let index = items.length - 1; index >= 0; index--) {
    if (matches(items[index])) return items[index];
  }
  return undefined;
}
