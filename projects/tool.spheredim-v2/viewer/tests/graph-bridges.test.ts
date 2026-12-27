import { expect, test } from "bun:test";
import { bridgePaths } from "../src/graph/bridges";
import { roundedPath } from "../src/graph/layout";

test("later edge jumps a true crossing without changing the underlying edge", () => {
  const paths = ["M0,50 H100", "M50,0 V100"];
  const result = bridgePaths(paths);
  expect(result[0]).toBe(paths[0]);
  expect(result[1]).toContain("Q");
  expect(result[1]).toContain("V46 Q");
  expect(result[1]).toEndWith("V100");
});
test("shared endpoints, overlapping lines and nearby endpoints do not receive bridges", () => {
  const cases = [
    ["M0,0 H100", "M0,0 V100"],
    ["M0,0 H100", "M20,0 H80"],
    ["M0,5 H100", "M50,0 V100"],
  ];
  for (const paths of cases) expect(bridgePaths(paths)).toEqual(paths);
});
test("skips same-node forks, crowded bundles, curves and corners", () => {
  const crossing = ["M0,50 H100", "M50,0 V100"];
  expect(
    bridgePaths(crossing, [
      { source: "same", target: "one" },
      { source: "same", target: "two" },
    ]),
  ).toEqual(crossing);
  const bundled = [...crossing, "M55,0 V100"];
  expect(bridgePaths(bundled)).toEqual(bundled);
  const corner = ["M0,50 H55 V100", "M50,0 V100"];
  expect(bridgePaths(corner)).toEqual(corner);
  const curved = ["M0,50 H100", "M50,0 C50,30 50,70 50,100"];
  expect(bridgePaths(curved)).toEqual(curved);
});
test("rounded turns still allow a bridge along an unobstructed segment", () => {
  const route = roundedPath([
    { x: 0, y: 0 },
    { x: 50, y: 0 },
    { x: 50, y: 100 },
    { x: 100, y: 100 },
  ]);
  expect(route).toBe("M0,0 H44 q6,0 6,6 V94 q0,6 6,6 H100");
  expect(bridgePaths(["M0,50 H100", route])[1]).toContain(" V46 Q");
});
