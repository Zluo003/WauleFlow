import { z } from "@wauleflow/nodes-scaffold/runtime";
import { modelSchema, type ModelDefinition } from "./modelGeometry";
import { createSceneObject, type SceneAsset, type SceneDocument, type SceneObject } from "./sceneDocument";
import { getTerrainHeight, worldSizeLimits } from "./terrainModel";

const coordinate = z.number().finite().min(-10000).max(10000);
const wallSideSchema = z.enum(["north", "south", "east", "west"]);
type WallSide = z.infer<typeof wallSideSchema>;
const colorHex = z.string().regex(/^#[\da-f]{6}$/i, "颜色必须是#rrggbb格式");

const openingSchema = z.strictObject({
  wall: wallSideSchema.describe("开洞所在墙面：north(-Z后墙)、south(+Z前墙)、east(+X右墙)、west(-X左墙)"),
  kind: z.enum(["door", "window", "arch", "passThrough"]).default("window").describe("door门洞、window窗洞、arch门廊洞、passThrough贯通洞口"),
  offset: z.number().finite().min(-40).max(40).default(0).describe("洞口中心沿墙面方向的偏移米（0居中；north/south沿+X为正，east/west沿+Z为正）"),
  width: z.number().finite().min(0.3).max(40).describe("洞口净宽米"),
  height: z.number().finite().min(0.3).max(24).describe("洞口净高米"),
  sillHeight: z.number().finite().min(0).max(20).optional().describe("洞口下沿离室内地板顶面高度米；door/arch/passThrough默认0，window默认0.9"),
  frame: z.boolean().default(true).describe("是否添加门框/窗框线脚"),
  mullions: z.number().int().min(0).max(4).optional().describe("窗洞内竖向窗棂条数（0到4），仅window有效，默认1"),
});

const platformSchema = z.strictObject({
  name: z.string().trim().min(1).max(40).optional(),
  x: z.number().finite().min(-40).max(40).describe("地台中心相对房间中心的X偏移米"),
  z: z.number().finite().min(-40).max(40).describe("地台中心相对房间中心的Z偏移米"),
  width: z.number().finite().min(0.4).max(60).describe("地台沿X宽度米"),
  depth: z.number().finite().min(0.4).max(60).describe("地台沿Z进深米"),
  height: z.number().finite().min(0.08).max(8).describe("地台高出室内地板的高度米"),
  stepsSide: wallSideSchema.optional().describe("在哪一侧生成实体台阶（north/south/east/west）"),
  stepCount: z.number().int().min(1).max(8).optional().describe("台阶级数，省略时按高度自动计算"),
});

const columnSchema = z.strictObject({
  name: z.string().trim().min(1).max(40).optional(),
  x: z.number().finite().min(-40).max(40).describe("立柱中心相对房间中心的X偏移米"),
  z: z.number().finite().min(-40).max(40).describe("立柱中心相对房间中心的Z偏移米"),
  shape: z.enum(["cylinder", "box"]).default("cylinder").describe("cylinder圆柱、box方柱"),
  radius: z.number().finite().min(0.06).max(3).optional().describe("圆柱半径米（默认0.22）"),
  width: z.number().finite().min(0.12).max(6).optional().describe("方柱X宽米（默认0.4）"),
  depth: z.number().finite().min(0.12).max(6).optional().describe("方柱Z深米（默认0.4）"),
  height: z.number().finite().min(0.5).max(30).optional().describe("柱高米，省略时撑满室内净高"),
  capital: z.boolean().default(true).describe("是否添加柱础与柱头"),
});

export const buildRoomShellSchema = z.strictObject({
  name: z.string().trim().min(1).max(120).default("空间壳体"),
  center: z.strictObject({ x: coordinate, z: coordinate }).default({ x: 0, z: 0 }).describe("房间地面中心世界XZ坐标（米）"),
  rotationY: z.number().finite().min(-360).max(360).default(0).describe("整个空间壳体绕Y轴旋转角度（度）"),
  heightY: coordinate.optional().describe("壳体底部世界Y（米），省略时自动采样center处地形高度"),
  width: z.number().finite().min(1.5).max(80).default(8).describe("室内净宽（沿局部X，米）"),
  depth: z.number().finite().min(1.5).max(80).default(6).describe("室内净深（沿局部Z，米）"),
  height: z.number().finite().min(2).max(30).default(3.4).describe("室内净高（从地板顶面到墙顶，米）"),
  wallThickness: z.number().finite().min(0.08).max(1.5).default(0.24).describe("墙体厚度（米）"),
  floor: z.boolean().default(true).describe("是否生成室内地板"),
  floorThickness: z.number().finite().min(0.04).max(0.6).default(0.12).describe("地板厚度（米）"),
  ceiling: z.boolean().default(false).describe("是否生成封顶天花板（默认false以便俯拍和采光，仰拍室内或需封顶时设true）"),
  walls: z.strictObject({
    north: z.boolean().optional().describe("-Z后墙（默认true）"),
    south: z.boolean().optional().describe("+Z前墙（旧版默认false，完整室内应设true，开放布景才设false）"),
    east: z.boolean().optional().describe("+X右墙（默认true）"),
    west: z.boolean().optional().describe("-X左墙（默认true）"),
  }).optional(),
  openings: z.array(openingSchema).max(24).optional().describe("真实穿透门洞与窗洞列表：按偏移、宽高、离地高精确分段切墙，不是贴面假块"),
  platforms: z.array(platformSchema).max(8).optional().describe("室内地台、讲台、舞台及配套台阶"),
  columns: z.array(columnSchema).max(24).optional().describe("室内立柱阵列"),
  colors: z.strictObject({
    wall: colorHex.optional(),
    floor: colorHex.optional(),
    ceiling: colorHex.optional(),
    trim: colorHex.optional(),
    accent: colorHex.optional(),
  }).optional(),
});

type BuildRoomShellArgs = z.output<typeof buildRoomShellSchema>;
type ModelPart = ModelDefinition["parts"][number];

const round3 = (value: number) => Math.round(value * 1000) / 1000;
const round2 = (value: number) => Math.round(value * 100) / 100;
const wallLabels: Record<WallSide, string> = { north: "北墙", south: "南墙", east: "东墙", west: "西墙" };
const maxShellParts = 120;

function makeBox(name: string, color: string, x: number, y: number, z: number, sx: number, sy: number, sz: number, roughness = 0.82): ModelPart {
  return {
    name: name.slice(0, 80),
    shape: "box",
    position: { x: round3(x), y: round3(y), z: round3(z) },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: round3(Math.max(0.01, sx)), y: round3(Math.max(0.01, sy)), z: round3(Math.max(0.01, sz)) },
    color,
    roughness,
  };
}

