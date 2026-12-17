import {
  BackSide, BufferGeometry, Color, DirectionalLight, DoubleSide, EdgesGeometry, Fog, FrontSide, Group,
  InstancedMesh, LineBasicMaterial, LineSegments, Material, Matrix4, Mesh, MeshStandardMaterial,
  Object3D, SkinnedMesh, Vector3,
} from "three";
import type { AmbientLight, HemisphereLight, Scene, Side, WebGLRenderer } from "three";
import { getAssetItemType } from "./assetMetadata";
import type { SceneObject } from "./sceneDocument";

/** 白模渲染风格：off=实景材质，pure=纯净白模，director=导演灰阶白模。 */
export type ClayRenderStyle = "off" | "pure" | "director";

/** 白模语义分级角色：决定导演灰阶模式下的明度阶梯与表面质感。 */
export type ClaySemanticRole = "ground" | "architecture" | "prop" | "heroActor" | "crowdActor" | "actorFeature" | "water" | "glass";

type ActiveClayStyle = Exclude<ClayRenderStyle, "off">;

type ClayMaterialSpec = {
  color: string;
  roughness: number;
  metalness: number;
  envMapIntensity: number;
  cavityStrength: number;
  ridgeStrength: number;
  rimStrength: number;
  edgeStrength: number;
  rimColor: string;
  cavityTint: string;
  transparent?: boolean;
  opacity?: number;
  polygonOffset?: boolean;
};

type ClayStudioLightingPreset = {
  background: string;
  fogColor: string;
  keyColor: string;
  keyIntensity: number;
  keyDirection: readonly [number, number, number];
  skyColor: string;
  groundColor: string;
  skyIntensity: number;
  ambientColor: string;
  ambientIntensity: number;
  rimColor: string;
  rimIntensity: number;
  rimDirection: readonly [number, number, number];
  fillColor: string;
  fillIntensity: number;
  fillDirection: readonly [number, number, number];
  environmentIntensity: number;
  exposure: number;
  edgeColor: string;
  edgeOpacity: number;
};

type ClayShaderUniforms = {
  clayCavityStrength: { value: number };
  clayRidgeStrength: { value: number };
  clayRimStrength: { value: number };
  clayEdgeStrength: { value: number };
  clayRimColor: { value: Color };
  clayCavityTint: { value: Color };
};

type ClayMaterialUserData = {
  fixedColor?: boolean;
  sceneObjectColor?: boolean;
  clayRole?: ClaySemanticRole;
  clayActorFeature?: boolean;
};

type ClayMaterialEntry = Material & {
  userData: ClayMaterialUserData;
  defines?: Record<string, unknown>;
  map?: unknown;
  alphaMap?: unknown;
  alphaTest?: number;
  color?: Color;
};

type EdgeCacheEntry = {
  geometry: EdgesGeometry;
  vertexCount: number;
  lastUsedFrame: number;
};

export type ClaySceneTargets = {
  scene: Scene;
  renderer: WebGLRenderer;
  sun: DirectionalLight;
  sky: HemisphereLight;
  ambient: AmbientLight;
  floor: Mesh;
  objectRoot: Group;
  getTerrainGroup: () => Group | undefined;
  getStaticBatchGroup: () => Object3D | undefined;
  getHiddenInClay: () => readonly (Object3D | undefined)[];
  resolveObjectById: (id: string) => SceneObject | undefined;
  getSceneSpan: () => number;
};

// ACT: 建筑几何微折痕的硬预算上限（单网格面数、缓存条目、每帧线段数与顶点数），避免高模 GLB 建边卡顿或显存膨胀；
// 超过预算的高模自动依赖片元级曲率折痕，保持视觉连续且帧率稳定。
const maxEdgeSourceTriangles = 6000;
const maxEdgeInstancedTriangles = 2800;
const maxEdgeCacheEntries = 96;
const maxEdgeIdleFrames = 120;
const maxEdgeOverlayInstances = 160;
const maxEdgeOverlayVertices = 90000;
const edgeCreaseThresholdDegrees = 28;
const clayShaderCacheKey = "wauleDirectorClayStudio1";

const groundNamePattern = /铺装|路面|地面|地板|地坪|广场|地砖|台阶基座|草坪/;
const architectureNamePattern = /墙|建筑|楼|屋|房|亭|阁|塔|桥|门楼|柱|廊|拱|顶|檐|台阶|围栏|城墙|影棚/;
const heroActorShape = "riggedPerson";
const crowdActorShapes = new Set(["person", "seatedPerson", "kneelingPerson"]);

