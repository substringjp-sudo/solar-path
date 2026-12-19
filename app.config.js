const { withAndroidManifest, withProjectBuildGradle } = require("expo/config-plugins");

const withKotlinJvmTargetFix = (config) => {
  return withProjectBuildGradle(config, (config) => {
    if (config.modResults.language === "groovy") {
      let contents = config.modResults.contents;
      const jvmTargetConfig = `
allprojects {
  tasks.withType(org.jetbrains.kotlin.gradle.tasks.KotlinCompile).configureEach {
    kotlinOptions {
      jvmTarget = "17"
    }
  }
}
`;
      if (!contents.includes("KotlinCompile")) {
        contents += jvmTargetConfig;
      }
      config.modResults.contents = contents;
    }
    return config;
  });
};

const withRemoveUnusedPermissions = (config) => {
  return withAndroidManifest(config, (config) => {
    const androidManifest = config.modResults;
    if (!androidManifest.manifest.$['xmlns:tools']) {
      androidManifest.manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
    }
    if (!androidManifest.manifest['uses-permission']) {
      androidManifest.manifest['uses-permission'] = [];
    }
    // Remove ACTIVITY_RECOGNITION
    androidManifest.manifest['uses-permission'].push({
      $: {
        'android:name': 'android.permission.ACTIVITY_RECOGNITION',
        'tools:node': 'remove'
      }
    });
    // Remove READ_MEDIA_VIDEO
    androidManifest.manifest['uses-permission'].push({
      $: {
        'android:name': 'android.permission.READ_MEDIA_VIDEO',
        'tools:node': 'remove'
      }
    });
    // Remove RECORD_AUDIO — expo-camera 가 끼워 넣지만 앱은 동영상·소리를 녹음하지 않습니다.
    //   남겨 두면 Play 콘솔이 마이크 권한의 쓰임을 묻습니다(점검 2026-09-29).
    androidManifest.manifest['uses-permission'].push({
      $: {
        'android:name': 'android.permission.RECORD_AUDIO',
        'tools:node': 'remove'
      }
    });
    // Remove READ_MEDIA_IMAGES — 앱은 사진을 **저장만** 하고(MediaLibrary.saveToLibraryAsync, writeOnly 권한)
    //   갤러리를 읽지 않습니다. 남겨 두면 Play 의 "사진 및 동영상 권한" 신고가 필요하고, 가끔 쓰는 앱은
    //   거절될 수 있습니다(출시 점검 2026-09-30). ⚠ Android 13+ 실기기에서 사진 저장을 꼭 확인하세요.
    androidManifest.manifest['uses-permission'].push({
      $: {
        'android:name': 'android.permission.READ_MEDIA_IMAGES',
        'tools:node': 'remove'
      }
    });
    // Remove READ_MEDIA_VISUAL_USER_SELECTED
    androidManifest.manifest['uses-permission'].push({
      $: {
        'android:name': 'android.permission.READ_MEDIA_VISUAL_USER_SELECTED',
        'tools:node': 'remove'
      }
    });
    // Remove SYSTEM_ALERT_WINDOW from main manifest — debug/AndroidManifest.xml still provides it for dev builds,
    // while release APKs/AABs should never request "Draw over other apps" on Google Play.
    androidManifest.manifest['uses-permission'] = androidManifest.manifest['uses-permission'].filter(
      (p) => p?.$?.['android:name'] !== 'android.permission.SYSTEM_ALERT_WINDOW',
    );
    // Remove READ_MEDIA_AUDIO
    androidManifest.manifest['uses-permission'].push({
      $: {
        'android:name': 'android.permission.READ_MEDIA_AUDIO',
        'tools:node': 'remove'
      }
    });
    return config;
  });
};

/** prebuild 시에도 지도 앱 공유 수신(ACTION_SEND text/plain · geo:) 인텐트 필터 유지 */
const withMapShareIntent = (config) => {
  return withAndroidManifest(config, (config) => {
    const app = config.modResults.manifest.application?.[0];
    const mainAct = app?.activity?.find((a) => a.$?.['android:name'] === '.MainActivity');
    if (!mainAct) return config;
    mainAct['intent-filter'] = mainAct['intent-filter'] || [];
    const hasSend = mainAct['intent-filter'].some((f) =>
      f.action?.some((a) => a.$?.['android:name'] === 'android.intent.action.SEND')
    );
    if (!hasSend) {
      mainAct['intent-filter'].push({
        action: [{ $: { 'android:name': 'android.intent.action.SEND' } }],
        category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
        data: [{ $: { 'android:mimeType': 'text/plain' } }],
      });
    }
    const hasGeo = mainAct['intent-filter'].some((f) =>
      f.data?.some((d) => d.$?.['android:scheme'] === 'geo')
    );
    if (!hasGeo) {
      mainAct['intent-filter'].push({
        action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
        category: [
          { $: { 'android:name': 'android.intent.category.DEFAULT' } },
          { $: { 'android:name': 'android.intent.category.BROWSABLE' } },
        ],
        data: [{ $: { 'android:scheme': 'geo' } }],
      });
    }
    return config;
  });
};

