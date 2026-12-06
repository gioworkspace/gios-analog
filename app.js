'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

// ---------- settings ----------
const LOOK = { trail: 0.7, cast: 0.5, shake: 0.6, ca: 0.8, sharp: 0.5, bloom: 0.8, noise: 0.7, comp: 0.4, vig: 0.4 };
const DEFAULTS = Object.assign({ cam: 'gl2', gain: 0, wb: 'auto', mode: '60i', aspect: '4:3', size: 'sd', stamp: false, mic: true, flash: 'off', haptics: true }, LOOK);
let S = Object.assign({}, DEFAULTS);
try { Object.assign(S, JSON.parse(localStorage.getItem('dv3ccd-settings-v4') || '{}')); } catch (e) {}
const saveSettings = () => localStorage.setItem('dv3ccd-settings-v4', JSON.stringify(S));
const WB = { auto: [1, 1, 1], daylight: [1.09, 1.0, 0.86], indoor: [0.86, 0.98, 1.14] };
let zoom = 1, zoomTarget = 1;
const ZMAX = 4;

// ---------- WebGL ----------
const glCanvas = $('#vfcanvas');
const gl = glCanvas.getContext('webgl2', { antialias: false, premultipliedAlpha: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
const out = glCanvas;
const PASS_STAMP = `#version 300 es
precision mediump float;
in vec2 uv; out vec4 o; uniform sampler2D uStamp;
void main(){ o = textureLod(uStamp, uv, 0.0); }`;

function program(fs) {
  const mk = (type, src) => {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, mk(gl.VERTEX_SHADER, VERT)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
  return { p, u };
}
let PE, aeT = [], aeLast = 0, PA, PB, PS, PO, stampTex, stampCv, stampCtx, stampKey = '', smearTex, smearFb, smearW = 0, srcTex, targets = [], tW = 0, tH = 0, frameNo = 0, firstFrame = true;
function initGL() {
  if (!gl) throw new Error('WebGL2 is not available on this browser.');
  PA = program(PASS_A); PB = program(PASS_B); PS = program(PASS_SMEAR); PO = program(PASS_STAMP); PE = program(PASS_AE);
  aeT = [0, 1].map(() => {
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb };
  });
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  srcTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, srcTex);
  texParams(); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
}
let glLost = false;
glCanvas.addEventListener('webglcontextlost', e => { e.preventDefault(); glLost = true; });
glCanvas.addEventListener('webglcontextrestored', () => {
  try { tW = tH = 0; targets = []; stampCv = null; stampKey = ''; smearTex = null; initGL(); firstFrame = true; glLost = false; } catch (e) { showErr(e); }
});
function texParams() {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}
function ensureTargets(w, h) {
  if (w === tW && h === tH) return;
  targets.forEach(t => { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); });
  targets = [0, 1].map(() => {
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(Math.max(w, h))) + 1, gl.RGBA8, w, h); texParams();
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb };
  });
  if (smearTex) { gl.deleteTexture(smearTex); gl.deleteFramebuffer(smearFb); }
  smearTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, smearTex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, 1);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  smearFb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, smearFb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, smearTex, 0);
  tW = w; tH = h; firstFrame = true;
}

