/**
 * WebGL 可用性預檢工具（不遺留背景 WebGL context）。
 */

/**
 * 偵測當前瀏覽器環境是否能建立 WebGL2 或 WebGL1 繪圖脈絡。
 *
 * 測試完成後立即主動呼叫 `WEBGL_lose_context.loseContext()` 釋放，
 * 避免佔用行動端嚴格的 WebGL context 上限。
 */
export function isWebGLSupported(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2', { powerPreference: 'default' }) ??
      canvas.getContext('webgl', { powerPreference: 'default' }) ??
      canvas.getContext('experimental-webgl');
    if (!gl) return false;
    const ext = (gl as WebGLRenderingContext).getExtension('WEBGL_lose_context');
    ext?.loseContext();
    return true;
  } catch {
    return false;
  }
}
