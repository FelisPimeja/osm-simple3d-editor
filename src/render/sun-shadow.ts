import * as THREE from 'three';
import { SUN } from './ground-shade';

/**
 * Карта от солнца: ортографическая, квадрат 2R вокруг точки земли в центре экрана. Глубина — оболочки зданий всех
 * групп; в цвете — у ближней к солнцу поверхности её высота (g) и высота её объекта над землёй (r).
 * По ней — градиент теней зданий на здания, как у теней на земле: тень бледнеет к концу своей длины. Сама граница
 * тени — из теневых объёмов (shadow-volumes); без них (запасной режим) — и граница из глубины карты.
 */
export const SUN_MAP_SIZE = 2048;
/**
 * Слоёв карты (depth peeling): теневые стороны заслоняющих частей вдоль луча от солнца по порядку. Точке нужна
 * ближняя к ней часть (её тень темнее), а перед ней на луче могут стоять дальние высотки — по одной на слой.
 */
export const SUN_LAYERS = 4;
/** Номер части в карте — двумя половинками (half float точен до 2048). */
const ID_SPLIT = 1024;
/** Мельче этого зума тени на соседях не видны — карту не строим. */
export const SUN_SHADOW_ZOOM = 14;
/** К этому зуму тени на соседях — полной насыщенности; от SUN_SHADOW_ZOOM проявляются плавно (без скачка включения). */
export const SUN_SHADOW_FULL_ZOOM = 15.5;
/** Полуразмер карты, м: от и до — по охвату экрана. */
const R_MIN = 120, R_MAX = 2500;
/** Сдвиг точки выборки вдоль нормали, м — против «акне» на освещённых гранях. */
const NORMAL_BIAS = 0.25;
/** Вершин оболочки части в текстуре (больше — прореживаются: оболочка чуть внутри). */
export const HULL_POINTS = 32;
/** Частей в строке текстуры оболочек: по HULL_POINTS / 2 текселей (две точки в текселе). */
const HULLS_PER_ROW = 64;

export const SUN_SHADOW = {
  /** 0 — нет карты, 1 — граница тени из карты (запасной режим), 2 — карта только для градиента (объёмы). */
  on: { value: 0 },
  /** Насыщенность и градиент — те же, что у теней на земле (CONTRAST). */
  shadow: { value: 0.65 }, grad: { value: 0 }, gradLen: { value: 1 },
  /** Доля проявления по зуму (0 на SUN_SHADOW_ZOOM, 1 на SUN_SHADOW_FULL_ZOOM). */
  fade: { value: 1 },
  /** Слои карты: глубина и (высота части над землёй, высота поверхности, номер части — старшая и младшая половины). */
  maps: Array.from({ length: SUN_LAYERS }, () => ({ value: null as THREE.Texture | null })),
  infos: Array.from({ length: SUN_LAYERS }, () => ({ value: null as THREE.Texture | null })),
  /** Выпуклые оболочки заслоняющих частей (в плане, метры кадра карты) — по номеру части из info.b. */
  hulls: { value: null as THREE.Texture | null },
  /** Матрица текущей группы: локальные метры группы → метры кадра карты (для оболочек). */
  frame: { value: new THREE.Matrix4() },
  /** Матрица текущей группы: локальные метры группы → клип карты. */
  matrix: { value: new THREE.Matrix4() },
  texel: { value: 1 / SUN_MAP_SIZE },
};