let srcMirror = false, stampDate = null, lockedPortrait = null;
const stage = document.createElement('canvas');
const sctx = stage.getContext('2d', { alpha: false });
function render(video) {
  if (glLost || gl.isContextLost()) return;
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return;
  // Frame follows how the phone is held: sideways = 4:3 landscape, upright = 3:4 portrait.
  // While recording, the orientation is locked so the file keeps one shape.
  const portrait = (rec || convRec) && lockedPortrait !== null ? lockedPortrait : (video === camVideo ? phonePortrait() : vh > vw);
  if (!(rec || convRec)) lockedPortrait = portrait;
  const longSide = (S.aspect === '16:9' && S.cam !== 'vhs') ? 856 : 640;
  const sceneW = portrait ? 480 : longSide, sceneH = portrait ? longSide : 480, k = S.size === 'hd' ? 2 : 1;
  ensureTargets(sceneW, sceneH);
  if (glCanvas.width !== sceneW * k || glCanvas.height !== sceneH * k) {
    glCanvas.width = out.width = sceneW * k; glCanvas.height = out.height = sceneH * k; fitVF();
  }
  zoom = zoomTarget;
  syncZoomUI();
  // crop source to 4:3 (or 16:9), then digital zoom
  const A = sceneW / sceneH, Sa = vw / vh;
  let sx = 1, sy = 1; if (Sa > A) sx = A / Sa; else sy = Sa / A;
  sx /= zoom; sy /= zoom;
  // Draw the cropped frame into a 2x-SD canvas first. Safari decodes iPhone
  // video (4K, HDR, rotated) reliably this way; uploading the raw video
  // straight into WebGL gave a blurred mess on iPhone.
  const stW = sceneW, stH = sceneH;
  if (stage.width !== stW || stage.height !== stH) { stage.width = stW; stage.height = stH; }
  const cw = vw * sx, ch = vh * sy;
  sctx.setTransform(srcMirror ? -1 : 1, 0, 0, 1, srcMirror ? stW : 0, 0);
  // Handheld shake: iPhone stabilisation removes it, camcorders had little or none.
  const sh = +S.shake;
  if (sh > 0) {
    const t = performance.now() / 1000;
    const n = (f, p) => Math.sin(t * f + p) * 0.5 + Math.sin(t * f * 2.31 + p * 1.7) * 0.3 + Math.sin(t * f * 5.17 + p * 0.4) * 0.2;
    const m = 1 + 0.045 * sh;                                   // zoom in a bit to hide edges
    sctx.translate(stW / 2 + n(0.9, 1) * stW * 0.016 * sh, stH / 2 + n(1.1, 4) * stH * 0.016 * sh);
    sctx.rotate(n(0.7, 2) * 0.006 * sh);
    sctx.scale(m, m);
    sctx.translate(-stW / 2, -stH / 2);
  }
  sctx.imageSmoothingEnabled = true; sctx.imageSmoothingQuality = 'low';
  sctx.drawImage(video, (vw - cw) / 2, (vh - ch) / 2, cw, ch, 0, 0, stW, stH);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, srcTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, stage);
  gl.generateMipmap(gl.TEXTURE_2D);
  const crop = [0, 0, 1, 1];
  const lod = 0;
  const gainN = S.night ? Math.max(S.gain / 18, 0.8) : S.gain / 18;

  const cur = targets[frameNo & 1], prev = targets[(frameNo + 1) & 1];
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, smearTex); gl.activeTexture(gl.TEXTURE0);
  // slow auto exposure state (1x1, ping-pong)
  { const now = performance.now(), dt = aeLast ? Math.min((now - aeLast) / 1000, 0.1) : 0.033; aeLast = now;
    const aeCur = aeT[frameNo & 1], aePrev = aeT[(frameNo + 1) & 1];
    gl.bindFramebuffer(gl.FRAMEBUFFER, aeCur.fb); gl.viewport(0, 0, 1, 1); gl.useProgram(PE.p);
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, aePrev.tex); gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(PE.u.uSrc, 0); gl.uniform1i(PE.u.uState, 4); gl.uniform1f(PE.u.uDt, dt); gl.uniform1f(PE.u.uFirst, firstFrame ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, aeCur.tex); gl.activeTexture(gl.TEXTURE0); }
  // pass A
  gl.bindFramebuffer(gl.FRAMEBUFFER, cur.fb); gl.viewport(0, 0, sceneW, sceneH);
  gl.useProgram(PA.p); const a = PA.u;
  gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, prev.tex); gl.activeTexture(gl.TEXTURE0);
  gl.uniform1i(a.uSrc, 0); gl.uniform1i(a.uSmearTex, 1); gl.uniform1i(a.uPrevScene, 2); gl.uniform1i(a.uAE, 4);
  gl.uniform1f(a.uTrail, +S.trail); gl.uniform1f(a.uCast, +S.cast); gl.uniform1f(a.uFirst, firstFrame ? 1 : 0); gl.uniform1f(a.uNight, S.night ? 1 : 0); gl.uniform4fv(a.uCrop, crop); gl.uniform1f(a.uLod, lod);
  gl.uniform2f(a.uScene, sceneW, sceneH); gl.uniform1f(a.uCA, +S.ca); gl.uniform1f(a.uSharp, +S.sharp);
  gl.uniform1f(a.uBloom, +S.bloom); gl.uniform1f(a.uGainN, gainN);
  gl.uniform3fv(a.uWB, WB[S.wb] || WB.auto); gl.uniform1f(a.uVHS, S.cam === 'vhs' ? 1 : 0); gl.uniform1f(a.uTime, (performance.now() / 1000) % 1000);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.bindTexture(gl.TEXTURE_2D, cur.tex); gl.generateMipmap(gl.TEXTURE_2D);
  // pass B
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, glCanvas.width, glCanvas.height);
  gl.useProgram(PB.p); const b = PB.u;
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, cur.tex);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, firstFrame ? cur.tex : prev.tex);
  gl.uniform1i(b.uCur, 0); gl.uniform1i(b.uPrev, 1);
  gl.uniform2f(b.uScene, sceneW, sceneH); gl.uniform1f(b.uInterlace, S.mode === '60i' ? 1 : 0);
  gl.uniform1f(b.uComp, +S.comp); gl.uniform1f(b.uNoise, +S.noise); gl.uniform1f(b.uGainN, gainN);
  gl.uniform1f(b.uFrame, frameNo % 997); gl.uniform1f(b.uVig, +S.vig + (S.night ? 0.9 : 0)); gl.uniform1f(b.uVHS, S.cam === 'vhs' ? 1 : 0); gl.uniform1f(b.uNight, S.night ? 1 : 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.activeTexture(gl.TEXTURE0);
  frameNo++; firstFrame = false;
  // composite (+ optional date stamp) onto the canvas that is shown and recorded
  if (S.stamp) drawStamp(stampDate || new Date());
}
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
document.fonts && Promise.all([document.fonts.load('16px "GL2 OSD"'), document.fonts.load('16px "GA Mono"')]).then(() => { stampKey = ''; });
function drawStamp(d) {
  const W = out.width, H = out.height;
  const key = `${W}x${H} ${d.getFullYear()} ${d.getMonth()} ${d.getDate()} ${d.getHours()}:${d.getMinutes()}:${d.getSeconds()}`;
  if (key !== stampKey) {
    stampKey = key;
    if (!stampCv) { stampCv = document.createElement('canvas'); stampCtx = stampCv.getContext('2d'); stampTex = gl.createTexture(); }
    if (stampCv.width !== W || stampCv.height !== H) { stampCv.width = W; stampCv.height = H; }
    stampCtx.clearRect(0, 0, W, H);
    paintStamp(stampCtx, d, W, H);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, stampTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, stampCv);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H);
  gl.useProgram(PO.p);
  gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, stampTex); gl.uniform1i(PO.u.uStamp, 3);
  gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.disable(gl.BLEND); gl.activeTexture(gl.TEXTURE0);
}
function paintStamp(octx, d, W, H) {
  const fs = Math.round(H * 0.062);
  let h = d.getHours(); const ap = h < 12 ? 'AM' : 'PM'; h = h % 12 || 12;
  const p2 = n => String(n).padStart(2, '0');
  const l1 = `${ap} ${h}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
  const l2 = `${MON[d.getMonth()]}. ${String(d.getDate()).padStart(2, ' ')} ${d.getFullYear()}`;
  octx.font = `400 ${fs}px "GA Mono", monospace`;
  octx.textAlign = 'right'; octx.textBaseline = 'alphabetic';
  const x = W - W * 0.07, y2 = H - H * 0.075, y1 = y2 - fs * 1.0;
  for (const [t, y] of [[l1, y1], [l2, y2]]) {
    octx.lineJoin = 'round'; octx.lineWidth = Math.max(2, fs * 0.12); octx.strokeStyle = '#000'; octx.strokeText(t, x, y);
    octx.fillStyle = '#f4f4f4'; octx.fillText(t, x, y);
  }
}

// ---------- render loop bound to the current video source ----------
let loopToken = 0, activeVideo = null;
function setSource(v, mirror) {
  activeVideo = v; srcMirror = mirror; firstFrame = true;
  const t = ++loopToken;
  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
    const step = () => { if (t !== loopToken) return; try { render(v); } catch (e) { showErr(e); } v.requestVideoFrameCallback(step); };
    v.requestVideoFrameCallback(step);
  } else {
    let last = 0;
    const step = ts => { if (t !== loopToken) return; if (ts - last > 31) { last = ts; render(v); } requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
}

// ---------- audio: camcorder mic colouring ----------
let actx, audioIn, audioDest, micGain, fileGain, micStream, analysers;
function initAudio() {
  if (actx) { actx.resume(); return; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  actx = new AC();
  audioIn = actx.createGain();
  const hp = actx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 110;
  const lp = actx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 11000;
  const mid = actx.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = 2500; mid.gain.value = 2; mid.Q.value = 0.8;
  const comp = actx.createDynamicsCompressor(); comp.threshold.value = -20; comp.ratio.value = 3; comp.attack.value = 0.01; comp.release.value = 0.25;
  audioDest = actx.createMediaStreamDestination();
  audioIn.connect(hp); hp.connect(mid); mid.connect(lp); lp.connect(comp); comp.connect(audioDest);
  { // tape hiss and capstan motor hum, mixed in very low (recording only, not to the speaker)
    const nb = actx.createBuffer(1, actx.sampleRate * 2, actx.sampleRate), nd = nb.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    const hiss = actx.createBufferSource(); hiss.buffer = nb; hiss.loop = true;
    const hf = actx.createBiquadFilter(); hf.type = 'bandpass'; hf.frequency.value = 6000; hf.Q.value = 0.5;
    const hg = actx.createGain(); hg.gain.value = 0.004;
    hiss.connect(hf); hf.connect(hg); hg.connect(audioDest); hiss.start();
    const hum = actx.createOscillator(); hum.frequency.value = 30;
    const hm = actx.createGain(); hm.gain.value = 0.0025;
    hum.connect(hm); hm.connect(audioDest); hum.start();
  }
  const split = actx.createChannelSplitter(2); audioIn.connect(split);
  analysers = [0, 1].map(i => { const an = actx.createAnalyser(); an.fftSize = 1024; split.connect(an, i); return an; });
  micGain = actx.createGain(); micGain.connect(audioIn);
  fileGain = actx.createGain(); fileGain.gain.value = 0; fileGain.connect(audioIn);
}
async function startMic() {
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    actx.createMediaStreamSource(micStream).connect(micGain);
  } catch (e) { console.warn('mic', e); }
}

// ---------- camera ----------
const camVideo = $('#cam');
let camStream, lenses = [], lensIdx = 0, facing = 'environment';
async function startCamera() {
  if (camStream) camStream.getTracks().forEach(t => t.stop());
  const lens = lenses[lensIdx];
  const v = { width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: S.mode === '60i' ? 60 : 30 } };
  if (lens) v.deviceId = { exact: lens.deviceId }; else v.facingMode = facing;
  camStream = await navigator.mediaDevices.getUserMedia({ video: v, audio: false });
  camVideo.srcObject = camStream; await camVideo.play();
  const isFront = lens ? /front/i.test(lens.label) : facing === 'user';
  if (!converting) setSource(camVideo, isFront);
  $('#lens').textContent = lens ? lensName(lens.label) : (isFront ? 'FRONT' : 'BACK');
  torchOn = null; applyLight();
}

// ---------- Flash / light: the iPhone torch (back camera only) ----------
// AUTO turns it on when the scene gets dark and off again when it is bright.
let torchOn = null, darkScene = false;
const lumCv = document.createElement('canvas'); lumCv.width = 16; lumCv.height = 12;
const lumCtx = lumCv.getContext('2d', { willReadFrequently: true });
function torchTrack() {
  const t = camStream && camStream.getVideoTracks()[0];
  if (!t || t.readyState !== 'live' || !t.getCapabilities) return null;
  const c = t.getCapabilities();
  return c && c.torch ? t : null;
}
function applyLight() {
  const t = torchTrack(); if (!t) return;
  const want = S.flash === 'on' || (S.flash === 'auto' && darkScene);
  if (want === torchOn) return;
  torchOn = want;
  t.applyConstraints({ advanced: [{ torch: want }] }).catch(() => { torchOn = null; });
  const o = $('#osd-light'); if (o) o.textContent = want ? ' LIGHT' : '';
}
setInterval(() => {                       // one tiny 16x12 sample a second, never per frame
  if (S.flash !== 'auto' || !camStream || !torchTrack() || camVideo.readyState < 2) return;
  try {
    lumCtx.drawImage(camVideo, 0, 0, 16, 12);
    const d = lumCtx.getImageData(0, 0, 16, 12).data; let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;
    const lum = sum / (d.length / 4) / 255;
    if (!darkScene && lum < 0.1) darkScene = true;
    else if (darkScene && !torchOn && lum > 0.2) darkScene = false;
    else if (darkScene && torchOn && lum > 0.6) darkScene = false;
    applyLight();
  } catch (e) {}
}, 1000);

// ---------- Haptics: a light tick on every key press ----------
// iOS Safari gives a haptic tick when a switch checkbox is toggled; elsewhere use vibrate.
function haptic() {
  if (!S.haptics) return;
  if (navigator.vibrate) { try { navigator.vibrate(8); } catch (e) {} return; }
  const l = $('#hapsw'); if (l) l.click();
}
document.addEventListener('click', e => { if (e.target.closest('button, .modelbl span, .srow.link')) haptic(); }, true);
function lensName(l) {
  if (/ultra/i.test(l)) return '0.5×';
  if (/tele/i.test(l)) return '5×';
  if (/front/i.test(l)) return 'SELFIE';
  return '1×';
}
async function findLenses() {
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
  const real = devs.filter(d => d.label && !/dual|triple|desk view/i.test(d.label));
  const order = l => /ultra/i.test(l) ? 0 : /tele/i.test(l) ? 2 : /front/i.test(l) ? 3 : 1;
  lenses = real.sort((a, b) => order(a.label) - order(b.label));
  const wide = lenses.findIndex(d => order(d.label) === 1);
  lensIdx = wide >= 0 ? wide : 0;
}

// ---------- recording ----------
const MIME = ['video/mp4;codecs=avc1.4d002a,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
const pickMime = () => (window.MediaRecorder && MIME.find(m => MediaRecorder.isTypeSupported(m))) || '';
let rec = null, recStart = 0, recTimer = null, wakeLock = null;
function startRecorder(onDone) {
  const vs = out.captureStream(S.mode === '60i' ? 60 : 30);
  const tracks = [...vs.getVideoTracks()];
  if (audioDest) tracks.push(...audioDest.stream.getAudioTracks());
  const mimeType = pickMime();
  const r = new MediaRecorder(new MediaStream(tracks), {
    mimeType, videoBitsPerSecond: S.size === 'hd' ? 20e6 : 12e6, audioBitsPerSecond: 192000,
  });
  const chunks = [], recId = Date.now(), type = () => (r.mimeType || mimeType || 'video/mp4').split(';')[0];
  let n = 0;
  r.ondataavailable = e => {
    if (!e.data || !e.data.size) return;
    chunks.push(e.data);
    const part = { rec: recId, idx: n++, blob: e.data, type: type(), name: r.clipName || '' };
    tx('readwrite', s => s.add(part), 'parts').catch(() => {});
  };
  r.onerror = ev => { showErr(new Error('Recording problem: ' + ((ev.error && ev.error.message) || 'unknown') + '. Saving what was recorded.')); try { r.state !== 'inactive' && r.stop(); } catch (e) {} };
  r.onstop = () => {
    vs.getTracks().forEach(t => t.stop());
    onDone(new Blob(chunks, { type: type() }), recId);
  };
  r.recId = recId;
  r.start(1000);
  // some browsers hold data back despite the timeslice: ask for it so the backup stays current
  const flush = setInterval(() => { if (r.state === 'recording') { try { r.requestData(); } catch (e) {} } else clearInterval(flush); }, 2000);
  return r;
}
function noCamNote() {
  const s = $('#status'); s.textContent = 'NO CAMERA'; clearTimeout(noCamNote.t);
  noCamNote.t = setTimeout(() => { if (!rec) s.textContent = 'NO CAMERA – TAP IMPORT'; }, 1500);
}
async function toggleRec() {
  if (converting) return;
  if (!camStream) { noCamNote(); return; }
  initAudio();
  if (rec) { try { if (rec.state !== 'inactive') rec.stop(); else rec.onstop(); } catch (e) { showErr(e); } return; }
  try {
    const name = clipName();
    rec = startRecorder(async (blob, recId) => {
      rec = null; clearInterval(recTimer); setRecUI(false); releaseWake();
      if (!blob.size) { await recoverParts(); showErr(new Error('That recording came out empty. Any part that was saved has been kept in Clips.')); return; }
      if (await addClip(blob, name)) await clearParts(recId);
    });
    rec.clipName = name;
  } catch (e) { showErr(e); return; }
  recStart = Date.now(); setRecUI(true);
  recTimer = setInterval(updCounter, 250); updCounter();
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch (e) {}
}
const releaseWake = () => { try { wakeLock && wakeLock.release(); } catch (e) {} wakeLock = null; };
function setRecUI(on) {
  document.body.classList.toggle('recording', on);
  $('#status').textContent = on ? '● REC' : 'STBY';
  if (!on) $('#counter').textContent = '0:00:00';
}
function updCounter() {
  const s = Math.floor((Date.now() - recStart) / 1000);
  $('#counter').textContent = `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
function clipName(base) {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return (base ? base.replace(/\.[^.]+$/, '') + '_DV_' : 'DV_') + stamp;
}

// ---------- clip storage (IndexedDB, so clips survive until you save them) ----------
let dbp;
const db = () => dbp || (dbp = new Promise((res, rej) => {
  const r = indexedDB.open('dv3ccd', 2);
  r.onupgradeneeded = () => {
    const d = r.result;
    if (!d.objectStoreNames.contains('clips')) d.createObjectStore('clips', { keyPath: 'id', autoIncrement: true });
    if (!d.objectStoreNames.contains('parts')) d.createObjectStore('parts', { keyPath: 'id', autoIncrement: true });
  };
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
}));
const tx = async (mode, fn, store = 'clips') => { const d = await db(); return new Promise((res, rej) => { const t = d.transaction(store, mode); const q = fn(t.objectStore(store)); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); }); };
async function addClip(blob, name, quiet) {
  const ext = blob.type.includes('webm') ? 'webm' : 'mp4';
  let ok = true;
  try { await tx('readwrite', s => s.add({ name: `${name}.${ext}`, blob, type: blob.type, created: Date.now() })); }
  catch (e) { ok = false; showErr(new Error('Could not store the clip: ' + (e && e.message || e) + '. A backup is kept and will be restored next time.')); }
  await refreshClips(); if (!quiet) openClips();
  return ok;
}
async function clearParts(recId) {
  try { await tx('readwrite', s => { const q = s.openCursor(); q.onsuccess = () => { const c = q.result; if (!c) return; if (recId == null || c.value.rec === recId) c.delete(); c.continue(); }; }, 'parts'); } catch (e) {}
}
// Rebuild any recording whose backup pieces are still stored (app crashed, reloaded or was closed mid-take).
async function recoverParts() {
  let parts = [];
  try { parts = await tx('readonly', s => s.getAll(), 'parts') || []; } catch (e) { return 0; }
  const recs = {};
  parts.forEach(p => (recs[p.rec] = recs[p.rec] || []).push(p));
  let n = 0;
  for (const id of Object.keys(recs)) {
    if (rec && rec.recId == id) continue;
    const ps = recs[id].sort((x, y) => x.idx - y.idx);
    const blob = new Blob(ps.map(p => p.blob), { type: ps[0].type || 'video/mp4' });
    if (blob.size && await addClip(blob, (ps[0].name || clipName()) + '_RECOVERED', true)) { await clearParts(+id); n++; }
    else if (!blob.size) await clearParts(+id);
  }
  return n;
}
recoverParts().then(n => { if (n) showErr(new Error(`Recovered ${n} clip${n > 1 ? 's' : ''} from an interrupted recording. See Clips.`)); });
async function refreshClips() {
  let clips = [];
  try { clips = await tx('readonly', s => s.getAll()) || []; } catch (e) {}
  if (typeof UI !== 'undefined') UI.renderClips(clips);
}
async function deleteClip(id) { await tx('readwrite', s => s.delete(id)); await refreshClips(); }
async function setFav(c, fav) { c.fav = fav; await tx('readwrite', s => s.put(c)); await refreshClips(); }
let claudeDl;
if (window.claude && window.claude.use) window.claude.use('downloads').then(d => { claudeDl = d; }).catch(() => {});
async function saveClip(c) {
  if (claudeDl) {
    try { await claudeDl.save({ filename: c.name, data: c.blob }); } catch (e) { if (e.code !== 'declined') showErr(new Error('Could not save: ' + (e.message || e.code))); }
    return;
  }
  const file = new File([c.blob], c.name, { type: c.type || 'video/mp4' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); } catch (e) { if (e.name !== 'AbortError') showErr(e); }
  } else {
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = c.name; a.click();
    showErr(new Error('If nothing happened, saving is blocked on this preview page. It works in the installed app.'));
  }
}

