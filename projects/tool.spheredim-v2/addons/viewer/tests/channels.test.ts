import { expect, test } from "bun:test";
import { createPanelBus } from "../src/workspace/channels";

test("channels deliver typed values only to linked panels and unsubscribe", () => {
  const bus = createPanelBus([
    { panelIds: ["view", "picker"], channels: ["camera"] },
    { panelIds: ["other", "picker"], channels: ["time"] },
  ]);
  let notices = 0;
  const stop = bus.subscribe("view", "camera", () => notices++);
  const value = { id: "pose", index: 4 };
  bus.publish("picker", "camera", value);
  expect(bus.get("view", "camera")).toEqual(value);
  expect(bus.get("picker", "camera")).toEqual(value);
  expect(bus.get("other", "camera")).toBeUndefined();
  expect(bus.get("view", "time")).toBeUndefined();
  expect(notices).toBe(1);
  stop();
  bus.publish("picker", "camera", { id: "other" });
  expect(notices).toBe(1);
  expect(
    createPanelBus([
      { panelIds: ["view", "picker"], channels: ["camera"] },
    ]).get("view", "camera"),
  ).toBeUndefined();
});
