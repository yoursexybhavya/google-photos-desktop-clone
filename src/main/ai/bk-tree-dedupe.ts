import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { DuplicateGroupRecord, PlatformBridge } from '../../shared/platform-bridge';
import { syncAffectedPersonClusterCounts } from '../ipc/timeline-ipc';
import type { LocalMediaServer } from '../media-server';
import { getRustNative } from '../rust-native';

function popcount32(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function splitU64(rawHash: bigint | number): [number, number] {
  const h = BigInt.asUintN(64, BigInt(rawHash));
  return [Number(h & 0xffffffffn) >>> 0, Number(h >> 32n) >>> 0];
}

export function hammingDistance64(a: bigint, b: bigint): number {
  const [alo, ahi] = splitU64(a);
  const [blo, bhi] = splitU64(b);
  return popcount32((alo ^ blo) >>> 0) + popcount32((ahi ^ bhi) >>> 0);
}

interface BkNode {
  idx: number;
  children: Map<number, BkNode>;
}

interface MihIndex {
  radius: number;
  indexedCount: number;
  heads: Int32Array[];
  nexts: Int32Array[];
}

/**
 * Exact sub-linear Hamming index for 64-bit perceptual hashes (replacing claude-photo-sorter's O(n^2) loop).
 * Uses Multi-Index Hashing (pigeonhole bit-slices with zero false negatives) for radii <= 5
 * and falls back to a 32-bit SWAR BK-Tree for larger radii.
 */
export class BkTree {
  private ids: string[] = [];
  private los: number[] = [];
  private his: number[] = [];
  private bkRoot: BkNode | null = null;
  private mihCache = new Map<number, MihIndex>();
  private seen = new Uint32Array(0);
  private seenGen = 0;

  insert(id: string, rawHash: bigint | number): void {
    const idx = this.ids.length;
    const [lo, hi] = splitU64(rawHash);
    this.ids.push(id);
    this.los.push(lo);
    this.his.push(hi);
    // Invalidate lazy BK-tree & MIH caches on new inserts only when needed
    this.bkRoot = null;
  }

  private static sliceValues(lo: number, hi: number, radius: number): number[] {
    if (radius <= 3) {
      return [lo & 0xffff, (lo >>> 16) & 0xffff, hi & 0xffff, (hi >>> 16) & 0xffff];
    }
    if (radius === 4) {
      // 5 disjoint slices summing to 64 bits: 13 + 13 + 13 + 13 + 12
      return [
        lo & 0x1fff,
        (lo >>> 13) & 0x1fff,
        ((lo >>> 26) | ((hi & 0x7f) << 6)) & 0x1fff,
        (hi >>> 7) & 0x1fff,
        (hi >>> 20) & 0x0fff
      ];
    }
    // radius === 5: 6 disjoint slices summing to 64 bits: 11 + 11 + 10 + 11 + 11 + 10
    return [
      lo & 0x7ff,
      (lo >>> 11) & 0x7ff,
      (lo >>> 22) & 0x3ff,
      hi & 0x7ff,
      (hi >>> 11) & 0x7ff,
      (hi >>> 22) & 0x3ff
    ];
  }

  private static bucketSizes(radius: number): number[] {
    if (radius <= 3) return [65536, 65536, 65536, 65536];
    if (radius === 4) return [8192, 8192, 8192, 8192, 4096];
    return [2048, 2048, 1024, 2048, 2048, 1024];
  }

  private getOrBuildMih(maxDist: number): MihIndex {
    const n = this.ids.length;
    const bucketKey = maxDist <= 3 ? 3 : maxDist === 4 ? 4 : 5;
    let index = this.mihCache.get(bucketKey);
    const sizes = BkTree.bucketSizes(bucketKey);
    if (!index || index.nexts[0].length < n) {
      const cap = Math.max(n, index ? index.nexts[0].length * 2 : 1024);
      const heads = sizes.map((sz) => new Int32Array(sz).fill(-1));
      const nexts = sizes.map(() => new Int32Array(cap).fill(-1));
      index = { radius: bucketKey, indexedCount: 0, heads, nexts };
      this.mihCache.set(bucketKey, index);
    }
    for (let i = index.indexedCount; i < n; i++) {
      const slices = BkTree.sliceValues(this.los[i], this.his[i], bucketKey);
      for (let s = 0; s < slices.length; s++) {
        const b = slices[s];
        index.nexts[s][i] = index.heads[s][b];
        index.heads[s][b] = i;
      }
    }
    index.indexedCount = n;
    return index;
  }

  private ensureBkTree(): BkNode | null {
    if (this.bkRoot || this.ids.length === 0) return this.bkRoot;
    this.bkRoot = { idx: 0, children: new Map() };
    for (let i = 1; i < this.ids.length; i++) {
      const lo = this.los[i];
      const hi = this.his[i];
      let node = this.bkRoot;
      while (true) {
        const d =
          popcount32((lo ^ this.los[node.idx]) >>> 0) +
          popcount32((hi ^ this.his[node.idx]) >>> 0);
        const child = node.children.get(d);
        if (!child) {
          node.children.set(d, { idx: i, children: new Map() });
          break;
        }
        node = child;
      }
    }
    return this.bkRoot;
  }

  query(rawHash: bigint | number, maxDist: number): Array<{ id: string; dist: number }> {
    const n = this.ids.length;
    if (n === 0 || maxDist < 0) return [];
    const [tlo, thi] = splitU64(rawHash);
    const matches: Array<{ id: string; dist: number }> = [];

    if (n <= 128) {
      for (let i = 0; i < n; i++) {
        const dist = popcount32((tlo ^ this.los[i]) >>> 0) + popcount32((thi ^ this.his[i]) >>> 0);
        if (dist <= maxDist) matches.push({ id: this.ids[i], dist });
      }
      return matches;
    }

    if (maxDist <= 5) {
      const mih = this.getOrBuildMih(maxDist);
      if (this.seen.length < n) this.seen = new Uint32Array(n);
      this.seenGen = (this.seenGen + 1) >>> 0;
      if (this.seenGen === 0) {
        this.seen.fill(0);
        this.seenGen = 1;
      }
      const gen = this.seenGen;
      const slices = BkTree.sliceValues(tlo, thi, mih.radius);
      for (let s = 0; s < slices.length; s++) {
        let cur = mih.heads[s][slices[s]];
        const nextArr = mih.nexts[s];
        while (cur !== -1) {
          if (this.seen[cur] !== gen) {
            this.seen[cur] = gen;
            const dist =
              popcount32((tlo ^ this.los[cur]) >>> 0) + popcount32((thi ^ this.his[cur]) >>> 0);
            if (dist <= maxDist) {
              matches.push({ id: this.ids[cur], dist });
            }
          }
          cur = nextArr[cur];
        }
      }
      return matches;
    }

    const root = this.ensureBkTree();
    if (!root) return [];
    const stack: BkNode[] = [root];
    while (stack.length > 0) {
      const node = stack.pop()!;
      const dist =
        popcount32((tlo ^ this.los[node.idx]) >>> 0) + popcount32((thi ^ this.his[node.idx]) >>> 0);
      if (dist <= maxDist) {
        matches.push({ id: this.ids[node.idx], dist });
      }
      const lo = dist - maxDist;
      const hi = dist + maxDist;
      for (const [edgeDist, child] of node.children.entries()) {
        if (edgeDist >= lo && edgeDist <= hi) stack.push(child);
      }
    }
    return matches;
  }
}

interface DedupeRow {
  media_id: string;
  filename: string;
  extension: string;
  media_type: string;
  size_bytes: number;
  phash_64: number | bigint | null;
  full_hash_sha256: string | null;
  relative_path: string;
  last_mount_path: string | null;
  is_online: number;
}

/**
 * Finds exact & near duplicates using O(n log n) BK-Tree (Hamming <= 4) + Union-Find,
 * enforcing claude-photo-sorter's pixels_differ (>0.4% / >40 luma diff) guard on .png pairs.
 */
export async function runDedupePass(
  db: Database.Database,
  bridge: PlatformBridge,
  maxHamming = 4
): Promise<{ exactGroups: number; nearGroups: number; pngRejectedPairs: number }> {
  const rows = db
    .prepare(
      `SELECT m.media_id, m.filename, m.extension, m.media_type, m.size_bytes,
              m.phash_64, m.full_hash_sha256, m.relative_path, v.last_mount_path, v.is_online
       FROM media_items m
       JOIN volumes v ON v.volume_id = m.volume_id
       WHERE m.is_trashed = 0 AND m.stack_id IS NULL`
    )
    .all() as DedupeRow[];

  if (rows.length === 0) return { exactGroups: 0, nearGroups: 0, pngRejectedPairs: 0 };

  const parent = new Map<string, string>();
  for (const r of rows) parent.set(r.media_id, r.media_id);
  const find = (x: string): string => {
    let cur = x;
    while (parent.get(cur) !== cur) cur = parent.get(cur)!;
    while (parent.get(x) !== cur) {
      const next = parent.get(x)!;
      parent.set(x, cur);
      x = next;
    }
    return cur;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  // 1. Exact SHA-256 matches
  const bySha = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.full_hash_sha256) continue;
    const list = bySha.get(r.full_hash_sha256) ?? [];
    list.push(r.media_id);
    bySha.set(r.full_hash_sha256, list);
  }
  for (const group of bySha.values()) {
    for (let i = 1; i < group.length; i++) union(group[0], group[i]);
  }

  // 2. O(n log n) BK-Tree lookup per media_type + PNG pixels_differ guard
  const rowMap = new Map(rows.map((r) => [r.media_id, r]));
  const byKind = new Map<string, DedupeRow[]>();
  for (const r of rows) {
    if (r.phash_64 === null) continue;
    const list = byKind.get(r.media_type) ?? [];
    list.push(r);
    byKind.set(r.media_type, list);
  }

  let pngRejectedPairs = 0;
  const resolvePath = (r: DedupeRow): string | null => {
    if (!r.is_online || !r.last_mount_path) return null;
    const full = r.last_mount_path === '/' ? `/${r.relative_path}` : path.join(r.last_mount_path, r.relative_path);
    return fs.existsSync(full) ? full : null;
  };

  for (const list of byKind.values()) {
    const rust = getRustNative();
    if (rust && list.length >= 2) {
      const phashItems = list.map((it) => ({
        id: it.media_id,
        hashStr: BigInt.asUintN(64, BigInt(it.phash_64!)).toString(),
      }));
      const pairs = rust.findPhashPairsFast(phashItems, maxHamming);
      for (const pair of pairs) {
        const item = list[pair.aIdx];
        const other = list[pair.bIdx];
        if (!item || !other || find(item.media_id) === find(other.media_id)) continue;
        if (
          item.extension === '.png' &&
          other.extension === '.png' &&
          (!item.full_hash_sha256 || item.full_hash_sha256 !== other.full_hash_sha256)
        ) {
          const pA = resolvePath(item);
          const pB = resolvePath(other);
          if (pA && pB && (await bridge.pixelsDiffer(pA, pB))) {
            pngRejectedPairs++;
            continue;
          }
        }
        union(item.media_id, other.media_id);
      }
      continue;
    }

    const tree = new BkTree();
    for (const item of list) {
      const hits = tree.query(item.phash_64!, maxHamming);
      for (const hit of hits) {
        if (find(item.media_id) === find(hit.id)) continue;
        const other = rowMap.get(hit.id)!;

        // Distinct PNG screenshot guard: skip merge if >0.4% pixels differ by >40 luma
        if (
          item.extension === '.png' &&
          other.extension === '.png' &&
          (!item.full_hash_sha256 || item.full_hash_sha256 !== other.full_hash_sha256)
        ) {
          const pA = resolvePath(item);
          const pB = resolvePath(other);
          if (pA && pB && (await bridge.pixelsDiffer(pA, pB))) {
            pngRejectedPairs++;
            continue;
          }
        }
        union(item.media_id, hit.id);
      }
      tree.insert(item.media_id, item.phash_64!);
    }
  }

  const components = new Map<string, DedupeRow[]>();
  for (const r of rows) {
    const root = find(r.media_id);
    const arr = components.get(root) ?? [];
    arr.push(r);
    components.set(root, arr);
  }

  let exactGroups = 0;
  let nearGroups = 0;
  const now = Date.now();

  const tx = db.transaction(() => {
    const insStack = db.prepare(
      'INSERT INTO media_stacks (stack_id, stack_type, top_pick_media_id, created_at) VALUES (?, ?, ?, ?)'
    );
    const assignStack = db.prepare('UPDATE media_items SET stack_id = ?, is_hidden_companion = ? WHERE media_id = ?');
    const modifiedMediaIds: string[] = [];

    for (const members of components.values()) {
      if (members.length < 2) continue;
      // Keeper heuristic: largest size_bytes, tie-break shortest filename (per dupes.py:70)
      members.sort((a, b) => b.size_bytes - a.size_bytes || a.filename.length - b.filename.length);
      const keeper = members[0];
      const allSameSha =
        Boolean(keeper.full_hash_sha256) && members.every((m) => m.full_hash_sha256 === keeper.full_hash_sha256);
      const stackType = allSameSha ? 'exact_dup' : 'near_dup';
      if (stackType === 'exact_dup') exactGroups++;
      else nearGroups++;

      const stackId = crypto.randomUUID();
      insStack.run(stackId, stackType, keeper.media_id, now);
      assignStack.run(stackId, 0, keeper.media_id);
      modifiedMediaIds.push(keeper.media_id);
      for (let i = 1; i < members.length; i++) {
        assignStack.run(stackId, 1, members[i].media_id);
        modifiedMediaIds.push(members[i].media_id);
      }
    }

    syncAffectedPersonClusterCounts(db, modifiedMediaIds);
  });
  tx();

  return { exactGroups, nearGroups, pngRejectedPairs };
}

export function listDuplicateGroups(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>
): DuplicateGroupRecord[] {
  const stacks = db
    .prepare(
      `SELECT stack_id, stack_type, top_pick_media_id, created_at
       FROM media_stacks
       WHERE stack_type IN ('exact_dup', 'near_dup', 'burst')
       ORDER BY created_at DESC`
    )
    .all() as Array<{ stack_id: string; stack_type: string; top_pick_media_id: string; created_at: number }>;

  return stacks.map((s) => {
    const members = db
      .prepare('SELECT media_id, filename, size_bytes FROM media_items WHERE stack_id = ? AND is_trashed = 0 ORDER BY size_bytes DESC')
      .all(s.stack_id) as Array<{ media_id: string; filename: string; size_bytes: number }>;
    return {
      stackId: s.stack_id,
      stackType: s.stack_type,
      topPickMediaId: s.top_pick_media_id,
      members: members.map((m) => ({
        mediaId: m.media_id,
        filename: m.filename,
        sizeBytes: m.size_bytes,
        thumbUrl: mediaServer.getMediaUrl(m.media_id, 'grid'),
      })),
    };
  });
}
