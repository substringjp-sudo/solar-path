// 읽기 전용 구조 점검 스크립트(docs/wiki/structure-audit.md). 산출물 폴더: $AUDIT_OUT 또는 <임시폴더>/solar-audit
const OUT = process.env.AUDIT_OUT || require('path').join(require('os').tmpdir(), 'solar-audit');
require('fs').mkdirSync(OUT, { recursive: true });
const g = JSON.parse(require('fs').readFileSync(OUT + '/graph.json', 'utf8'));
const rev = {}; for (const [f, outs] of g.edges) for (const t of outs) (rev[t] = rev[t] || []).push(f);
for (const q of ['src/components/SkyScene3D/CloudSlab.ts', 'src/components/SkyScene3D/CloudSlabShaders.ts', 'src/components/SkyScene3D/CloudTopView.ts', 'src/components/SkyScene3D/SceneComposer.ts', 'src/components/SkyScene3D/TerrainField.ts', 'src/components/SkyScene3D/StarField.ts', 'src/components/SkyScene3D/SkyScene3DHelpers.ts', 'src/engine/volumetric/liveScene.ts', 'src/engine/volumetric/volumetricScene.ts', 'src/utils/ui/i18n.ts']) {
  console.log(q.split('/').slice(-2).join('/').padEnd(34), '← ', (rev[q] || []).length ? (rev[q] || []).map(x => x.split('/').slice(-2).join('/')).slice(0, 7).join(', ') + ((rev[q] || []).length > 7 ? ' …(' + rev[q].length + ')' : '') : '(없음)');
}
// 화면(탭) 단위로 끌어오는 모듈 수
const edges = new Map(g.edges);
function reach(start) { const seen = new Set(); const st = [start]; while (st.length) { const x = st.pop(); if (seen.has(x)) continue; seen.add(x); for (const t of (edges.get(x) || [])) st.push(t); } return seen; }
console.log('\n=== 진입점별 끌고 오는 모듈 수(전이적)');
for (const s of ['src/App.tsx', 'src/components/TabNavigator.tsx', 'src/components/SkyScreen/SkyScreen.tsx', 'src/components/SkyScene3D/SkyScene3D.tsx', 'src/components/SunCamera.tsx', 'src/components/LearnScreen/LearnScreen.tsx', 'src/components/IsolineMap/MapGlobe.tsx', 'src/components/MapPicker/MapPicker.tsx', 'src/components/SettingsModal.tsx', 'src/engine/volumetric/volumetricScene.ts']) { if (edges.has(s)) console.log('  ', String(reach(s).size).padStart(4), s); }
// 탭 화면들이 서로 의존하나 (SkyScreen ↔ SunCamera)
for (const [a, b] of [['src/components/SkyScreen/SkyScreen.tsx', 'src/components/SunCamera.tsx'], ['src/components/SunCamera.tsx', 'src/components/SkyScreen/SkyScreen.tsx'], ['src/components/LearnScreen/LearnScreen.tsx', 'src/components/SkyScreen/SkyScreen.tsx']]) console.log('  ', a.split('/').pop(), '→', b.split('/').pop(), reach(a).has(b) ? '도달 가능' : '독립');
