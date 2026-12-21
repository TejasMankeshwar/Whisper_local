export interface DiffToken {
  text: string;
  kind: 'same' | 'added' | 'removed';
}

/** Simple word-level LCS diff for comparing raw Whisper vs AI-cleaned text. */
export function diffWords(raw: string, cleaned: string): DiffToken[] {
  const a = raw.trim().split(/\s+/).filter(Boolean);
  const b = cleaned.trim().split(/\s+/).filter(Boolean);

  if (a.length === 0 && b.length === 0) return [];
  if (a.length === 0) return b.map((text) => ({ text, kind: 'added' }));
  if (b.length === 0) return a.map((text) => ({ text, kind: 'removed' }));

  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const out: DiffToken[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ text: a[i], kind: 'same' });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ text: a[i], kind: 'removed' });
      i++;
    } else {
      out.push({ text: b[j], kind: 'added' });
      j++;
    }
  }
  while (i < m) out.push({ text: a[i++], kind: 'removed' });
  while (j < n) out.push({ text: b[j++], kind: 'added' });
  return out;
}
