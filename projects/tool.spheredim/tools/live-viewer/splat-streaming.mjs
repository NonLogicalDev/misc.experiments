// Spark's LoD pixel threshold uses physical render height. Keep that threshold
// steady when the viewer temporarily lowers DPR for camera interaction.
export function lodScaleForDpr(currentDpr, initialDpr) {
  return Number.isFinite(currentDpr) && currentDpr>0 && Number.isFinite(initialDpr) && initialDpr>0
    ? currentDpr/initialDpr : 1;
}

// Spark shares four worker threads across page fetch/decode. Do not exceed the pool.
export const pagedSplatOptions = Object.freeze({lodSplatCount:2000000,numLodFetchers:4});

// Spark allocates one texture-array layer per 65,536-splat page. Only use the
// larger cache when browser memory, input type and WebGL capacity are known.
export function pagedSplatOptionsForContext(format, nav, maxLayers, rendererName='') {
  const base={...pagedSplatOptions};
  const platform=typeof nav?.platform==='string'?nav.platform:'';
  const ua=typeof nav?.userAgent==='string'?nav.userAgent:'';
  const desktop=/^(Mac|Win|Linux x86_64|Linux i[3-6]86)/i.test(platform);
  const mobile=/Mobi|Android|iPhone|iPad|iPod|Tablet|Silk|Kindle|IEMobile|Opera Mini|Oculus|Quest|VisionPro/i.test(ua);
  // Unknown memory is acceptable only for Apple Pro/Max/Ultra systems, whose
  // hardware has at least 16 GiB; a generic Apple GPU does not establish that.
  const memoryKnown=Number.isFinite(nav?.deviceMemory);
  const applePro=/^Mac/i.test(platform) && /\bApple\s+M\d+\s+(?:Pro|Max|Ultra)\b/i.test(rendererName);
  const enoughMemory=memoryKnown ? nav.deviceMemory>=8 : applePro;
  if(format==='rad' && desktop && ua && !mobile && nav?.userAgentData?.mobile!==true &&
     nav?.maxTouchPoints===0 && enoughMemory && Number.isFinite(maxLayers) && maxLayers>=384) base.maxPagedSplats=384*65536;
  return base;
}

// No layer or renderer information means Spark's native allocation stays in use.
export function pagedWebGLInfo(renderer) {
  try {
    const gl=renderer.getContext();
    if (gl.isContextLost?.() || gl.MAX_ARRAY_TEXTURE_LAYERS===undefined) return {maxLayers:0,rendererName:''};
    const maxLayers=gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS);
    const debug=gl.getExtension('WEBGL_debug_renderer_info');
    const rendererName=debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : '';
    return {maxLayers:Number.isFinite(maxLayers)?maxLayers:0,rendererName:typeof rendererName==='string'?rendererName:''};
  } catch {return {maxLayers:0,rendererName:''}}
}