const purePalette: Record<ClaySemanticRole, ClayMaterialSpec> = {
  ground: {
    color: "#dde2e8",
    roughness: 0.94,
    metalness: 0.01,
    envMapIntensity: 0.34,
    cavityStrength: 0.30,
    ridgeStrength: 0.08,
    rimStrength: 0.03,
    edgeStrength: 0.05,
    rimColor: "#eef4fc",
    cavityTint: "#bac6d6",
  },
  architecture: {
    color: "#eaecef",
    roughness: 0.87,
    metalness: 0.02,
    envMapIntensity: 0.42,
    cavityStrength: 0.42,
    ridgeStrength: 0.16,
    rimStrength: 0.12,
    edgeStrength: 0.18,
    rimColor: "#e6f0ff",
    cavityTint: "#b2c0d2",
    polygonOffset: true,
  },
  prop: {
    color: "#e2e6ec",
    roughness: 0.84,
    metalness: 0.02,
    envMapIntensity: 0.44,
    cavityStrength: 0.44,
    ridgeStrength: 0.18,
    rimStrength: 0.14,
    edgeStrength: 0.14,
    rimColor: "#e8f1ff",
    cavityTint: "#aebcc9",
  },
  heroActor: {
    color: "#f4f6f9",
    roughness: 0.78,
    metalness: 0.02,
    envMapIntensity: 0.48,
    cavityStrength: 0.44,
    ridgeStrength: 0.18,
    rimStrength: 0.22,
    edgeStrength: 0.08,
    rimColor: "#f7fbff",
    cavityTint: "#b9c5d4",
  },
  crowdActor: {
    color: "#dfe4ea",
    roughness: 0.83,
    metalness: 0.02,
    envMapIntensity: 0.44,
    cavityStrength: 0.40,
    ridgeStrength: 0.14,
    rimStrength: 0.14,
    edgeStrength: 0.08,
    rimColor: "#e8f0fc",
    cavityTint: "#b2bfce",
  },
  actorFeature: {
    color: "#2c323c",
    roughness: 0.72,
    metalness: 0.04,
    envMapIntensity: 0.35,
    cavityStrength: 0.20,
    ridgeStrength: 0.06,
    rimStrength: 0.05,
    edgeStrength: 0.04,
    rimColor: "#9eb2cc",
    cavityTint: "#1c222b",
  },
  water: {
    color: "#cdd9e5",
    roughness: 0.36,
    metalness: 0.05,
    envMapIntensity: 0.55,
    cavityStrength: 0.08,
    ridgeStrength: 0.05,
    rimStrength: 0.12,
    edgeStrength: 0.02,
    rimColor: "#e8f3ff",
    cavityTint: "#a6b9cc",
    transparent: true,
    opacity: 0.74,
  },
  glass: {
    color: "#d8e3ee",
    roughness: 0.28,
    metalness: 0.04,
    envMapIntensity: 0.62,
    cavityStrength: 0.06,
    ridgeStrength: 0.08,
    rimStrength: 0.18,
    edgeStrength: 0.06,
    rimColor: "#f0f7ff",
    cavityTint: "#b5c6d8",
    transparent: true,
    opacity: 0.34,
  },
};

const directorPalette: Record<ClaySemanticRole, ClayMaterialSpec> = {
  ground: {
    color: "#7f8894",
    roughness: 0.94,
    metalness: 0.01,
    envMapIntensity: 0.30,
    cavityStrength: 0.34,
    ridgeStrength: 0.08,
    rimStrength: 0.03,
    edgeStrength: 0.05,
    rimColor: "#cfdced",
    cavityTint: "#5f6a78",
  },
  architecture: {
    color: "#adb5c0",
    roughness: 0.88,
    metalness: 0.02,
    envMapIntensity: 0.36,
    cavityStrength: 0.46,
    ridgeStrength: 0.18,
    rimStrength: 0.13,
    edgeStrength: 0.20,
    rimColor: "#d9e8fc",
    cavityTint: "#7c8899",
    polygonOffset: true,
  },
  prop: {
    color: "#939ba7",
    roughness: 0.83,
    metalness: 0.03,
    envMapIntensity: 0.38,
    cavityStrength: 0.48,
    ridgeStrength: 0.20,
    rimStrength: 0.16,
    edgeStrength: 0.16,
    rimColor: "#dceaff",
    cavityTint: "#6c7787",
  },
  crowdActor: {
    color: "#c8cdd5",
    roughness: 0.80,
    metalness: 0.02,
    envMapIntensity: 0.42,
    cavityStrength: 0.42,
    ridgeStrength: 0.15,
    rimStrength: 0.20,
    edgeStrength: 0.08,
    rimColor: "#e6effc",
    cavityTint: "#97a3b3",
  },
  heroActor: {
    color: "#f6f2ea",
    roughness: 0.74,
    metalness: 0.02,
    envMapIntensity: 0.48,
    cavityStrength: 0.46,
    ridgeStrength: 0.20,
    rimStrength: 0.30,
    edgeStrength: 0.08,
    rimColor: "#fff8eb",
    cavityTint: "#b8bec8",
  },
  actorFeature: {
    color: "#222730",
    roughness: 0.68,
    metalness: 0.04,
    envMapIntensity: 0.32,
    cavityStrength: 0.20,
    ridgeStrength: 0.06,
    rimStrength: 0.06,
    edgeStrength: 0.04,
    rimColor: "#9ab0cc",
    cavityTint: "#161a21",
  },
  water: {
    color: "#6d7f91",
    roughness: 0.34,
    metalness: 0.06,
    envMapIntensity: 0.50,
    cavityStrength: 0.08,
    ridgeStrength: 0.05,
    rimStrength: 0.14,
    edgeStrength: 0.02,
    rimColor: "#cadcf0",
    cavityTint: "#4e5f70",
    transparent: true,
    opacity: 0.76,
  },
  glass: {
    color: "#b7c6d6",
    roughness: 0.26,
    metalness: 0.05,
    envMapIntensity: 0.58,
    cavityStrength: 0.06,
    ridgeStrength: 0.08,
    rimStrength: 0.20,
    edgeStrength: 0.06,
    rimColor: "#e6f2ff",
    cavityTint: "#8597aa",
    transparent: true,
    opacity: 0.32,
  },
};

