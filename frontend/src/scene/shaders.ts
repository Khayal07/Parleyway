/** The pictures of the city, as programs for the graphics card. Lengths are metres in the scene. */

const COMMON = `
precision highp float;
precision highp int;
uniform vec3 u_eye, u_S, u_sunCol, u_skyTop, u_skyMid, u_horizon;
uniform float u_D, u_sunI, u_glow; // u_D: from the camera to the middle of the picture

vec3 sky(vec3 d) {
  float e = max(d.z, 0.);
  vec3 c = mix(u_horizon, u_skyMid, smoothstep(0., .13, e));
  c = mix(c, u_skyTop, smoothstep(.09, .5, e));
  float a = max(dot(d, u_S), 0.);
  return mix(c, mix(u_sunCol, vec3(1., .97, .9), .25), u_glow * (pow(a, 5.) * .3 + pow(a, 90.) * .5));
}
float haze(float d) { return 1. - exp(-pow(max(d - u_D * 1.15, 0.) / (u_D * 3.4), 1.25)); }
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
`;

/** Houses, domes and trees. u_flat presses everything to the ground along the light: that is the shadow. */
export const HOUSE_VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec4 a_p;
layout(location=1) in vec2 a_c;
uniform mat4 u_m;
uniform vec2 u_off;    // middle of the tile
uniform vec3 u_roomAt; // middle and width of the area that u_room covers
uniform sampler2D u_room;
uniform float u_rise;
uniform vec3 u_flat;
out vec3 v_w;
flat out float v_seed, v_kind;
flat out vec2 v_c;
void main() {
  v_kind = floor(a_p.w / 256.);
  v_seed = (a_p.w - v_kind * 256.) / 255.;
  v_c = a_c * .1 + u_off;
  float h = 1.;
  // Roofs next to the thread sink, so that it is never hidden in a narrow street. Landmarks stay.
  if (v_kind < .5 || v_kind > 1.5 && v_kind < 2.5)
    h = mix(1., .16, textureLod(u_room, (v_c - u_roomAt.xy) / u_roomAt.z + .5, 0.).r);
  float t = clamp(u_rise * 1.6 - v_seed * .6, 0., 1.);
  h *= 1. - pow(1. - t, 3.);
  vec3 p = vec3(a_p.xy * .1 + u_off, a_p.z * .1 * h);
  v_w = p;
  if (u_flat.z > .5) p = vec3(p.xy + u_flat.xy * p.z, 0.);
  gl_Position = u_m * vec4(p, 1.);
}`;

export const HOUSE_FRAGMENT = `#version 300 es
${COMMON}
in vec3 v_w;
flat in float v_seed, v_kind;
flat in vec2 v_c;
out vec4 o;
uniform vec3 u_amb, u_low, u_wall, u_roof, u_dome, u_tree, u_lampCol;
uniform float u_win;
void main() {
  vec3 n = normalize(cross(dFdx(v_w), dFdy(v_w))), view = u_eye - v_w;
  if (dot(n, view) < 0.) n = -n;
  float d = length(view), up = smoothstep(.35, .75, n.z);

  vec3 base = mix(u_wall, u_roof, up) * (.86 + .14 * v_seed);
  base = mix(base, base * vec3(1., .95, .89), step(.6, fract(v_seed * 7.3)) * .7);
  if (v_kind > 2.5) base = u_dome * (.97 + .06 * v_seed);
  else if (v_kind > 1.5) base = u_tree * (.85 + .3 * v_seed);
  else if (v_kind > .5) base = mix(base, u_dome, up * .35);

  float corner = mix(mix(.6, 1., smoothstep(0., 13., v_w.z)), 1., up); // darker near the ground
  vec3 c = base * (mix(u_low, u_amb, n.z * .5 + .5) * corner
    + u_sunCol * u_sunI * (max(dot(n, u_S), 0.) + up * .24 * u_glow * (1. - u_S.z * 1.6)));

  bool house = v_kind < .5, landmark = v_kind > .5 && v_kind < 1.5 || v_kind > 2.5;
  if (u_win > .001 && up < .5 && v_kind < 1.5) { // windows
    vec2 t = normalize(vec2(-n.y, n.x)), g = vec2(dot(v_w.xy, t) / 3.1, (v_w.z - 1.) / 3.3);
    vec2 id = floor(g), f = fract(g);
    float on = step(.66 - .16 * u_win, hash(id + floor(v_c * .37) + v_seed * 91.)) * step(0., g.y);
    float far = smoothstep(.25, .7, max(fwidth(g.x), fwidth(g.y)));
    float pane = step(.3, f.x) * step(f.x, .72) * step(.28, f.y) * step(f.y, .76);
    c = mix(c, u_lampCol * (.75 + .35 * hash(id.yx + v_seed)), mix(on * pane, .085, far) * u_win * (house ? .9 : .35));
  }
  if (landmark) // floodlight
    c = mix(c, u_lampCol * vec3(.92, .86, .78) * (.55 + .45 * smoothstep(60., 0., v_w.z)),
      u_win * (v_kind > 2.5 ? .3 : .5) * (1. - up * .55));

  c = mix(c, sky(normalize(vec3(-view.xy, 0.))), haze(d));
  o = vec4(c, 1.);
}`;

export const WHITE_FRAGMENT = `#version 300 es
precision mediump float;
out vec4 o;
void main() { o = vec4(1.); }`;

/** One rectangle over the whole picture: sky above the horizon, shadows and haze on the ground. */
export const AIR_VERTEX = `#version 300 es
precision highp float;
uniform vec3 u_ray[4];
out vec3 v_d;
out vec2 v_uv;
void main() {
  int i = gl_VertexID;
  vec2 q = vec2(i & 1, i >> 1);
  v_uv = q;
  v_d = u_ray[i];
  gl_Position = vec4(q * 2. - 1., 0., 1.);
}`;

export const AIR_FRAGMENT = `#version 300 es
${COMMON}
in vec3 v_d;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_sh;
uniform vec3 u_shade;
uniform float u_shadeA, u_stars;
uniform vec2 u_px;
void main() {
  vec3 d = normalize(v_d);
  float grain = (hash(gl_FragCoord.xy * .013) - .5) / 200.; // hides the steps in the soft gradient
  if (d.z >= -.0005) {
    vec3 c = sky(d);
    c = mix(c, vec3(1., .93, .8), u_glow * .6 * pow(smoothstep(.985, 1., dot(d, u_S)), 2.));
    if (u_stars > .01) {
      vec2 q = vec2(atan(d.x, d.y) * 170., d.z * 170.);
      c += vec3(.75, .82, 1.) * step(.985, hash(floor(q))) * smoothstep(.32, 0., distance(fract(q), vec2(.5)))
        * u_stars * smoothstep(.04, .3, d.z) * .55;
    }
    o = vec4(c + grain, 1.);
    return;
  }
  float s = (texture(u_sh, v_uv + u_px * vec2(.5, 1.5)).r + texture(u_sh, v_uv + u_px * vec2(-1.5, .5)).r
    + texture(u_sh, v_uv + u_px * vec2(1.5, -.5)).r + texture(u_sh, v_uv + u_px * vec2(-.5, -1.5)).r) * .25;
  float f = haze(u_eye.z / -d.z), a = s * u_shadeA;
  vec3 far = sky(normalize(vec3(d.xy, 0.)));
  o = vec4(u_shade * a * (1. - f) + far * f + grain * f, 1. - (1. - a) * (1. - f));
}`;

export const WATER_VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_p;
uniform mat4 u_m;
uniform float u_unit;
uniform vec2 u_off;
out vec2 v_w;
void main() {
  v_w = a_p * u_unit + u_off;
  gl_Position = u_m * vec4(v_w, 0., 1.);
}`;

