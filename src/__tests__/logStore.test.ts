// logStore（IndexedDB 后端）行为测试。
// 现有测试均为纯逻辑、跑在 vitest 默认 node 环境（无 DOM / 无 chrome / 无 indexedDB），
// 故本文件自备两样依赖：fake-indexeddb 提供 indexedDB 全局；内联一个内存版 chrome.storage.local 桩
// （logStore 的 bumpRev / migrateFromStorageOnce 会用到 get/set/remove）。
// logStore 用模块级 dbP 缓存句柄，故每例 vi.resetModules() + 新 IDBFactory + 动态 import，保证隔离。
import { describe, it, expect, beforeEach, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';

type LogStore = typeof import('../background/logStore');

let store: Record<string, any>;

function installChromeStub(): void {
  store = {};
  (globalThis as any).chrome = {
    storage: {
      local: {
        get: (key: string, cb: (res: any) => void) => {
          const res: any = {};
          if (typeof key === 'string' && key in store) res[key] = store[key];
          cb(res);
        },
        set: (obj: Record<string, any>, cb?: () => void) => { Object.assign(store, obj); cb?.(); },
        remove: (key: string, cb?: () => void) => { delete store[key]; cb?.(); },
      },
      onChanged: { addListener: () => {}, removeListener: () => {} },
    },
  };
}

let logStore: LogStore;

beforeEach(async () => {
  // 每例全新库 + 全新 chrome 桩 + 重置模块缓存（清掉 logStore 的 dbP / revCache）
  (globalThis as any).indexedDB = new IDBFactory();
  installChromeStub();
  vi.resetModules();
  logStore = await import('../background/logStore');
});

describe('appendLog / getAllLogs / countLogs', () => {
  it('追加后 getAllLogs 返回 newest-first，countLogs 一致', async () => {
    await logStore.appendLog({ url: 'a', method: 'GET', timestamp: 1 });
    await logStore.appendLog({ url: 'b', method: 'GET', timestamp: 2 });
    await logStore.appendLog({ url: 'c', method: 'GET', timestamp: 3 });
    const all = await logStore.getAllLogs();
    expect(all.map((e) => e.url)).toEqual(['c', 'b', 'a']); // 新→旧
    expect(await logStore.countLogs()).toBe(3);
  });
});

describe('淘汰：条数上限 500', () => {
  it('追加 505 条后稳定在 500，最旧被删、最新保留', async () => {
    for (let i = 0; i < 505; i++) {
      await logStore.appendLog({ url: 'u' + i, method: 'GET', timestamp: i, _bytes: 10 });
    }
    expect(await logStore.countLogs()).toBe(500);
    const all = await logStore.getAllLogs();
    expect(all.length).toBe(500);
    expect(all[0].url).toBe('u504');          // 最新在最前
    expect(all[all.length - 1].url).toBe('u5'); // u0..u4 共 5 条被淘汰
  });
});

describe('淘汰：总字节上限 32MB（整条淘汰，不截断单条 body）', () => {
  it('两条各 20MB 越过 32MB → 最旧整条被删', async () => {
    const big = 20 * 1024 * 1024;
    await logStore.appendLog({ url: 'old', method: 'GET', timestamp: 1, _bytes: big });
    await logStore.appendLog({ url: 'new', method: 'GET', timestamp: 2, _bytes: big });
    const all = await logStore.getAllLogs();
    expect(all.map((e) => e.url)).toEqual(['new']); // old 被淘汰
    expect(await logStore.countLogs()).toBe(1);
  });
});

describe('getLogsSince（增量读取）', () => {
  it('只返回 seq 大于游标的条目，newest-first', async () => {
    for (let i = 0; i < 5; i++) await logStore.appendLog({ url: 'u' + i, method: 'GET', timestamp: i, _bytes: 10 });
    const all = await logStore.getAllLogs();
    const midSeq = all[2].seq; // u2 的 seq（newest-first 的第三个）
    const since = await logStore.getLogsSince(midSeq);
    expect(since.map((e: any) => e.url)).toEqual(['u4', 'u3']);
  });

  it('游标为最新时返回空', async () => {
    for (let i = 0; i < 3; i++) await logStore.appendLog({ url: 'u' + i, method: 'GET', timestamp: i });
    const all = await logStore.getAllLogs();
    expect(await logStore.getLogsSince(all[0].seq)).toEqual([]);
  });

  it('游标 0（尚未持有任何日志的基线）返回全部', async () => {
    for (let i = 0; i < 3; i++) await logStore.appendLog({ url: 'u' + i, method: 'GET', timestamp: i });
    const since = await logStore.getLogsSince(0);
    expect(since.length).toBe(3);
    expect(since[0].url).toBe('u2'); // 仍是 new→old
  });

  it('读出的条目自带 seq（调用方据此推进游标）', async () => {
    await logStore.appendLog({ url: 'a', method: 'GET', timestamp: 1 });
    const all = await logStore.getAllLogs();
    expect(typeof all[0].seq).toBe('number');
    expect(all[0].seq).toBeGreaterThan(0);
  });
});

describe('clearScope / clearAll', () => {
  it('clearScope 保留谓词为真者，返回剩余数，meta 重算一致', async () => {
    await logStore.appendLog({ url: 'keep1', method: 'GET', timestamp: 1 });
    await logStore.appendLog({ url: 'drop', method: 'GET', timestamp: 2 });
    await logStore.appendLog({ url: 'keep2', method: 'GET', timestamp: 3 });
    const remaining = await logStore.clearScope((e) => String(e.url).startsWith('keep'));
    expect(remaining).toBe(2);
    expect(await logStore.countLogs()).toBe(2); // meta 与实际一致
    const urls = (await logStore.getAllLogs()).map((e) => e.url).sort();
    expect(urls).toEqual(['keep1', 'keep2']);
  });

  it('clearAll 后计数归零、读空', async () => {
    await logStore.appendLog({ url: 'a', method: 'GET', timestamp: 1 });
    await logStore.appendLog({ url: 'b', method: 'GET', timestamp: 2 });
    await logStore.clearAll();
    expect(await logStore.countLogs()).toBe(0);
    expect(await logStore.getAllLogs()).toEqual([]);
  });
});

describe('migrateFromStorageOnce（迁移 + 幂等）', () => {
  it('旧数组 newest-first → 迁移后顺序保持、旧键被删', async () => {
    store.interceptLog = [
      { url: 'newest', method: 'GET', timestamp: 3 },
      { url: 'mid', method: 'GET', timestamp: 2 },
      { url: 'oldest', method: 'GET', timestamp: 1 },
    ];
    await logStore.migrateFromStorageOnce();
    const all = await logStore.getAllLogs();
    expect(all.map((e) => e.url)).toEqual(['newest', 'mid', 'oldest']); // newest-first 保持
    expect(await logStore.countLogs()).toBe(3);
    expect(store.interceptLog).toBeUndefined(); // 旧键已删
  });

  it('幂等：IDB 已有数据时再调用不重复导入，仅清旧键', async () => {
    store.interceptLog = [
      { url: 'a', method: 'GET', timestamp: 1 },
      { url: 'b', method: 'GET', timestamp: 2 },
    ];
    await logStore.migrateFromStorageOnce();
    expect(await logStore.countLogs()).toBe(2);

    // 再塞旧键并二次调用：IDB 非空 → 走 countLogs()===0 之外分支，不再导入，只清旧键
    store.interceptLog = [{ url: 'x', method: 'GET', timestamp: 9 }];
    await logStore.migrateFromStorageOnce();
    expect(await logStore.countLogs()).toBe(2); // 未翻倍、未追加
    expect(store.interceptLog).toBeUndefined();
  });

  it('旧键为空时直接返回（无副作用）', async () => {
    await logStore.migrateFromStorageOnce();
    expect(await logStore.countLogs()).toBe(0);
  });
});