export const clayStudioLightingPresets: Record<ActiveClayStyle, ClayStudioLightingPreset> = {
  pure: {
    background: "#e7ecf2",
    fogColor: "#e7ecf2",
    keyColor: "#fff7ec",
    keyIntensity: 2.35,
    keyDirection: [-0.52, 0.74, 0.43],
    skyColor: "#d4e3f6",
    groundColor: "#6d7582",
    skyIntensity: 1.32,
    ambientColor: "#edf2f9",
    ambientIntensity: 0.16,
    rimColor: "#dcebff",
    rimIntensity: 0.92,
    rimDirection: [0.58, 0.54, -0.61],
    fillColor: "#cfe0f5",
    fillIntensity: 0.44,
    fillDirection: [0.74, 0.34, 0.58],
    environmentIntensity: 0.40,
    exposure: 1.04,
    edgeColor: "#505a68",
    edgeOpacity: 0.13,
  },
  director: {
    background: "#cfd6e0",
    fogColor: "#cfd6e0",
    keyColor: "#fff5e6",
    keyIntensity: 2.55,
    keyDirection: [-0.50, 0.75, 0.43],
    skyColor: "#c8dcf4",
    groundColor: "#4b5260",
    skyIntensity: 1.24,
    ambientColor: "#e2eaf5",
    ambientIntensity: 0.14,
    rimColor: "#dcecff",
    rimIntensity: 1.16,
    rimDirection: [0.58, 0.52, -0.63],
    fillColor: "#c6daf2",
    fillIntensity: 0.42,
    fillDirection: [0.75, 0.32, 0.58],
    environmentIntensity: 0.34,
    exposure: 1.08,
    edgeColor: "#3b4452",
    edgeOpacity: 0.17,
  },
};

const clayFragmentUniformsGlsl = /* glsl */ `
uniform float clayCavityStrength;
uniform float clayRidgeStrength;
uniform float clayRimStrength;
uniform float clayEdgeStrength;
uniform vec3 clayRimColor;
uniform vec3 clayCavityTint;
`;

// 仅在片元着色器 #include <aomap_fragment> 后注入：完全不改动 vertexShader，
// 从而与 Three.js SkinnedMesh 骨骼蒙皮、InstancedMesh 实例矩阵、阴影与雾保持 100% 兼容。
const clayFragmentEnhancementGlsl = /* glsl */ `
#include <aomap_fragment>
{
	vec3 clayPosDx = dFdx( geometryPosition );
	vec3 clayPosDy = dFdy( geometryPosition );
	vec3 clayNormDx = dFdx( geometryNormal );
	vec3 clayNormDy = dFdy( geometryNormal );
	float clayPosLenX = max( length( clayPosDx ), 0.0002 );
	float clayPosLenY = max( length( clayPosDy ), 0.0002 );
	vec3 clayTanX = clayPosDx / clayPosLenX;
	vec3 clayTanY = clayPosDy / clayPosLenY;
	float clayCurvature = 0.5 * ( dot( clayNormDx, clayTanX ) + dot( clayNormDy, clayTanY ) );
	float clayViewDist = length( vViewPosition );
	float clayDistFade = 1.0 / ( 1.0 + 0.022 * clayViewDist );
	float clayNdotV = clamp( dot( geometryNormal, geometryViewDir ), 0.0, 1.0 );
	float clayGrazingGuard = smoothstep( 0.04, 0.24, clayNdotV );
	float claySignedCurv = clamp( clayCurvature * 1.45 * clayDistFade * clayGrazingGuard, -1.0, 1.0 );
	float clayValley = smoothstep( 0.04, 0.72, -claySignedCurv );
	float clayRidge = smoothstep( 0.06, 0.75, claySignedCurv );
	float clayNormDelta = ( length( clayNormDx ) + length( clayNormDy ) ) * 0.5;
	float clayHardEdge = smoothstep( 0.16, 0.62, clayNormDelta ) * clayDistFade * clayGrazingGuard;
	float clayAo = clamp( 1.0 - clayValley * clayCavityStrength - clayHardEdge * clayEdgeStrength * 0.55, 0.42, 1.0 );
	vec3 clayAoTint = mix( clayCavityTint, vec3( 1.0 ), clayAo );
	reflectedLight.indirectDiffuse *= clayAoTint;
	reflectedLight.directDiffuse *= mix( 1.0, clayAo, 0.35 );
	reflectedLight.indirectSpecular *= clayAo;
	float clayRidgeLift = clayRidge * clayRidgeStrength * ( 0.45 + 0.55 * clayNdotV );
	reflectedLight.directDiffuse += diffuseColor.rgb * clayRidgeLift * 0.26;
	reflectedLight.indirectDiffuse += diffuseColor.rgb * clayRidgeLift * 0.18;
	vec3 clayWorldNormal = normalize( inverseTransformDirection( geometryNormal, viewMatrix ) );
	float clayUpMask = smoothstep( -0.35, 0.55, clayWorldNormal.y );
	float clayRim = pow( max( 1.0 - clayNdotV, 0.0001 ), 2.75 ) * ( 0.32 + 0.68 * clayUpMask );
	totalEmissiveRadiance += clayRimColor * clayRim * clayRimStrength;
}
`;

