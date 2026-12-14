// 行级 diff：LCS（最长公共子序列）逐行比对 + 缺行补空，左右两栏严格对齐。
//
// 为什么不用「行是否在另一侧存在」的集合判断：
//   - 重复行改了标不出来（比如多个 "}"）
//   - 行的顺序变化会被误判成「修改」
//   - 左右行数不同时行对不齐，视觉上错位
// LCS 是稀疏 diff 的标准做法：找出两侧共同的最长行序，其余按删除/新增成对排列。
//
// 复杂度 O(n×m)。body 可达 10MB（十万行量级），必须设上限：超过时降级为「不对齐、
// 各自平铺」，并把 degraded 返回给调用方提示用户——宁可看得糙，也不能卡死弹窗主线程。
export const LCS_CELL_LIMIT = 250_000; // n × m 上限（约 500×500 行）

export type DiffLineKind = '' | 'del' | 'add' | 'pad';
export interface DiffLine { text: string; kind: DiffLineKind }

export interface SideBySideResult {
  left: DiffLine[];
  right: DiffLine[];
  /** 内容过大、未做逐行对齐 */
  degraded: boolean;
}

export function sideBySideDiff(aText: string, bText: string, limit = LCS_CELL_LIMIT): SideBySideResult {
  const A = aText.split('\n');
  const B = bText.split('\n');
  const n = A.length, m = B.length;

  if (n * m > limit) {
    return {
      left: A.map(text => ({ text, kind: '' as DiffLineKind })),
      right: B.map(text => ({ text, kind: '' as DiffLineKind })),
      degraded: true,
    };
  }

  // dp[i][j] = A[i..] 与 B[j..] 的 LCS 长度。用 Int32Array 控制内存。
  const dp: Int32Array[] = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j]
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const left: DiffLine[] = [];
  const right: DiffLine[] = [];
  let dels: string[] = [];
  let adds: string[] = [];

  // 把攒下的删除/新增按「并排成对」刷出去，不足的一侧补空格行
  const flush = () => {
    const k = Math.max(dels.length, adds.length);
    for (let x = 0; x < k; x++) {
      left.push(x < dels.length ? { text: dels[x], kind: 'del' } : { text: '', kind: 'pad' });
      right.push(x < adds.length ? { text: adds[x], kind: 'add' } : { text: '', kind: 'pad' });
    }
    dels = [];
    adds = [];
  };

  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) {
      flush();
      left.push({ text: A[i], kind: '' });
      right.push({ text: B[j], kind: '' });
      i++; j++;
    } else if (j >= m || (i < n && dp[i + 1][j] >= dp[i][j + 1])) {
      dels.push(A[i++]);
    } else {
      adds.push(B[j++]);
    }
  }
  flush();

  return { left, right, degraded: false };
}
