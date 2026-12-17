// 生成 Kiln 精简建模速查表，按运行时实际暴露的 helperNames 动态过滤，绝不输出不存在的 API。
import { kilnVersion } from "./kilnRuntime";

type HelperSpec = { name: string; sig: string };

type LineBuilder = (helperNames: ReadonlySet<string>) => string | undefined;

type CheatsheetSection = {
  title: string;
  builders: readonly LineBuilder[];
};

function presentLine(specs: readonly HelperSpec[]): LineBuilder {
  return helperNames => {
    const items = specs.filter(item => helperNames.has(item.name)).map(item => item.sig);
    return items.length > 0 ? `- ${items.join(" | ")}` : undefined;
  };
}

function variantLine(base: HelperSpec, variants: readonly string[]): LineBuilder {
  return helperNames => {
    if (!helperNames.has(base.name)) return undefined;
    const axes = variants.filter(name => helperNames.has(name));
    return `- ${base.sig}${axes.length ? ` (${axes.join("/")})` : ""}`;
  };
}

const sections: readonly CheatsheetSection[] = [
  {
    title: "节点装配（分组用 new THREE.Group()；rotation 角度制）",
    builders: [
      presentLine([
        { name: "createRoot", sig: "createRoot(name)" },
        { name: "createPart", sig: "createPart(n,geo,mat,{position?,rotation?:[xDeg,yDeg,zDeg],scale?,pivot?,parent?})" },
      ]),
      presentLine([
        { name: "createPivot", sig: "createPivot(n,pos?,p?)" },
        { name: "createInstance", sig: "createInstance(n,src,opts?)" },
        { name: "snapTo", sig: "snapTo(a,b,{axis?,overlap?})" },
        { name: "beamBetween", sig: "beamBetween(n,a,b,r,m,{segments?,parent?})" },
      ]),
      presentLine([
        { name: "arrayLinear", sig: "arrayLinear(pfx,s,n,off,p?)" },
        { name: "arrayRadial", sig: "arrayRadial(pfx,s,n,axis?,p?,c?)" },
        { name: "mirror", sig: "mirror(n,s,axis,p?)" },
      ]),
    ],
  },
  {
    title: "基础几何（中心在原点）",
    builders: [
      presentLine([
        { name: "boxGeo", sig: "boxGeo(w,h,d)" },
        { name: "planeGeo", sig: "planeGeo(w,h,wS?,hS?)" },
        { name: "sphereGeo", sig: "sphereGeo(r,wS=8,hS=6)" },
        { name: "torusGeo", sig: "torusGeo(r,tube,rS=8,tS=12)" },
      ]),
      variantLine({ name: "cylinderGeo", sig: "cylinderGeo(rT,rB,h,seg=8)" }, ["cylinderXGeo", "cylinderYGeo", "cylinderZGeo"]),
      variantLine({ name: "coneGeo", sig: "coneGeo(r,h,seg=8)" }, ["coneXGeo", "coneYGeo", "coneZGeo"]),
      variantLine({ name: "capsuleGeo", sig: "capsuleGeo(r,h,seg=6)" }, ["capsuleXGeo", "capsuleYGeo", "capsuleZGeo"]),
      presentLine([
        { name: "lathe", sig: "lathe(pts2d,seg=12)" },
        { name: "pipeAlongPath", sig: "pipeAlongPath(pts3d,r,{bendRadius?,closed?,tubularSegments?,radialSegments?})" },
      ]),
    ],
  },
  {
    title: "异步实体/布尔（async build await）",
    builders: [
      presentLine([
        { name: "roundedBoxGeo", sig: "await roundedBoxGeo(w,h,d,r,{style?,segments=12,smooth?})" },
        { name: "extrudeProfile", sig: "await extrudeProfile(pts2d,{depth,holes?,bevel?,segments?,axis?,center?})" },
      ]),
      presentLine([
        { name: "revolveProfile", sig: "await revolveProfile(pts2d,{segments?,angle?,bevel?,axis?})" },
        { name: "circleProfile", sig: "circleProfile(r,seg=24)" },
        { name: "boolUnion", sig: "await boolUnion(n,...parts)" },
        { name: "boolDiff", sig: "await boolDiff(n,body,...cutters)" },
      ]),
    ],
  },
  {
    title: "材质与灰阶（主 0xd8dce0 次 0x9ea5ae 深 0x555c66 玻 0x9bb7cc）",
    builders: [
      presentLine([
        { name: "gameMaterial", sig: "gameMaterial(color,{roughness=0.8,metalness=0,flatShading=true})" },
        { name: "glassMaterial", sig: "glassMaterial(color,{opacity=0.35,roughness=0.1})" },
        { name: "pbrMaterial", sig: "pbrMaterial({albedo?,roughness?,metalness?,doubleSided?})" },
      ]),
    ],
  },
  {
    title: "建筑/屋顶（传 parent 挂载；除 wallWithOpening 返 {root,...}）",
    builders: [
      presentLine([
        { name: "room", sig: "room(n,m,{width,depth,height,wallThickness?,openings?,parent?})" },
        { name: "wallWithOpening", sig: "wallWithOpening(n,m,{length,height,thickness,axis?,openings?,parent?})" },
      ]),
      presentLine([
        { name: "createStairs", sig: "createStairs(n,m,{steps?,totalRise,totalRun,width,axis?,parent?})" },
        { name: "createGableRoof", sig: "createGableRoof(n,m,{spanX,spanZ,rise?|pitchDegrees?,overhang?,ridgeAxis?,parent?})" },
        { name: "createGableShell", sig: "createGableShell(n,{wall,roof,floor?},{spanX,spanZ,wallHeight,rise?,openings?,parent?})" },
      ]),
      presentLine([
        { name: "fenceRun", sig: "fenceRun(n,{path,material,closed?,post?,rails?,parent?})" },
        { name: "createRoofPlanes", sig: "createRoofPlanes(n,m,opts)" },
        { name: "createGableEndPanel", sig: "createGableEndPanel(n,m,opts)" },
        { name: "createRoofSurfaceLayout", sig: "createRoofSurfaceLayout(n,m,opts)" },
      ]),
    ],
  },
  {
    title: "扫掠、形变与高阶构件（详见 kiln_discover）",
    builders: [
      presentLine([
        { name: "sweepProfile", sig: "sweepProfile(profile2d,path3d,{cap?,creaseAngle?})" },
        { name: "loftProfiles", sig: "loftProfiles(sections,{cap?})" },
        { name: "bend", sig: "bend(geo,opts)" },
        { name: "twist", sig: "twist(geo,opts)" },
        { name: "taper", sig: "taper(geo,opts)" },
        { name: "displace", sig: "displace(geo,fn,opts?)" },
      ]),
      presentLine([
        { name: "meshGeo", sig: "meshGeo(data)" },
        { name: "simplifyGeometry", sig: "await simplifyGeometry(geo,opts)" },
        { name: "implicitSurface", sig: "await implicitSurface(sample,{bounds,edgeLength})" },
        { name: "createVehicleFrame", sig: "createVehicleFrame(n,opts?)" },
        { name: "createWheelAssembly", sig: "createWheelAssembly(n,mats,opts)" },
        { name: "wingGeo", sig: "wingGeo(opts?)" },
        { name: "createWingPair", sig: "createWingPair(n,m,opts)" },
      ]),
    ],
  },
];