// ---------- convert a clip from Photos ----------
const fileVideo = $('#filevid');
let converting = false, fileSrcNode = null, pendingFile = null, convRec = null;
$('#fileinput').onchange = e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  pendingFile = f;
  $('#convname').textContent = f.name;
  $('#convprog').style.width = '0%';
  $('#convgo').hidden = false; $('#convcancel').textContent = 'Cancel';
  $('#convnote').textContent = 'Conversion runs in real time: a 1 minute clip takes about 1 minute. Keep the app open.';
  show('#convert');
};
$('#convgo').onclick = async () => {
  if (!pendingFile) return;
  initAudio();
  $('#convgo').hidden = true;
  const f = pendingFile;
  fileVideo.src = URL.createObjectURL(f);
  fileVideo.muted = false;
  try {
    await new Promise((res, rej) => { fileVideo.onloadedmetadata = res; fileVideo.onerror = () => rej(new Error('Could not open that video.')); });
  } catch (e) { showErr(e); hide('#convert'); return; }
  if (actx && !fileSrcNode) { fileSrcNode = actx.createMediaElementSource(fileVideo); fileSrcNode.connect(fileGain); }
  if (micGain) { micGain.gain.value = 0; fileGain.gain.value = 1; }
  converting = true; stampDate = new Date(f.lastModified || Date.now());
  // size the output to the clip's orientation before recording starts
  lockedPortrait = fileVideo.videoHeight > fileVideo.videoWidth;
  { const ls = (S.aspect === '16:9' && S.cam !== 'vhs') ? 856 : 640, k = S.size === 'hd' ? 2 : 1;
    out.width = glCanvas.width = (lockedPortrait ? 480 : ls) * k; out.height = glCanvas.height = (lockedPortrait ? ls : 480) * k; fitVF(); }
  fileVideo.currentTime = 0;
  setSource(fileVideo, false);
  convRec = startRecorder(async blob => {
    const ok = !convRec.cancelled; convRec = null; finishConvert();
    if (ok) await addClip(blob, clipName(f.name));
  });
  fileVideo.ontimeupdate = () => { $('#convprog').style.width = `${(100 * fileVideo.currentTime / (fileVideo.duration || 1)).toFixed(1)}%`; };
  fileVideo.onended = () => convRec && convRec.state !== 'inactive' && convRec.stop();
  try { await fileVideo.play(); } catch (e) { showErr(e); }
};
$('#convcancel').onclick = () => {
  if (convRec) { convRec.cancelled = true; fileVideo.pause(); convRec.stop(); } else hide('#convert');
};
function finishConvert() {
  converting = false; stampDate = null; fileVideo.pause();
  URL.revokeObjectURL(fileVideo.src);
  if (micGain) { fileGain.gain.value = 0; applyMic(); }
  hide('#convert');
  if (!camStream) { loopToken++; return; }
  const lens = lenses[lensIdx];
  setSource(camVideo, lens ? /front/i.test(lens.label) : facing === 'user');
}