/** 构建带屏幕空间曲率腔体暗部、棱角微提亮、硬边折痕与柔和轮廓光的棚拍黏土材质。 */
export function createClayStudioMaterial(spec: ClayMaterialSpec, side: Side = FrontSide): MeshStandardMaterial {
  const uniforms: ClayShaderUniforms = {
    clayCavityStrength: { value: spec.cavityStrength },
    clayRidgeStrength: { value: spec.ridgeStrength },
    clayRimStrength: { value: spec.rimStrength },
    clayEdgeStrength: { value: spec.edgeStrength },
    clayRimColor: { value: new Color(spec.rimColor) },
    clayCavityTint: { value: new Color(spec.cavityTint) },
  };
  const material = new MeshStandardMaterial({
    color: spec.color,
    roughness: spec.roughness,
    metalness: spec.metalness,
    envMapIntensity: spec.envMapIntensity,
    side,
    transparent: spec.transparent ?? false,
    opacity: spec.opacity ?? 1,
    depthWrite: spec.transparent ? false : true,
    polygonOffset: spec.polygonOffset ?? false,
    polygonOffsetFactor: spec.polygonOffset ? 0.5 : 0,
    polygonOffsetUnits: spec.polygonOffset ? 0.5 : 0,
  });
  material.customProgramCacheKey = () => clayShaderCacheKey;
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = clayFragmentUniformsGlsl + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace("#include <aomap_fragment>", clayFragmentEnhancementGlsl);
  };
  return material;
}

/** 按场景物体资产语义推断白模灰阶层级。 */
export function resolveClayRoleForObject(object: SceneObject): ClaySemanticRole {
  const asset = object.asset;
  if (asset.shape === heroActorShape) return "heroActor";
  if (asset.shape && crowdActorShapes.has(asset.shape)) return "crowdActor";
  if (asset.shape === "backdrop") return "architecture";
  if (asset.id.startsWith("brushPaving") || asset.shape === "plane" || asset.shape === "disc") return "ground";
  const itemType = getAssetItemType(asset);
  if (itemType === "人物") return "heroActor";
  if (itemType === "建筑" || itemType === "岩石") return "architecture";
  if (itemType === "构件") {
    if (groundNamePattern.test(asset.name) || groundNamePattern.test(object.name)) return "ground";
    return "architecture";
  }
  if (asset.category === "建筑") return "architecture";
  if (groundNamePattern.test(object.name) && !architectureNamePattern.test(object.name)) return "ground";
  return "prop";
}

function isRiggedPersonFeatureMaterial(mesh: Mesh, material: ClayMaterialEntry, index: number, total: number) {
  if (total < 2 || index === 0) return false;
  if (mesh.name !== "riggedPersonBody" && !(mesh instanceof SkinnedMesh)) return false;
  if (material.userData?.sceneObjectColor) return false;
  const color = material.color;
  if (!color) return false;
  // 骨骼人眼条与胸标为深炭色，识别后保留深石墨黏土以维持镜头中的人物朝向可读性。
  return color.r < 0.22 && color.g < 0.22 && color.b < 0.22;
}

/** 在物体加载完成后为其材质写入语义标签，确保静态合批与合并代理同样保留精准分级。 */
export function tagObjectClayMaterials(root: Object3D, object: SceneObject) {
  const baseRole = resolveClayRoleForObject(object);
  root.traverse(child => {
    if (!(child instanceof Mesh)) return;
    const isSkinned = child instanceof SkinnedMesh;
    const role: ClaySemanticRole = isSkinned && baseRole === "prop" ? "heroActor" : baseRole;
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    materials.forEach((raw, index) => {
      if (!raw) return;
      const entry = raw as ClayMaterialEntry;
      entry.userData ??= {};
      if (isRiggedPersonFeatureMaterial(child, entry, index, materials.length)) {
        entry.userData.clayRole = "actorFeature";
        entry.userData.clayActorFeature = true;
      } else {
        entry.userData.clayRole = role;
      }
    });
  });
}

function isGlassLikeMaterial(material: ClayMaterialEntry) {
  return material.transparent
    && material.opacity < 0.85
    && material.opacity > 0.02
    && !material.map
    && !material.alphaMap
    && !material.alphaTest;
}

function isClaySkippedMaterial(material: Material | undefined): boolean {
  if (!material || !material.visible) return true;
  const extra = material as ClayMaterialEntry;
  if (extra.userData?.fixedColor) return true;
  // 带镂空贴图（alphaMap / alphaTest）的叶片、栅栏跳过白模替换，防止退化为实心方块。
  if ((extra.alphaTest ?? 0) > 0 || !!extra.alphaMap) return true;
  // 纯贴花、发光晕或极低不透明度粒子片保持原样，不刷成实心块。
  if (extra.transparent && (extra.opacity <= 0.02 || !extra.depthWrite && !isGlassLikeMaterial(extra))) return true;
  // 含自定义 shader 的非标准材质（如特效 ShaderMaterial）跳过。
  return !(material instanceof MeshStandardMaterial) && material.onBeforeCompile !== Material.prototype.onBeforeCompile;
}