/** u_mask knows which fine tiles are there: inside them the rough far water is left out. */
export const WATER_FRAGMENT = `#version 300 es
${COMMON}
in vec2 v_w;
out vec4 o;
uniform vec3 u_water;
uniform highp sampler2D u_mask;
uniform vec4 u_maskAt; // south west corner, size of a tile, 1 to use the mask
void main() {
  if (u_maskAt.w > .5) {
    ivec2 cell = ivec2(floor((v_w - u_maskAt.xy) / u_maskAt.z));
    if (all(greaterThanEqual(cell, ivec2(0))) && all(lessThan(cell, ivec2(64))) && texelFetch(u_mask, cell, 0).r > .5) discard;
  }
  vec3 view = vec3(v_w, 0.) - u_eye;
  float d = length(view);
  view /= d;
  float fade = 1. / (1. + d / 2600.);
  vec2 p = v_w;
  vec2 w = vec2(noise(p / 17.) + .5 * noise(p / 7. + 9.) - .75, noise(p / 15. + 31.) + .5 * noise(p / 6. + 50.) - .75);
  vec3 n = normalize(vec3(w * .11 * fade + (noise(p / 240.) - .5) * .03, 1.));
  vec3 r = reflect(view, n);
  r.z = abs(r.z);
  float mirror = .03 + .97 * pow(1. - max(dot(-view, n), 0.), 4.);
  vec3 deep = u_water * (.94 + .12 * noise(p / 420.));
  vec3 c = mix(deep, sky(r), clamp(mirror * .78, 0., .82));
  float s = max(dot(r, u_S), 0.);
  c = mix(c, vec3(1., .95, .86) * .5 + u_sunCol * .5, u_glow * clamp(pow(s, 300.) * .85 + pow(s, 30.) * .2, 0., 1.));
  o = vec4(c, 1.);
}`;

