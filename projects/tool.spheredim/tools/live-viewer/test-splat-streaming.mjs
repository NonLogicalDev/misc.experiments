import assert from 'node:assert/strict';
import {lodScaleForDpr,pagedSplatOptions} from './splat-streaming.mjs';
for (const initial of [1,1.5,2]) {
  const motion=1;
  assert.equal(lodScaleForDpr(initial,initial),1,'settled quality is unchanged');
  assert.ok(Math.abs(lodScaleForDpr(motion,initial)/motion-1/initial)<1e-12,'physical pixel threshold remains stable while moving');
}
assert.equal(lodScaleForDpr(0,2),1);
assert.equal(lodScaleForDpr(1,0),1);
assert.equal(lodScaleForDpr(NaN,2),1);
assert.equal(pagedSplatOptions.numLodFetchers,4,'bounded by the shared worker pool');
assert.equal(pagedSplatOptions.lodSplatCount,2000000,'final splat target is unchanged');
console.log('stable LoD threshold and bounded page fetcher checks passed');

const {pagedSplatOptionsForContext}=await import('./splat-streaming.mjs');
const desktop={platform:'MacIntel',userAgent:'Mozilla/5.0 Macintosh Chrome',maxTouchPoints:0,deviceMemory:8,userAgentData:{mobile:false}};
const options=(nav=desktop,layers=384,format='rad')=>pagedSplatOptionsForContext(format,nav,layers);
assert.equal(options().maxPagedSplats,384*65536);
assert.equal(options().lodSplatCount,2000000);
for(const nav of [
  {...desktop,maxTouchPoints:1}, {...desktop,deviceMemory:4}, {...desktop,deviceMemory:undefined},
  {...desktop,maxTouchPoints:undefined}, {...desktop,platform:'iPad'}, {...desktop,userAgent:'Android Tablet'},
  {...desktop,userAgentData:{mobile:true}}, {...desktop,platform:''}, {...desktop,userAgent:''},
]) assert.equal(options(nav).maxPagedSplats,undefined,'unknown, mobile, touch and lower-memory devices keep Spark defaults');
assert.equal(options(desktop,256).maxPagedSplats,undefined,'GPU must support enough texture-array layers');
assert.equal(options(desktop,383).maxPagedSplats,undefined,'the full 384 layers must be supported');
assert.equal(options(desktop,0).maxPagedSplats,undefined);
assert.equal(options(desktop,384,'spz').maxPagedSplats,undefined);
assert.equal(options(desktop,384,'ply').maxPagedSplats,undefined);
console.log('larger RAD cache limited to known-capable non-touch desktop contexts');

const {pagedWebGLInfo}=await import('./splat-streaming.mjs');
const unknownMemory={...desktop,deviceMemory:undefined};
assert.equal(pagedSplatOptionsForContext('rad',unknownMemory,384,'ANGLE (Apple, Apple M2 Pro, OpenGL 4.1)').maxPagedSplats,384*65536);
assert.equal(pagedSplatOptionsForContext('rad',unknownMemory,384,'Apple M1 Max').maxPagedSplats,384*65536);
for(const name of ['Apple GPU','Apple M2','Apple M3','Intel Iris','']) assert.equal(pagedSplatOptionsForContext('rad',unknownMemory,384,name).maxPagedSplats,undefined);
assert.equal(pagedSplatOptionsForContext('rad',{...unknownMemory,deviceMemory:4},384,'Apple M2 Pro').maxPagedSplats,undefined,'reported low memory wins over model fallback');
assert.equal(pagedSplatOptionsForContext('rad',{...unknownMemory,maxTouchPoints:1},384,'Apple M2 Pro').maxPagedSplats,undefined);
const gl={MAX_ARRAY_TEXTURE_LAYERS:1,getParameter:n=>n===1?512:'Apple M2 Pro',getExtension:()=>({UNMASKED_RENDERER_WEBGL:2}),isContextLost:()=>false};
assert.deepEqual(pagedWebGLInfo({getContext:()=>gl}),{maxLayers:512,rendererName:'Apple M2 Pro'});
assert.deepEqual(pagedWebGLInfo({getContext:()=>({...gl,isContextLost:()=>true})}),{maxLayers:0,rendererName:''});
assert.deepEqual(pagedWebGLInfo({getContext:()=>({...gl,getExtension:()=>null})}),{maxLayers:512,rendererName:''});
assert.deepEqual(pagedWebGLInfo({getContext:()=>{throw Error('unavailable')}}),{maxLayers:0,rendererName:''});
console.log('Apple Pro fallback and WebGL context checks passed');
