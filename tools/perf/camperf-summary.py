#!/usr/bin/env python3
"""폰 시스템 로그(logcat)의 [CamPerf] 줄을 단계별로 모아 범인을 보여 줌(2026-12-01).
  adb logcat -d -s ReactNativeJS:V > rn.log   # 또는 아래처럼 바로
  python3 tools/perf/camperf-summary.py rn.log
  adb logcat -d -s ReactNativeJS:V | python3 tools/perf/camperf-summary.py -
정체 프레임(SPIKE)의 단계별 누적 · 최대와, 150 ms 넘는 프레임 목록(flags 에 단계 안쪽 시간: volCont:build=…,update=… · volDate:… · cldRebuild:… · volCompile · volTexAlloc · timeSlide).
"""
import re, sys, collections
src = sys.stdin if len(sys.argv) < 2 or sys.argv[1] == '-' else open(sys.argv[1], encoding='utf-8', errors='replace')
tot, mx = collections.Counter(), collections.Counter()
n = gap_t = 0
big = []
for l in src:
    if '[CamPerf][SPIKE]' not in l: continue
    m = re.search(r"dt=([\d.]+)ms \(gap=([\d.]+) cpu=([\d.]+)\) \| (.*?)\| flags=\[(.*?)\]", l)
    if not m: continue
    n += 1
    dt, gap, cpu = map(float, m.group(1, 2, 3)); gap_t += gap
    st = {k: float(v) for k, v in re.findall(r"(\w+)=([\d.]+)", m.group(4))}
    for k, v in st.items(): tot[k] += v; mx[k] = max(mx[k], v)
    tot['gap'] += gap; mx['gap'] = max(mx['gap'], gap)
    if dt > 150: big.append((dt, l[:18], gap, cpu, {k: v for k, v in st.items() if v > 20}, m.group(5)))
print(f"정체 프레임 {n}개")
print(f"{'단계':10s} {'누적ms':>9s} {'최대ms':>8s}")
for k, v in tot.most_common(14): print(f"{k:10s} {v:9.0f} {mx[k]:8.1f}")
print("\n--- 150 ms 넘는 프레임(긴 순)")
for dt, ts, gap, cpu, st, fl in sorted(big, reverse=True)[:30]:
    print(f"{ts} dt={dt:.0f} gap={gap:.0f} cpu={cpu:.0f} {st} [{fl}]")
