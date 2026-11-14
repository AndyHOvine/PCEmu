// The picture for PCEmu: the machine's frame drawn into the page's canvas. GPL v2 or later, see
// LICENSE.
//
// The frame's size changes with the video mode (320 x 200, 640 x 480, 720 x 400...). It is
// shown as a real monitor would: 4:3, whatever the mode (so 320 x 200 has tall pixels), or
// with square pixels (each pixel as wide as it is high, 320 x 200 then 16:10), scaled by a
// whole number when integerScale is on and it fits. Scanlines darken the gaps between the
// monitor's lines (the frame's rows), as on a CRT. WebGL does the drawing, with a plain 2D
// canvas (without the scanlines) when WebGL is not there.

export const DISPLAY_DEFAULTS = { aspect: '4:3', scanlines: 0, integerScale: false, smooth: false };

const VS = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FS = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_frame;
uniform vec2 u_size;
uniform float u_lines;
uniform float u_scan;
void main() {
  vec3 c = texture2D(u_frame, v_uv).rgb;
  if (u_scan > 0.0) {
    // dark between the monitor's lines: each line bright in its middle
    float f = fract(v_uv.y * u_lines);
    float k = 1.0 - u_scan * pow(abs(f - 0.5) * 2.0, 2.0);
    c *= k;
  }
  gl_FragColor = vec4(c, 1.0);
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    Object.assign(this, DISPLAY_DEFAULTS);
    this.viewport = { x: 0, y: 0, w: 1, h: 1 };
    this.frameW = 0; this.frameH = 0;
    this.dirty = true;
    this.alignTop = false;
    this.gl = null;
    try { this.initGl(); } catch (e) { console.warn('WebGL unavailable, using a 2D canvas', e); this.gl = null; }
    if (!this.gl) this.ctx2d = canvas.getContext('2d');
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.gl = null; });
    canvas.addEventListener('webglcontextrestored', () => { this.initGl(); this.frameW = 0; this.dirty = true; });
  }

  initGl() {
    const gl = this.canvas.getContext('webgl', { antialias: false, alpha: false, preserveDrawingBuffer: false });
    if (!gl) return;
    this.gl = gl;
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, FS));
    gl.bindAttribLocation(p, 0, 'a_pos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    this.prog = p;
    this.u = {};
    for (const n of ['u_frame', 'u_size', 'u_lines', 'u_scan']) this.u[n] = gl.getUniformLocation(p, n);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.setFilter();
  }

  setFilter() {
    const gl = this.gl;
    if (!gl) return;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    const f = this.smooth ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
  }

  configure(opts) {
    if (opts.aspect !== undefined) this.aspect = opts.aspect === 'square' ? 'square' : '4:3';
    if (opts.scanlines !== undefined) this.scanlines = Math.max(0, Math.min(1, Number(opts.scanlines) || 0));
    if (opts.integerScale !== undefined) this.integerScale = !!opts.integerScale;
    if (opts.smooth !== undefined) { this.smooth = !!opts.smooth; this.setFilter(); }
    this.dirty = true;
  }

  // the picture's size on the screen: the biggest that fits, 4:3 or square pixels
  layout(fw, fh) {
    const cw = this.canvas.width, ch = this.canvas.height;
    // the monitor's shape: 4:3, or the frame's own (square pixels); 200 rows drawn from a
    // 400-line mode are each two of the monitor's lines, so square still keeps 320 x 200 at 16:10
    const ratio = this.aspect === 'square' ? fw / fh : 4 / 3;
    let w = Math.min(cw, ch * ratio), h = w / ratio;
    if (this.integerScale) {
      const k = Math.floor(Math.min(cw / fw, ch / (fw / ratio)));
      if (k >= 1) { w = fw * k; h = w / ratio; if (this.aspect === 'square') h = fh * k; }
    }
    w = Math.round(w); h = Math.round(h);
    const y = this.alignTop ? ch - h : Math.floor((ch - h) / 2);
    this.viewport = { x: Math.floor((cw - w) / 2), y, w, h };
    this.frameW = fw; this.frameH = fh;
  }

  resize(cssW, cssH, dpr) {
    const w = Math.max(1, Math.round(cssW * dpr)), h = Math.max(1, Math.round(cssH * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.dpr = dpr;
    this.dirty = true;
  }

  // where a point of the page (client x, y) is on the picture: 0-1 each way, or null outside
  toPicture(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    const sx = this.canvas.width / r.width, sy = this.canvas.height / r.height;
    const x = (clientX - r.left) * sx, y = (clientY - r.top) * sy;
    const vp = this.viewport;
    const top = this.canvas.height - vp.y - vp.h;
    const u = (x - vp.x) / vp.w, v = (y - top) / vp.h;
    return { x: u, y: v, inside: u >= 0 && u <= 1 && v >= 0 && v <= 1 };
  }

  // video: the machine's video (fb, width, height)
  draw(video) {
    const fw = video.width, fh = video.height;
    if (this.dirty || fw !== this.frameW || fh !== this.frameH) { this.layout(fw, fh); this.dirty = false; }
    if (this.gl) this.drawGl(video.fb, fw, fh); else this.draw2d(video.fb, fw, fh);
  }

  drawGl(fb, fw, fh) {
    const gl = this.gl;
    const bytes = new Uint8Array(fb.buffer, fb.byteOffset, fw * fh * 4);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (fw !== this.texW || fh !== this.texH) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, fw, fh, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      this.texW = fw; this.texH = fh;
    } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, fw, fh, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const vp = this.viewport;
    gl.viewport(vp.x, vp.y, vp.w, vp.h);
    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.u.u_frame, 0);
    gl.uniform2f(this.u.u_size, fw, fh);
    // the monitor's lines: the frame's rows, doubled for 200-row frames shown on 400 lines
    const lines = fh <= 240 ? fh : fh;
    gl.uniform1f(this.u.u_lines, lines);
    // scanlines only show when each line is at least 3 screen pixels high
    gl.uniform1f(this.u.u_scan, vp.h / lines >= 2.5 ? this.scanlines : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  draw2d(fb, fw, fh) {
    const ctx = this.ctx2d;
    if (!ctx) return;
    if (!this.image || this.image.width !== fw || this.image.height !== fh) {
      this.image = new ImageData(fw, fh);
      this.offscreen = document.createElement('canvas');
      this.offscreen.width = fw;
      this.offscreen.height = fh;
    }
    new Uint32Array(this.image.data.buffer).set(fb.subarray(0, fw * fh));
    this.offscreen.getContext('2d').putImageData(this.image, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.imageSmoothingEnabled = this.smooth;
    const vp = this.viewport;
    ctx.drawImage(this.offscreen, vp.x, this.canvas.height - vp.y - vp.h, vp.w, vp.h);
  }
}