// ---------- UI ----------
const show = s => $(s).classList.add('open');
const hide = s => $(s).classList.remove('open');
function openClips() { UI.go('playback'); }
function showErr(e) { console.error(e); const el = $('#err'); el.textContent = (e && e.message) || String(e); el.hidden = false; setTimeout(() => el.hidden = true, 6000); }

function phonePortrait() { return innerHeight > innerWidth; }
// With nothing rendering yet, still shape the empty viewfinder to the phone.
function idleShape() {
  if (rec || convRec) return;
  const p = phonePortrait(), ls = (S.aspect === '16:9' && S.cam !== 'vhs') ? 856 : 640, k = S.size === 'hd' ? 2 : 1;
  const w = (p ? 480 : ls) * k, h = (p ? ls : 480) * k;
  if (out.width !== w || out.height !== h) { out.width = w; out.height = h; }
}
function fitVF() {
  if (!activeVideo || activeVideo === camVideo && !camStream) idleShape();
  const area = $('#vfarea'), bez = $('#vfarea .bezel'), vf = $('#vf');
  const ar = (out.width || 640) / (out.height || 480);
  const cs = getComputedStyle(bez);
  const pw = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight), ph = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  const AW = area.clientWidth - pw, AH = area.clientHeight - ph;
  if (AW <= 0 || AH <= 0) return;
  // show exactly the recorded frame: same shape, nothing cropped, no bars
  let w = AW, h = AW / ar; if (h > AH) { h = AH; w = AH * ar; }
  w = Math.floor(w); h = Math.floor(h);
  bez.style.width = (w + pw) + 'px'; bez.style.height = (h + ph) + 'px';
  vf.style.width = w + 'px'; vf.style.height = h + 'px';
  document.body.classList.toggle('portrait', innerHeight > innerWidth);
}
// portrait playback: the screen gets the same size and ratio as the camera viewfinder
function fitPB() {
  const ps = $('#s-playback'), b = $('#s-playback > .bezel');
  b.style.width = b.style.height = b.style.left = b.style.top = '';
  if (!ps.clientWidth || innerWidth > innerHeight) return;
  const ar = (out.width || 640) / (out.height || 480), cs = getComputedStyle(b);
  const pw = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight), ph = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  const AW = ps.clientWidth * 0.8531 - pw, AH = ps.clientHeight * 0.446 - ph;
  let w = AW, h = AW / ar; if (h > AH) { h = AH; w = AH * ar; }
  w = Math.floor(w) + pw; h = Math.floor(h) + ph;
  b.style.width = w + 'px'; b.style.height = h + 'px';
  b.style.left = (ps.clientWidth * (0.1081 + 0.8531 / 2) - w / 2) + 'px';
  b.style.top = (ps.clientHeight * (0.176 + 0.446 / 2) - h / 2) + 'px';
}
addEventListener('resize', fitVF);