const exampleRequiredHelpers = ["createRoot", "createPart", "boxGeo", "cylinderGeo", "gameMaterial", "glassMaterial"] as const;

const exampleSnippet = [
  "const meta = { name: '凉亭' };",
  "function col(n,x,z,h,m,p,s=12){return createPart(n,cylinderGeo(0.09,0.09,h,s),m,{position:[x,0.2+h/2,z],parent:p});}",
  "function build() {",
  "  const root = createRoot('凉亭');",
  "  const dark=gameMaterial(0x555c66),main=gameMaterial(0xd8dce0),mid=gameMaterial(0x9ea5ae,{flatShading:false}),glass=glassMaterial(0x9bb7cc);",
  "  createPart('Base',boxGeo(4.2,0.2,3.2),dark,{position:[0,0.1,0],parent:root});",
  "  createPart('Wall',boxGeo(3.6,2.4,0.18),main,{position:[0,1.4,-1.2],parent:root});",
  "  const pts=[[-1.7,-1.2],[1.7,-1.2],[-1.7,1.2],[1.7,1.2]];",
  "  for(let i=0;i<pts.length;i++) col(`C${i}`,pts[i][0],pts[i][1],2.5,mid,root,16);",
  "  const roof=new THREE.Group(); roof.name='Roof'; root.add(roof);",
  "  createPart('Top',boxGeo(4.6,0.16,3.6),main,{position:[0,2.78,0],parent:roof});",
  "  createPart('Visor',boxGeo(4.4,0.06,0.55),dark,{position:[0,2.66,1.45],rotation:[14,0,0],parent:roof});",
  "  createPart('Glass',boxGeo(3.4,2.0,0.04),glass,{position:[0,1.2,1.2],parent:root});",
  "  return root;",
  "}",
].join("\n");

export function buildKilnCheatsheet(helperNames: ReadonlySet<string>): string {
  const lines: string[] = [
    `# Kiln ${kilnVersion} 速查表`,
    "按本表与 advertised schema 直接调 kiln_render；仅查生僻 helper 时用 kiln_discover。",
    "入口：`function build(){ const root=createRoot('名'); ... return root; }`（含 await 改 async，可加 `const meta={name:'名'}`）；+Y 上/米/底落 y=0。",
  ];

  for (const section of sections) {
    const rendered = section.builders
      .map(buildLine => buildLine(helperNames))
      .filter((line): line is string => Boolean(line));
    if (rendered.length === 0) continue;
    lines.push(`## ${section.title}`, ...rendered);
  }

  lines.push(
    "## 安全策略",
    "- <=64KiB/<=50000 tris；禁 import/export、while/switch/try/class、正则、动态反射、console/Object/JSON/Promise 与 I/O。",
    "- <=4层有界循环（单层<=512、总乘积<=32768）；支持浮点/常量算术步长、本地数组长度遍历、静态数组数值下标与本地 function 透传细分（1..64、内联 options）。",
  );

  if (exampleRequiredHelpers.every(name => helperNames.has(name))) {
    lines.push("## 白模范例", "```js", exampleSnippet, "```");
  }

  return lines.join("\n");
}
