import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';

let vite, buildRoadMesh, isParapetFace;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ buildRoadMesh, isParapetFace } = await vite.ssrLoadModule('/src/render/road-geometry.ts'));
});
after(async () => { await vite?.close(); });

function mesh(spacing, mappedMedian) {
  const ways = [];
  for (const [i, y] of [0, spacing].entries()) {
    ways.push({
      id: i * 2 + 1, nodes: [i * 3 + 1, i * 3 + 2], coords: [[-80, y], [0, y]],
      tags: { highway: 'residential', bridge: 'yes', layer: '1', level: '1', width: '4' },
    }, {
      id: i * 2 + 2, nodes: [i * 3 + 2, i * 3 + 3], coords: [[0, y], [150, y]],
      tags: { highway: 'residential', width: '4' },
    });
  }
  const areas = mappedMedian ? [{
    type: 'way', id: 100, tags: { 'area:highway': 'residential' },
    polygons: [{ outer: [[0, 2], [60, 2], [60, spacing - 2], [0, spacing - 2]], holes: [] }],
  }] : [];
  return buildRoadMesh(ways, p => p, [], false, undefined, areas);
}

function hasSurfaceAt(mesh, x, y) {
  const p = mesh.solid.positions;
  for (let i = 0; i < p.length; i += 9) {
    const ax = p[i], ay = p[i + 1], dx = p[i + 3] - ax, dy = p[i + 4] - ay;
    const ex = p[i + 6] - ax, ey = p[i + 7] - ay, det = dx * ey - dy * ex;
    if (Math.abs(det) < 1e-8) continue;
    const u = ((x - ax) * ey - (y - ay) * ex) / det;
    const v = (dx * (y - ay) - dy * (x - ax)) / det;
    if (Math.min(u, v, 1 - u - v) < -1e-6) continue;
    if (p[i + 2] + u * (p[i + 5] - p[i + 2]) + v * (p[i + 8] - p[i + 2]) > 0.1) return true;
  }
  return false;
}

test('parallel ramps preserve a wide unmapped median while the shared bridge deck remains filled', () => {
  const data = mesh(10, false);
  assert.equal(hasSurfaceAt(data, -30, 5), true);
  assert.equal(hasSurfaceAt(data, 20, 5), false);
});

test('mapped carriageway and narrow ramp seams still join', () => {
  assert.equal(hasSurfaceAt(mesh(10, true), 20, 5), true);
  assert.equal(hasSurfaceAt(mesh(6, false), 20, 3), true);
});

test('ramp parapets start exactly one metre above ground and keep shared sides open', () => {
  const { solid } = mesh(6, false);
  const heights = [];
  solid.ways.forEach((way, t) => {
    if ((way !== 1 && way !== 3) || !isParapetFace(solid.colors, t)) return;
    for (let i = t * 9; i < t * 9 + 9; i += 3) {
      heights.push(solid.positions[i + 2]);
      assert.ok(solid.positions[i + 1] < -1.84 || solid.positions[i + 1] > 7.84,
        'the seam between neighbouring ramps must remain open');
    }
  });
  assert.ok(heights.length > 0);
  assert.ok(Math.abs(Math.min(...heights) - 1) < 1e-5);
  assert.ok(Math.max(...heights) > 3);
});

test('lower neighbouring approaches do not change either edge of a higher road bridge', () => {
  for (const y of [-6, 6]) for (const approachLevel of ['1', '3']) {
    const ways = [{
      id: 1, nodes: [1, 2], coords: [[-80, 0], [150, 0]],
      tags: { highway: 'trunk', bridge: 'yes', layer: '3', level: '3', width: '8' },
    }, {
      id: 2, nodes: [3, 4], coords: [[-80, y], [0, y]],
      tags: { highway: 'trunk', bridge: 'yes', layer: '1', level: approachLevel, width: '8' },
    }, {
      id: 3, nodes: [4, 5], coords: [[0, y], [150, y]], tags: { highway: 'trunk', width: '8' },
    }];
    const { solid } = buildRoadMesh(ways, p => p);
    const edges = new Set();
    solid.ways.forEach((way, t) => {
      if (way !== 0) return;
      for (let i = t * 9; i < t * 9 + 9; i += 3) {
        if (solid.positions[i] <= 2 || solid.positions[i] >= 70 || Math.abs(solid.positions[i + 2] - 9) > 1e-5) continue;
        // Deck edge and the inner parapet face must keep their original positions.
        edges.add(Number(solid.positions[i + 1].toFixed(2)));
      }
    });
    assert.deepEqual([...edges].sort((a, b) => a - b), [-4, -3.85, 3.85, 4]);
  }
});
