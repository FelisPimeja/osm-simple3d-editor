import * as THREE from 'three';

export interface FloorImage { texture: THREE.Texture; matrix: THREE.Matrix4; opacity: number }
/** Composite the ordered raster stack inside its UV footprint, then retain 10% of the floor colour. */
export function rasterFloorMaterial(base: THREE.MeshBasicMaterial | THREE.MeshLambertMaterial, images: () => FloorImage[], selection = false) {
  const material = base.clone();
  let count = -1;
  const uniforms: Record<string, {value: unknown}> = {};
  const compiledUniforms = new Set<Record<string, {value: unknown}>>();
  const update = () => {
    const list = images();
    for (let i = 0; i < list.length; i++) {
      (uniforms[`rfMap${i}`] ??= {value:null}).value = list[i].texture;
      (uniforms[`rfMatrix${i}`] ??= {value:null}).value = list[i].matrix;
      (uniforms[`rfOpacity${i}`] ??= {value:0}).value = list[i].opacity;
    }
    // Three reuses compiled programs without calling onBeforeCompile again.
    // Its current uniform table may belong to the zero-image variant after a
    // floor rebuild; keep every cached variant connected to the same slots.
    for (const table of compiledUniforms) Object.assign(table, uniforms);
    if (count !== list.length) { count = list.length; material.needsUpdate = true; }
  };
  update();
  material.customProgramCacheKey = () => `raster-floor-${selection}-${count}`;
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    compiledUniforms.add(shader.uniforms);
    shader.vertexShader = 'varying vec3 rfPosition;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nrfPosition = position;');
    let declarations = 'varying vec3 rfPosition;\n';
    let composite = 'vec3 rfBase = gl_FragColor.rgb; vec3 rfResult = rfBase; float rfCoverage = 0.0;\n';
    for (let i = 0; i < count; i++) {
      declarations += `uniform sampler2D rfMap${i}; uniform mat4 rfMatrix${i}; uniform float rfOpacity${i};\n`;
      composite += `{ vec2 uv = (rfMatrix${i} * vec4(rfPosition, 1.0)).xy + 0.5;
        if (all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)))) {
          vec4 texel = texture2D(rfMap${i}, uv);
          float a = texel.a * rfOpacity${i};
          rfCoverage = max(rfCoverage, texel.a);
          // Texture samples are linear; blend in display space like the separate raster pass.
          vec3 imageRGB = mix(1.055 * pow(max(texel.rgb, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055,
            texel.rgb * 12.92, lessThanEqual(texel.rgb, vec3(0.0031308)));
          rfResult = mix(rfResult, imageRGB, a);
        } }\n`;
    }
    composite += selection ? 'gl_FragColor.a *= mix(1.0, 0.25, rfCoverage);\n' : 'gl_FragColor.rgb = mix(rfResult, rfBase, 0.10);\n';
    shader.fragmentShader = declarations + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace('#include <colorspace_fragment>', '#include <colorspace_fragment>\n' + composite);
  };
  return {material, update};
}