export class SunShadow {
  readonly targets = Array.from({ length: SUN_LAYERS }, () => new THREE.WebGLRenderTarget(SUN_MAP_SIZE, SUN_MAP_SIZE, {
    type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    depthTexture: new THREE.DepthTexture(SUN_MAP_SIZE, SUN_MAP_SIZE, THREE.UnsignedShortType),
    depthBuffer: true,
  }));
  private readonly camera = new THREE.Camera();
  private static readonly VERTEX = `attribute float shadeTop; attribute float shadeObj; uniform float hullBase; varying float vTop; varying float vZ; varying float vObj;
      void main() { vTop = shadeTop; vZ = position.z; vObj = hullBase + shadeObj; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  private static readonly OUT = `float id = floor(vObj + 0.5); gl_FragColor = vec4(vTop, vZ, floor(id / ${ID_SPLIT}.0), mod(id, ${ID_SPLIT}.0));`;
  private readonly material = new THREE.ShaderMaterial({
    uniforms: { hullBase: { value: 0 } },
    vertexShader: SunShadow.VERTEX,
    fragmentShader: `varying float vTop; varying float vZ; varying float vObj; void main() { ${SunShadow.OUT} }`,
    side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4,
  });
  /** Следующий слой: всё, что не дальше предыдущего, отбрасывается. */
  private readonly peel = new THREE.ShaderMaterial({
    uniforms: { hullBase: { value: 0 }, prev: { value: null as THREE.Texture | null } },
    vertexShader: SunShadow.VERTEX,
    fragmentShader: `uniform sampler2D prev; varying float vTop; varying float vZ; varying float vObj;
      void main() {
        if (gl_FragCoord.z <= texelFetch(prev, ivec2(gl_FragCoord.xy), 0).r + 1e-4) discard;
        ${SunShadow.OUT}
      }`,
    side: THREE.DoubleSide,
  });
  /** Меркатор → клип карты. */
  readonly light = new THREE.Matrix4();
  /** Меркатор → метры кадра карты (план: x — восток, y — север). */
  readonly toFrame = new THREE.Matrix4();
  private hullTex?: THREE.DataTexture;
  radius = 0;

  /** Свет и охват по матрице кадра (меркатор → клип) и масштабу метров у центра. */
  fit(main: THREE.Matrix4, metersToMerc: number, anchor: THREE.Vector3, groundM = 0): boolean {
    const gz = groundM * metersToMerc;
    const inv = main.clone().invert();
    const ground = (x: number, y: number) => {
      const a = new THREE.Vector4(x, y, -1, 1).applyMatrix4(inv), b = new THREE.Vector4(x, y, 1, 1).applyMatrix4(inv);
      a.divideScalar(a.w); b.divideScalar(b.w);
      if (Math.abs(b.z - a.z) < 1e-12) return undefined;
      const t = (gz - a.z) / (b.z - a.z);
      if (t < 0) return undefined;
      return new THREE.Vector2(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
    };
    const c = ground(0, -0.2);
    if (!c) return false;
    let r = 0;
    for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 1]]) {
      const p = ground(x, y);
      r = Math.max(r, p ? p.distanceTo(c) / metersToMerc : R_MAX);
    }
    // Охват — ступенями (×1.25): при плавном зуме тексели не «плывут» каждый кадр
    this.radius = Math.min(R_MAX, Math.max(R_MIN, R_MIN * 1.25 ** Math.ceil(Math.log(Math.max(r, R_MIN) / R_MIN) / Math.log(1.25))));
    const s = metersToMerc, R = this.radius, D = 1000;
    const toLocal = new THREE.Matrix4().makeTranslation(c.x, c.y, gz).scale(new THREE.Vector3(s, -s, s)).invert();
    const view = new THREE.Matrix4().lookAt(SUN.clone().multiplyScalar(D), new THREE.Vector3(), new THREE.Vector3(0, 0, 1));
    view.setPosition(SUN.clone().multiplyScalar(D));
    view.invert();
    const ortho = new THREE.Matrix4().makeOrthographic(-R, R, R, -R, 1, 2 * D);
    this.light.copy(ortho).multiply(view).multiply(toLocal);
    this.toFrame.copy(toLocal);
    // Сетка текселей привязана к неподвижной точке мира — при панорамировании край тени не мерцает
    const a = anchor.clone().applyMatrix4(this.light), texel = 2 / SUN_MAP_SIZE;
    this.light.premultiply(new THREE.Matrix4().makeTranslation(Math.round(a.x / texel) * texel - a.x, Math.round(a.y / texel) * texel - a.y, 0));
    return true;
  }

  /**
   * occluders — сетки с атрибутами shadeTop (высота части над землёй) и shadeObj (номер части в группе), в локальных
   * метрах своей группы; hulls — оболочки её частей по HULL_POINTS точек (x, y) там же.
   */
  render(renderer: THREE.WebGLRenderer, occluders: { mesh: THREE.Mesh; model: THREE.Matrix4; hulls: Float32Array }[]) {
    // Оболочки всех групп — в метры кадра карты, одной текстурой; номер части — сквозной
    const total = occluders.reduce((n, o) => n + o.hulls.length / (HULL_POINTS * 2), 0);
    const rows = Math.max(1, Math.ceil(total / HULLS_PER_ROW)), width = HULLS_PER_ROW * HULL_POINTS / 2;
    if (!this.hullTex || this.hullTex.image.height < rows) {
      this.hullTex?.dispose();
      this.hullTex = new THREE.DataTexture(new Float32Array(width * Math.max(rows, 64) * 4), width, Math.max(rows, 64), THREE.RGBAFormat, THREE.FloatType);
    }
    const data = this.hullTex.image.data as Float32Array, at = new THREE.Vector3();
    const bases: number[] = [];
    let id = 0;
    for (const o of occluders) {
      bases.push(id);
      const m = this.toFrame.clone().multiply(o.model);
      for (let i = 0; i < o.hulls.length; i += 2) {
        at.set(o.hulls[i], o.hulls[i + 1], 0).applyMatrix4(m);
        const obj = id + Math.floor(i / (HULL_POINTS * 2)), pt = (i / 2) % HULL_POINTS;
        const row = Math.floor(obj / HULLS_PER_ROW), col = (obj % HULLS_PER_ROW) * HULL_POINTS / 2 + (pt >> 1);
        const k = (row * width + col) * 4 + (pt & 1) * 2;
        data[k] = at.x; data[k + 1] = at.y;
      }
      id += o.hulls.length / (HULL_POINTS * 2);
    }
    this.hullTex.needsUpdate = true;
    SUN_SHADOW.hulls.value = this.hullTex;
    const gl = renderer.getContext();
    // MapLibre сужает depthRange под свои слои — карте нужен полный
    const range = gl.getParameter(gl.DEPTH_RANGE) as Float32Array;
    renderer.resetState();
    gl.depthRange(0, 1);
    renderer.setClearColor(0x000000, 0);
    this.targets.forEach((target, layer) => {
      renderer.setRenderTarget(target);
      gl.depthRange(0, 1);
      renderer.clear(true, true, false);
      const m = layer ? this.peel : this.material;
      if (layer) this.peel.uniforms.prev.value = this.targets[layer - 1].depthTexture;
      occluders.forEach(({ mesh, model }, i) => {
        this.camera.projectionMatrix.copy(this.light).multiply(model);
        m.uniforms.hullBase.value = bases[i];
        mesh.material = m;
        renderer.render(mesh, this.camera);
      });
    });
    renderer.setRenderTarget(null);
    gl.depthRange(range[0], range[1]);
    renderer.resetState();
    this.targets.forEach((t, i) => { SUN_SHADOW.maps[i].value = t.depthTexture; SUN_SHADOW.infos[i].value = t.texture; });
  }
}

/**
 * Встраивает карту в Lambert-материал: гасит прямой солнечный свет на долю v — насыщенность тени, ослабленную
 * градиентом: f = (высота заслоняющей поверхности − высота точки) / высота её объекта над землёй — доля полной длины
 * тени, как у теней на земле. unlit — грань внутри теневых объёмов (в тени наверняка); иначе в режиме 1 тень —
 * по глубине карты.
 */
export function sunShadowShader(shader: THREE.WebGLProgramParametersWithUniforms, unlit = false) {
  shader.uniforms.sunOn = SUN_SHADOW.on;
  SUN_SHADOW.maps.forEach((u, i) => { shader.uniforms[`sunMap${i}`] = u; shader.uniforms[`sunInfo${i}`] = SUN_SHADOW.infos[i]; });
  shader.uniforms.sunMatrix = SUN_SHADOW.matrix;
  shader.uniforms.sunTexel = SUN_SHADOW.texel;
  shader.uniforms.shadeShadow = SUN_SHADOW.shadow;
  shader.uniforms.shadeGrad = SUN_SHADOW.grad;
  shader.uniforms.shadeGradLen = SUN_SHADOW.gradLen;
  shader.uniforms.sunFade = SUN_SHADOW.fade;
  shader.uniforms.sunHulls = SUN_SHADOW.hulls;
  shader.uniforms.sunFrame = SUN_SHADOW.frame;
  const sun = `vec3(${SUN.x.toFixed(5)}, ${SUN.y.toFixed(5)}, ${SUN.z.toFixed(5)})`;
  // Тень насыщенности v — как на земле: итоговый цвет грани × (1 − v), после тонмаппинга и перевода в sRGB (на
  // земле затемняется готовая карта; до тонмаппинга пересвеченная крыша почти не темнела, до sRGB — 0.35 давало 0.63). Только у граней под солнцем (w — доля прямого
  // света): обращённые от солнца уже в своей тени, повторно не темнеют. Гасить одно солнце мало: у крыш сильный
  // рассеянный свет неба, и тень на них почти пропадала рядом с тёмной на земле
  const shade = (v: string) => `{ float w = clamp(4.0 * dot(reflectedLight.directDiffuse, vec3(1.0))
        / max(dot(reflectedLight.directDiffuse + reflectedLight.indirectDiffuse, vec3(1.0)), 1e-4), 0.0, 1.0);
      sunShadeMul = 1.0 - (${v}) * w * sunFade; }`;
  shader.vertexShader = 'uniform mat4 sunMatrix;\nuniform mat4 sunFrame;\nvarying vec4 vSunPos;\nvarying float vSunZ;\nvarying vec2 vSunXY;\nvarying vec2 vSunFacade;\n' + shader.vertexShader.replace('#include <begin_vertex>',
    `#include <begin_vertex>
  { vec3 n = normalize(normal);
    vSunFacade = vec2(dot(n, ${sun}), 1.0 - smoothstep(0.05, 0.35, abs(n.z)));
    n *= sign(vSunFacade.x + 1e-6);
    vSunPos = sunMatrix * vec4(position + n * ${NORMAL_BIAS.toFixed(2)}, 1.0); vSunZ = position.z; vSunXY = (sunFrame * vec4(position, 1.0)).xy; }`);
  shader.fragmentShader = `uniform float sunOn; uniform float sunTexel;
    ${Array.from({ length: SUN_LAYERS }, (_, i) => `uniform sampler2D sunMap${i}; uniform sampler2D sunInfo${i};`).join(' ')}
    uniform float shadeShadow; uniform float shadeGrad; uniform float shadeGradLen; uniform float sunFade;
    uniform sampler2D sunHulls; varying vec2 vSunXY;
    varying vec2 vSunFacade;
    varying vec4 vSunPos; varying float vSunZ;
    // Расстояние в плане от точки до выпуклой оболочки части obj (внутри — 0), как distToHull у теней на земле
    float hullDist(float obj, vec2 q) {
      ivec2 base = ivec2(int(mod(obj, ${HULLS_PER_ROW}.0)) * ${HULL_POINTS / 2}, int(obj / ${HULLS_PER_ROW}.0));
      float best = 1e20; bool inside = true;
      vec2 first = vec2(0.0), prev = vec2(0.0);
      for (int i = 0; i < ${HULL_POINTS / 2}; i++) {
        vec4 t = texelFetch(sunHulls, base + ivec2(i, 0), 0);
        for (int j = 0; j < 2; j++) {
          vec2 c = j == 0 ? t.xy : t.zw;
          if (i == 0 && j == 0) { first = c; prev = c; continue; }
          vec2 e = c - prev, d = q - prev;
          float l2 = dot(e, e);
          if (e.x * d.y - e.y * d.x < 0.0) inside = false;
          vec2 r = d - e * (l2 > 0.0 ? clamp(dot(d, e) / l2, 0.0, 1.0) : 0.0);
          best = min(best, dot(r, r));
          prev = c;
        }
      }
      vec2 e = first - prev, d = q - prev;
      float l2 = dot(e, e);
      if (e.x * d.y - e.y * d.x < 0.0) inside = false;
      vec2 r = d - e * (l2 > 0.0 ? clamp(dot(d, e) / l2, 0.0, 1.0) : 0.0);
      best = min(best, dot(r, r));
      return inside ? 0.0 : sqrt(best);
    }
    // Доля полной длины тени части, как у теней на земле: min(подъём луча до её теневой стороны, расстояние до её
    // оболочки в плане / наклон луча) / высота части; нет части (или она за точкой) — 1e9
    float layerF(vec4 o, float depth, float pz) {
      // Допуск ~1 м: точка выборки сдвинута к солнцу, а у подножия заслоняющего луч входит в его теневую стену на
      // сантиметры выше точки — без допуска стена оказывалась «за точкой», и по стыку шла светлая полоса
      // Заслоняющее — выше точки (луч к солнцу идёт вверх): иначе в допуск попадала своя теневая стена под краем
      // крыши, и по краю шла тёмная лесенка
      if (o.r < 0.1 || depth >= pz + ${(1 / 2000).toFixed(5)} || o.g < vSunZ) return 1e9;
      return min(max(o.g - vSunZ, 0.0), hullDist(o.b * ${ID_SPLIT}.0 + o.a, vSunXY) / ${(Math.hypot(SUN.x, SUN.y) / SUN.z).toFixed(5)}) / o.r;
    }
    float layersF(vec2 uv, float pz) {
      float f = 1e9;
      ${Array.from({ length: SUN_LAYERS }, (_, i) => `f = min(f, layerF(texture2D(sunInfo${i}, uv), texture2D(sunMap${i}, uv).r, pz));`).join(' ')}
      return f;
    }
    // Из заслоняющих частей перед точкой — та, чья тень темнее (меньшая доля длины). У конца тени луч идёт над самым
    // верхом заслоняющего, и в текселе карты его может не оказаться: тогда — соседние тексели, а нет и там — конец
    // длины (самая бледная), не полная тень: иначе по краю шли тёмные зубцы текселей
    float sunShade(vec3 p) {
      float f = layersF(p.xy, p.z);
      // Кольцами до 4 текселей: на крупных зумах край тени мелкой части (парапет мавзолея) шире текселя, и
      // с одним кольцом у края шли светлые зубцы
      for (int i = 0; i < 32 && f > 1e8; i++) {
        int d = i - (i / 8) * 8;
        vec2 o = vec2(d == 0 ? 1.0 : d == 1 ? -1.0 : d == 4 || d == 6 ? 1.0 : d == 5 || d == 7 ? -1.0 : 0.0,
                      d == 2 ? 1.0 : d == 3 ? -1.0 : d == 4 || d == 5 ? 1.0 : d == 6 || d == 7 ? -1.0 : 0.0);
        f = layersF(p.xy + o * float(i / 8 + 1) * sunTexel, p.z);
      }
      if (f > 1e8) f = shadeGradLen;
      return shadeShadow * (1.0 - shadeGrad * clamp(f / shadeGradLen, 0.0, 1.0));
    }\n` + shader.fragmentShader.replace('#include <colorspace_fragment>', `#include <colorspace_fragment>
      // Darken the ambient-only side of the facade slightly; roof shading keeps its original balance.
      float facadeFacing = gl_FrontFacing ? vSunFacade.x : -vSunFacade.x;
      float facadeShade = vSunFacade.y * (1.0 - smoothstep(0.0, 0.15, facadeFacing));
      gl_FragColor.rgb *= sunShadeMul * (1.0 - 0.10 * facadeShade);`)
    .replace('#include <aomap_fragment>', `
  float sunShadeMul = 1.0;
  {
    vec3 p = vSunPos.xyz / vSunPos.w * 0.5 + 0.5;
    bool inMap = sunOn > 0.5 && all(greaterThan(p, vec3(0.0))) && all(lessThan(p, vec3(1.0)));
    vec2 e = min(p.xy, 1.0 - p.xy);
    // К краю карты — плавно к тени без градиента
    float edge = inMap ? smoothstep(0.0, 0.05, min(e.x, e.y)) : 0.0;
    ${unlit ? `
    ${shade('mix(shadeShadow, sunShade(p), edge)')}` : `
    if (sunOn > 0.5 && sunOn < 1.5 && inMap) {
      float lit = 0.0;
      for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++)
        lit += p.z - 0.0001 <= texture2D(sunMap0, p.xy + vec2(float(i), float(j)) * sunTexel).r ? 1.0 : 0.0;
      ${shade('(1.0 - lit / 9.0) * edge * sunShade(p)')}
    }`}
  }
  #include <aomap_fragment>`);
}
