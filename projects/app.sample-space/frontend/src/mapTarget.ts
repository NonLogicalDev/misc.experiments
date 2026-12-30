// A Voronoi cell contains every location closer to this point than any other.
// Include a site when its point is at least partly visible in the viewport.
export interface MapTarget<T> { item: T; x: number; y: number; matched: boolean; radius: number }

export function nearestMapTarget<T>(targets: Iterable<MapTarget<T>>, x: number, y: number, width: number, height: number): T | undefined {
  if (!Number.isFinite(x) || !Number.isFinite(y) || width <= 0 || height <= 0 || x < 0 || y < 0 || x > width || y > height) return undefined;
  let nearest: MapTarget<T> | undefined;
  let best = Infinity;
  for (const target of targets) {
    if (!Number.isFinite(target.x) || !Number.isFinite(target.y) || !Number.isFinite(target.radius) || target.radius < 0 || target.x < -target.radius || target.y < -target.radius || target.x > width + target.radius || target.y > height + target.radius) continue;
    const edgeX = Math.max(0, -target.x, target.x - width), edgeY = Math.max(0, -target.y, target.y - height);
    if (edgeX * edgeX + edgeY * edgeY > target.radius * target.radius) continue;
    const dx = target.x - x, dy = target.y - y;
    const distance = dx * dx + dy * dy;
    // A match wins a tie; within the same class, choose the last drawn site.
    if (distance < best || (distance === best && (target.matched || !nearest?.matched))) {
      best = distance;
      nearest = target;
    }
  }
  return nearest?.item;
}
