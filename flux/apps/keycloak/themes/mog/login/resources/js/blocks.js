/*
 * Animated block field behind the login form: an isometric grid whose blocks
 * rise and fall like workloads on a cluster. A second pass draws the login
 * panel as a sheet of glass that refracts the blocks behind it.
 *
 * Purely decorative: it reacts to the pointer, to submitting and to a failed
 * login, never to what is typed. Without WebGL2, or when the visitor prefers reduced motion, the
 * static SVG from mog.css stays in place.
 */
(() => {
  const root = document.documentElement;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: "low-power",
  });
  if (!gl) return;

  const VERTEX = `#version 300 es
    layout(location = 0) in vec2 aCell;
    uniform vec2 uScale, uOrigin;       // clip units per world unit, clip offset
    uniform vec2 uPointer;              // cell under the cursor
    uniform float uTime, uHover, uBusy;
    uniform float uErrorAge;            // seconds since the error wave left the panel
    out vec2 vUv;
    out float vHeight, vActive, vError, vDrop;
    flat out int vFace;

    float hash(vec2 p) {
      p = fract(p * vec2(0.1231, 0.1547));
      p += dot(p, p.yx + 33.33);
      return fract((p.x + p.y) * p.x * 7.13 + p.y);
    }

    const vec2 QUAD[6] = vec2[6](
      vec2(0, 0), vec2(1, 0), vec2(1, 1), vec2(0, 0), vec2(1, 1), vec2(0, 1));
    const float HALF = 0.455;
    const float FLOOR = -3.0;

    void main() {
      vFace = gl_VertexID / 6;
      vUv = QUAD[gl_VertexID % 6];

      float seed = hash(aCell + 50.0);
      // Distance on screen from the login panel in the centre.
      float dist = length(vec2((aCell.x - aCell.y) * 0.7071, (aCell.x + aCell.y) * 0.4082));

      // Slow swell plus an individual step for every block.
      float swell = sin(aCell.x * 0.42 + uTime * 0.34) * cos(aCell.y * 0.37 - uTime * 0.27);
      float step_ = smoothstep(-0.25, 0.25, sin(uTime * (0.18 + 0.2 * seed) + seed * 41.0));
      float h = 0.55 + 0.45 * swell + (0.25 + 0.95 * seed) * step_;

      // A few blocks are lit at any time and hand over to others.
      float slot = sin(uTime * 0.31 + hash(aCell * 1.7 + 9.0) * 62.8);
      float glow = smoothstep(0.90, 0.985, slot);

      vec2 away = aCell - uPointer;
      float near = exp(-dot(away, away) * 0.16) * uHover;
      h += near * 0.9;
      glow = max(glow, near * 0.55);

      // Fast effects only change colour. Moving many blocks quickly is hard on the eyes.
      float d = (dist - uErrorAge * 11.0) / 2.2;
      float error = exp(-d * d) * exp(-uErrorAge * 0.45);
      glow = max(glow, error);

      float sweep = pow(0.5 + 0.5 * sin(dist * 0.75 - uTime * 3.0), 6.0) * uBusy;
      glow = max(glow, sweep);

      vHeight = h;
      vActive = glow;
      vError = error;

      vec2 q = vUv * 2.0 - 1.0;
      vec3 p;
      if (vFace == 0) p = vec3(q.x * HALF, h, q.y * HALF);
      else if (vFace == 1) p = vec3(q.x * HALF, mix(FLOOR, h, vUv.y), HALF);
      else p = vec3(HALF, mix(FLOOR, h, vUv.y), -q.x * HALF);
      vDrop = h - p.y;
      p.xz += aCell;

      vec2 view = vec2((p.x - p.z) * 0.70711, (2.0 * p.y - p.x - p.z) * 0.40825);
      float depth = -(p.x + p.y + p.z) * 0.57735;
      gl_Position = vec4(view * uScale + uOrigin, depth / 60.0, 1.0);
    }`;

  const FRAGMENT = `#version 300 es
    precision highp float;
    in vec2 vUv;
    in float vHeight, vActive, vError, vDrop;
    flat in int vFace;
    uniform vec3 uBackground, uTop, uLeft, uRight, uAccent, uDanger;
    out vec4 color;

    void main() {
      vec3 lit = mix(uAccent, uDanger, clamp(vError * 5.0, 0.0, 1.0));
      vec3 c;
      if (vFace == 0) {
        c = mix(uRight, uTop, 0.55 + 0.45 * clamp(vHeight * 0.5, 0.0, 1.0));
        c = mix(c, lit, vActive);
        // Fine bright edge, constant width on screen.
        vec2 e = min(vUv, 1.0 - vUv) / fwidth(vUv);
        c = mix(c, mix(vec3(1.0), lit, 0.35), (1.0 - smoothstep(0.6, 1.6, min(e.x, e.y))) * (0.10 + 0.35 * vActive));
      } else {
        c = vFace == 1 ? uLeft : uRight;
        // Light spills down the sides, then the gaps fall into shade.
        c = mix(c, lit * (vFace == 1 ? 0.62 : 0.80), vActive * exp(-vDrop * 1.1));
        c = mix(c, uBackground, smoothstep(0.2, 2.6, vDrop) * 0.75);
      }
      color = vec4(c, 1.0);
    }`;

  const GLASS_VERTEX = `#version 300 es
    void main() {
      vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
    }`;

  const GLASS_FRAGMENT = `#version 300 es
    precision highp float;
    uniform sampler2D uScene;
    uniform vec2 uCenter, uHalf;        // panel in device pixels
    uniform float uRadius, uPx;         // corner radius, device pixels per CSS pixel
    uniform vec4 uTint;
    out vec4 color;

    float panel(vec2 p) {
      vec2 q = abs(p) - uHalf + uRadius;
      return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uRadius;
    }

    vec3 frost(vec2 at, float radius, vec2 size) {
      float lod = max(log2(radius * 0.7), 0.0);
      vec3 sum = textureLod(uScene, at / size, lod).rgb * 2.0;
      for (int i = 0; i < 12; i++) {
        float a = float(i) * 2.39996;
        vec2 o = vec2(cos(a), sin(a)) * sqrt((float(i) + 0.5) / 12.0) * radius * 1.8;
        sum += textureLod(uScene, (at + o) / size, lod).rgb;
      }
      return sum / 14.0;
    }

    void main() {
      vec2 size = vec2(textureSize(uScene, 0));
      vec2 p = gl_FragCoord.xy - uCenter;
      float d = panel(p);
      vec3 scene = texelFetch(uScene, ivec2(gl_FragCoord.xy), 0).rgb;
      color = vec4(scene, 1.0);
      if (d > 1.0) return;

      vec2 normal = normalize(vec2(
        panel(p + vec2(1, 0)) - panel(p - vec2(1, 0)),
        panel(p + vec2(0, 1)) - panel(p - vec2(0, 1))) + 1e-5);
      float depth = max(-d, 0.0) / uPx;

      // The rounded rim works as a lens and bends the view back inwards.
      const float RIM = 30.0;
      float t = clamp(1.0 - depth / RIM, 0.0, 1.0);
      float bend = (1.0 - sqrt(1.0 - t * t)) * 78.0 * uPx;
      float body = smoothstep(3.0, RIM * 1.15, depth);

      vec3 glass;
      if (t > 0.0) {
        float radius = mix(0.6, 4.5, body) * uPx;
        glass.r = frost(gl_FragCoord.xy - normal * bend * 0.975, radius, size).r;
        glass.g = frost(gl_FragCoord.xy - normal * bend, radius, size).g;
        glass.b = frost(gl_FragCoord.xy - normal * bend * 1.025, radius, size).b;
      } else {
        glass = frost(gl_FragCoord.xy, 4.5 * uPx, size);
      }
      glass = mix(vec3(dot(glass, vec3(0.299, 0.587, 0.114))), glass, 1.25);
      glass = mix(glass, uTint.rgb, uTint.a * mix(0.30, 1.0, body));

      // Light catches the edge top left and leaves bottom right.
      float facing = dot(normal, normalize(vec2(-0.55, 0.83)));
      float shine = pow(abs(facing), 2.5) * (facing > 0.0 ? 1.0 : 0.6);
      float line = 1.0 - smoothstep(0.6, 2.0, depth);
      glass += line * (0.10 + 0.65 * shine) + pow(t, 5.0) * 0.16 * shine;

      color.rgb = mix(scene, clamp(glass, 0.0, 1.0), clamp(0.5 - d, 0.0, 1.0));
    }`;

  const COPY_FRAGMENT = `#version 300 es
    precision highp float;
    uniform sampler2D uScene;
    out vec4 color;
    void main() { color = texelFetch(uScene, ivec2(gl_FragCoord.xy), 0); }`;

  function build(vertex, fragment) {
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
    console.warn("blocks:", gl.getProgramInfoLog(program),
      ...gl.getAttachedShaders(program).map((shader) => gl.getShaderInfoLog(shader)));
    return null;
  }

  const program = build(VERTEX, FRAGMENT);
  const glass = build(GLASS_VERTEX, GLASS_FRAGMENT);
  const copy = build(GLASS_VERTEX, COPY_FRAGMENT);
  if (!program || !glass || !copy) return;
  gl.useProgram(program);
  const uniform = (name) => gl.getUniformLocation(program, name);
  const pane = Object.fromEntries(["uCenter", "uHalf", "uRadius", "uPx", "uTint"]
    .map((name) => [name, gl.getUniformLocation(glass, name)]));

  // Blocks are drawn multisampled, resolved into a texture, then blended into a
  // running average. That average is the motion blur and what the glass sees.
  // Half floats let faint trails fade out completely instead of sticking.
  const history = gl.getExtension("EXT_color_buffer_float")
    || gl.getExtension("EXT_color_buffer_half_float") ? gl.RGBA16F : gl.RGBA8;
  const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));
  const drawTarget = gl.createFramebuffer();
  const colorBuffer = gl.createRenderbuffer();
  const depthBuffer = gl.createRenderbuffer();
  const sceneTarget = gl.createFramebuffer();
  const blurTarget = gl.createFramebuffer();
  let scene = null;
  let blur = null;

  function createTexture(target, format, levels, width, height) {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, levels, format, width, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return texture;
  }

  function allocate(width, height) {
    gl.bindRenderbuffer(gl.RENDERBUFFER, colorBuffer);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, width, height);
    gl.bindRenderbuffer(gl.RENDERBUFFER, depthBuffer);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT16, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, drawTarget);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, colorBuffer);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthBuffer);

    gl.deleteTexture(scene);
    gl.deleteTexture(blur);
    scene = createTexture(sceneTarget, gl.RGBA8, 1, width, height);
    blur = createTexture(blurTarget, history, 5, width, height);
  }

  const REACH = 28;
  const cells = [];
  for (let x = -REACH; x <= REACH; x++) {
    for (let z = -REACH; z <= REACH; z++) {
      if (Math.abs(x + z) <= REACH && Math.abs(x - z) <= REACH) cells.push(x, z);
    }
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(cells), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(0, 1);

  // Runs in <head>, so the SVG fallback never flashes up first.
  root.classList.add("mog-live");
  canvas.id = "mog-blocks";
  canvas.setAttribute("aria-hidden", "true");

  const IDLE_FRAME_MS = 1000 / 60;
  const TRAIL_SECONDS = 0.045;
  const pointer = { x: 0, z: 0, tx: 0, tz: 0, on: 0, target: 0 };
  const view = { unit: 60, cx: 0, cy: 0, dpr: 1 };
  let sheet = null;
  let errorAge = 99;
  let submitting = false;
  let busy = 0;
  let clock = 0;
  let pace = 0;
  let ready = false;
  let last = 0;
  let scrolled = -1e4;

  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    if (!w || !h || (canvas.width === Math.round(w * dpr) && canvas.height === Math.round(h * dpr))) return;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
    allocate(canvas.width, canvas.height);
    view.dpr = dpr;
    gl.useProgram(program);

    // Small enough to read as a field on phones, large enough to cover ultrawides.
    view.unit = Math.max(h / 18, w / 34, Math.min(h / 13, 40 + w / 24));
    view.cx = w / 2;
    view.cy = h / 2 + view.unit;
    gl.uniform2f(uniform("uScale"), (2 * view.unit) / w, (2 * view.unit) / h);
    gl.uniform2f(uniform("uOrigin"), (2 * view.cx) / w - 1, 1 - (2 * view.cy) / h);
    // Resizing clears the canvas; repaint before the browser shows it.
    if (ready) render();
  }

  function readColors() {
    const style = getComputedStyle(root);
    gl.useProgram(glass);
    const tint = style.getPropertyValue("--mog-glass").trim();
    gl.uniform4f(pane.uTint, ...[1, 3, 5].map((i) => parseInt(tint.slice(i, i + 2), 16) / 255),
      parseFloat(style.getPropertyValue("--mog-glass-strength")));
    gl.uniform1f(pane.uRadius, parseFloat(getComputedStyle(sheet).borderTopLeftRadius) * view.dpr);
    gl.uniform1f(pane.uPx, view.dpr);
    gl.useProgram(program);
    const names = {
      uBackground: "--mog-bg", uTop: "--mog-block-top", uLeft: "--mog-block-left",
      uRight: "--mog-block-right", uAccent: "--mog-block-lit", uDanger: "--mog-block-error",
    };
    for (const [name, property] of Object.entries(names)) {
      const hex = style.getPropertyValue(property).trim();
      gl.uniform3fv(uniform(name), [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255));
    }
  }

  const at = {
    time: uniform("uTime"), hover: uniform("uHover"),
    busy: uniform("uBusy"), pointer: uniform("uPointer"), errorAge: uniform("uErrorAge"),
  };

  // Share of the new frame in the average; 1 starts over without a trail.
  function render(share = 1) {
    const { width, height } = canvas;
    gl.useProgram(program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, drawTarget);
    gl.enable(gl.DEPTH_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 18, cells.length / 2);
    gl.disable(gl.DEPTH_TEST);

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, drawTarget);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, sceneTarget);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);

    gl.bindFramebuffer(gl.FRAMEBUFFER, blurTarget);
    gl.useProgram(copy);
    gl.bindTexture(gl.TEXTURE_2D, scene);
    gl.enable(gl.BLEND);
    gl.blendColor(0, 0, 0, share);
    gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
    gl.bindTexture(gl.TEXTURE_2D, blur);
    gl.generateMipmap(gl.TEXTURE_2D);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(glass);
    const box = sheet.getBoundingClientRect();
    const { dpr } = view;
    gl.uniform2f(pane.uCenter, (box.left + box.width / 2) * dpr, height - (box.top + box.height / 2) * dpr);
    gl.uniform2f(pane.uHalf, (box.width / 2) * dpr, (box.height / 2) * dpr);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.useProgram(program);
  }

  function draw(now) {
    requestAnimationFrame(draw);
    const moving = submitting || errorAge < 3
      || Math.abs(pointer.target - pointer.on) > 0.01
      || Math.hypot(pointer.tx - pointer.x, pointer.tz - pointer.z) > 0.02;
    if (!moving && now - scrolled > 200 && now - last < IDLE_FRAME_MS - 2) return;
    // Own clock with a capped step: a slow frame delays the motion, never skips it.
    const dt = Math.min((now - last) / 1000, 1 / 30);
    last = now;
    // Ease from standstill into the drift.
    pace = Math.min(pace + dt / 1.5, 1);
    clock += dt * pace;

    errorAge += dt;
    busy += ((submitting ? 1 : 0) - busy) * Math.min(dt * 4, 1);
    const follow = Math.min(dt * 7, 1);
    pointer.x += (pointer.tx - pointer.x) * follow;
    pointer.z += (pointer.tz - pointer.z) * follow;
    pointer.on += (pointer.target - pointer.on) * Math.min(dt * 4, 1);

    gl.uniform1f(at.time, 20 + clock);
    gl.uniform1f(at.hover, pointer.on);
    gl.uniform1f(at.busy, busy);
    gl.uniform2f(at.pointer, pointer.x, pointer.z);
    gl.uniform1f(at.errorAge, errorAge);
    render(1 - Math.exp(-dt / TRAIL_SECONDS));
  }

  addEventListener("DOMContentLoaded", () => {
    sheet = document.querySelector(".pf-v5-c-login__container");
    if (!sheet) {
      root.classList.remove("mog-live");
      return;
    }
    document.body.prepend(canvas);
    resize();
    const applyColors = () => {
      readColors();
      const hex = getComputedStyle(root).getPropertyValue("--mog-bg").trim();
      gl.clearColor(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255), 1);
    };
    applyColors();

    new ResizeObserver(() => { resize(); readColors(); }).observe(canvas);
    // Keep the glass glued to the panel while a long page scrolls.
    addEventListener("scroll", () => { scrolled = performance.now(); }, { passive: true });
    new MutationObserver(applyColors).observe(root, { attributeFilter: ["class"] });
    document.addEventListener("submit", () => { submitting = true; });
    // The back/forward cache restores the page mid-submit.
    addEventListener("pageshow", (event) => { if (event.persisted) submitting = false; });

    if (matchMedia("(hover: hover)").matches) {
      addEventListener("pointermove", (event) => {
        // Screen position to the cell at average block height.
        const sx = (event.clientX - view.cx) / view.unit / 0.70711;
        const sy = (event.clientY - view.cy) / view.unit / 0.40825 + 2;
        pointer.tx = (sy + sx) / 2;
        pointer.tz = (sy - sx) / 2;
        pointer.target = 1;
      }, { passive: true });
      root.addEventListener("pointerleave", () => { pointer.target = 0; });
    }

    canvas.addEventListener("webglcontextlost", () => {
      canvas.remove();
      root.classList.remove("mog-live");
    });

    if (document.querySelector('[aria-invalid="true"], .pf-v5-c-alert.pf-m-danger')) {
      errorAge = -1;
    }

    // Show a still field first: the GPU compiles its pipelines on first use, and
    // the page is still loading. The motion starts once both are out of the way.
    gl.uniform1f(at.time, 20);
    gl.uniform1f(at.errorAge, 99);
    render();
    ready = true;
    const begin = () => requestAnimationFrame(() => requestAnimationFrame((now) => {
      last = now;
      requestAnimationFrame(draw);
    }));
    if (document.readyState === "complete") begin();
    else addEventListener("load", begin, { once: true });
  });
})();
