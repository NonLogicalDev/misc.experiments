type Point = { x: number; y: number };
type Segment = {
  start: Point;
  end: Point;
  command: "H" | "V";
  from: number;
  to: number;
};
type Route = {
  start: Point;
  end: Point;
  segments: Segment[];
  samples: [Point, Point][];
};
export type BridgeIdentity = { source?: string; target?: string };
const RADIUS = 4;
const CLEARANCE = 18;
const BUNDLE_CLEARANCE = 12;
const EPSILON = 1e-7;
const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const lerp = (a: Point, b: Point, t: number): Point => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

/** Retain the original path commands; sample curves only to detect crowded crossings. */
function parse(path: string): Route {
  const tokens = [
    ...path.matchAll(/[MHVCq]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?/gi),
  ];
  const segments: Segment[] = [],
    samples: [Point, Point][] = [];
  let cursor: Point = { x: 0, y: 0 },
    start: Point = cursor,
    i = 0;
  const number = () => Number(tokens[i++][0]);
  const line = (p: Point) => {
    if (dist(cursor, p) > EPSILON) samples.push([cursor, p]);
    cursor = p;
  };
  while (i < tokens.length) {
    const token = tokens[i++],
      command = token[0],
      from = token.index!;
    if (command === "M") {
      cursor = { x: number(), y: number() };
      start = cursor;
    } else if (command === "H" || command === "V") {
      const previous = cursor,
        value = number(),
        next =
          command === "H"
            ? { x: value, y: cursor.y }
            : { x: cursor.x, y: value };
      segments.push({
        start: previous,
        end: next,
        command,
        from,
        to: i < tokens.length ? tokens[i].index! : path.length,
      });
      line(next);
    } else if (command === "q") {
      const a = cursor,
        c = { x: a.x + number(), y: a.y + number() },
        b = { x: a.x + number(), y: a.y + number() };
      for (let step = 1; step <= 8; step++) {
        const t = step / 8;
        line(lerp(lerp(a, c, t), lerp(c, b, t), t));
      }
    } else if (command === "C") {
      const a = cursor,
        c1 = { x: number(), y: number() },
        c2 = { x: number(), y: number() },
        b = { x: number(), y: number() };
      for (let step = 1; step <= 24; step++) {
        const t = step / 24;
        line(
          lerp(
            lerp(lerp(a, c1, t), lerp(c1, c2, t), t),
            lerp(lerp(c1, c2, t), lerp(c2, b, t), t),
            t,
          ),
        );
      }
    } else throw Error(`Unexpected graph route command ${command}`);
  }
  return { start, end: cursor, segments, samples };
}
function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    length = dx * dx + dy * dy;
  const t = length
    ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length))
    : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
function crossing(a: Segment, b: Segment): Point | undefined {
  if (a.command === b.command) return;
  const h = a.command === "H" ? a : b,
    v = a.command === "V" ? a : b,
    p = { x: v.start.x, y: h.start.y };
  if (
    p.x < Math.min(h.start.x, h.end.x) + CLEARANCE ||
    p.x > Math.max(h.start.x, h.end.x) - CLEARANCE ||
    p.y < Math.min(v.start.y, v.end.y) + CLEARANCE ||
    p.y > Math.max(v.start.y, v.end.y) - CLEARANCE
  )
    return;
  return p;
}
/** Only bridge isolated, perpendicular, straight crossings well away from bends. */
export function bridgePaths(
  paths: string[],
  identities: BridgeIdentity[] = [],
): string[] {
  const routes = paths.map(parse),
    changes = paths.map(() => new Map<number, Point[]>());
  for (let i = 1; i < routes.length; i++)
    for (let j = 0; j < i; j++) {
      const a = routes[i],
        b = routes[j],
        ai = identities[i],
        bi = identities[j];
      if (
        (ai?.source && ai.source === bi?.source) ||
        (ai?.target && ai.target === bi?.target) ||
        dist(a.start, b.start) < EPSILON ||
        dist(a.end, b.end) < EPSILON ||
        dist(a.start, b.end) < EPSILON ||
        dist(a.end, b.start) < EPSILON
      )
        continue;
      for (const segment of a.segments)
        for (const other of b.segments) {
          const p = crossing(segment, other);
          if (!p) continue;
          if (
            [a.start, a.end, b.start, b.end].some(
              (endpoint) => dist(endpoint, p) < CLEARANCE,
            )
          )
            continue;
          // A third wire nearby makes it unclear which pair the mark belongs to.
          if (
            routes.some(
              (route, k) =>
                k !== i &&
                k !== j &&
                route.samples.some(
                  ([x, y]) => distanceToSegment(p, x, y) < BUNDLE_CLEARANCE,
                ),
            )
          )
            continue;
          const crossings = changes[i].get(segment.from) || [];
          if (
            !crossings.some((previous) => dist(previous, p) < BUNDLE_CLEARANCE)
          )
            crossings.push(p);
          changes[i].set(segment.from, crossings);
        }
    }
  return paths.map((path, i) => {
    if (!changes[i].size) return path;
    let result = "",
      last = 0;
    for (const segment of routes[i].segments) {
      const points = changes[i].get(segment.from);
      if (!points?.length) continue;
      const horizontal = segment.command === "H",
        forward = horizontal
          ? Math.sign(segment.end.x - segment.start.x)
          : Math.sign(segment.end.y - segment.start.y);
      points.sort(
        (a, b) =>
          forward * ((horizontal ? a.x : a.y) - (horizontal ? b.x : b.y)),
      );
      result += path.slice(last, segment.from);
      for (const p of points) {
        if (horizontal)
          result += `H${p.x - forward * RADIUS} Q${p.x},${p.y - RADIUS * 2} ${p.x + forward * RADIUS},${p.y}`;
        else
          result += `V${p.y - forward * RADIUS} Q${p.x + RADIUS * 2},${p.y} ${p.x},${p.y + forward * RADIUS}`;
      }
      result += `${segment.command}${horizontal ? segment.end.x : segment.end.y}`;
      last = segment.to;
    }
    return result + path.slice(last);
  });
}