function getGeometryTriangleCount(geometry: BufferGeometry): number {
  const index = geometry.getIndex();
  if (index) return Math.floor(index.count / 3);
  const position = geometry.getAttribute("position");
  return position ? Math.floor(position.count / 3) : 0;
}

function normalizeDirection(direction: readonly [number, number, number], target: Vector3) {
  return target.set(direction[0], direction[1], direction[2]).normalize();
}

export function createClayRenderController(targets: ClaySceneTargets) {
  let style: ClayRenderStyle = "off";
  let edgeCreaseEnabled = true;
  let frameSerial = 0;

  // 材质缓存：按 style + role + side 懒创建并复用，整套材质共享 1 份 GLSL Program。
  const materialCache = new Map<string, MeshStandardMaterial>();
  // 多材质数组缓存：按 style 分槽，避免不同白模风格间串用。
  const arrayCaches: Record<ActiveClayStyle, WeakMap<Material[], Material[]>> = {
    pure: new WeakMap(),
    director: new WeakMap(),
  };

  // 白模棚拍专属补充光源：背光轮廓光 + 柔和冷色侧补光（均不投阴影，零 shadow map 开销）。
  const studioLights = new Group();
  studioLights.name = "clayStudioLights";
  studioLights.visible = false;
  const rimLight = new DirectionalLight("#dcebff", 0.92);
  rimLight.castShadow = false;
  const fillLight = new DirectionalLight("#cfe0f5", 0.44);
  fillLight.castShadow = false;
  studioLights.add(rimLight, rimLight.target, fillLight, fillLight.target);
  targets.scene.add(studioLights);

  // 建筑边缘微折痕辅助层：独立于原场景树，仅在白模渲染回调期间临时显示，不干扰拾取与碰撞。
  const edgeOverlayGroup = new Group();
  edgeOverlayGroup.name = "clayEdgeOverlay";
  edgeOverlayGroup.visible = false;
  targets.scene.add(edgeOverlayGroup);
  const edgeMaterial = new LineBasicMaterial({
    color: "#505a68",
    transparent: true,
    opacity: 0.13,
    depthWrite: false,
  });
  const edgeGeometryCache = new Map<BufferGeometry, EdgeCacheEntry>();
  const edgeSegmentPool: LineSegments[] = [];
  const emptyEdgeGeometry = new BufferGeometry();

  // 预分配复用对象，避免每帧白模渲染前后产生 GC 压力。
  const studioBackground = new Color();
  const studioFog = new Fog("#e7ecf2", 55, 220);
  const savedSunColor = new Color();
  const savedSunPosition = new Vector3();
  const savedSunTarget = new Vector3();
  const savedSkyColor = new Color();
  const savedGroundColor = new Color();
  const savedAmbientColor = new Color();
  const tempDirection = new Vector3();
  const tempInstanceMatrix = new Matrix4();
  const tempWorldMatrix = new Matrix4();

  function getClayMaterial(activeStyle: ActiveClayStyle, role: ClaySemanticRole, side: Side = FrontSide): MeshStandardMaterial {
    const normalizedSide: Side = side === DoubleSide ? DoubleSide : side === BackSide ? BackSide : FrontSide;
    const key = `${activeStyle}:${role}:${normalizedSide}`;
    let material = materialCache.get(key);
    if (!material) {
      const palette = activeStyle === "director" ? directorPalette : purePalette;
      material = createClayStudioMaterial(palette[role], normalizedSide);
      materialCache.set(key, material);
    }
    return material;
  }

  function resolveTerrainRole(mesh: Mesh): ClaySemanticRole {
    if (mesh.name === "terrainGround") return "ground";
    if (mesh.name === "terrainWater") return "water";
    if (mesh.name === "terrainPebbles") return "architecture";
    return "prop";
  }

  function resolveFallbackRole(mesh: Mesh, material: ClayMaterialEntry, inheritedRole?: ClaySemanticRole): ClaySemanticRole {
    if (material.userData?.clayRole) return material.userData.clayRole;
    if (isGlassLikeMaterial(material)) return "glass";
    if (mesh instanceof SkinnedMesh) return "heroActor";
    if (inheritedRole) return inheritedRole;
    for (let node: Object3D | null = mesh; node && node !== targets.objectRoot; node = node.parent) {
      const id = node.userData?.sceneObjectId;
      if (typeof id === "string" && id) {
        const sceneObject = targets.resolveObjectById(id);
        if (sceneObject) return resolveClayRoleForObject(sceneObject);
      }
    }
    return "prop";
  }

  function resolveMaterialReplacement(activeStyle: ActiveClayStyle, mesh: Mesh, raw: Material, inheritedRole?: ClaySemanticRole): Material {
    if (isClaySkippedMaterial(raw)) return raw;
    const entry = raw as ClayMaterialEntry;
    const role: ClaySemanticRole = entry.userData?.clayActorFeature
      ? "actorFeature"
      : isGlassLikeMaterial(entry)
        ? "glass"
        : resolveFallbackRole(mesh, entry, inheritedRole);
    return getClayMaterial(activeStyle, role, raw.side);
  }

  function evictEdgeEntry(sourceGeometry: BufferGeometry) {
    const entry = edgeGeometryCache.get(sourceGeometry);
    if (!entry) return;
    for (const segment of edgeSegmentPool) {
      if (segment.geometry === entry.geometry) {
        segment.visible = false;
        segment.geometry = emptyEdgeGeometry;
      }
    }
    entry.geometry.dispose();
    edgeGeometryCache.delete(sourceGeometry);
  }

  function getCachedEdges(geometry: BufferGeometry, maxTriangles: number): EdgeCacheEntry | undefined {
    const existing = edgeGeometryCache.get(geometry);
    if (existing) {
      existing.lastUsedFrame = frameSerial;
      return existing;
    }
    const triangles = getGeometryTriangleCount(geometry);
    if (triangles <= 0 || triangles > maxTriangles) return undefined;
    if (edgeGeometryCache.size >= maxEdgeCacheEntries) {
      let oldestGeometry: BufferGeometry | undefined;
      let oldestFrame = Infinity;
      for (const [candidate, entry] of edgeGeometryCache) {
        if (entry.lastUsedFrame < oldestFrame) {
          oldestFrame = entry.lastUsedFrame;
          oldestGeometry = candidate;
        }
      }
      if (oldestGeometry) evictEdgeEntry(oldestGeometry);
    }
    const edges = new EdgesGeometry(geometry, edgeCreaseThresholdDegrees);
    const vertexCount = edges.getAttribute("position")?.count ?? 0;
    if (vertexCount <= 0) {
      edges.dispose();
      return undefined;
    }
    const entry: EdgeCacheEntry = { geometry: edges, vertexCount, lastUsedFrame: frameSerial };
    edgeGeometryCache.set(geometry, entry);
    return entry;
  }

  function pruneIdleEdgeCache() {
    for (const [sourceGeometry, entry] of edgeGeometryCache) {
      if (frameSerial - entry.lastUsedFrame > maxEdgeIdleFrames) evictEdgeEntry(sourceGeometry);
    }
  }

  function releaseObjectEdges(root: Object3D) {
    if (!edgeGeometryCache.size) return;
    root.traverse(child => {
      if (child instanceof Mesh && child.geometry instanceof BufferGeometry) {
        evictEdgeEntry(child.geometry);
      }
    });
  }

  function releaseEdgeCache() {
    for (const segment of edgeSegmentPool) {
      segment.visible = false;
      segment.geometry = emptyEdgeGeometry;
      segment.removeFromParent();
    }
    edgeSegmentPool.length = 0;
    for (const entry of edgeGeometryCache.values()) entry.geometry.dispose();
    edgeGeometryCache.clear();
    edgeOverlayGroup.visible = false;
  }

  function isArchitectureEdgeCandidate(mesh: Mesh, originalMaterial: Material | Material[], inheritedRole?: ClaySemanticRole) {
    if (mesh instanceof SkinnedMesh) return false;
    if (inheritedRole === "architecture") return true;
    const first = Array.isArray(originalMaterial) ? originalMaterial[0] : originalMaterial;
    const entry = first as ClayMaterialEntry | undefined;
    if (!entry) return false;
    if (entry.userData?.clayRole === "architecture") return true;
    if (entry.userData?.clayRole) return false;
    return resolveFallbackRole(mesh, entry) === "architecture";
  }

  function populateArchitectureEdges(activeStyle: ActiveClayStyle, candidates: Mesh[]) {
    const preset = clayStudioLightingPresets[activeStyle];
    edgeMaterial.color.set(preset.edgeColor);
    edgeMaterial.opacity = preset.edgeOpacity;
    let usedSegments = 0;
    let usedVertices = 0;

    const acquireSegment = (geometry: EdgesGeometry, worldMatrix: Matrix4) => {
      let segment = edgeSegmentPool[usedSegments];
      if (!segment) {
        segment = new LineSegments(geometry, edgeMaterial);
        segment.matrixAutoUpdate = false;
        segment.frustumCulled = false;
        segment.castShadow = false;
        segment.receiveShadow = false;
        edgeSegmentPool.push(segment);
        edgeOverlayGroup.add(segment);
      } else if (segment.geometry !== geometry) {
        segment.geometry = geometry;
      }
      segment.matrix.copy(worldMatrix);
      segment.matrixWorld.copy(worldMatrix);
      segment.visible = true;
      usedSegments++;
    };

    for (const mesh of candidates) {
      if (usedSegments >= maxEdgeOverlayInstances || usedVertices >= maxEdgeOverlayVertices) break;
      const sourceGeometry = mesh.geometry;
      if (!(sourceGeometry instanceof BufferGeometry)) continue;
      if (mesh instanceof InstancedMesh) {
        if (mesh.count <= 0) continue;
        const entry = getCachedEdges(sourceGeometry, maxEdgeInstancedTriangles);
        if (!entry) continue;
        mesh.updateWorldMatrix(true, false);
        for (let index = 0; index < mesh.count; index++) {
          if (usedSegments >= maxEdgeOverlayInstances || usedVertices + entry.vertexCount > maxEdgeOverlayVertices) break;
          mesh.getMatrixAt(index, tempInstanceMatrix);
          tempWorldMatrix.multiplyMatrices(mesh.matrixWorld, tempInstanceMatrix);
          acquireSegment(entry.geometry, tempWorldMatrix);
          usedVertices += entry.vertexCount;
        }
      } else {
        const entry = getCachedEdges(sourceGeometry, maxEdgeSourceTriangles);
        if (!entry || usedVertices + entry.vertexCount > maxEdgeOverlayVertices) continue;
        mesh.updateWorldMatrix(true, false);
        acquireSegment(entry.geometry, mesh.matrixWorld);
        usedVertices += entry.vertexCount;
      }
    }

    for (let index = usedSegments; index < edgeSegmentPool.length; index++) {
      edgeSegmentPool[index]!.visible = false;
    }
    pruneIdleEdgeCache();
    edgeOverlayGroup.visible = usedSegments > 0;
  }

  function withOverride(render: () => void) {
    if (style === "off") {
      render();
      return;
    }
    const activeStyle: ActiveClayStyle = style;
    frameSerial++;

    const { scene, renderer, sun, sky, ambient, floor, objectRoot } = targets;
    const preset = clayStudioLightingPresets[activeStyle];

    // 1. 完整快照当前实景光照、背景、雾、曝光与天气天体可见性，保证退出时 100% 精确还原。
    const savedBackground = scene.background;
    const savedFog = scene.fog;
    const savedEnvIntensity = scene.environmentIntensity;
    const savedExposure = renderer.toneMappingExposure;
    savedSunColor.copy(sun.color);
    const savedSunIntensity = sun.intensity;
    savedSunPosition.copy(sun.position);
    savedSunTarget.copy(sun.target.position);
    const savedSunNormalBias = sun.shadow.normalBias;
    const savedSunBias = sun.shadow.bias;
    savedSkyColor.copy(sky.color);
    savedGroundColor.copy(sky.groundColor);
    const savedSkyIntensity = sky.intensity;
    savedAmbientColor.copy(ambient.color);
    const savedAmbientIntensity = ambient.intensity;

    const hiddenTargets = targets.getHiddenInClay().filter((item): item is Object3D => !!item);
    const savedHiddenVisibility = hiddenTargets.map(item => item.visible);
    const savedMeshes: {
      mesh: Mesh;
      material: Material | Material[];
      customDepthMaterial?: Material | null;
      onBeforeRender?: Mesh["onBeforeRender"];
      replacedDepth: boolean;
      replacedHook: boolean;
    }[] = [];

    // 2. 从首个场景状态写入前即进入 try...finally，确保准备阶段、建边或渲染任一环节抛异常均可 100% 幂等还原实景状态。
    try {
      // 应用棚拍三点柔和光与中性无缝棚拍背景/景深雾。
      const shadowExtent = Math.max(35, Math.abs(sun.shadow.camera.right) || 35);
      const lightDistance = Math.min(sun.shadow.camera.far * 0.42, Math.max(26, shadowExtent * 0.85));
      const sceneSpan = Math.max(60, targets.getSceneSpan());

      studioBackground.set(preset.background);
      scene.background = studioBackground;
      studioFog.color.set(preset.fogColor);
      studioFog.near = Math.max(48, sceneSpan * 0.65);
      studioFog.far = Math.max(185, sceneSpan * 2.65);
      scene.fog = studioFog;
      scene.environmentIntensity = preset.environmentIntensity;
      renderer.toneMappingExposure = preset.exposure;

      sun.color.set(preset.keyColor);
      sun.intensity = preset.keyIntensity;
      normalizeDirection(preset.keyDirection, tempDirection).multiplyScalar(lightDistance);
      sun.position.copy(savedSunTarget).add(tempDirection);
      sun.target.position.copy(savedSunTarget);
      sun.shadow.normalBias = 0.035;
      sun.shadow.bias = -0.00015;
      sun.updateMatrixWorld();
      sun.target.updateMatrixWorld();

      sky.color.set(preset.skyColor);
      sky.groundColor.set(preset.groundColor);
      sky.intensity = preset.skyIntensity;
      ambient.color.set(preset.ambientColor);
      ambient.intensity = preset.ambientIntensity;

      rimLight.color.set(preset.rimColor);
      rimLight.intensity = preset.rimIntensity;
      normalizeDirection(preset.rimDirection, tempDirection).multiplyScalar(lightDistance);
      rimLight.position.copy(savedSunTarget).add(tempDirection);
      rimLight.target.position.copy(savedSunTarget);

      fillLight.color.set(preset.fillColor);
      fillLight.intensity = preset.fillIntensity;
      normalizeDirection(preset.fillDirection, tempDirection).multiplyScalar(lightDistance);
      fillLight.position.copy(savedSunTarget).add(tempDirection);
      fillLight.target.position.copy(savedSunTarget);

      studioLights.visible = true;
      studioLights.updateMatrixWorld(true);

      for (const item of hiddenTargets) item.visible = false;

      // 3. 覆盖地面、地形、场景物件及静态合批的材质，并记录还原栈。
      const edgeCandidates: Mesh[] = [];
      const arrayCache = arrayCaches[activeStyle];

      const overrideMesh = (mesh: Mesh, forcedRole?: ClaySemanticRole, collectEdges = true) => {
        if (mesh instanceof InstancedMesh && mesh.count === 0) return;
        const source = mesh.material;
        let replaced = false;
        let nextMaterial: Material | Material[] = source;

        if (forcedRole) {
          const side = Array.isArray(source) ? (source[0]?.side ?? FrontSide) : source.side;
          nextMaterial = getClayMaterial(activeStyle, forcedRole, side);
          replaced = nextMaterial !== source;
        } else if (Array.isArray(source)) {
          let cached = arrayCache.get(source);
          if (!cached) {
            cached = source.map(mat => resolveMaterialReplacement(activeStyle, mesh, mat));
            arrayCache.set(source, cached);
          }
          if (cached.some((mat, index) => mat !== source[index])) {
            nextMaterial = cached;
            replaced = true;
          }
        } else {
          const next = resolveMaterialReplacement(activeStyle, mesh, source);
          if (next !== source) {
            nextMaterial = next;
            replaced = true;
          }
        }

        if (!replaced) return;

        // 含有风摆自定义深度材质或 onBeforeRender 粗糙度回写钩子的网格，在白模下临时清空以防阴影脱节或污染共享材质。
        const replacedDepth = !!mesh.customDepthMaterial;
        const replacedHook = mesh.onBeforeRender !== Object3D.prototype.onBeforeRender;
        savedMeshes.push({
          mesh,
          material: source,
          customDepthMaterial: mesh.customDepthMaterial,
          onBeforeRender: mesh.onBeforeRender,
          replacedDepth,
          replacedHook,
        });
        mesh.material = nextMaterial;
        if (replacedDepth) mesh.customDepthMaterial = undefined;
        if (replacedHook) mesh.onBeforeRender = Object3D.prototype.onBeforeRender;

        if (collectEdges && edgeCreaseEnabled && isArchitectureEdgeCandidate(mesh, source, forcedRole)) {
          edgeCandidates.push(mesh);
        }
      };

      if (floor.visible) overrideMesh(floor, "ground", false);

      const terrainGroup = targets.getTerrainGroup();
      if (terrainGroup?.visible) {
        terrainGroup.traverseVisible(child => {
          if (!(child instanceof Mesh)) return;
          overrideMesh(child, resolveTerrainRole(child), false);
        });
      }

      const applyTree = (root: Object3D | undefined) => {
        if (!root) return;
        root.traverseVisible(child => {
          if (!(child instanceof Mesh)) return;
          overrideMesh(child, undefined, true);
        });
      };
      applyTree(objectRoot);
      applyTree(targets.getStaticBatchGroup());

      if (edgeCreaseEnabled && edgeCandidates.length) populateArchitectureEdges(activeStyle, edgeCandidates);
      else edgeOverlayGroup.visible = false;

      render();
    } finally {
      // 4. 严格按原值幂等恢复所有已覆盖网格材质、钩子、隐藏对象与实景光照参数。
      for (let index = savedMeshes.length - 1; index >= 0; index--) {
        const item = savedMeshes[index]!;
        item.mesh.material = item.material;
        if (item.replacedDepth) item.mesh.customDepthMaterial = item.customDepthMaterial ?? undefined;
        if (item.replacedHook && item.onBeforeRender) item.mesh.onBeforeRender = item.onBeforeRender;
      }
      for (const segment of edgeSegmentPool) segment.visible = false;
      edgeOverlayGroup.visible = false;
      studioLights.visible = false;
      hiddenTargets.forEach((item, index) => { item.visible = savedHiddenVisibility[index] ?? true; });
      scene.background = savedBackground;
      scene.fog = savedFog;
      scene.environmentIntensity = savedEnvIntensity;
      renderer.toneMappingExposure = savedExposure;
      sun.color.copy(savedSunColor);
      sun.intensity = savedSunIntensity;
      sun.position.copy(savedSunPosition);
      sun.target.position.copy(savedSunTarget);
      sun.shadow.normalBias = savedSunNormalBias;
      sun.shadow.bias = savedSunBias;
      sun.updateMatrixWorld();
      sun.target.updateMatrixWorld();
      sky.color.copy(savedSkyColor);
      sky.groundColor.copy(savedGroundColor);
      sky.intensity = savedSkyIntensity;
      ambient.color.copy(savedAmbientColor);
      ambient.intensity = savedAmbientIntensity;
    }
  }

  function setStyle(next: ClayRenderStyle) {
    if (style === next) return false;
    style = next;
    if (next === "off") releaseEdgeCache();
    return true;
  }

  function getStyle(): ClayRenderStyle {
    return style;
  }

  function setEdgeCreaseEnabled(enabled: boolean) {
    if (edgeCreaseEnabled === enabled) return false;
    edgeCreaseEnabled = enabled;
    if (!enabled) releaseEdgeCache();
    return true;
  }

  function isEdgeCreaseEnabled() {
    return edgeCreaseEnabled;
  }

  function dispose() {
    releaseEdgeCache();
    emptyEdgeGeometry.dispose();
    edgeMaterial.dispose();
    edgeOverlayGroup.removeFromParent();
    for (const material of materialCache.values()) material.dispose();
    materialCache.clear();
    rimLight.dispose();
    fillLight.dispose();
    studioLights.removeFromParent();
  }

  return {
    setStyle,
    getStyle,
    setEdgeCreaseEnabled,
    isEdgeCreaseEnabled,
    releaseObjectEdges,
    releaseEdgeCache,
    withOverride,
    dispose,
  };
}
