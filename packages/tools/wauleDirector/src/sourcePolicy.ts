import { parse, type Node } from "acorn";

type AstNode = Node & Record<string, unknown>;
type LexicalScope = {
  parent?: LexicalScope;
  functionScope: boolean;
  declarations: Set<string>;
  constNames: Set<string>;
  constValues: Map<string, number>;
  constNumbers: Set<string>;
  constArrayLengths: Map<string, number>;
};
type LoopFrame = { name: string; scope: LexicalScope; iterations: number; isNumeric: boolean };
type ParamConstraint = { paramIndex: number; paramName: string; label: string; minimum: number; maximum: number; defaultNode?: AstNode };
type LocalFunctionInfo = {
  key: string;
  name: string;
  declScope: LexicalScope;
  paramsScope: LexicalScope;
  params: Map<string, { index: number; defaultNode?: AstNode }>;
  constraints: ParamConstraint[];
};
const maxLoopDepth = 4;
const maxLoopIterations = 512;
const maxNestedLoopIterations = 32768;
const maxLoopBoundCoord = 10000;
const arrayLengthMutatingMethods = new Set(["push", "unshift", "splice", "pop", "shift"]);
const safeNumericMathMethods = new Set(["floor", "ceil", "round", "trunc", "abs", "min", "max"]);
const numericBinaryOperators = new Set(["+", "-", "*", "/", "%", "|", "&", "^", "<<", ">>", ">>>"]);
const bannedNames = new Set(["globalThis", "global", "window", "self", "process", "Bun", "require", "module", "exports", "eval", "Function", "AsyncFunction", "GeneratorFunction", "WebAssembly", "Reflect", "Proxy", "Object", "JSON", "Promise", "fetch", "XMLHttpRequest", "Worker", "SharedWorker", "SharedArrayBuffer", "Atomics", "console", "arguments", "constructor", "prototype", "__proto__", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__", "caller", "callee", "call", "apply", "bind"]);
const threeNames = new Set(["Group", "Object3D", "Mesh", "Bone", "BufferGeometry", "BoxGeometry", "SphereGeometry", "CylinderGeometry", "ConeGeometry", "TorusGeometry", "TorusKnotGeometry", "CapsuleGeometry", "PlaneGeometry", "CircleGeometry", "RingGeometry", "LatheGeometry", "TubeGeometry", "ExtrudeGeometry", "ShapeGeometry", "IcosahedronGeometry", "OctahedronGeometry", "DodecahedronGeometry", "TetrahedronGeometry", "BufferAttribute", "Float32BufferAttribute", "Uint16BufferAttribute", "Uint32BufferAttribute", "MeshStandardMaterial", "MeshBasicMaterial", "MeshLambertMaterial", "MeshPhysicalMaterial", "Color", "Vector2", "Vector3", "Vector4", "Euler", "Quaternion", "Matrix3", "Matrix4", "Box3", "Sphere", "Shape", "Path", "CurvePath", "CatmullRomCurve3", "CubicBezierCurve3", "QuadraticBezierCurve3", "LineCurve3", "AnimationClip", "VectorKeyframeTrack", "QuaternionKeyframeTrack", "NumberKeyframeTrack", "DoubleSide", "FrontSide", "BackSide", "MathUtils"]);
const geometrySegments: Record<string, readonly number[]> = {
  BoxGeometry: [3, 4, 5], SphereGeometry: [1, 2], CylinderGeometry: [3, 4], ConeGeometry: [2, 3],
  TorusGeometry: [2, 3], TorusKnotGeometry: [2, 3], CapsuleGeometry: [2, 3, 4], PlaneGeometry: [2, 3],
  CircleGeometry: [1], RingGeometry: [2, 3], LatheGeometry: [1], TubeGeometry: [1, 3], ShapeGeometry: [1],
};
const polyhedronNames = new Set(["IcosahedronGeometry", "OctahedronGeometry", "DodecahedronGeometry", "TetrahedronGeometry"]);
const bufferAttributeNames = new Set(["BufferAttribute", "Float32BufferAttribute", "Uint16BufferAttribute", "Uint32BufferAttribute"]);
const keyframeTrackNames = new Set(["VectorKeyframeTrack", "QuaternionKeyframeTrack", "NumberKeyframeTrack"]);
const helperSegments: Record<string, readonly number[]> = {
  capsuleGeo: [2], capsuleXGeo: [2], capsuleYGeo: [2], capsuleZGeo: [2],
  cylinderGeo: [3], cylinderXGeo: [3], cylinderYGeo: [3], cylinderZGeo: [3], sphereGeo: [1, 2],
  coneGeo: [2], coneXGeo: [2], coneYGeo: [2], coneZGeo: [2], taperConeGeo: [4], torusGeo: [2, 3], planeGeo: [2, 3],
  circleProfile: [1], curveToMesh: [2, 3], lathe: [1], bezierCurve: [1], catmullRomPath: [1], subdivide: [1],
};
const helperOptions: Record<string, { index: number; fields: readonly string[] }> = {
  extrudeProfile: { index: 1, fields: ["segments", "divisions"] },
  revolveProfile: { index: 1, fields: ["segments", "bevelSegments"] },
  roundedBoxGeo: { index: 4, fields: ["segments"] },
  revolveGeo: { index: 1, fields: ["segments"] },
  pipeAlongPath: { index: 2, fields: ["tubularSegments", "radialSegments"] },
  cylinderOnAxis: { index: 4, fields: ["segments"] },
  beamBetween: { index: 5, fields: ["segments"] },
  createLadder: { index: 1, fields: ["segments"] },
  taperedTube: { index: 2, fields: ["radialSegments"] },
  spiralPath: { index: 0, fields: ["samples"] },
  smoothOrganic: { index: 1, fields: ["iterations"] },
  parametricSurface: { index: 1, fields: ["uSegments", "vSegments"] },
  gearGeo: { index: 0, fields: ["teeth"] },
};
const boundedHelpers = new Set([...Object.keys(helperSegments), ...Object.keys(helperOptions)]);
const typedArrays = new Set(["Float32Array", "Float64Array", "Uint8Array", "Uint16Array", "Uint32Array", "Int8Array", "Int16Array", "Int32Array"]);
const pureGlobals = new Set(["undefined", "Infinity", "NaN", "Number", "String", "Boolean", ...typedArrays]);
const allowedNodes = new Set(["Program", "VariableDeclaration", "VariableDeclarator", "FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression", "BlockStatement", "ReturnStatement", "ExpressionStatement", "IfStatement", "ForStatement", "ForOfStatement", "BreakStatement", "ContinueStatement", "EmptyStatement", "Literal", "Identifier", "ArrayExpression", "ObjectExpression", "Property", "RestElement", "SpreadElement", "ArrayPattern", "ObjectPattern", "AssignmentPattern", "CallExpression", "NewExpression", "MemberExpression", "ChainExpression", "UnaryExpression", "BinaryExpression", "LogicalExpression", "ConditionalExpression", "AssignmentExpression", "UpdateExpression", "SequenceExpression", "TemplateLiteral", "TemplateElement", "AwaitExpression"]);

function createScope(parent: LexicalScope | undefined, functionScope: boolean): LexicalScope {
  return {
    parent,
    functionScope,
    declarations: new Set(),
    constNames: new Set(),
    constValues: new Map(),
    constNumbers: new Set(),
    constArrayLengths: new Map(),
  };
}

function isNode(value: unknown): value is AstNode {
  return !!value && typeof value === "object" && typeof (value as AstNode).type === "string";
}

function rootName(node: AstNode): string | undefined {
  if (node.type === "Identifier") return String(node.name);
  if (node.type === "MemberExpression") return rootName(node.object as AstNode);
  return undefined;
}

function isLiteralArray(node: AstNode | undefined): boolean {
  return node?.type === "ArrayExpression" && !(node.elements as (AstNode | null)[]).some(element => element?.type === "SpreadElement");
}

function requireBoundedArray(node: AstNode | undefined, name: string) {
  const boundedArray = node?.type === "NewExpression" && (node.callee as AstNode).type === "Identifier" && typedArrays.has(String((node.callee as AstNode).name));
  if (!isLiteralArray(node) && !boundedArray) throw new Error(`${name} 仅支持无展开的直接字面数组或受限 new 类型数组，不能传数字长度或未验证变量`);
}

function resolveBinding(scope: LexicalScope | undefined, name: string): LexicalScope | undefined {
  while (scope) {
    if (scope.declarations.has(name)) return scope;
    scope = scope.parent;
  }
  return undefined;
}

function resolveStaticNumber(
  node: AstNode | undefined,
  scope: LexicalScope,
  mutatedArrays?: ReadonlySet<string>,
  bindingKeyFn?: (scope: LexicalScope, name: string) => string,
  depth = 0,
): number | undefined {
  if (!node || depth > 12) return undefined;
  if (node.type === "Literal" && typeof node.value === "number" && Number.isFinite(node.value)) return node.value;
  if (node.type === "UnaryExpression" && (node.operator === "-" || node.operator === "+")) {
    const inner = resolveStaticNumber(node.argument as AstNode, scope, mutatedArrays, bindingKeyFn, depth + 1);
    if (inner === undefined) return undefined;
    return node.operator === "-" ? -inner : inner;
  }
  if (node.type === "Identifier") {
    const name = String(node.name);
    const binding = resolveBinding(scope, name);
    return binding?.constValues.get(name);
  }
  if (node.type === "MemberExpression" && !node.computed && (node.property as AstNode).name === "length") {
    const object = node.object as AstNode;
    if (isLiteralArray(object)) return (object.elements as unknown[]).length;
    if (object.type === "Identifier") {
      const name = String(object.name);
      const binding = resolveBinding(scope, name);
      if (!binding || !binding.constArrayLengths.has(name)) return undefined;
      if (mutatedArrays && bindingKeyFn && mutatedArrays.has(bindingKeyFn(binding, name))) return undefined;
      return binding.constArrayLengths.get(name);
    }
  }
  if (node.type === "BinaryExpression") {
    const left = resolveStaticNumber(node.left as AstNode, scope, mutatedArrays, bindingKeyFn, depth + 1);
    const right = resolveStaticNumber(node.right as AstNode, scope, mutatedArrays, bindingKeyFn, depth + 1);
    if (left === undefined || right === undefined) return undefined;
    let out: number | undefined;
    switch (node.operator) {
      case "+": out = left + right; break;
      case "-": out = left - right; break;
      case "*": out = left * right; break;
      case "/": out = right !== 0 ? left / right : undefined; break;
      case "%": out = right !== 0 ? left % right : undefined; break;
      default: out = undefined;
    }
    return out !== undefined && Number.isFinite(out) ? out : undefined;
  }
  if (node.type === "CallExpression") {
    const callee = node.callee as AstNode;
    if (callee.type === "MemberExpression" && !callee.computed
      && (callee.object as AstNode).type === "Identifier" && (callee.object as AstNode).name === "Math") {
      const method = String((callee.property as AstNode).name);
      if (safeNumericMathMethods.has(method)) {
        const rawArgs = node.arguments as AstNode[];
        if (rawArgs.length === 0 || rawArgs.some(arg => arg.type === "SpreadElement")) return undefined;
        const vals = rawArgs.map(arg => resolveStaticNumber(arg, scope, mutatedArrays, bindingKeyFn, depth + 1));
        if (vals.some(v => v === undefined)) return undefined;
        const nums = vals as number[];
        const fn = Math[method as "floor" | "ceil" | "round" | "trunc" | "abs" | "min" | "max"] as (...xs: number[]) => number;
        const out = fn(...nums);
        return Number.isFinite(out) ? out : undefined;
      }
    }
  }
  return undefined;
}

function resolveStaticInteger(
  node: AstNode | undefined,
  scope: LexicalScope,
  mutatedArrays?: ReadonlySet<string>,
  bindingKeyFn?: (scope: LexicalScope, name: string) => string,
): number | undefined {
  const value = resolveStaticNumber(node, scope, mutatedArrays, bindingKeyFn, 0);
  return value !== undefined && Number.isInteger(value) ? value : undefined;
}

function isStaticArrayNode(node: AstNode | undefined, scope: LexicalScope): boolean {
  if (!node) return false;
  if (isLiteralArray(node)) return true;
  if (node.type === "Identifier") {
    const name = String(node.name);
    const binding = resolveBinding(scope, name);
    return Boolean(binding?.constArrayLengths.has(name));
  }
  return false;
}

function resolveStaticArrayLength(
  node: AstNode | undefined,
  scope: LexicalScope,
  mutatedArrays?: ReadonlySet<string>,
  bindingKeyFn?: (scope: LexicalScope, name: string) => string,
): number | undefined {
  if (!node) return undefined;
  if (isLiteralArray(node)) return (node.elements as unknown[]).length;
  if (node.type === "Identifier") {
    const name = String(node.name);
    const binding = resolveBinding(scope, name);
    if (!binding || !binding.constArrayLengths.has(name)) return undefined;
    if (mutatedArrays && bindingKeyFn && mutatedArrays.has(bindingKeyFn(binding, name))) return undefined;
    return binding.constArrayLengths.get(name);
  }
  return undefined;
}

function resolveLocalArrayBinding(node: AstNode | undefined, scope: LexicalScope): { binding: LexicalScope; name: string } | undefined {
  if (!node || node.type !== "Identifier") return undefined;
  const name = String(node.name);
  const binding = resolveBinding(scope, name);
  if (!binding || !binding.constArrayLengths.has(name)) return undefined;
  return { binding, name };
}

function extractArrayLengthUpperBound(
  node: AstNode | undefined,
  scope: LexicalScope,
  mutatedArrays: ReadonlySet<string>,
  bindingKeyFn: (scope: LexicalScope, name: string) => string,
): { binding: LexicalScope; name: string } | undefined {
  if (!node) return undefined;
  if (node.type === "MemberExpression" && !node.computed && (node.property as AstNode).name === "length") {
    return resolveLocalArrayBinding(node.object as AstNode, scope);
  }
  if (node.type === "BinaryExpression" && node.operator === "-") {
    const rightVal = resolveStaticNumber(node.right as AstNode, scope, mutatedArrays, bindingKeyFn);
    if (rightVal !== undefined && rightVal >= 0) {
      return extractArrayLengthUpperBound(node.left as AstNode, scope, mutatedArrays, bindingKeyFn);
    }
  }
  return undefined;
}

function bodyMutatesArray(
  node: unknown,
  targetBinding: LexicalScope,
  targetName: string,
  scopes: WeakMap<AstNode, LexicalScope>,
): boolean {
  if (Array.isArray(node)) return node.some(item => bodyMutatesArray(item, targetBinding, targetName, scopes));
  if (!isNode(node)) return false;
  if (node.type === "CallExpression") {
    const callee = node.callee as AstNode;
    if (callee.type === "MemberExpression" && !callee.computed
      && arrayLengthMutatingMethods.has(String((callee.property as AstNode).name))
      && (callee.object as AstNode).type === "Identifier"
      && String((callee.object as AstNode).name) === targetName) {
      const nodeScope = scopes.get(callee.object as AstNode);
      if (nodeScope && resolveBinding(nodeScope, targetName) === targetBinding) return true;
    }
  }
  for (const [k, child] of Object.entries(node)) {
    if (k === "start" || k === "end" || k === "type") continue;
    if (bodyMutatesArray(child, targetBinding, targetName, scopes)) return true;
  }
  return false;
}

function isStaticNumericArray(node: AstNode | undefined, scope: LexicalScope): boolean {
  if (!node || !isLiteralArray(node)) return false;
  return (node.elements as (AstNode | null)[]).every(element => element !== null && isPureNumericExpression(element, scope, [], 0));
}

function isPureNumericExpression(node: AstNode | undefined, scope: LexicalScope, loops: readonly LoopFrame[], depth = 0): boolean {
  if (!node || depth > 16) return false;
  if (node.type === "Literal") return typeof node.value === "number" && Number.isFinite(node.value);
  if (node.type === "Identifier") {
    const name = String(node.name);
    const binding = resolveBinding(scope, name);
    if (!binding) return false;
    if (binding.constValues.has(name) || binding.constNumbers.has(name)) return true;
    return loops.some(loop => loop.isNumeric && loop.name === name && loop.scope === binding);
  }
  if (node.type === "UnaryExpression") {
    return ["-", "+", "~"].includes(String(node.operator)) && isPureNumericExpression(node.argument as AstNode, scope, loops, depth + 1);
  }
  if (node.type === "BinaryExpression") {
    return numericBinaryOperators.has(String(node.operator))
      && isPureNumericExpression(node.left as AstNode, scope, loops, depth + 1)
      && isPureNumericExpression(node.right as AstNode, scope, loops, depth + 1);
  }
  if (node.type === "ConditionalExpression") {
    return isPureNumericExpression(node.consequent as AstNode, scope, loops, depth + 1)
      && isPureNumericExpression(node.alternate as AstNode, scope, loops, depth + 1);
  }
  if (node.type === "CallExpression") {
    const callee = node.callee as AstNode;
    if (callee.type === "MemberExpression" && !callee.computed
      && (callee.object as AstNode).type === "Identifier" && (callee.object as AstNode).name === "Math"
      && safeNumericMathMethods.has(String((callee.property as AstNode).name))) {
      const args = node.arguments as AstNode[];
      return args.length > 0 && args.every(arg => arg.type !== "SpreadElement" && isPureNumericExpression(arg, scope, loops, depth + 1));
    }
    return false;
  }
  if (node.type === "MemberExpression" && !node.computed && (node.property as AstNode).name === "length") {
    return isStaticArrayNode(node.object as AstNode, scope);
  }
  return false;
}

function memberName(node: AstNode, scope: LexicalScope, loops: readonly LoopFrame[]) {
  const property = node.property as AstNode;
  if (!node.computed) return String(property.name);
  const staticIndex = resolveStaticInteger(property, scope);
  if (staticIndex !== undefined && staticIndex >= 0 && staticIndex <= 2048) return String(staticIndex);
  if (isStaticArrayNode(node.object as AstNode, scope) && isPureNumericExpression(property, scope, loops)) return "[index]";
  throw new Error("只允许点属性、0～2048 的整数下标，或对静态数组的纯数值下标访问，不能动态访问对象属性");
}

export const kilnSourceGuide = 'Kiln 源码是普通 JavaScript 脚本，不用 import/export。顶层声明 const meta 和无参 function build()，直接调用全局 helper，不传 kit。示例：const meta={name:"Gate"}; function build(){const root=createRoot("Gate"); createPart("Wall",boxGeo(6,3,1),gameMaterial("#cccccc"),{parent:root}); return root;}';

function parseSource(code: string, allowBuildExport = false) {
  if (!code.trim() || Buffer.byteLength(code, "utf8") > 64 * 1024) throw new Error("Kiln 源码须为非空且不超过 64 KiB 的 JavaScript");
  if (Buffer.from(code, "utf8").toString("utf8") !== code) throw new Error("Kiln 源码必须是可完整保存的 Unicode 文本");
  try {
    return parse(code, { ecmaVersion: 2022, sourceType: "script" }) as unknown as AstNode;
  } catch (error) {
    if (!(error instanceof SyntaxError) || !("pos" in error) || typeof error.pos !== "number") throw error;
    const keyword = /^(import|export)\b/.exec(code.slice(error.pos))?.[1];
    if (!keyword) throw error;
    if (keyword !== "export" || !allowBuildExport || !error.message.includes("sourceType: module")) throw new Error(kilnSourceGuide);
    // 仅识别误写的导出声明；保存与执行仍只接受经过完整校验的普通脚本。
    return parse(code, { ecmaVersion: 2022, sourceType: "module" }) as unknown as AstNode;
  }
}

function collectSourceScopes(tree: AstNode, helperNames: ReadonlySet<string>) {
  const scopes = new WeakMap<AstNode, LexicalScope>();
  const rootScope = createScope(undefined, true);
  const globals = new Set([...helperNames, ...pureGlobals, "THREE", "Math"]);
  const localFunctions = new Map<string, LocalFunctionInfo>();
  const functionNodeInfo = new WeakMap<AstNode, LocalFunctionInfo>();
  const scopeIds = new WeakMap<LexicalScope, number>();
  const mutatedArrayLengths = new Set<string>();
  let nextScopeId = 1;
  const bindingKey = (scope: LexicalScope, name: string) => {
    let id = scopeIds.get(scope);
    if (!id) { id = nextScopeId++; scopeIds.set(scope, id); }
    return `${id}:${name}`;
  };
  let count = 0;
  const collect = (value: unknown, scope: LexicalScope, depth = 0): void => {
    if (depth > 64) throw new Error("源码嵌套超过 64 层");
    if (Array.isArray(value)) { value.forEach(item => collect(item, scope, depth + 1)); return; }
    if (!isNode(value)) return;
    if (++count > 16000) throw new Error("源码语法节点超过上限");
    if (value.type === "ImportExpression" || (value.type === "MetaProperty" && (value.meta as AstNode).name === "import")) throw new Error(kilnSourceGuide);
    if (!allowedNodes.has(value.type)) throw new Error(`不允许的 JavaScript 语法：${value.type}`);
    if (value.type === "Identifier" && bannedNames.has(String(value.name))) throw new Error(`不允许访问 ${value.name}`);
    if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(value.type)) {
      if (value.generator) throw new Error("不支持生成器函数");
      scopes.set(value, scope);
      if (value.type === "FunctionDeclaration" && isNode(value.id)) declarePattern(value.id, scope, false);
      // 默认参数不能看见函数体的 var；将参数环境和函数体提升环境分别建模。
      const parameters = createScope(scope, false);
      const body = createScope(parameters, true);
      if (value.type === "FunctionExpression" && isNode(value.id)) declarePattern(value.id, parameters, false);
      const paramList = value.params as AstNode[];
      paramList.forEach(parameter => declarePattern(parameter, parameters, false));
      if (value.type === "FunctionDeclaration" && isNode(value.id) && value.id.type === "Identifier") {
        const fnName = String(value.id.name);
        const paramMap = new Map<string, { index: number; defaultNode?: AstNode }>();
        paramList.forEach((parameter, index) => {
          if (parameter.type === "Identifier") {
            paramMap.set(String(parameter.name), { index });
          } else if (parameter.type === "AssignmentPattern" && (parameter.left as AstNode).type === "Identifier") {
            paramMap.set(String((parameter.left as AstNode).name), { index, defaultNode: parameter.right as AstNode });
          }
        });
        const key = bindingKey(scope, fnName);
        const info: LocalFunctionInfo = { key, name: fnName, declScope: scope, paramsScope: parameters, params: paramMap, constraints: [] };
        localFunctions.set(key, info);
        functionNodeInfo.set(value, info);
      }
      if (isNode(value.id)) collect(value.id, value.type === "FunctionDeclaration" ? scope : parameters, depth + 1);
      collect(value.params, parameters, depth + 1);
      collect(value.body, body, depth + 1);
      return;
    }
    if (value.type === "BlockStatement" || value.type === "ForStatement" || value.type === "ForOfStatement") {
      scope = createScope(scope, false);
    }
    scopes.set(value, scope);
    if (value.type === "VariableDeclaration") {
      let target = scope;
      const isConst = value.kind === "const";
      if (value.kind === "var") while (!target.functionScope && target.parent) target = target.parent;
      for (const declaration of value.declarations as AstNode[]) {
        declarePattern(declaration.id as AstNode, target, isConst);
        if (isConst && (declaration.id as AstNode).type === "Identifier" && isNode(declaration.init)) {
          const name = String((declaration.id as AstNode).name);
          const numVal = resolveStaticNumber(declaration.init, scope, mutatedArrayLengths, bindingKey);
          if (numVal !== undefined) {
            target.constValues.set(name, numVal);
            target.constNumbers.add(name);
          } else if (isPureNumericExpression(declaration.init, scope, [])) {
            target.constNumbers.add(name);
          } else if (isLiteralArray(declaration.init)) {
            target.constArrayLengths.set(name, (declaration.init.elements as unknown[]).length);
          }
        }
      }
    }
    if (value.type === "CallExpression") {
      const callee = value.callee as AstNode;
      if (callee.type === "MemberExpression" && !callee.computed
        && arrayLengthMutatingMethods.has(String((callee.property as AstNode).name))
        && (callee.object as AstNode).type === "Identifier") {
        const arrName = String((callee.object as AstNode).name);
        const arrBinding = resolveBinding(scope, arrName);
        if (arrBinding) mutatedArrayLengths.add(bindingKey(arrBinding, arrName));
      }
    }
    if (value.type === "ForOfStatement") {
      const left = value.left as AstNode;
      const right = value.right as AstNode;
      if (left.type === "VariableDeclaration" && left.kind === "const" && (left.declarations as AstNode[]).length === 1) {
        const decl = (left.declarations as AstNode[])[0]!;
        if ((decl.id as AstNode).type === "Identifier" && isStaticNumericArray(right, scope.parent ?? scope)) {
          scope.constNumbers.add(String((decl.id as AstNode).name));
        }
      }
    }
    for (const [key, child] of Object.entries(value)) if (!["start", "end", "type"].includes(key)) collect(child, scope, depth + 1);
  };
  function declarePattern(node: AstNode, scope: LexicalScope, isConst: boolean) {
    if (node.type === "Identifier") {
      const name = String(node.name);
      if (bannedNames.has(name) || globals.has(name)) throw new Error(`不能重定义保留名称 ${name}`);
      scope.declarations.add(name);
      if (isConst) scope.constNames.add(name);
    } else if (node.type === "RestElement") declarePattern(node.argument as AstNode, scope, isConst);
    else if (node.type === "AssignmentPattern") declarePattern(node.left as AstNode, scope, isConst);
    else if (node.type === "ArrayPattern") (node.elements as (AstNode | null)[]).forEach(item => { if (item) declarePattern(item, scope, isConst); });
    else if (node.type === "ObjectPattern") (node.properties as AstNode[]).forEach(item => declarePattern((item.value ?? item.argument) as AstNode, scope, isConst));
    else throw new Error("不支持的变量声明");
  }
  collect(tree, rootScope);
  return { scopes, rootScope, globals, localFunctions, functionNodeInfo, bindingKey, mutatedArrayLengths };
}

// 在 SDK 计算 programRef 之前统一入口，避免保存、预览和精确编辑引用不同源码。
export function normalizeKilnSource(code: string, helperNames: ReadonlySet<string>) {
  if (!/\b(?:import|export|kit)\b/.test(code)) return code;
  const tree = parseSource(code, true);
  const edits: { start: number; end: number; text: string }[] = [];
  let build: AstNode | undefined;
  const statements = tree.body as AstNode[];
  for (const [index, statement] of statements.entries()) {
    const exported = statement.type === "ExportDefaultDeclaration" || statement.type === "ExportNamedDeclaration";
    const fn = exported ? statement.declaration : statement;
    if (!isNode(fn) || fn.type !== "FunctionDeclaration" || !isNode(fn.id) || fn.id.name !== "build") {
      if (statement.type === "ImportDeclaration" || statement.type.startsWith("Export")) throw new Error(kilnSourceGuide);
      continue;
    }
    if (build) throw new Error(`只能声明一个建模入口。${kilnSourceGuide}`);
    build = fn;
    if (exported) {
      statements[index] = fn;
      edits.push({ start: statement.start, end: fn.start, text: "" });
    }
  }
  if (!build) return code;
  const params = build.params as AstNode[];
  const hasKit = params.length === 1 && params[0].type === "Identifier" && params[0].name === "kit";
  if (!hasKit && !edits.length) return code;
  if (!hasKit && params.length) throw new Error(kilnSourceGuide);
  const { scopes, rootScope, functionNodeInfo } = collectSourceScopes(tree, helperNames);
  if (hasKit) {
    const body = build.body as AstNode;
    const kitScope = functionNodeInfo.get(build)!.paramsScope;
    edits.push({ start: (build.id as AstNode).end, end: body.start, text: "()" });
    const visit = (node: AstNode, parent?: AstNode, outer?: AstNode): void => {
      if (node.type === "Identifier" && node.name === "kit" && resolveBinding(scopes.get(node), "kit") === kitScope) {
        if (parent?.type === "Property" && parent.key === node && !parent.shorthand) return;
        if (parent?.type === "MemberExpression" && parent.property === node && !parent.computed) return;
        if (parent?.type !== "MemberExpression" || parent.object !== node || parent.computed || parent.optional) throw new Error(kilnSourceGuide);
        const property = parent.property as AstNode;
        const name = String(property.name);
        const direct = outer?.type === "CallExpression" && outer.callee === parent && helperNames.has(name);
        const three = name === "THREE" && outer?.type === "MemberExpression" && outer.object === parent;
        if (!direct && !three) throw new Error(`不能使用 kit.${name}，请用 kiln_discover 查询真实 API。${kilnSourceGuide}`);
        edits.push({ start: parent.start, end: property.start, text: parent.start === node.start ? "" : " " });
      }
      for (const child of Object.values(node)) {
        if (isNode(child)) visit(child, node, parent);
        else if (Array.isArray(child)) child.forEach(item => { if (isNode(item)) visit(item, node, parent); });
      }
    };
    visit(body);
  }
  edits.sort((left, right) => left.start - right.start);
  let offset = 0;
  let source = rootScope.declarations.has("meta") ? "" : 'const meta={name:"Model"};\n';
  for (const edit of edits) {
    source += code.slice(offset, edit.start) + edit.text;
    offset = edit.end;
  }
  return source + code.slice(offset);
}

export function validateSourcePolicy(code: string, helperNames: ReadonlySet<string>) {
  const tree = parseSource(code);
  const { scopes, rootScope, globals, localFunctions, functionNodeInfo, bindingKey, mutatedArrayLengths } = collectSourceScopes(tree, helperNames);
  const build = localFunctions.get(bindingKey(rootScope, "build"));

  const loops: LoopFrame[] = [];
  const functionStack: LocalFunctionInfo[] = [];
  const mutatedBindings = new Set<string>();
  const localFnReferences = new Map<string, { parent?: AstNode; key?: string; callScope: LexicalScope }[]>();

  function requireBoundedInteger(node: AstNode, label: string, maximum: number, minimum: number, scope: LexicalScope, allowParamForward: boolean) {
    const resolved = resolveStaticInteger(node, scope, mutatedArrayLengths, bindingKey);
    if (resolved !== undefined) {
      if (resolved < minimum || resolved > maximum) throw new Error(`${label} 必须是 ${minimum}～${maximum} 的字面整数或常量整数`);
      return;
    }
    if (allowParamForward && node.type === "Identifier" && functionStack.length > 0) {
      const currentFn = functionStack[functionStack.length - 1]!;
      const paramName = String(node.name);
      const paramMeta = currentFn.params.get(paramName);
      if (paramMeta && resolveBinding(scope, paramName) === currentFn.paramsScope) {
        if (paramMeta.defaultNode) {
          const defaultVal = resolveStaticInteger(paramMeta.defaultNode, currentFn.paramsScope, mutatedArrayLengths, bindingKey);
          if (defaultVal === undefined || defaultVal < minimum || defaultVal > maximum) {
            throw new Error(`${label} 默认值必须是 ${minimum}～${maximum} 的字面整数或常量整数`);
          }
        }
        currentFn.constraints.push({ paramIndex: paramMeta.index, paramName, label, minimum, maximum, defaultNode: paramMeta.defaultNode });
        return;
      }
    }
    throw new Error(`${label} 必须是 ${minimum}～${maximum} 的字面整数或常量整数`);
  }

  function loopProduct() {
    let product = 1;
    for (const frame of loops) product *= frame.iterations;
    return product;
  }

  const visit = (node: AstNode, parent?: AstNode, key?: string): void => {
    const scope = scopes.get(node)!;
    const fnInfo = functionNodeInfo.get(node);
    if (fnInfo) functionStack.push(fnInfo);
    try {
      if (node.type === "Identifier") {
        const name = String(node.name);
        const property = parent?.type === "MemberExpression" && key === "property" && !parent.computed;
        const objectKey = parent?.type === "Property" && key === "key" && !parent.computed;
        const isFnDeclName = parent?.type === "FunctionDeclaration" && key === "id";
        if (!property && !objectKey) {
          const binding = resolveBinding(scope, name);
          if (name === "kit" && (!binding || (binding === build?.paramsScope && !build.params.get(name)?.defaultNode))) throw new Error(kilnSourceGuide);
          if (!globals.has(name) && !binding) throw new Error(`当前词法作用域没有声明 ${name}，请使用 kiln_discover 查询真实 API`);
          if (binding && !isFnDeclName) {
            const refKey = bindingKey(binding, name);
            if (localFunctions.has(refKey)) {
              const list = localFnReferences.get(refKey) ?? [];
              list.push({ parent, key, callScope: scope });
              localFnReferences.set(refKey, list);
            }
          }
        }
        if (["THREE", "Math"].includes(name) && !(parent?.type === "MemberExpression" && key === "object")) throw new Error(`${name} 只能通过明确的点属性使用`);
        if (!property && !objectKey && typedArrays.has(name) && !(parent?.type === "NewExpression" && key === "callee")) throw new Error("类型数组仅支持直接 new 的固定长度或字面数组，不能使用静态工厂或构造器别名");
        if (!property && !objectKey && helperNames.has(name) && boundedHelpers.has(name) && !(parent?.type === "CallExpression" && key === "callee")) throw new Error("受限细分 helper 只能直接调用，不能取别名、传作回调或用作构造器");
      }
      if (node.type === "Literal" && node.regex) throw new Error("模型源码不支持正则表达式");
      if (node.type === "Literal" && typeof node.value === "number" && !Number.isFinite(node.value)) throw new Error("数值必须有限");
      if (node.type === "Property" && (node.computed || node.kind !== "init")) throw new Error("不允许计算对象键、getter 或 setter");
      if (node.type === "Property" && bannedNames.has(String((node.key as AstNode).value ?? (node.key as AstNode).name))) throw new Error("对象字段包含禁止的能力名称");
      if (node.type === "MemberExpression") {
        const name = memberName(node, scope, loops);
        if (bannedNames.has(name) || name.startsWith("__")) throw new Error(`不允许的属性 ${name}`);
        if ((node.object as AstNode).type === "Identifier" && (node.object as AstNode).name === "THREE" && !threeNames.has(name)) throw new Error(`THREE.${name} 不在纯建模能力范围内`);
        if ((node.object as AstNode).type === "Identifier" && (node.object as AstNode).name === "THREE" && (geometrySegments[name] || polyhedronNames.has(name) || bufferAttributeNames.has(name) || keyframeTrackNames.has(name) || name === "ExtrudeGeometry" || name === "AnimationClip") && !(parent?.type === "NewExpression" && key === "callee")) throw new Error("受限分配类型只能直接 new，不能通过别名或静态工厂绕过参数校验");
      }
      if (node.type === "UnaryExpression" && !["-", "+", "!", "~", "typeof"].includes(String(node.operator))) throw new Error("不允许该一元运算");
      if (node.type === "AssignmentExpression" || node.type === "UpdateExpression") {
        const target = (node.left ?? node.argument) as AstNode;
        const name = rootName(target);
        const binding = name && resolveBinding(scope, name);
        if (!binding || loops.some(loop => loop.name === name && loop.scope === binding)) throw new Error("只能修改当前可见本地变量，循环计数器不能在循环体中重写");
        if (target.type === "Identifier") {
          if (binding.constNames.has(name!)) throw new Error(`不能重写常量 ${name}`);
          mutatedBindings.add(bindingKey(binding, name!));
        }
      }
      if (node.type === "CallExpression" && (node.callee as AstNode).type === "Identifier") {
        const name = String((node.callee as AstNode).name);
        if (helperNames.has(name) && boundedHelpers.has(name)) {
          const args = node.arguments as AstNode[];
          if (args.some(argument => argument.type === "SpreadElement")) throw new Error("受限 helper 参数不能展开，须明确提供可校验的分配参数");
          for (const index of helperSegments[name] ?? []) if (args[index]) requireBoundedInteger(args[index], `${name} 细分参数`, name === "subdivide" ? 4 : 64, name === "subdivide" ? 0 : 1, scope, true);
          const options = helperOptions[name];
          if (options && args[options.index]) {
            const value = args[options.index];
            if (value.type !== "ObjectExpression") throw new Error(`${name} options 必须是可校验的内联对象`);
            for (const property of value.properties as AstNode[]) {
              if (property.type !== "Property" || property.computed) throw new Error(`${name} options 不能展开或使用计算属性`);
              const field = String((property.key as AstNode).name ?? (property.key as AstNode).value);
              if (options.fields.includes(field)) requireBoundedInteger(property.value as AstNode, `${name} ${field}`, field === "iterations" ? 4 : 64, ["iterations", "divisions"].includes(field) ? 0 : 1, scope, true);
            }
          }
        }
      }
      if (node.type === "NewExpression") {
        const callee = node.callee as AstNode;
        const args = node.arguments as AstNode[];
        if (args.some(argument => argument.type === "SpreadElement")) throw new Error("构造器参数不能展开，须明确提供可校验的分配参数");
        if (callee.type === "Identifier" && typedArrays.has(String(callee.name))) {
          const first = args[0];
          const firstLength = first ? resolveStaticInteger(first, scope, mutatedArrayLengths, bindingKey) : undefined;
          if (!first || !(isLiteralArray(first) || (firstLength !== undefined && firstLength > 0 && firstLength <= 262144))) throw new Error("类型数组必须使用无展开的字面数组或不超过 262144 的固定长度");
        } else if (!(callee.type === "MemberExpression" && (callee.object as AstNode).type === "Identifier" && (callee.object as AstNode).name === "THREE" && threeNames.has(memberName(callee, scope, loops)))) throw new Error("只能构造明确允许的 THREE 类型或有界类型数组");
        if (callee.type === "MemberExpression") {
          const name = memberName(callee, scope, loops);
          if (bufferAttributeNames.has(name)) requireBoundedArray(args[0], `${name} 首参`);
          if (keyframeTrackNames.has(name)) {
            requireBoundedArray(args[1], `${name} times`);
            requireBoundedArray(args[2], `${name} values`);
          }
          for (const index of geometrySegments[name] ?? []) if (args[index]) requireBoundedInteger(args[index], `${name} 细分参数`, 64, 1, scope, true);
          if (polyhedronNames.has(name) && args[1]) requireBoundedInteger(args[1], `${name} detail`, 4, 0, scope, true);
          if (name === "ExtrudeGeometry" && args[1]) {
            const options = args[1];
            if (options.type !== "ObjectExpression") throw new Error("ExtrudeGeometry options 必须是可校验的内联对象");
            for (const property of options.properties as AstNode[]) {
              if (property.type !== "Property" || property.computed) throw new Error("ExtrudeGeometry options 不能展开或使用计算属性");
              const field = String((property.key as AstNode).name ?? (property.key as AstNode).value);
              if (["steps", "curveSegments", "bevelSegments"].includes(field)) requireBoundedInteger(property.value as AstNode, `ExtrudeGeometry ${field}`, 32, field === "bevelSegments" ? 0 : 1, scope, true);
            }
          }
        }
      }
      if (node.type === "ForStatement") {
        const init = node.init as AstNode;
        const declaration = init?.type === "VariableDeclaration" && (init.declarations as AstNode[]).length === 1 ? (init.declarations as AstNode[])[0] : undefined;
        const variable = declaration?.id as AstNode | undefined;
        const varName = variable?.type === "Identifier" ? String(variable.name) : "";
        const startVal = declaration?.init ? resolveStaticNumber(declaration.init as AstNode, scope, mutatedArrayLengths, bindingKey) : undefined;
        const test = node.test as AstNode;
        const testOp = test?.type === "BinaryExpression" ? String(test.operator) : "";
        const endNode = test?.type === "BinaryExpression" ? test.right as AstNode : undefined;
        const endVal = endNode ? resolveStaticNumber(endNode, scope, mutatedArrayLengths, bindingKey) : undefined;
        const update = node.update as AstNode;
        let step: number | undefined;
        let ascending = false;
        if (varName && test?.type === "BinaryExpression" && (test.left as AstNode).type === "Identifier" && (test.left as AstNode).name === varName) {
          const isAscOp = testOp === "<" || testOp === "<=";
          const isDescOp = testOp === ">" || testOp === ">=";
          if (isAscOp && update?.type === "UpdateExpression" && update.operator === "++" && (update.argument as AstNode).type === "Identifier" && (update.argument as AstNode).name === varName) {
            ascending = true; step = 1;
          } else if (isAscOp && update?.type === "AssignmentExpression" && update.operator === "+=" && (update.left as AstNode).type === "Identifier" && (update.left as AstNode).name === varName) {
            const s = resolveStaticNumber(update.right as AstNode, scope, mutatedArrayLengths, bindingKey);
            if (s !== undefined && s >= 1e-6 && s <= maxLoopBoundCoord) { ascending = true; step = s; }
          } else if (isAscOp && update?.type === "AssignmentExpression" && update.operator === "=" && (update.left as AstNode).type === "Identifier" && (update.left as AstNode).name === varName && (update.right as AstNode).type === "BinaryExpression" && (update.right as AstNode).operator === "+") {
            const rhs = update.right as AstNode;
            const other = (rhs.left as AstNode).type === "Identifier" && (rhs.left as AstNode).name === varName ? rhs.right as AstNode
              : (rhs.right as AstNode).type === "Identifier" && (rhs.right as AstNode).name === varName ? rhs.left as AstNode : undefined;
            const s = other ? resolveStaticNumber(other, scope, mutatedArrayLengths, bindingKey) : undefined;
            if (s !== undefined && s >= 1e-6 && s <= maxLoopBoundCoord) { ascending = true; step = s; }
          } else if (isDescOp && update?.type === "UpdateExpression" && update.operator === "--" && (update.argument as AstNode).type === "Identifier" && (update.argument as AstNode).name === varName) {
            ascending = false; step = 1;
          } else if (isDescOp && update?.type === "AssignmentExpression" && update.operator === "-=" && (update.left as AstNode).type === "Identifier" && (update.left as AstNode).name === varName) {
            const s = resolveStaticNumber(update.right as AstNode, scope, mutatedArrayLengths, bindingKey);
            if (s !== undefined && s >= 1e-6 && s <= maxLoopBoundCoord) { ascending = false; step = s; }
          } else if (isDescOp && update?.type === "AssignmentExpression" && update.operator === "=" && (update.left as AstNode).type === "Identifier" && (update.left as AstNode).name === varName && (update.right as AstNode).type === "BinaryExpression" && (update.right as AstNode).operator === "-" && ((update.right as AstNode).left as AstNode).type === "Identifier" && ((update.right as AstNode).left as AstNode).name === varName) {
            const s = resolveStaticNumber((update.right as AstNode).right as AstNode, scope, mutatedArrayLengths, bindingKey);
            if (s !== undefined && s >= 1e-6 && s <= maxLoopBoundCoord) { ascending = false; step = s; }
          }
        }
        let iterations: number | undefined;
        if (startVal !== undefined && endVal !== undefined && step !== undefined
          && Math.abs(startVal) <= maxLoopBoundCoord && Math.abs(endVal) <= maxLoopBoundCoord) {
          const inclusive = testOp === "<=" || testOp === ">=";
          const diff = ascending ? endVal - startVal : startVal - endVal;
          if (diff < -1e-9 || (!inclusive && diff <= 1e-9)) {
            iterations = 0;
          } else if (inclusive) {
            iterations = Math.floor((diff + 1e-9) / step) + 1;
          } else {
            iterations = Math.ceil((diff - 1e-9) / step);
          }
        } else if (ascending && startVal !== undefined && startVal >= 0 && startVal <= maxLoopIterations && step !== undefined && step >= 1 && endNode) {
          // 支持遍历本地字面初始化数组（即使前序有界循环曾 push 过），前提是当前循环体不再修改该数组长度。
          const arrBound = extractArrayLengthUpperBound(endNode, scope, mutatedArrayLengths, bindingKey);
          if (arrBound && !bodyMutatesArray(node.body, arrBound.binding, arrBound.name, scopes)) {
            iterations = Math.min(maxLoopIterations, 64);
          } else if (endNode.type === "Identifier" && functionStack.length > 0 && Number.isInteger(startVal) && Number.isInteger(step)) {
            // 支持本地辅助函数形参透传循环上界，静态核查所有调用点的上界实参。
            const currentFn = functionStack[functionStack.length - 1]!;
            const paramName = String(endNode.name);
            const paramMeta = currentFn.params.get(paramName);
            const maxEnd = Math.min(maxLoopIterations, Math.floor(maxNestedLoopIterations / Math.max(1, loopProduct())) * step + startVal);
            if (paramMeta && resolveBinding(scope, paramName) === currentFn.paramsScope) {
              if (paramMeta.defaultNode) {
                const defaultVal = resolveStaticInteger(paramMeta.defaultNode, currentFn.paramsScope, mutatedArrayLengths, bindingKey);
                if (defaultVal === undefined || defaultVal < 0 || defaultVal > maxEnd) {
                  throw new Error(`循环上界形参 ${paramName} 默认值必须是 0～${maxEnd} 的常量整数`);
                }
              }
              currentFn.constraints.push({ paramIndex: paramMeta.index, paramName, label: `循环上界 ${paramName}`, minimum: 0, maximum: maxEnd, defaultNode: paramMeta.defaultNode });
              iterations = Math.min(maxLoopIterations, Math.max(1, Math.floor(maxEnd / step)));
            }
          }
        }
        if (!varName || iterations === undefined || iterations > maxLoopIterations || loops.length >= maxLoopDepth || loopProduct() * Math.max(1, iterations) > maxNestedLoopIterations) {
          throw new Error(`循环仅支持最多 ${maxLoopDepth} 层有界循环（单层 ≤${maxLoopIterations} 次且嵌套总次数 ≤${maxNestedLoopIterations}），起止和步长须为静态数值、const 常量、静态数组长度或受检函数形参`);
        }
        visit(init, node, "init"); visit(test, node, "test"); visit(update, node, "update");
        loops.push({ name: varName, scope: resolveBinding(scope, varName)!, iterations: Math.max(1, iterations), isNumeric: true });
        try { visit(node.body as AstNode, node, "body"); }
        finally { loops.pop(); }
        return;
      }
      if (node.type === "ForOfStatement") {
        const left = node.left as AstNode;
        const right = node.right as AstNode;
        const declaration = left?.type === "VariableDeclaration" && (left.declarations as AstNode[]).length === 1 ? (left.declarations as AstNode[])[0] : undefined;
        const outerScope = scope.parent ?? scope;
        let length = resolveStaticArrayLength(right, outerScope, mutatedArrayLengths, bindingKey);
        if (length === undefined) {
          const localArr = resolveLocalArrayBinding(right, outerScope);
          if (localArr && !bodyMutatesArray(node.body, localArr.binding, localArr.name, scopes)) {
            length = Math.min(maxLoopIterations, 64);
          }
        }
        if (!declaration || length === undefined || length > maxLoopIterations || loops.length >= maxLoopDepth || loopProduct() * Math.max(1, length) > maxNestedLoopIterations) {
          throw new Error(`for...of 仅支持遍历长度 ≤${maxLoopIterations} 的静态字面数组或本地 const 数组，且嵌套最多 ${maxLoopDepth} 层、总次数 ≤${maxNestedLoopIterations}`);
        }
        visit(left, node, "left");
        visit(right, node, "right");
        const varId = declaration.id as AstNode;
        const loopName = varId.type === "Identifier" ? String(varId.name) : "";
        const loopScope = loopName ? resolveBinding(scope, loopName) : undefined;
        loops.push({ name: loopName, scope: loopScope ?? scope, iterations: Math.max(1, length), isNumeric: Boolean(loopName && scope.constNumbers.has(loopName)) });
        try { visit(node.body as AstNode, node, "body"); }
        finally { loops.pop(); }
        return;
      }
      for (const [childKey, child] of Object.entries(node)) {
        if (isNode(child)) visit(child, node, childKey);
        else if (Array.isArray(child)) child.forEach(item => { if (isNode(item)) visit(item, node, childKey); });
      }
    } finally {
      if (fnInfo) functionStack.pop();
    }
  };
  visit(tree);

  // 对透传了受限细分参数的本地辅助函数，静态核验每个调用点的实参边界并禁止取别名。
  for (const fnInfo of localFunctions.values()) {
    if (fnInfo.constraints.length === 0) continue;
    for (const constraint of fnInfo.constraints) {
      if (mutatedBindings.has(bindingKey(fnInfo.paramsScope, constraint.paramName))) {
        throw new Error(`${constraint.label} 对应的形参 ${constraint.paramName} 不能在函数体内被修改`);
      }
    }
    const refs = localFnReferences.get(fnInfo.key) ?? [];
    for (const ref of refs) {
      if (!(ref.parent?.type === "CallExpression" && ref.key === "callee")) {
        throw new Error(`传递细分参数的辅助函数 ${fnInfo.name} 只能直接调用，不能取别名、传作回调或用作构造器`);
      }
      const callArgs = ref.parent.arguments as AstNode[];
      if (callArgs.some(arg => arg.type === "SpreadElement")) {
        throw new Error(`调用 ${fnInfo.name} 时参数不能展开，须明确提供可校验的细分参数`);
      }
      for (const constraint of fnInfo.constraints) {
        const arg = callArgs[constraint.paramIndex];
        if (!arg) {
          if (!constraint.defaultNode) throw new Error(`${constraint.label} 必须是 ${constraint.minimum}～${constraint.maximum} 的字面整数或常量整数`);
          continue;
        }
        requireBoundedInteger(arg, constraint.label, constraint.maximum, constraint.minimum, ref.callScope, false);
      }
    }
  }
}
