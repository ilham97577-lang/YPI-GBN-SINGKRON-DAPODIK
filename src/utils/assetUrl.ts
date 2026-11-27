export function resolveAssetSrc(path: string): string {
  if (typeof window !== 'undefined') {
    const inlineMap = (window as unknown as { __TKA_INLINE_ASSETS__?: Record<string, string> })
      .__TKA_INLINE_ASSETS__;
    if (inlineMap && inlineMap[path]) {
      return inlineMap[path];
    }
  }
  return path;
}