function updOSD() {
  $('#osd-mode').textContent = S.mode === '60i' ? '60i' : '30P FRAME';
  $('#osd-gain').textContent = `${S.gain ? '+' : ''}${S.gain}dB`;
  $('#osd-wb').textContent = { auto: 'AWB', daylight: 'DAY', indoor: 'IND' }[S.wb];
  document.body.classList.toggle('stamp', !!+S.stamp);
  $('#osd-aspect').textContent = S.aspect === '16:9' ? '16:9' : '';
  $('#osd-zoom').textContent = zoom > 1.01 ? `D.ZOOM ${zoom.toFixed(1)}×` : '';
}
function bindSettings() {
  $$('.tog[data-opt]').forEach(t => t.onclick = () => { const k = t.dataset.opt; S[k] = !S[k]; saveSettings(); syncSettings(); });
  $$('.sel[data-opt]').forEach(sel => {
    const k = sel.dataset.opt, vals = sel.dataset.vals.split('|');
    sel.querySelectorAll('button[data-dir]').forEach(b => b.onclick = () => {
      let i = vals.indexOf(String(S[k])); i = (i + +b.dataset.dir + vals.length) % vals.length;
      S[k] = k === 'gain' ? +vals[i] : vals[i]; saveSettings(); syncSettings();
    });
  });
  $$('.seg[data-opt]').forEach(sg => {
    const k = sg.dataset.opt, vals = sg.dataset.vals.split('|');
    [...sg.children].forEach((b, i) => b.onclick = () => { S[k] = vals[i]; saveSettings(); syncSettings(); });
  });
  $$('input[type=range][data-k]').forEach(r => {
    r.oninput = () => { S[r.dataset.k] = +r.value; saveSettings(); };
  });
  $('#resetlook').onclick = () => { Object.assign(S, LOOK); saveSettings(); syncSettings(); };
  syncSettings();
}
function syncSettings() {
  $$('.tog[data-opt]').forEach(t => t.classList.toggle('isoff', !S[t.dataset.opt]));
  $$('.sel[data-opt]').forEach(sel => {
    const vals = sel.dataset.vals.split('|'), labels = sel.dataset.labels.split('|');
    sel.querySelector('.v').textContent = labels[Math.max(0, vals.indexOf(String(S[sel.dataset.opt])))];
  });
  $$('.seg[data-opt]').forEach(sg => { const vals = sg.dataset.vals.split('|'); [...sg.children].forEach((b, i) => b.classList.toggle('on', vals[i] === S[sg.dataset.opt])); });
  $$('input[type=range][data-k]').forEach(r => { r.value = S[r.dataset.k]; });
  applyMic(); applyLight();
  updOSD();
}
function applyMic() { if (micGain && !converting) micGain.gain.value = S.mic === false ? 0 : 1; }

