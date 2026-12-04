/**
 * SunsetShutterGlyph.tsx — 촬영 버튼 안쪽 그림: 아래가 잘린 해 + 그 밑의 모서리 둥근 선 셋(노을).
 * 64×64 안쪽 원(BottomDock 의 shutterClip 이 원으로 잘라 줌)을 꽉 채웁니다. 배경은 투명이어야 하므로
 * 부르는 쪽이 `shutterColor="transparent"` 를 같이 넘깁니다.
 */
import React from 'react';
import Svg, { ClipPath, Circle, Defs, Line, Rect } from 'react-native-svg';

export const SunsetShutterGlyph: React.FC<{ color: string; size?: number }> = ({ color, size = 64 }) => (
  <Svg width={size} height={size} viewBox="0 0 64 64">
    <Defs>
      <ClipPath id="sunCut">
        <Rect x="0" y="0" width="64" height="38" />
      </ClipPath>
    </Defs>
    <Circle cx="32" cy="32" r="32" fill={color} clipPath="url(#sunCut)" />
    <Line x1="9" y1="46" x2="55" y2="46" stroke={color} strokeWidth="4.5" strokeLinecap="round" />
    <Line x1="15" y1="53" x2="49" y2="53" stroke={color} strokeWidth="4.5" strokeLinecap="round" />
    <Line x1="23" y1="60" x2="41" y2="60" stroke={color} strokeWidth="4.5" strokeLinecap="round" />
  </Svg>
);
