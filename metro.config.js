const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// 1. Watch all files within the monorepo/pnpm structure
config.watchFolders = [__dirname];

// 2. Let Metro know where to resolve packages from
config.resolver.nodeModulesPaths = [
  require('path').resolve(__dirname, 'node_modules'),
];

// 땅 반사율 지도(assets/ground/albedo_v1.bin)
config.resolver.assetExts = [...config.resolver.assetExts, 'bin'];

// 3. 모듈을 처음 쓰는 순간에 평가한다(inlineRequires). Expo 기본은 꺼짐이라 앱이 뜰 때 화면 전부의
//    모듈(+ npm 의존)이 한꺼번에 평가됐다. 값 순환 import 는 0 이라(tools/audit/graph.js) 평가 순서에 기대는 곳이 없다.
config.transformer = {
  ...config.transformer,
  getTransformOptions: async () => ({
    transform: { experimentalImportSupport: false, inlineRequires: true },
  }),
};

module.exports = config;