function makeCylinder(name: string, color: string, x: number, y: number, z: number, diameter: number, height: number, roughness = 0.78): ModelPart {
  return {
    name: name.slice(0, 80),
    shape: "cylinder",
    position: { x: round3(x), y: round3(y), z: round3(z) },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: round3(Math.max(0.02, diameter)), y: round3(Math.max(0.02, height)), z: round3(Math.max(0.02, diameter)) },
    color,
    roughness,
  };
}

type NormalizedOpening = {
  wall: WallSide;
  kind: "door" | "window" | "arch" | "passThrough";
  uStart: number;
  uEnd: number;
  vStart: number;
  vEnd: number;
  frame: boolean;
  mullions: number;
};

/** 构造参数化建筑白模壳体（含真实切洞墙体、地板/天花、地台/台阶与立柱），可直接交由 modelGeometry 导出 GLB。 */
export function createRoomShellObject(document: SceneDocument, raw: unknown) {
  const args: BuildRoomShellArgs = buildRoomShellSchema.parse(raw);
  const halfWorld = (document.terrain?.size ?? worldSizeLimits.default) / 2;
  const wallT = args.wallThickness;
  const outerHalfX = args.width / 2 + wallT;
  const outerHalfZ = args.depth / 2 + wallT;
  const rad = args.rotationY * Math.PI / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const extentX = cos * outerHalfX + sin * outerHalfZ;
  const extentZ = sin * outerHalfX + cos * outerHalfZ;
  if (Math.abs(args.center.x) + extentX > halfWorld || Math.abs(args.center.z) + extentZ > halfWorld) {
    throw new Error(`空间壳体范围超出当前世界边界（X/Z须在±${halfWorld}米内），请先调 editTerrain({worldSize}) 扩大世界边长（最大 ${worldSizeLimits.max} 米），或缩小尺寸/调整center`);
  }

  const wallEnabled: Record<WallSide, boolean> = {
    north: args.walls?.north ?? true,
    south: args.walls?.south ?? false,
    east: args.walls?.east ?? true,
    west: args.walls?.west ?? true,
  };
  const colors = {
    wall: args.colors?.wall ?? "#e4e6e9",
    floor: args.colors?.floor ?? "#cfd4da",
    ceiling: args.colors?.ceiling ?? "#eceef0",
    trim: args.colors?.trim ?? "#b4bbc5",
    accent: args.colors?.accent ?? "#c4cbd4",
  };

  const floorTop = args.floor ? args.floorThickness : 0;
  const wallTop = floorTop + args.height;
  const primaryParts: ModelPart[] = [];
  const trimParts: ModelPart[] = [];
  const mullionParts: ModelPart[] = [];

  if (args.floor) {
    primaryParts.push(makeBox("室内地板", colors.floor, 0, args.floorThickness / 2, 0, args.width, args.floorThickness, args.depth, 0.88));
  }
  if (args.ceiling) {
    const ceilT = 0.16;
    primaryParts.push(makeBox("天花板", colors.ceiling, 0, wallTop + ceilT / 2, 0, args.width + wallT * 2, ceilT, args.depth + wallT * 2, 0.85));
  }

  // 按墙面分组并校验洞口边界与重叠。
  const openingsByWall: Record<WallSide, NormalizedOpening[]> = { north: [], south: [], east: [], west: [] };
  for (const [index, opening] of (args.openings ?? []).entries()) {
    if (!wallEnabled[opening.wall]) {
      throw new Error(`第${index + 1}个洞口位于已关闭的${wallLabels[opening.wall]}，请先开启该墙面或移除该洞口`);
    }
    const clearSpan = opening.wall === "north" || opening.wall === "south" ? args.width : args.depth;
    const uStart = opening.offset - opening.width / 2;
    const uEnd = opening.offset + opening.width / 2;
    if (uStart < -clearSpan / 2 + 0.05 || uEnd > clearSpan / 2 - 0.05) {
      throw new Error(`第${index + 1}个洞口超出${wallLabels[opening.wall]}室内净宽（有效范围±${round2(clearSpan / 2 - 0.05)}米）`);
    }
    const sill = opening.sillHeight ?? (opening.kind === "window" ? Math.min(0.9, Math.max(0.2, args.height - opening.height - 0.2)) : 0);
    const vStart = floorTop + sill;
    const vEnd = vStart + opening.height;
    if (vEnd > wallTop - 0.05) {
      throw new Error(`第${index + 1}个洞口顶部（${round2(sill + opening.height)}米）超出室内净高（${args.height}米），请降低height或sillHeight`);
    }
    openingsByWall[opening.wall].push({
      wall: opening.wall,
      kind: opening.kind,
      uStart,
      uEnd,
      vStart,
      vEnd,
      frame: opening.frame,
      mullions: opening.kind === "window" ? (opening.mullions ?? 1) : 0,
    });
  }

  for (const side of ["north", "south", "east", "west"] as const) {
    if (!wallEnabled[side]) continue;
    const list = openingsByWall[side].sort((a, b) => a.uStart - b.uStart);
    for (let index = 1; index < list.length; index++) {
      if (list[index]!.uStart < list[index - 1]!.uEnd + 0.06) {
        throw new Error(`${wallLabels[side]}上相邻洞口水平重叠或间距小于0.06米，请调整offset或width`);
      }
    }
    const alongX = side === "north" || side === "south";
    // 南北墙向外延伸 wallT 包住转角；东西墙夹在净深内避免转角穿插。
    const spanMin = alongX ? -(args.width / 2 + wallT) : -args.depth / 2;
    const spanMax = alongX ? args.width / 2 + wallT : args.depth / 2;
    const fixedCoord = side === "north" ? -(args.depth / 2 + wallT / 2)
      : side === "south" ? args.depth / 2 + wallT / 2
      : side === "east" ? args.width / 2 + wallT / 2
      : -(args.width / 2 + wallT / 2);

    const addWallSegment = (target: ModelPart[], label: string, color: string, u0: number, u1: number, v0: number, v1: number, thickness = wallT, roughness = 0.82) => {
      const length = u1 - u0;
      const height = v1 - v0;
      if (length < 0.015 || height < 0.015) return;
      const uMid = (u0 + u1) / 2;
      const vMid = (v0 + v1) / 2;
      if (alongX) target.push(makeBox(label, color, uMid, vMid, fixedCoord, length, height, thickness, roughness));
      else target.push(makeBox(label, color, fixedCoord, vMid, uMid, thickness, height, length, roughness));
    };

    let cursor = spanMin;
    let segmentIndex = 1;
    for (const [openIndex, opening] of list.entries()) {
      if (opening.uStart - cursor > 0.015) {
        addWallSegment(primaryParts, `${wallLabels[side]}墙段${segmentIndex++}`, colors.wall, cursor, opening.uStart, 0, wallTop);
      }
      // 洞口下方墙裙（含地板厚度托底或窗下墙）
      if (opening.vStart > 0.015) {
        addWallSegment(primaryParts, `${wallLabels[side]}洞下墙${openIndex + 1}`, colors.wall, opening.uStart, opening.uEnd, 0, opening.vStart);
      }
      // 洞口上方过梁墙体
      if (wallTop - opening.vEnd > 0.015) {
        addWallSegment(primaryParts, `${wallLabels[side]}洞上梁${openIndex + 1}`, colors.wall, opening.uStart, opening.uEnd, opening.vEnd, wallTop);
      }
      if (opening.frame) {
        const frameT = Math.min(0.06, (opening.uEnd - opening.uStart) * 0.15, (opening.vEnd - opening.vStart) * 0.15);
        const frameD = wallT + 0.04;
        const kindName = opening.kind === "window" ? "窗框" : "门框";
        addWallSegment(trimParts, `${wallLabels[side]}${kindName}左${openIndex + 1}`, colors.trim, opening.uStart, opening.uStart + frameT, opening.vStart, opening.vEnd, frameD, 0.72);
        addWallSegment(trimParts, `${wallLabels[side]}${kindName}右${openIndex + 1}`, colors.trim, opening.uEnd - frameT, opening.uEnd, opening.vStart, opening.vEnd, frameD, 0.72);
        addWallSegment(trimParts, `${wallLabels[side]}${kindName}顶${openIndex + 1}`, colors.trim, opening.uStart, opening.uEnd, opening.vEnd - frameT, opening.vEnd, frameD, 0.72);
        if (opening.kind === "window") {
          addWallSegment(trimParts, `${wallLabels[side]}窗台${openIndex + 1}`, colors.trim, opening.uStart - 0.04, opening.uEnd + 0.04, opening.vStart, opening.vStart + frameT, wallT + 0.1, 0.72);
          for (let bar = 1; bar <= opening.mullions; bar++) {
            const uBar = opening.uStart + (opening.uEnd - opening.uStart) * bar / (opening.mullions + 1);
            addWallSegment(mullionParts, `${wallLabels[side]}窗棂${openIndex + 1}-${bar}`, colors.trim, uBar - 0.015, uBar + 0.015, opening.vStart + frameT, opening.vEnd - frameT, Math.min(0.05, wallT * 0.4), 0.7);
          }
        }
      }
      cursor = opening.uEnd;
    }
    if (spanMax - cursor > 0.015) {
      addWallSegment(primaryParts, `${wallLabels[side]}墙段${segmentIndex}`, colors.wall, cursor, spanMax, 0, wallTop);
    }
  }

  // 室内地台与实体台阶
  for (const [index, platform] of (args.platforms ?? []).entries()) {
    const label = platform.name || `地台${index + 1}`;
    primaryParts.push(makeBox(label, colors.accent, platform.x, floorTop + platform.height / 2, platform.z, platform.width, platform.height, platform.depth, 0.84));
    if (platform.stepsSide) {
      const steps = platform.stepCount ?? Math.max(2, Math.min(8, Math.round(platform.height / 0.18)));
      const tread = 0.32;
      const stepRise = platform.height / steps;
      const alongZ = platform.stepsSide === "north" || platform.stepsSide === "south";
      const dir = platform.stepsSide === "south" || platform.stepsSide === "east" ? 1 : -1;
      for (let step = 0; step < steps; step++) {
        // step=0 紧贴地台最高一级，step=steps-1 最外侧最低一级
        const h = platform.height - step * stepRise;
        const offset = tread * (step + 0.5);
        if (alongZ) {
          const z = platform.z + dir * (platform.depth / 2 + offset);
          primaryParts.push(makeBox(`${label}台阶${step + 1}`, colors.trim, platform.x, floorTop + h / 2, z, platform.width, h, tread, 0.82));
        } else {
          const x = platform.x + dir * (platform.width / 2 + offset);
          primaryParts.push(makeBox(`${label}台阶${step + 1}`, colors.trim, x, floorTop + h / 2, platform.z, tread, h, platform.depth, 0.82));
        }
      }
    }
  }

  // 室内立柱（可选柱础与柱头）
  for (const [index, column] of (args.columns ?? []).entries()) {
    const label = column.name || `立柱${index + 1}`;
    const h = column.height ?? args.height;
    if (column.shape === "box") {
      const w = column.width ?? 0.4;
      const d = column.depth ?? 0.4;
      primaryParts.push(makeBox(label, colors.accent, column.x, floorTop + h / 2, column.z, w, h, d, 0.78));
      if (column.capital && h >= 1.2) {
        trimParts.push(makeBox(`${label}柱础`, colors.trim, column.x, floorTop + 0.08, column.z, w + 0.12, 0.16, d + 0.12, 0.76));
        trimParts.push(makeBox(`${label}柱头`, colors.trim, column.x, floorTop + h - 0.08, column.z, w + 0.12, 0.16, d + 0.12, 0.76));
      }
    } else {
      const diameter = (column.radius ?? 0.22) * 2;
      primaryParts.push(makeCylinder(label, colors.accent, column.x, floorTop + h / 2, column.z, diameter, h, 0.78));
      if (column.capital && h >= 1.2) {
        trimParts.push(makeBox(`${label}柱础`, colors.trim, column.x, floorTop + 0.08, column.z, diameter + 0.12, 0.16, diameter + 0.12, 0.76));
        trimParts.push(makeBox(`${label}柱头`, colors.trim, column.x, floorTop + h - 0.08, column.z, diameter + 0.12, 0.16, diameter + 0.12, 0.76));
      }
    }
  }

  if (!primaryParts.length) {
    throw new Error("空间壳体至少需要开启一面墙、地板、天花板、地台或立柱中的一项");
  }
  if (primaryParts.length > maxShellParts) {
    throw new Error(`空间壳体主体部件达${primaryParts.length}个，超过单模型${maxShellParts}上限；请减少洞口/台阶/立柱数量或拆为多个壳体`);
  }

  // 优先保留全部主体墙洞结构，按余量纳入框线与窗棂，不突破单模型 120 部件上限。
  const parts: ModelPart[] = [...primaryParts];
  let trimOmitted = false;
  if (parts.length + trimParts.length <= maxShellParts) parts.push(...trimParts);
  else trimOmitted = trimParts.length > 0;
  if (parts.length + mullionParts.length <= maxShellParts) parts.push(...mullionParts);
  else trimOmitted ||= mullionParts.length > 0;

  const definition = modelSchema.parse({ name: args.name, parts });
  const groundY = args.heightY ?? getTerrainHeight(document.terrain, args.center.x, args.center.z);
  const asset: SceneAsset = {
    id: `roomShell${crypto.randomUUID()}`,
    name: args.name,
    category: "建筑",
    itemType: "建筑",
    kind: "model",
    model: definition,
    normalize: false,
    // 局部坐标已严格以房间中心为(0,*,0)、底部为y=0、米制1:1，锁定原点避免敞开一面墙时包围盒居中把房间拉偏。
    contentTransform: { offset: { x: 0, y: 0, z: 0 }, scale: 1 },
  };
  const object: SceneObject = createSceneObject(asset, { x: args.center.x, y: groundY, z: args.center.z });
  object.name = args.name;
  object.rotation = { x: 0, y: args.rotationY, z: 0 };
  object.height = groundY;
  // 建筑壳体按精确标高落位，关闭重力防止室内家具或门洞标高漂移。
  object.gravityEnabled = false;

  function worldPoint(x: number, z: number) {
    return { x: round3(args.center.x + x * Math.cos(rad) + z * Math.sin(rad)), z: round3(args.center.z - x * Math.sin(rad) + z * Math.cos(rad)) };
  }
  const halfWidth = args.width / 2, halfDepth = args.depth / 2;
  const interiorCorners = [worldPoint(-halfWidth, -halfDepth), worldPoint(halfWidth, -halfDepth), worldPoint(halfWidth, halfDepth), worldPoint(-halfWidth, halfDepth)];
  const openingCenters = (args.openings ?? []).map(({ wall, kind, offset }) => {
    const x = wall === "west" ? -outerHalfX + wallT / 2 : wall === "east" ? outerHalfX - wallT / 2 : offset;
    const z = wall === "north" ? -outerHalfZ + wallT / 2 : wall === "south" ? outerHalfZ - wallT / 2 : offset;
    return { wall, kind, ...worldPoint(x, z) };
  });
  const openSides = (["north", "south", "east", "west"] as const).filter(side => !wallEnabled[side]);
  return {
    object,
    asset,
    definition,
    summary: {
      id: object.id,
      assetId: asset.id,
      name: object.name,
      parts: parts.length,
      center: args.center,
      rotationY: args.rotationY,
      interiorSize: { width: args.width, depth: args.depth, height: args.height },
      floorTopY: round3(groundY + floorTop),
      ceilingY: round3(groundY + wallTop),
      interiorBounds: {
        minX: round2(Math.min(...interiorCorners.map(point => point.x))),
        maxX: round2(Math.max(...interiorCorners.map(point => point.x))),
        minZ: round2(Math.min(...interiorCorners.map(point => point.z))),
        maxZ: round2(Math.max(...interiorCorners.map(point => point.z))),
      },
      interiorCorners,
      openingCenters,
      walls: wallEnabled,
      openSides,
      openings: (args.openings ?? []).length,
      platforms: (args.platforms ?? []).length,
      columns: (args.columns ?? []).length,
      ...(trimOmitted ? { note: "为满足单模型120部件上限，已自动省略部分窗框/窗棂装饰，主体墙洞结构完整保留。" } : {}),
    },
  };
}