// pinch to digital zoom on the viewfinder, double tap to reset
(() => {
  const vf = $('#vf'); let d0 = 0, z0 = 1, lastTap = 0;
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  vf.addEventListener('touchstart', e => {
    if (e.touches.length === 2) { d0 = dist(e.touches); z0 = zoomTarget; }
    else if (e.touches.length === 1) { const now = Date.now(); if (now - lastTap < 300) { zoomTarget = 1; } lastTap = now; }
  }, { passive: true });
  vf.addEventListener('touchmove', e => {
    if (e.touches.length === 2 && d0) { zoomTarget = Math.min(ZMAX, Math.max(1, z0 * dist(e.touches) / d0)); e.preventDefault(); }
  }, { passive: false });
  vf.addEventListener('touchend', () => { d0 = 0; });
})();

$('#recbtn').onclick = toggleRec;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (rec && rec.state === 'recording') { try { rec.requestData(); rec.stop(); } catch (e) {} } return; }
  const t = camStream && camStream.getVideoTracks()[0];
  if (camStream && (!t || t.readyState === 'ended')) startCamera().catch(e => showErr(e));
});
addEventListener('pagehide', () => { if (rec && rec.state === 'recording') { try { rec.requestData(); } catch (e) {} } });
$('#lens').onclick = async () => {
  if (rec || converting) return;
  if (!camStream) { noCamNote(); return; }
  if (lenses.length) lensIdx = (lensIdx + 1) % lenses.length; else facing = facing === 'user' ? 'environment' : 'user';
  zoom = zoomTarget = 1; updOSD();
  try { await startCamera(); } catch (e) { if (e && e.name !== 'NotAllowedError') showErr(e); }
};
$('#setbtn').onclick = () => UI.go('settings');

