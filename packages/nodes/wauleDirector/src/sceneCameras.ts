import { BoxGeometry, BufferGeometry, CircleGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide, Float32BufferAttribute, Group, Line, LineBasicMaterial, LineDashedMaterial, LineSegments, MathUtils, Matrix4, Mesh, MeshBasicMaterial, PerspectiveCamera, RingGeometry, SphereGeometry, Vector3 } from "three";
import type { Raycaster } from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { filmAspect, getCameraFov, maxPathPoints, sampleCameraTake } from "./cameraDocument";
import type { CameraFraming, CameraPose, CameraTake, SceneCamera } from "./cameraDocument";
import { performanceColor } from "./performanceOverlay";

/**
 * 正在编辑的机位在场景里要画的东西：take是选中镜头段（画它的运镜轨迹），draft是正在划的线，
 * ring是机位脚下地面上的点——在那里显示可拖动的圆圈，按住它拖出机位轨迹。
 */
export type EditedCameraPath = { take?: CameraTake; draft?: readonly { x: number; y: number; z: number }[]; ring?: { x: number; y: number; z: number }; drop?: number; aim?: { x: number; y: number; z: number }; anchors?: readonly { x: number; y: number; z: number }[]; activeAnchor?: number; anchorGrounds?: readonly number[]; floor?: readonly { x: number; y: number; z: number }[] };

export type CameraLabelItem = {
  id: string;
  name: string;
  color: string;
  x: number;
  y: number;
  active: boolean;
  live: boolean;
  focalLength: number;
};

export type CameraPlacementPreview = {
  position: { x: number; y: number; z: number };
  groundY: number;
  target: { x: number; y: number; z: number };
};

const pathSegments = 160;
// 视锥线：机位到画框四角4段、画框4段、画框上方标出“上”的小三角3段。
const frustumSegments = 11;
const worldUp = new Vector3(0, 1, 0);

