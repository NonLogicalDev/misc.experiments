import { expect, test } from "bun:test";
import { sourceRows } from "../src/panels/SourcePicker";
import { fileSize } from "../src/model/fileSize";
import { modelTargets } from "../src/panels/splatTargets";

test("choose by source checkpoint, publish time and origin without reordering defaults", () => {
  const cps = ["a","b","c"].map((id) => ({id,title:"House",outputs:{preview:id}}));
  const project = {id:"home",checkpoints:cps,artifacts:cps.map(({id}) => ({id,contentType:"model/vnd.spheredim.splat+rad"}))};
  const {choices} = modelTargets(project, ["a","b"].map((id,i) => ({
    id,checkpoint_id:id,outputs:{preview:id},status:"complete",node_id:"page",
    graph_id:"fit"+i,revision:"1",updated_at:"2026-12-2"+(7+i)+"T12:12:00Z"
  })), "splat");
  const rows = sourceRows(choices,"");
  expect(rows.map(s=>s.id)).toEqual(["b","a","c"]);
  expect(choices.map(s=>s.id)).toEqual(["a","b","c"]);
  expect(sourceRows(choices,"#2 HOUSE").map(s=>s.id)).toEqual(["b"]);
  expect(sourceRows(choices,"fit0@1").map(s=>s.id)).toEqual(["a"]);
  expect(rows[0].title).not.toContain("#2");
  expect(sourceRows([...choices,{id:"d",title:"House",number:21}],"#2").map(s=>s.id)).toEqual(["b"]);
  expect(rows[2].published).toBeUndefined();
});
test("file and eviction sizes use the same readable units", () => {
  expect(fileSize(2829083)).toMatch(/^2[.,]7 MiB$/);
  expect(fileSize(3*1024**3)).toBe("3 GiB");
  expect(fileSize(0)).toBe("0 B");
});

test("source search distinguishes each checkpoint and artifact tag without changing eligibility", () => {
  const contentType = "model/vnd.spheredim.splat+rad";
  const { choices } = modelTargets({
    id: "test",
    checkpoints: [
      { id: "first", outputs: { preview: "a" }, retentionTag: "MAINLINE" },
      { id: "second", outputs: { preview: "b" }, retentionTag: "TEMP" },
      { id: "third", outputs: { preview: "c" } },
      { id: "fourth", outputs: { preview: "d" }, retentionTag: "MAINLINE" },
    ],
    artifacts: [
      { id: "a", contentType, retentionTag: "INTERMEDIATE" },
      { id: "b", contentType },
      { id: "c", contentType, retentionTag: "RETENTION_TAG_UNSPECIFIED" },
      { id: "d", contentType, availability: "EVICTED" },
    ],
  }, [], "splat");
  expect(choices.map(s => s.id)).toEqual(["a", "b", "c"]);
  expect(choices[0]).toMatchObject({ checkpointTag: "MAINLINE", artifactTag: "INTERMEDIATE" });
  expect(sourceRows(choices, "Mainline").map(s => s.id)).toEqual(["a"]);
  expect(sourceRows(choices, "intermediate #1").map(s => s.id)).toEqual(["a"]);
  expect(sourceRows(choices, "TEMP").map(s => s.id)).toEqual(["b"]);
  expect(sourceRows(choices, "unspecified")).toEqual([]);
});