// W–T zoom rocker, like a camcorder: push it and the zoom motor runs at a
// steady speed (further = faster), let go and it springs back and stops.
// Portrait: horizontal, push right = zoom in. Landscape: vertical, push up = zoom in.
const zEl = $('#zoomctl');
let rocker = 0, rockerSince = 0;
function syncZoomUI() {
  zEl.style.setProperty('--r', rocker.toFixed(3));
  $('#osd-zoom').textContent = zoomTarget > 1.01 ? `D.ZOOM ${zoomTarget.toFixed(1)}×` : '';
}
(() => {
  let drag = null;
  zEl.addEventListener('pointerdown', e => {
    const r = zEl.getBoundingClientRect(), vert = r.height > r.width;
    drag = { vert, half: ((vert ? r.height : r.width) - 36) / 2, x: e.clientX, y: e.clientY };
    rockerSince = performance.now();
    zEl.setPointerCapture(e.pointerId); e.preventDefault();
  });
  zEl.addEventListener('pointermove', e => {
    if (!drag) return;
    const d = drag.vert ? (e.clientY - drag.y) : (e.clientX - drag.x);   // towards T = zoom in
    rocker = Math.max(-1, Math.min(1, d / drag.half));
    syncZoomUI();
  });
  const up = () => { drag = null; rocker = 0; syncZoomUI(); };
  zEl.addEventListener('pointerup', up); zEl.addEventListener('pointercancel', up);
  // zoom motor: ~15 steps a second, short spin-up delay, constant speed
  let last = performance.now();
  setInterval(() => {
    const now = performance.now(), dt = (now - last) / 1000; last = now;
    if (!rocker || now - rockerSince < 120) return;
    const speed = Math.sign(rocker) * (0.22 + 0.65 * Math.abs(rocker) ** 1.6);   // log-zoom per second
    zoomTarget = Math.min(ZMAX, Math.max(1, zoomTarget * Math.exp(speed * dt)));
    syncZoomUI();
  }, 66);
})();
$('#clipsbtn').onclick = () => { refreshClips(); openClips(); };
$('#importbtn2').onclick = () => { if (!rec) $('#fileinput').click(); };
$('#importbtn').onclick = () => { if (!rec) $('#fileinput').click(); };

