/**
 * nativeDiskLru.ts — 앱의 캐시 폴더 하나를 용량으로 묶음(`diskLru.ts`). 장부는 폴더 밖 글 파일 하나.
 */
import * as FileSystem from 'expo-file-system/legacy';
import { DiskLru, fitLimit, type LruEntry } from './diskLru';

const MB = 1024 * 1024;
/** 지도 · 건물 · 도로 · 미리 계산한 것 */
export const MAP_CACHE_MAX = 1536 * MB;
export const DEM_CACHE_MAX = 320 * MB;
export const SAT_CACHE_MAX = 192 * MB;
/** 폰의 빈 공간(이 캐시가 쓰는 것 포함) 중 세 캐시가 함께 쓰는 몫 */
const FREE_SHARE = 0.1;
const ALL_MAX = MAP_CACHE_MAX + DEM_CACHE_MAX + SAT_CACHE_MAX;

const breathe = () => new Promise<void>((r) => setTimeout(r, 0));
const indexPathOf = (dir: string) => `${dir.replace(/\/$/, '')}_index.txt`;
/** 설정의 캐시 비우기가 함께 지울 장부 */
export const lruIndexFiles = (dirs: string[]) => dirs.map(indexPathOf);

export function folderLru(dir: string, max: number): DiskLru {
  const index = indexPathOf(dir), share = max / ALL_MAX;
  return new DiskLru({
    async load() {
      const names = await FileSystem.readDirectoryAsync(dir).catch(() => [] as string[]);
      const text = await FileSystem.readAsStringAsync(index).catch(() => '');
      const saved = new Map<string, LruEntry>();
      const lines = text ? text.split('\n') : [];
      for (let i = 0; i < lines.length; i++) {
        const [name, size, used] = lines[i].split(' ');
        if (name && Number(size) >= 0 && Number(used) > 0) saved.set(name, { name, size: Number(size), used: Number(used) });
        if (i % 2000 === 1999) await breathe();
      }
      const out: LruEntry[] = [], unknown: string[] = [];
      for (const n of names) { const e = saved.get(n); if (e) out.push(e); else unknown.push(n); }
      // 장부에 없는 파일(옛 판이 쓴 것 · 장부를 저장하기 전에 앱이 꺼짐): 파일이 적힌 때로
      for (let i = 0; i < unknown.length; i += 24) {
        const got = await Promise.all(unknown.slice(i, i + 24).map(async (name) => {
          const info = await FileSystem.getInfoAsync(dir + name).catch(() => null);
          if (!info?.exists || info.isDirectory) return null;
          const at = info.modificationTime ?? 0;
          const half = name.includes('.tmp');   // 쓰다 만 파일: 하루 지나면 가장 먼저 지움, 그 전이면 지금 쓰는 중
          if (half && Date.now() / 1000 - at < 86400) return null;
          return { name, size: info.size ?? 0, used: half ? 1 : Math.max(1, Math.floor(at / 3600)) };
        }));
        for (const e of got) if (e) out.push(e);
      }
      return out;
    },
    async save(all) {
      const parts: string[] = [];
      let lines: string[] = [];
      for (const e of all.values()) {
        lines.push(`${e.name} ${e.size} ${e.used}`);
        if (lines.length === 2000) { parts.push(lines.join('\n')); lines = []; await breathe(); }
      }
      if (lines.length) parts.push(lines.join('\n'));
      await FileSystem.writeAsStringAsync(`${index}.new`, parts.join('\n'));
      await FileSystem.deleteAsync(index, { idempotent: true });
      await FileSystem.moveAsync({ from: `${index}.new`, to: index });
    },
    async remove(names) {
      for (let i = 0; i < names.length; i += 16) {
        await Promise.all(names.slice(i, i + 16).map((n) => FileSystem.deleteAsync(dir + n, { idempotent: true }).catch(() => {})));
      }
    },
    async limit(held) {
      const free = await FileSystem.getFreeDiskStorageAsync().catch(() => Infinity);
      return fitLimit(max, free + held, FREE_SHARE * share, 200 * MB * share);
    },
  });
}
