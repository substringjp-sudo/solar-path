// 브릿지 미리보기 하네스용 expo-file-system 대체(새 API). 하네스에서는 파일을 읽지 않습니다.
export class File { constructor() { throw new Error('expo-file-system stub: File unavailable in harness'); } }
export class Directory {}
export const Paths = { document: null, cache: null };
