import { diffLines } from 'diff';
type Edit = { a: number; b: number; value: string };
function changes(base: string, next: string) {
  const result: Edit[] = [];
  let pos = 0;
  const parts = diffLines(base, next, { timeout: 300, maxEditLength: 10000 });
  if (!parts) throw Error('Large changes. Compare the disk version before saving.');
  for (const part of parts) {
    if (!part.added && !part.removed) {
      pos += part.value.length;
      continue;
    }
    const prior = result.at(-1);
    const change = prior?.b === pos ? prior : { a: pos, b: pos, value: '' };
    if (change !== prior) result.push(change);
    if (part.added) change.value += part.value;
    else {
      pos += part.value.length;
      change.b = pos;
    }
  }
  return result;
}
export function mergeDraft(base: string, draft: string, disk: string) {
  if (base === disk || draft === disk) return draft;
  if (base === draft) return disk;
  const mine = changes(base, draft),
    theirs = changes(base, disk);
  const edits: Edit[] = [];
  let i = 0,
    j = 0;
  while (i < mine.length || j < theirs.length) {
    const a = mine[i],
      b = theirs[j];
    if (a && b && a.a === b.a && a.b === b.b && a.value === b.value) {
      edits.push(a);
      i++;
      j++;
      continue;
    }
    if (!b || (a && a.b <= b.a && a.a !== b.a)) {
      edits.push(a);
      i++;
      continue;
    }
    if (!a || (b.b <= a.a && b.a !== a.a)) {
      edits.push(b);
      j++;
      continue;
    }
    return null;
  }
  let out = '',
    pos = 0;
  for (const edit of edits) {
    out += base.slice(pos, edit.a) + edit.value;
    pos = edit.b;
  }
  return out + base.slice(pos);
}