export const THREAD_VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_p;
layout(location=1) in vec2 a_n;
layout(location=2) in float a_l;
uniform mat4 u_m;
uniform float u_w, u_D;
uniform vec3 u_eye;
out float v_l, v_s;
out vec2 v_w;
void main() {
  v_l = a_l;
  v_s = sign(float(gl_VertexID & 1) - .5);
  v_w = a_p + a_n * u_w * clamp(distance(u_eye, vec3(a_p, 0.)) / u_D, .8, 2.4);
  gl_Position = u_m * vec4(v_w, 1.5, 1.);
}`;

export const THREAD_FRAGMENT = `#version 300 es
${COMMON}
in float v_l, v_s;
in vec2 v_w;
out vec4 o;
uniform vec4 u_col;
uniform vec3 u_case;
uniform vec2 u_cut;
uniform float u_dash, u_dashLength;
void main() {
  if (v_l < u_cut.x || v_l > u_cut.y) discard;
  float a = u_col.a;
  if (u_dash > 0.) a *= mix(1., smoothstep(.42, .5, abs(fract(v_l / u_dashLength) - .5) * 2. - .02), u_dash);
  float e = abs(v_s), q = fwidth(v_s);
  vec3 c = mix(u_col.rgb, u_case, smoothstep(.6 - q, .6 + q, e));
  a *= 1. - smoothstep(1. - q * 1.5, 1., e);
  a *= 1. - haze(distance(vec3(v_w, 0.), u_eye)) * .7;
  o = vec4(c * a, a);
}`;

export const COLUMN_VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec3 a_p;
layout(location=1) in vec3 a_n;
uniform mat4 u_m;
uniform vec4 u_at; // x, y, z of the foot, radius
uniform float u_h;
uniform vec3 u_flat;
out vec3 v_n, v_w;
out float v_turn;
out vec2 v_cap;
void main() {
  vec3 p = vec3(u_at.xy + a_p.xy * u_at.w, u_at.z + a_p.z * u_h);
  v_n = a_n;
  v_w = p;
  v_turn = atan(a_p.y, a_p.x);
  v_cap = a_p.xy;
  if (u_flat.z > .5) p = vec3(p.xy + u_flat.xy * p.z, 0.);
  gl_Position = u_m * vec4(p, 1.);
}`;

export const COLUMN_FRAGMENT = `#version 300 es
${COMMON}
in vec3 v_n, v_w;
in float v_turn;
in vec2 v_cap;
out vec4 o;
uniform vec4 u_col;
uniform vec2 u_over; // from this height on the column is striped, and how strongly
uniform float u_r;
void main() {
  vec3 n = normalize(v_n), base = u_col.rgb;
  if (n.z > .9) base = mix(vec3(1.), base, smoothstep(.56, .62, length(v_cap)));
  if (u_over.y > 0. && v_w.z > u_over.x) {
    float s = fract((v_w.z + v_turn * u_r * 1.1) / (u_r * 2.4)), q = fwidth(s);
    base = mix(base, mix(vec3(1.), vec3(.07, .13, .2), smoothstep(.5 - q, .5 + q, s)), u_over.y);
  }
  float side = max(dot(n, u_S), 0.) * u_sunI, v = max(dot(n, normalize(u_eye - v_w)), 0.);
  vec3 c = base * (mix(.62, .98, n.z * .5 + .5) + side * .55) + vec3(1.) * pow(1. - v, 3.) * .1;
  c = mix(c, sky(normalize(vec3(v_w.xy - u_eye.xy, 0.))), haze(distance(v_w, u_eye)) * .5);
  o = vec4(c, 1.) * u_col.a;
}`;
