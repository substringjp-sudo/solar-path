/** 앱에 담은 땅 반사율 지도(assets/ground/albedo_v1.bin, 약 700 KB)를 한 번 읽어 groundAlbedo.ts 에 넘깁니다. 실패하면 false(세계 평균값으로 그림). */
import { Platform } from 'react-native';
import { File as ExpoFile } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';
import { fromBase64 } from '../base64';
import { primeGroundAlbedo } from './groundAlbedo';

const { Asset } = require('expo-asset') as { Asset: { fromModule: (id: number) => { downloadAsync: () => Promise<unknown>; localUri: string | null; uri: string } } };
let job: Promise<boolean> | null = null;

export function loadGroundAlbedo(): Promise<boolean> {
  job ??= (async () => {
    try {
      const asset = Asset.fromModule(require('../../../assets/ground/albedo_v1.bin'));
      await asset.downloadAsync();
      const uri = asset.localUri ?? asset.uri;
      if (Platform.OS === 'web') primeGroundAlbedo(new Uint8Array(await (await fetch(uri)).arrayBuffer()));
      else {
        const f = new ExpoFile(uri);
        primeGroundAlbedo(f.exists ? await f.bytes() : fromBase64(await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 })));
      }
      return true;
    } catch (e) {
      job = null;
      if (__DEV__) console.warn('[groundAlbedo] load failed', e);
      return false;
    }
  })();
  return job;
}
