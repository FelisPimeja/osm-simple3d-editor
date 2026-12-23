import { nearElevated, type RoadWay } from '../osm/roads';
import type { LonLat } from '../osm/model';
import type { Obstacle } from './road-geometry';

/** A bridge's profile depends on its whole loaded network, not the current cell. */
export function roadElevationContext(ways: RoadWay[], obstacles: Obstacle[], toLocal: (p: LonLat) => [number, number]) {
  const contextWays = nearElevated(ways);
  const bounds = (points: LonLat[]) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const point of points) {
      const [x, y] = toLocal(point);
      x0 = Math.min(x0, x); y0 = Math.min(y0, y);
      x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    return [x0, y0, x1, y1];
  };
  const boxes = contextWays.map(way => bounds(way.coords));
  const contextObstacles = obstacles.filter(obstacle => {
    const b = bounds(obstacle.rings.flat());
    return boxes.some(a => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]);
  });
  return { ways: contextWays, obstacles: contextObstacles, ids: new Set(contextWays.map(way => way.id)) };
}

export function roadCellInputs(ways: RoadWay[], obstacles: Obstacle[], context: ReturnType<typeof roadElevationContext>) {
  if (!ways.some(way => context.ids.has(way.id))) return { ways, obstacles };
  return {
    ways: [...new Set([...ways, ...context.ways])].sort((a, b) => a.id - b.id),
    obstacles: [...new Set([...obstacles, ...context.obstacles])],
  };
}
