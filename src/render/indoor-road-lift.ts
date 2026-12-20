/** Shared by road rendering and the mask that keeps ground shadows off the road. */
export const indoorRoadLift = { value: 0 };
export const tramRailLift = { value: 0 };

/** Keep the road surface and its shadow passes at identical depth. A slope
 * factor would push steep faces progressively farther back at grazing angles. */
export const ROAD_DEPTH_OFFSET = { polygonOffset: true, polygonOffsetFactor: 0, polygonOffsetUnits: 1 };

export const indoorRoadLiftShader = /* glsl */ `
attribute vec3 indoorPavement;
uniform float indoorRoadLift;
uniform float tramRailLift;

float pavementLift() {
  float indoor = step(0.5, indoorPavement.x);
  float motor = step(1.5, indoorPavement.x);
  return indoor * indoorRoadLift + motor * (0.03 + 0.35 * indoorRoadLift)
    + indoorPavement.y * 0.012 + indoorPavement.z * tramRailLift;
}
`;