export function createSceneCameras() {
  const root = new Group();
  root.name = "sceneCameras";
  root.visible = false;
  const bodyGeometry = new BoxGeometry(0.56, 0.34, 0.38);
  const topBoxGeometry = new BoxGeometry(0.22, 0.12, 0.24);
  const lensGeometry = new CylinderGeometry(0.15, 0.21, 0.26, 16);
  lensGeometry.rotateX(Math.PI / 2);
  const lampGeometry = new SphereGeometry(0.048, 12, 8);
  const footRingGeometry = new RingGeometry(0.14, 0.2, 24);
  footRingGeometry.rotateX(-Math.PI / 2);
  const lensMaterial = new MeshBasicMaterial({ color: "#eef4fb", toneMapped: false, fog: false });
  const topBoxMaterial = new MeshBasicMaterial({ color: "#2b323d", transparent: true, opacity: 0.92, toneMapped: false, fog: false });
  const standbyTint = new Color("#6e8bb5");
  type CameraEntry = {
    value: SceneCamera;
    base: Color;
    pivot: Group;
    icon: Group;
    body: MeshBasicMaterial;
    lamp: MeshBasicMaterial;
    frustum: LineSegments<BufferGeometry, LineBasicMaterial>;
    pole: Line<BufferGeometry, LineDashedMaterial>;
    foot: Mesh<RingGeometry, MeshBasicMaterial>;
    shape: string;
    focalLength: number;
  };
  const entries = new Map<string, CameraEntry>();
  const pathPoints = new Float32BufferAttribute(new Float32Array(Math.max(pathSegments, maxPathPoints) * 3 + 3), 3);
  const pathDistances = new Float32BufferAttribute(new Float32Array(Math.max(pathSegments, maxPathPoints) + 1), 1);
  const path = new Line(new BufferGeometry(), new LineDashedMaterial({ dashSize: 0.32, gapSize: 0.2, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
  path.geometry.setAttribute("position", pathPoints);
  path.geometry.setAttribute("lineDistance", pathDistances);
  path.frustumCulled = false; path.visible = false; path.renderOrder = 33;
  // ACT: 轨迹在地面上的影子：和划线时手画的那条线重合，一眼看出机位从哪走到哪。
  const shadow = new Line(path.geometry, new LineBasicMaterial({ transparent: true, opacity: 0.45, depthWrite: false, toneMapped: false, fog: false }));
  shadow.frustumCulled = false; shadow.visible = false; shadow.renderOrder = 32;
  const arrowGeometry = new ConeGeometry(0.1, 0.28, 12);
  const arrow = new Mesh(arrowGeometry, new MeshBasicMaterial({ toneMapped: false, fog: false, depthTest: false, transparent: true }));
  arrow.visible = false; arrow.renderOrder = 34;
  // ACT: 和演绎里角色脚下的蓝圈一样：机位脚下画一个圈，按住拖动就划出机位轨迹，不需要单独的钢笔工具。
  const ringGeometry = new RingGeometry(0.62, 0.8, 48);
  ringGeometry.rotateX(-Math.PI / 2);
  const ring = new Mesh(ringGeometry, new MeshBasicMaterial({ transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, side: DoubleSide, toneMapped: false, fog: false }));
  ring.visible = false; ring.renderOrder = 36;
  const stemGeometry = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(new Float32Array(6), 3));
  const stem = new Line(stemGeometry, new LineDashedMaterial({ dashSize: 0.12, gapSize: 0.1, transparent: true, opacity: 0.6, depthWrite: false, toneMapped: false, fog: false }));
  stem.visible = false; stem.frustumCulled = false; stem.renderOrder = 35;
  // 选中机位的注视点（Target）3D 瞄准球手柄与视线虚线，支持在 3D 视口直接拖拽构图。
  const targetHandle = new Group();
  const targetSphereGeometry = new SphereGeometry(0.14, 16, 12);
  const targetRingGeometry = new RingGeometry(0.19, 0.24, 28);
  const targetSphereMaterial = new MeshBasicMaterial({ color: "#409eff", transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, toneMapped: false, fog: false });
  const targetRingMaterial = new MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, side: DoubleSide, toneMapped: false, fog: false });
  const targetSphere = new Mesh(targetSphereGeometry, targetSphereMaterial);
  const targetRing = new Mesh(targetRingGeometry, targetRingMaterial);
  targetSphere.renderOrder = 40; targetRing.renderOrder = 41;
  targetHandle.add(targetSphere, targetRing);
  targetHandle.visible = false;
  const sightGeometry = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(new Float32Array(6), 3));
  const sightLine = new Line(sightGeometry, new LineDashedMaterial({ color: "#409eff", dashSize: 0.22, gapSize: 0.14, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
  sightLine.visible = false; sightLine.frustumCulled = false; sightLine.renderOrder = 34;
  // 注视点竖直落地虚线与地脚小圈，便于在 3D 空间直观判断注视点高度与落位。
  const targetPoleGeometry = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(new Float32Array(6), 3));
  const targetPole = new Line(targetPoleGeometry, new LineDashedMaterial({ color: "#409eff", dashSize: 0.14, gapSize: 0.1, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false, fog: false }));
  targetPole.visible = false; targetPole.frustumCulled = false; targetPole.renderOrder = 33;
  const targetFoot = new Mesh(footRingGeometry, new MeshBasicMaterial({ color: "#409eff", transparent: true, opacity: 0.65, side: DoubleSide, depthWrite: false, toneMapped: false, fog: false }));
  targetFoot.visible = false; targetFoot.renderOrder = 33;

  // 架设机位 (C) 地面放置与朝向拖拽预览。
  const previewGroup = new Group();
  previewGroup.visible = false;
  const previewMaterial = new MeshBasicMaterial({ color: "#409eff", transparent: true, opacity: 0.85, toneMapped: false, fog: false });
  const previewPivot = new Group();
  const previewBody = new Mesh(bodyGeometry, previewMaterial);
  const previewLens = new Mesh(lensGeometry, lensMaterial);
  previewLens.position.z = -0.27;
  const previewFrustum = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: "#409eff", transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false, fog: false }));
  previewFrustum.geometry.setAttribute("position", new Float32BufferAttribute(new Float32Array(frustumSegments * 6), 3));
  previewFrustum.frustumCulled = false;
  previewPivot.add(previewBody, previewLens, previewFrustum);
  const previewPoleGeo = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(new Float32Array(6), 3));
  const previewPole = new Line(previewPoleGeo, new LineDashedMaterial({ color: "#409eff", dashSize: 0.12, gapSize: 0.08, transparent: true, opacity: 0.8, depthWrite: false, toneMapped: false, fog: false }));
  previewPole.frustumCulled = false;
  const previewFoot = new Mesh(new RingGeometry(0.25, 0.34, 32).rotateX(-Math.PI / 2), new MeshBasicMaterial({ color: "#409eff", transparent: true, opacity: 0.85, side: DoubleSide, depthWrite: false, toneMapped: false, fog: false }));
  const previewSightGeo = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(new Float32Array(6), 3));
  const previewSight = new Line(previewSightGeo, new LineBasicMaterial({ color: "#409eff", transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
  previewSight.frustumCulled = false; previewSight.renderOrder = 38;
  const previewTip = new Mesh(targetSphereGeometry, new MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
  previewTip.renderOrder = 39;
  previewGroup.add(previewPivot, previewPole, previewFoot, previewSight, previewTip);

  // 跟踪点标记：一个总朝向观察者的小准星，落在被跟踪的那一点上。
  const aimGeometry = new RingGeometry(0.09, 0.13, 24);
  const aimMark = new Mesh(aimGeometry, new MeshBasicMaterial({ transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, side: DoubleSide, toneMapped: false, fog: false }));
  aimMark.visible = false; aimMark.renderOrder = 37;
  // 轨迹锚点：白边圆点，总朝向观察者；拖动改轨迹。
  const handleOuter = new CircleGeometry(0.11, 20), handleInner = new CircleGeometry(0.075, 20);
  const handleWhite = new MeshBasicMaterial({ color: "#ffffff", transparent: true, depthTest: false, depthWrite: false, side: DoubleSide, toneMapped: false, fog: false });
  const handleFill = new MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, side: DoubleSide, toneMapped: false, fog: false });
  const handles: Group[] = [];
  // 锚点到地面的竖直虚线：看清每个锚点有多高；选中锚点上方的箭头把手上下拖改高度（Z）。
  const dropGeometry = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(new Float32Array(48 * 6), 3));
  const drops = new LineSegments(dropGeometry, new LineDashedMaterial({ dashSize: 0.1, gapSize: 0.08, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false, fog: false }));
  drops.frustumCulled = false; drops.visible = false; drops.renderOrder = 35;
  // ACT: 和演绎动线一个样子：空中是机位真正走的线，地上是它的投影，两条都是白边粗线，锚点上下各一个圆点，中间竖直虚线连着。
  // 地上的点拖动改水平位置，空中的点拖动改高度。
  function fatLine(width: number, order: number, color?: string) {
    const line = new Line2(new LineGeometry(), new LineMaterial({ color: color ?? "#ffffff", linewidth: width, transparent: true, depthTest: false, depthWrite: false, fog: false, toneMapped: false }));
    line.renderOrder = order; line.visible = false; line.frustumCulled = false;
    return line;
  }
  const upperBorder = fatLine(5, 33), upper = fatLine(3, 34);
  const floorBorder = fatLine(5, 31), floorLine = fatLine(3, 32);
  let upperSource: unknown, floorSource: unknown;
  function setLine(pair: [Line2, Line2], points: readonly { x: number; y: number; z: number }[] | undefined, source: unknown, previous: unknown) {
    const [border, line] = pair;
    border.visible = line.visible = !!points && points.length > 1;
    if (!points || points.length < 2 || source === previous) return;
    const geometry = new LineGeometry();
    geometry.setPositions(points.flatMap(point => [point.x, point.y, point.z]));
    line.geometry.dispose();
    line.geometry = border.geometry = geometry;
  }
  const floorHandles: Group[] = [];
  function floorHandleAt(index: number) {
    let handle = floorHandles[index];
    if (!handle) {
      handle = new Group();
      const outer = new Mesh(handleOuter, handleWhite), inner = new Mesh(handleInner, handleFill);
      outer.renderOrder = 36; inner.renderOrder = 37; inner.position.z = 0.001;
      handle.add(outer, inner);
      floorHandles[index] = handle;
      root.add(handle);
    }
    return handle;
  }
  function handleAt(index: number) {
    let handle = handles[index];
    if (!handle) {
      handle = new Group();
      const outer = new Mesh(handleOuter, handleWhite), inner = new Mesh(handleInner, handleFill);
      outer.renderOrder = 38; inner.renderOrder = 39; inner.position.z = 0.001;
      handle.add(outer, inner);
      handles[index] = handle;
      root.add(handle);
    }
    return handle;
  }
  root.add(path, shadow, arrow, ring, stem, targetHandle, sightLine, targetPole, targetFoot, previewGroup, aimMark, drops, upperBorder, upper, floorBorder, floorLine);
  let pathSource: CameraTake | readonly unknown[] | undefined;
  let pathId = "";
  let ringOwner = "";
  let targetOwner = "";
  let previewShapeKey = "";
  const matrix = new Matrix4();
  const eye = new Vector3(), focus = new Vector3(), direction = new Vector3(), upVector = new Vector3(), projected = new Vector3();
  const color = new Color(), white = new Color("#ffffff"), grey = new Color("#7d848d"), red = new Color("#ff4d4f");

  function removeEntry(entry: CameraEntry) {
    root.remove(entry.pivot, entry.pole, entry.foot);
    entry.body.dispose(); entry.lamp.dispose();
    entry.frustum.geometry.dispose(); entry.frustum.material.dispose();
    entry.pole.geometry.dispose(); entry.pole.material.dispose();
    entry.foot.material.dispose();
  }
  function sync(values: readonly SceneCamera[]) {
    const ids = new Set(values.map(value => value.id));
    for (const [id, entry] of entries) if (!ids.has(id)) { removeEntry(entry); entries.delete(id); }
    for (const value of values) {
      const entry = entries.get(value.id);
      if (entry) { entry.value = value; continue; }
      // 机位颜色与时间轴上的机位轨道、取景窗边框一致。
      const base = new Color(performanceColor("camera:" + value.id));
      const pivot = new Group();
      const icon = new Group();
      icon.userData.sceneCameraId = value.id;
      const body = new MeshBasicMaterial({ color: base, transparent: true, toneMapped: false, fog: false });
      const lamp = new MeshBasicMaterial({ color: base, transparent: true, toneMapped: false, fog: false });
      const topBox = new Mesh(topBoxGeometry, topBoxMaterial);
      topBox.position.set(0, 0.22, 0.02);
      const lens = new Mesh(lensGeometry, lensMaterial);
      lens.position.z = -0.28;
      const lampMesh = new Mesh(lampGeometry, lamp);
      lampMesh.position.set(0.18, 0.21, -0.08);
      icon.add(new Mesh(bodyGeometry, body), topBox, lens, lampMesh);
      const frustum = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: base, transparent: true, depthWrite: false, toneMapped: false, fog: false }));
      frustum.geometry.setAttribute("position", new Float32BufferAttribute(new Float32Array(frustumSegments * 6), 3));
      frustum.frustumCulled = false;
      pivot.add(icon, frustum);
      const pole = new Line(
        new BufferGeometry().setAttribute("position", new Float32BufferAttribute(new Float32Array(6), 3)),
        new LineDashedMaterial({ color: base, dashSize: 0.14, gapSize: 0.1, transparent: true, opacity: 0.45, depthWrite: false, toneMapped: false, fog: false }),
      );
      pole.frustumCulled = false; pole.visible = false;
      const foot = new Mesh(footRingGeometry, new MeshBasicMaterial({ color: base, transparent: true, opacity: 0.5, side: DoubleSide, depthWrite: false, toneMapped: false, fog: false }));
      foot.visible = false;
      root.add(pivot, pole, foot);
      entries.set(value.id, { value, base, pivot, icon, body, lamp, frustum, pole, foot, shape: "", focalLength: value.frame.focalLength });
    }
    if (pathId && !ids.has(pathId)) { pathSource = undefined; pathId = ""; path.visible = arrow.visible = false; }
    if (ringOwner && !ids.has(ringOwner)) { ringOwner = ""; ring.visible = stem.visible = false; }
    if (targetOwner && !ids.has(targetOwner)) { targetOwner = ""; targetHandle.visible = sightLine.visible = targetPole.visible = targetFoot.visible = false; }
  }
  function writeFrustumGeometry(geometry: BufferGeometry, fov: number, depth: number) {
    const h = Math.tan(MathUtils.degToRad(fov) / 2) * depth, w = h * filmAspect, z = -depth;
    const corners = [[-w, -h], [w, -h], [w, h], [-w, h]] as const;
    const values: number[] = [];
    for (const [x, y] of corners) values.push(0, 0, 0, x, y, z);
    corners.forEach(([x, y], index) => { const [nx, ny] = corners[(index + 1) % 4]!; values.push(x, y, z, nx, ny, z); });
    const base = h * 1.12, tip = h * 1.5, half = w * 0.22;
    values.push(-half, base, z, 0, tip, z, 0, tip, z, half, base, z, half, base, z, -half, base, z);
    const position = geometry.getAttribute("position") as Float32BufferAttribute;
    position.set(values);
    position.needsUpdate = true;
  }
  function shapeFrustum(entry: CameraEntry, fov: number, depth: number) {
    const key = fov.toFixed(3) + "/" + depth.toFixed(3) + "/" + filmAspect.toFixed(3);
    if (entry.shape === key) return;
    entry.shape = key;
    writeFrustumGeometry(entry.frustum.geometry, fov, depth);
  }
  function updatePath(entry: CameraEntry | undefined, edited: EditedCameraPath | undefined, viewer: Vector3) {
    // 手拍轨迹遍历完整录制，不按剪辑入出点截取。
    const draft = edited?.draft && edited.draft.length > 1 ? edited.draft : undefined;
    const take = draft ? undefined : edited?.take;
    if (!entry || !draft && !take?.path && !take?.recording?.length) { path.visible = arrow.visible = false; pathSource = undefined; pathId = ""; return; }
    const source = draft ?? take!;
    if (pathSource !== source || pathId !== entry.value.id) {
      pathSource = source; pathId = entry.value.id;
      const count = draft ? Math.min(draft.length, pathPoints.count) - 1 : pathSegments;
      const sampled = take && { ...take, easing: "linear" as const };
      let distance = 0;
      for (let index = 0; index <= count; index++) {
        const point = draft ? draft[index]! : sampleCameraTake(sampled!, index / count).position;
        eye.set(point.x, point.y, point.z);
        if (index) distance += eye.distanceTo(focus.fromBufferAttribute(pathPoints, index - 1));
        pathPoints.setXYZ(index, eye.x, eye.y, eye.z);
        pathDistances.setX(index, distance);
      }
      path.geometry.setDrawRange(0, count + 1);
      pathPoints.needsUpdate = true; pathDistances.needsUpdate = true;
      arrow.position.fromBufferAttribute(pathPoints, count);
      direction.subVectors(arrow.position, focus.fromBufferAttribute(pathPoints, Math.max(0, count - 1)));
      arrow.userData.moving = distance > 0.02 && direction.lengthSq() > 1e-10;
      if (arrow.userData.moving) arrow.quaternion.setFromUnitVectors(worldUp, direction.normalize());
    }
    path.visible = true;
    arrow.visible = arrow.userData.moving === true;
    path.material.color.copy(entry.base);
    arrow.material.color.copy(entry.base);
    arrow.scale.setScalar(MathUtils.clamp(viewer.distanceTo(arrow.position) * 0.026, 0.6, 2.5));
  }
  function updateRing(entry: CameraEntry | undefined, edited: EditedCameraPath | undefined, viewer: Vector3) {
    const point = edited?.ring;
    if (!entry || !point) { ring.visible = stem.visible = false; ringOwner = ""; return; }
    ringOwner = entry.value.id;
    ring.position.set(point.x, point.y + 0.03, point.z);
    ring.scale.setScalar(MathUtils.clamp(viewer.distanceTo(ring.position) * 0.05, 0.6, 4));
    ring.material.color.copy(entry.base).lerp(white, 0.2);
    ring.visible = true;
    // 机位到圈之间的竖直虚线，看得出圈属于哪台机位。
    const position = stemGeometry.getAttribute("position") as Float32BufferAttribute;
    position.setXYZ(0, entry.pivot.position.x, entry.pivot.position.y, entry.pivot.position.z);
    position.setXYZ(1, point.x, point.y + 0.03, point.z);
    position.needsUpdate = true;
    stem.computeLineDistances();
    stem.material.color.copy(entry.base);
    stem.visible = entry.pivot.visible;
  }
  function setPlacementPreview(preview: CameraPlacementPreview | null, viewer: Vector3) {
    previewGroup.visible = !!preview;
    if (!preview) return;
    eye.set(preview.position.x, preview.position.y, preview.position.z);
    focus.set(preview.target.x, preview.target.y, preview.target.z);
    if (eye.distanceToSquared(focus) < 1e-4) focus.set(eye.x, eye.y, eye.z - 4);
    previewPivot.position.copy(eye);
    previewPivot.quaternion.setFromRotationMatrix(matrix.lookAt(eye, focus, worldUp));
    const depth = MathUtils.clamp(eye.distanceTo(focus), 1.5, 10);
    const key = `35/${depth.toFixed(2)}/${filmAspect.toFixed(3)}`;
    if (previewShapeKey !== key) {
      previewShapeKey = key;
      writeFrustumGeometry(previewFrustum.geometry, getCameraFov(35, filmAspect), depth);
    }
    const polePos = previewPoleGeo.getAttribute("position") as Float32BufferAttribute;
    polePos.setXYZ(0, eye.x, eye.y, eye.z);
    polePos.setXYZ(1, eye.x, preview.groundY + 0.02, eye.z);
    polePos.needsUpdate = true;
    previewPole.computeLineDistances();
    previewFoot.position.set(eye.x, preview.groundY + 0.025, eye.z);
    const sightPos = previewSightGeo.getAttribute("position") as Float32BufferAttribute;
    sightPos.setXYZ(0, eye.x, eye.y, eye.z);
    sightPos.setXYZ(1, focus.x, focus.y, focus.z);
    sightPos.needsUpdate = true;
    previewTip.position.copy(focus);
    previewTip.scale.setScalar(MathUtils.clamp(viewer.distanceTo(focus) * 0.04, 0.5, 2.5));
    previewGroup.updateMatrixWorld(true);
  }
  /**
   * 把每台机位标记摆到它此刻的画面；editingId 是正在编辑的机位，programId 是当前成片正播的机位。
   * active：这台机位是否允许在场景里显示；groundAt 提供脚下地面高度画立杆落地投影线。
   */
  function update(
    poseOf: (camera: SceneCamera) => CameraFraming,
    editingId: string | null,
    viewer: Vector3,
    edited?: EditedCameraPath,
    active: (camera: SceneCamera) => boolean = () => true,
    programId: string | null = null,
    groundAt?: (x: number, z: number) => number,
  ) {
    let editedPose: CameraFraming | undefined;
    for (const [id, entry] of entries) {
      const pose = poseOf(entry.value);
      entry.focalLength = pose.focalLength;
      if (id === editingId) editedPose = pose;
      eye.set(pose.position.x, pose.position.y, pose.position.z);
      focus.set(pose.target.x, pose.target.y, pose.target.z);
      // ACT: 距离阈值缩至 0.35m，避免刚从主视角新建机位后完全隐身；观察者贴到镜头内部时才隐藏。
      const visible = viewer.distanceTo(eye) > 0.35 && active(entry.value);
      entry.pivot.visible = visible;
      entry.pivot.position.copy(eye);
      const up = (pose as CameraPose).up;
      entry.pivot.quaternion.setFromRotationMatrix(matrix.lookAt(eye, focus, up ? upVector.set(up.x, up.y, up.z) : worldUp));
      if (!up && pose.roll) entry.pivot.rotateZ(-MathUtils.degToRad(pose.roll));
      shapeFrustum(entry, getCameraFov(pose.focalLength, filmAspect), MathUtils.clamp(eye.distanceTo(focus), 0.8, 12));
      const editing = id === editingId;
      const live = id === programId;
      const disabled = entry.value.enabled === false && !editing;
      color.copy(entry.base);
      if (editing) color.lerp(white, 0.16);
      else if (disabled) color.lerp(grey, 0.72);
      else if (!live) color.lerp(standbyTint, 0.45);
      entry.body.color.copy(color);
      entry.body.opacity = disabled ? 0.35 : editing || live ? 1 : 0.76;
      entry.lamp.color.copy(live ? red : editing ? white : color);
      entry.lamp.opacity = disabled ? 0.35 : 1;
      entry.frustum.material.color.copy(color);
      entry.frustum.material.opacity = editing ? 0.95 : live ? 0.78 : disabled ? 0.12 : 0.3;
      entry.icon.scale.setScalar(MathUtils.clamp(viewer.distanceTo(eye) * 0.026, 0.65, 2.4) * (editing ? 1.2 : live ? 1.1 : 1));
      const floorY = groundAt ? groundAt(eye.x, eye.z) : 0;
      const showPole = visible && Math.abs(eye.y - floorY) > 0.12 && Math.abs(eye.y - floorY) < 60;
      entry.pole.visible = showPole;
      entry.foot.visible = showPole;
      if (showPole) {
        const polePosition = entry.pole.geometry.getAttribute("position") as Float32BufferAttribute;
        polePosition.setXYZ(0, eye.x, eye.y, eye.z);
        polePosition.setXYZ(1, eye.x, floorY + 0.025, eye.z);
        polePosition.needsUpdate = true;
        entry.pole.computeLineDistances();
        entry.pole.material.color.copy(color);
        entry.pole.material.opacity = editing || live ? 0.65 : 0.32;
        entry.foot.position.set(eye.x, floorY + 0.03, eye.z);
        entry.foot.material.color.copy(color);
        entry.foot.material.opacity = editing || live ? 0.72 : 0.35;
      }
    }
    const entry = editingId ? entries.get(editingId) : undefined;
    updatePath(entry, edited, viewer);
    updateRing(entry, edited, viewer);
    // 选中机位时显示可拖拽的 3D 注视点球手柄与视线虚线。
    if (entry && editedPose && entry.pivot.visible) {
      targetOwner = entry.value.id;
      targetHandle.visible = true;
      targetHandle.position.set(editedPose.target.x, editedPose.target.y, editedPose.target.z);
      targetRing.lookAt(viewer);
      targetHandle.scale.setScalar(MathUtils.clamp(viewer.distanceTo(targetHandle.position) * 0.045, 0.55, 3.2));
      targetSphereMaterial.color.copy(entry.base).lerp(white, 0.15);
      const sightPos = sightGeometry.getAttribute("position") as Float32BufferAttribute;
      sightPos.setXYZ(0, editedPose.position.x, editedPose.position.y, editedPose.position.z);
      sightPos.setXYZ(1, editedPose.target.x, editedPose.target.y, editedPose.target.z);
      sightPos.needsUpdate = true;
      sightLine.computeLineDistances();
      sightLine.material.color.copy(entry.base);
      sightLine.visible = true;
      const targetGroundY = groundAt ? groundAt(editedPose.target.x, editedPose.target.z) : 0;
      const showTargetPole = Math.abs(editedPose.target.y - targetGroundY) > 0.12 && Math.abs(editedPose.target.y - targetGroundY) < 80;
      targetPole.visible = showTargetPole;
      targetFoot.visible = showTargetPole;
      if (showTargetPole) {
        const tpPos = targetPoleGeometry.getAttribute("position") as Float32BufferAttribute;
        tpPos.setXYZ(0, editedPose.target.x, editedPose.target.y, editedPose.target.z);
        tpPos.setXYZ(1, editedPose.target.x, targetGroundY + 0.025, editedPose.target.z);
        tpPos.needsUpdate = true;
        targetPole.computeLineDistances();
        targetPole.material.color.copy(entry.base);
        targetFoot.position.set(editedPose.target.x, targetGroundY + 0.03, editedPose.target.z);
        targetFoot.material.color.copy(entry.base);
      }
    } else {
      targetOwner = "";
      targetHandle.visible = false;
      sightLine.visible = false;
      targetPole.visible = false;
      targetFoot.visible = false;
    }
    // drop：贴地划线时轨迹离手画那条线的高度差，影子落在鼠标下；平时用机位脚下的圈对齐地面。
    aimMark.visible = !!entry && !!edited?.aim;
    if (aimMark.visible) {
      aimMark.position.set(edited!.aim!.x, edited!.aim!.y, edited!.aim!.z);
      aimMark.lookAt(viewer);
      aimMark.scale.setScalar(MathUtils.clamp(viewer.distanceTo(aimMark.position) * 0.05, 0.5, 6));
      aimMark.material.color.copy(entry!.base).lerp(white, 0.25);
    }
    const anchors = entry ? edited?.anchors : undefined;
    if (entry) handleFill.color.copy(entry.base);
    for (let index = 0; index < Math.max(handles.length, anchors?.length ?? 0); index++) {
      const point = anchors?.[index];
      if (!point || index >= 48) { if (handles[index]) handles[index]!.visible = false; continue; }
      const handle = handleAt(index);
      handle.visible = true;
      handle.position.set(point.x, point.y, point.z);
      handle.lookAt(viewer);
      handle.scale.setScalar(MathUtils.clamp(viewer.distanceTo(handle.position) * 0.06, 0.4, 8) * (index === edited?.activeAnchor ? 1.35 : 1));
    }
    // 落地虚线与升降把手。
    const grounds = edited?.anchorGrounds;
    drops.visible = !!anchors && !!grounds;
    if (drops.visible) {
      const position = dropGeometry.getAttribute("position") as Float32BufferAttribute;
      const count = Math.min(48, anchors!.length);
      for (let index = 0; index < count; index++) { const point = anchors![index]!; position.setXYZ(index * 2, point.x, point.y, point.z); position.setXYZ(index * 2 + 1, point.x, grounds![index] ?? point.y, point.z); }
      position.needsUpdate = true;
      dropGeometry.setDrawRange(0, count * 2);
      drops.computeLineDistances();
      drops.material.color.copy(entry!.base);
    }
    for (let index = 0; index < Math.max(floorHandles.length, anchors?.length ?? 0); index++) {
      const point = anchors?.[index], groundY = grounds?.[index];
      if (!point || groundY === undefined || index >= 48) { if (floorHandles[index]) floorHandles[index]!.visible = false; continue; }
      const handle = floorHandleAt(index);
      handle.visible = true;
      handle.position.set(point.x, groundY + 0.03, point.z);
      handle.lookAt(viewer);
      handle.scale.setScalar(MathUtils.clamp(viewer.distanceTo(handle.position) * 0.06, 0.4, 8) * (index === edited?.activeAnchor ? 1.5 : 1.15));
    }
    // 有锚点时用粗线画空中的线（划线中或拖动中画预览）和地上的投影，细虚线的旧画法收起。
    const upperPoints = anchors ? edited?.draft ?? (edited?.take?.path ? Array.from({ length: 121 }, (_, index) => sampleCameraTake({ ...edited.take!, easing: "linear" }, index / 120).position) : undefined) : undefined;
    setLine([upperBorder, upper], upperPoints, edited?.draft ?? edited?.take, upperSource); upperSource = edited?.draft ?? edited?.take;
    setLine([floorBorder, floorLine], anchors ? edited?.floor : undefined, edited?.floor, floorSource); floorSource = edited?.floor;
    if (entry) { upper.material.color.copy(entry.base); floorLine.material.color.copy(entry.base); }
    if (upper.visible) path.visible = false;
    shadow.visible = path.visible && edited?.drop !== undefined;
    if (shadow.visible) { shadow.position.y = edited?.drop !== undefined ? -edited.drop : ring.position.y - entry!.pivot.position.y; shadow.material.color.copy(entry!.base); }
    root.updateMatrixWorld(true);
  }
  /** 计算可见 3D 机位的屏幕 2D 名称标牌坐标。 */
  function getLabels(camera: PerspectiveCamera, width: number, height: number, editingId: string | null, programId: string | null): CameraLabelItem[] {
    if (!root.visible || width <= 0 || height <= 0) return [];
    const items: CameraLabelItem[] = [];
    for (const [id, entry] of entries) {
      if (!entry.pivot.visible) continue;
      projected.copy(entry.pivot.position);
      projected.y += Math.max(0.32, entry.icon.scale.y * 0.34);
      projected.project(camera);
      if (projected.z < -1 || projected.z > 1) continue;
      const x = (projected.x * 0.5 + 0.5) * width;
      const y = (-projected.y * 0.5 + 0.5) * height;
      if (x < -40 || x > width + 40 || y < -20 || y > height + 20) continue;
      items.push({
        id,
        name: entry.value.name,
        color: `#${entry.base.getHexString()}`,
        x: Math.round(x * 2) / 2,
        y: Math.round(y * 2) / 2,
        active: id === editingId,
        live: id === programId,
        focalLength: Math.round(entry.focalLength),
      });
    }
    return items;
  }
  /** 点中的机位标记；target 为 true 表示点中注视点球手柄，ring 为 true 表示点中脚下用来划线的圈。 */
  function pick(raycaster: Raycaster): { id: string; distance: number; point: Vector3; ring?: boolean; target?: boolean } | undefined {
    if (!root.visible) return undefined;
    if (targetOwner && targetHandle.visible) {
      const hit = raycaster.intersectObject(targetHandle, true)[0];
      if (hit) return { id: targetOwner, distance: hit.distance, point: hit.point, target: true };
    }
    if (ringOwner && ring.visible) {
      const hit = raycaster.intersectObject(ring, false)[0];
      if (hit) return { id: ringOwner, distance: hit.distance, point: hit.point, ring: true };
    }
    const hit = raycaster.intersectObjects([...entries.values()].filter(entry => entry.pivot.visible).map(entry => entry.icon), true)[0];
    if (!hit) return undefined;
    let node = hit.object;
    while (node.parent && !node.userData.sceneCameraId) node = node.parent;
    return { id: node.userData.sceneCameraId as string, distance: hit.distance, point: hit.point };
  }
  function dispose() {
    for (const entry of entries.values()) removeEntry(entry);
    entries.clear(); root.clear(); root.removeFromParent();
    bodyGeometry.dispose(); topBoxGeometry.dispose(); topBoxMaterial.dispose(); lensGeometry.dispose(); lensMaterial.dispose(); lampGeometry.dispose(); footRingGeometry.dispose();
    targetSphereGeometry.dispose(); targetRingGeometry.dispose(); targetSphereMaterial.dispose(); targetRingMaterial.dispose();
    sightGeometry.dispose(); sightLine.material.dispose();
    targetPoleGeometry.dispose(); targetPole.material.dispose(); targetFoot.material.dispose();
    previewMaterial.dispose(); previewFrustum.geometry.dispose(); previewFrustum.material.dispose(); previewPoleGeo.dispose(); previewPole.material.dispose(); previewFoot.geometry.dispose(); previewFoot.material.dispose(); previewSightGeo.dispose(); previewSight.material.dispose(); previewTip.material.dispose();
    path.geometry.dispose(); path.material.dispose(); shadow.material.dispose(); aimGeometry.dispose(); aimMark.material.dispose(); handleOuter.dispose(); handleInner.dispose(); dropGeometry.dispose(); drops.material.dispose(); for (const line of [upperBorder, upper, floorBorder, floorLine]) line.material.dispose(); upper.geometry.dispose(); floorLine.geometry.dispose(); floorHandles.length = 0; handleWhite.dispose(); handleFill.dispose(); handles.length = 0; arrowGeometry.dispose(); arrow.material.dispose();
    ringGeometry.dispose(); ring.material.dispose(); stemGeometry.dispose(); stem.material.dispose();
    pathSource = undefined;
  }
  return { root, sync, update, getLabels, setPlacementPreview, pick, dispose };
}
