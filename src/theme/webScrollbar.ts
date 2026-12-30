/**
 * webScrollbar.ts — 웹의 스크롤바를 앱 화면에 맞춥니다(Windows 기본은 흰 바탕 · 화살표).
 * 바탕은 비우고 막대만 반투명 회청색이라 어두운 패널 · 밝은 패널 어디서나 보입니다.
 * 표준 속성(scrollbar-width/color)을 같이 걸면 Chrome 이 -webkit- 꾸밈을 무시하므로 Firefox 에만 겁니다.
 */
import { Platform } from 'react-native';

const CSS = `
::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
::-webkit-scrollbar-thumb { background: rgba(148,163,184,0.32); border: 3px solid transparent; background-clip: padding-box; border-radius: 8px; }
::-webkit-scrollbar-thumb:hover { background-color: rgba(148,163,184,0.55); }
@supports not selector(::-webkit-scrollbar) { * { scrollbar-width: thin; scrollbar-color: rgba(148,163,184,0.32) transparent; } }
`;

if (Platform.OS === 'web' && typeof document !== 'undefined' && !document.getElementById('fs-scrollbar')) {
  const el = document.createElement('style');
  el.id = 'fs-scrollbar';
  el.textContent = CSS;
  document.head.appendChild(el);
}