module.exports = {
  expo: {
    name: "ForeScape",
    slug: "beforeglow",
    scheme: "beforeglow",
    version: "1.0.0",
    orientation: "portrait",
    icon: "./assets/icon.png",
    // 화면 모드 "시스템" 이 OS 설정을 읽도록 automatic(기본값은 앱 설정의 "어둡게"). 새 네이티브 빌드부터 적용됩니다 —
    // 옛 빌드는 늘 dark 로 읽혀 "시스템" = 어둡게가 되므로 앱 안 업데이트로 받아도 안전합니다.
    userInterfaceStyle: "automatic",
    newArchEnabled: true,
    // 디자인 3단(2026-10-25): 스플래시 바탕을 앱 바탕(tokens `bg`)과 같게 — 예전 #F4EBE6(밝은 베이지)는 켤 때
    // 밝게 번쩍인 뒤 어두운 앱으로 바뀌었습니다. 그림(splash.png)은 1×1 이라 바탕색이 곧 스플래시입니다.
    // 알림 색은 시스템의 `glow`(예전 #ff7b54 는 시스템 밖 색). 둘 다 새 네이티브 빌드부터 적용됩니다.
    splash: {
      image: "./assets/splash.png",
      resizeMode: "cover",
      backgroundColor: "#070A12"
    },
    notification: {
      icon: "./assets/notification_icon.png",
      color: "#F97316"
    },
    ios: {
      supportsTablet: true,
      bundleIdentifier: "com.pplaner.forescape",
      config: {
        googleMapsApiKey: process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY
      },
      infoPlist: {
        NSLocationWhenInUseUsageDescription: "ForeScape requires location access to calculate accurate sunrise/sunset times and display isochrone maps for your current spot.",
        NSCameraUsageDescription: "ForeScape requires camera access to capture sunset and sky photos with real-time solar path overlays.",
        NSPhotoLibraryUsageDescription: "ForeScape requires photo library access to save your sunset photos and solar overlay captures.",
        NSPhotoLibraryAddUsageDescription: "ForeScape requires permission to save beautiful sunset photos to your photo library.",
        ITSAppUsesNonExemptEncryption: false
      }
    },
    android: {
      package: "com.pplaner.forescape",
      versionCode: 43,
      // ForeScape 아이콘(2026-12-13): 노을 띠 배경 + 해 · 점선 태양 궤적 전경 + 테마 아이콘용 단색. 원본 assets/brand/*.svg → tools/brand/render-icons.py.
      adaptiveIcon: {
        foregroundImage: "./assets/adaptive-icon.png",
        backgroundImage: "./assets/adaptive-icon-background.png",
        monochromeImage: "./assets/adaptive-icon-monochrome.png",
        backgroundColor: "#2B2350"
      },
      googleServicesFile: "./google-services.json",
      config: {
        googleMaps: {
          apiKey: process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY
        }
      },
      permissions: [
        "ACCESS_COARSE_LOCATION",
        "ACCESS_FINE_LOCATION",
        "CAMERA",
        "READ_EXTERNAL_STORAGE",
        "WRITE_EXTERNAL_STORAGE"
      ]
    },
    web: {
      favicon: "./assets/favicon.png"
    },
    plugins: [
      withKotlinJvmTargetFix,
      withRemoveUnusedPermissions,
      withMapShareIntent,
      "expo-asset",
      "expo-splash-screen",
      "@react-native-community/datetimepicker",
      [
        "expo-media-library",
        {
          "photosPermission": "Allow ForeScape to access your photos.",
          "savePhotosPermission": "Allow ForeScape to save photos to your library."
        }
      ],
      [
        "react-native-android-widget",
        {
          widgets: [
            {
              name: "SunsetWidget",
              label: "ForeScape 하늘",
              description: "동·서·남·북과 머리 위 하늘 상태 및 태양 위치",
              minWidth: "40dp",
              minHeight: "40dp",
              targetCellWidth: 2,
              targetCellHeight: 2,
              resizeMode: "horizontal|vertical",
              updatePeriodMillis: 1800000
            }
          ]
        }
      ]
    ],
    runtimeVersion: {
      policy: "appVersion"
    },
    updates: {
      url: "https://u.expo.dev/575ac16a-4ca5-4e70-9a12-cb7095f582a8"
    },
    extra: {
      eas: {
        projectId: "575ac16a-4ca5-4e70-9a12-cb7095f582a8"
      }
    }
  }
};