async function powerOn(mode = 'camera') {
  if (document.body.classList.contains('booting')) return;
  $('#powermsg').textContent = '';
  initAudio();
  document.body.classList.add('booting');
  bootSound();
  const bootDone = new Promise(r => setTimeout(r, 1200));
  // Start the camera while the logo shows; don't make the boot wait for it.
  const init = (async () => {
    try {
      initGL();
      await startCamera();
      await findLenses();
      if (lenses.length) await startCamera();
      await startMic(); applyMic();
      return null;
    } catch (e) {
      if (!PA || camStream) {
        return (e && e.name === 'NotAllowedError')
          ? 'Camera access was blocked. Open iPhone Settings › Safari › Camera (and Microphone) and set them to Allow, then slide again.'
          : 'Could not start: ' + ((e && e.message) || e);
      }
      // No camera here (e.g. a preview page): still allow trying the look on a video.
      $('#status').textContent = 'NO CAMERA – TAP IMPORT';
      return null;
    }
  })();
  await bootDone;
  document.body.classList.remove('booting'); document.body.classList.add('on');
  UI.go(mode);
  $('#power').classList.add('off'); fitVF();
  const failMsg = await init;
  if (failMsg) { $('#power').classList.remove('off'); document.body.classList.remove('on'); $('#powermsg').textContent = failMsg; UI.resetSwitch(); }
};

// ---------- boot sound: relay click, tape motor spin-up, two beeps, soft chime ----------
function bootSound() {
  if (!actx) return;
  actx.resume();
  const t0 = actx.currentTime + 0.05, out = actx.createGain();
  out.gain.value = 0.9; out.connect(actx.destination);
  const noise = len => { const b = actx.createBuffer(1, actx.sampleRate * len, actx.sampleRate); const d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; const s = actx.createBufferSource(); s.buffer = b; return s; };
  // relay click
  const c = noise(0.03), ch = actx.createBiquadFilter(), cg = actx.createGain();
  ch.type = 'highpass'; ch.frequency.value = 2500; cg.gain.setValueAtTime(0.5, t0); cg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.03);
  c.connect(ch); ch.connect(cg); cg.connect(out); c.start(t0);
  // tape mechanism whirr
  const m = noise(1.3), mf = actx.createBiquadFilter(), mg = actx.createGain();
  mf.type = 'bandpass'; mf.Q.value = 3; mf.frequency.setValueAtTime(220, t0 + 0.1); mf.frequency.exponentialRampToValueAtTime(950, t0 + 0.9);
  mg.gain.setValueAtTime(0.0001, t0 + 0.1); mg.gain.exponentialRampToValueAtTime(0.16, t0 + 0.45); mg.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.3);
  m.connect(mf); mf.connect(mg); mg.connect(out); m.start(t0 + 0.1);
  const tone = (f, at, dur, vol, type = 'sine') => {
    const o = actx.createOscillator(), g = actx.createGain();
    o.type = type; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(vol, at + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g); g.connect(out); o.start(at); o.stop(at + dur + 0.05);
  };
  // "bip-beep"
  tone(2093, t0 + 0.95, 0.07, 0.12, 'square'); tone(2637, t0 + 1.06, 0.12, 0.12, 'square');
  // soft chime with a little tape wobble
  [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
    const o = actx.createOscillator(), g = actx.createGain(), lfo = actx.createOscillator(), lg = actx.createGain();
    const at = t0 + 1.35 + i * 0.07;
    o.frequency.value = f; lfo.frequency.value = 5.5; lg.gain.value = f * 0.004; lfo.connect(lg); lg.connect(o.frequency);
    g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.07, at + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, at + 1.6);
    o.connect(g); g.connect(out); o.start(at); lfo.start(at); o.stop(at + 1.7); lfo.stop(at + 1.7);
  });
}

// ---------- live date/time and audio level meter ----------
function tickClock() {
  const d = new Date(), p2 = n => String(n).padStart(2, '0');
  let h = d.getHours(); const ap = h < 12 ? 'AM' : 'PM'; h = h % 12 || 12;
  $('#osd-date').textContent = `${MON[d.getMonth()]}. ${d.getDate()} ${d.getFullYear()}`;
  $('#osd-time').textContent = `${h}:${p2(d.getMinutes())}:${p2(d.getSeconds())} ${ap}`;
}
setInterval(tickClock, 250); tickClock();
const SEGS = 12;
$$('.mseg').forEach(s => { for (let i = 0; i < SEGS; i++) { const e = document.createElement('i'); if (i >= SEGS - 2) e.className = 'hot'; s.appendChild(e); } });
const meterLv = [0, 0];
function meterLoop() {
  if (analysers) {
    const buf = new Float32Array(analysers[0].fftSize);
    const lv = analysers.map(an => { an.getFloatTimeDomainData(buf); let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i]; return Math.sqrt(s / buf.length); });
    if (lv[1] === 0) lv[1] = lv[0];
    $$('.mseg').forEach((seg, ch) => {
      const db = 20 * Math.log10(lv[ch] + 1e-6);
      const target = Math.max(0, Math.min(SEGS, (db + 50) / 50 * SEGS));
      meterLv[ch] = target > meterLv[ch] ? target : Math.max(target, meterLv[ch] - 0.35);
      const n = Math.round(meterLv[ch]);
      [...seg.children].forEach((e, i) => e.classList.toggle('on', i < n));
    });
  }
  requestAnimationFrame(meterLoop);
}
requestAnimationFrame(meterLoop);

// ---------- night vision switch ----------
function setNight(on) {
  S.night = on; saveSettings();
  document.body.classList.toggle('night', on);
  $('#nightbtn').classList.toggle('on', on);
  $('#osd-night').textContent = on ? '☾ NIGHT ' : '';
}
$('#nightbtn').onclick = () => setNight(!S.night);
setNight(!!S.night);

if (!navigator.standalone && !matchMedia('(display-mode: standalone)').matches) $('#a2hs').hidden = false;
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
bindSettings(); refreshClips(); fitVF();
