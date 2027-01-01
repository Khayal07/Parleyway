/** Small helpers around WebGL 2. */

export interface Program {
  program: WebGLProgram;
  /** Uniforms by name. One that the compiler has dropped is missing, and WebGL ignores null. */
  at: Record<string, WebGLUniformLocation | null>;
}

export function makeProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string): Program {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("WebGL: the context is lost");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`WebGL: ${gl.getShaderInfoLog(shader)}`);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`WebGL: ${gl.getProgramInfoLog(program)}`);
  const at: Program["at"] = {};
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < count; i++) {
    const name = gl.getActiveUniform(program, i)?.name.replace("[0]", "");
    if (name) at[name] = gl.getUniformLocation(program, name);
  }
  return { program, at };
}

export interface Shape {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  count: number;
  /** Type of the index numbers. */
  type: number;
}

/** Where a value lies in the vertex data, in bytes. */
export type Attribute = [location: number, size: number, type: number, stride: number, offset: number];

export function makeShape(
  gl: WebGL2RenderingContext,
  vertices: ArrayBufferView,
  indices: Uint16Array | Uint32Array,
  attributes: Attribute[],
): Shape {
  const before = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
  const vao = gl.createVertexArray();
  const buffers = [gl.createBuffer(), gl.createBuffer()];
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffers[0]);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers[1]);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  for (const [location, size, type, stride, offset] of attributes) {
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, type, false, stride, offset);
  }
  gl.bindVertexArray(before);
  return { vao, buffers, count: indices.length, type: indices instanceof Uint16Array ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT };
}

export function dropShape(gl: WebGL2RenderingContext, shape: Shape) {
  gl.deleteVertexArray(shape.vao);
  for (const b of shape.buffers) gl.deleteBuffer(b);
}

export function drawShape(gl: WebGL2RenderingContext, shape: Shape) {
  if (!shape.count) return;
  gl.bindVertexArray(shape.vao);
  gl.drawElements(gl.TRIANGLES, shape.count, shape.type, 0);
}

/** A soft picture that ends at its edges. */
export function smooth(gl: WebGL2RenderingContext, filter: number = gl.LINEAR) {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

/** A tube with a flat top, and a ball: radius 1, height 1. */
export function cylinder(gl: WebGL2RenderingContext): Shape {
  const v: number[] = [];
  const index: number[] = [];
  const sides = 32;
  for (let i = 0; i <= sides; i++) {
    const a = (i / sides) * 2 * Math.PI;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    v.push(c, s, 0, c, s, 0, c, s, 1, c, s, 0, c, s, 1, 0, 0, 1);
  }
  v.push(0, 0, 1, 0, 0, 1);
  const top = (sides + 1) * 3;
  for (let i = 0; i < sides; i++) {
    const a = i * 3;
    const b = a + 3;
    index.push(a, b, b + 1, a, b + 1, a + 1, a + 2, b + 2, top);
  }
  return solid(gl, v, index);
}

export function ball(gl: WebGL2RenderingContext): Shape {
  const v: number[] = [];
  const index: number[] = [];
  const [round, rows] = [20, 12];
  for (let j = 0; j <= rows; j++)
    for (let i = 0; i <= round; i++) {
      const t = (j / rows) * Math.PI;
      const a = (i / round) * 2 * Math.PI;
      const p = [Math.sin(t) * Math.cos(a), Math.sin(t) * Math.sin(a), Math.cos(t)];
      v.push(...p, ...p);
    }
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < round; i++) {
      const a = j * (round + 1) + i;
      index.push(a, a + 1, a + round + 2, a, a + round + 2, a + round + 1);
    }
  return solid(gl, v, index);
}

const solid = (gl: WebGL2RenderingContext, v: number[], index: number[]) =>
  makeShape(gl, new Float32Array(v), new Uint16Array(index), [
    [0, 3, gl.FLOAT, 24, 0],
    [1, 3, gl.FLOAT, 24, 12],
  ]);
