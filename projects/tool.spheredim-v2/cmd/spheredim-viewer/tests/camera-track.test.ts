import { expect, test } from "bun:test";
import { appendFrame, frameAt, parseTrack, readFragment, sampleFrame, trackFragment,
  type CameraFrame, type CameraTrack } from "../src/scene/cameraTrack";
import { cameraURL } from "../src/panels/cameraLink";

const view: CameraFrame = {position:[2,0,3],target:[1,2,1],up:[0,0,1],fov_degrees:90};
const end = {...view, position:[4,0,3],target:[3,2,2],fov_degrees:70};
function path(): CameraTrack {
  return {schema:"spheredim-camera-track-v1",project:"test",artifact:"old",up:"Z",aspect:1.5,
    created: "2026-12-29T21:00:00Z", frames:[sampleFrame(0,view),sampleFrame(2000,end)]};
}
test("track samples retain pauses and interpolate position, target and zoom", () => {
  const track = path();
  track.frames.length=1;
  for (let i=50;i<=1000;i+=50) appendFrame(track.frames,sampleFrame(i,view));
  appendFrame(track.frames,sampleFrame(2000,end));
  expect(track.frames.length).toBe(3);
  expect(frameAt(track,500)).toEqual(view);
  expect(frameAt(track,1500)).toEqual({...view,position:[3,0,3],target:[2,2,1.5],fov_degrees:80});
  expect(frameAt(track,3000)).toEqual(end);
  expect(frameAt(track,-100)).toEqual(view);
});
test("replay fragments round trip and copying a still removes the track",async()=>{
  const track = path();
  const hash = await trackFragment(track);
  expect(hash.startsWith("#flight=")).toBe(true);
  expect(await readFragment(hash,"test")).toEqual(track);
  const url = cameraURL("http://localhost/?tab=preview"+hash,view);
  expect(new URL(url).hash).toBe("");
});
test("reject wrong scene, invalid timing, nonfinite data and collapsed directions",()=>{
  expect(()=>parseTrack(path(),"different")).toThrow();
  for (const [i,value] of [[0,0],[0,120001],[7,180],[4,Infinity]]) {
    const track=path();
    track.frames[1][i]=value;
    expect(()=>parseTrack(track,"test")).toThrow();
  }
  const track=path();
  track.frames[1]=sampleFrame(500,{...end,target:end.position});
  expect(()=>parseTrack(track,"test")).toThrow();
});
