// GLSL for the 3CCD MiniDV look. Two passes:
//  A (scene): crop/zoom from the iPhone frame down to SD, lens chromatic aberration,
//     edge softness, camcorder "detail" sharpening halos, 4:1:1 chroma, bloom,
//     CCD vertical smear, colour matrix, knee and clip.
//  B (output): 60i field combing, DV 8x8 block quantisation, CCD gain noise
//     (luma + blocky chroma + fixed pattern), vignette, upscale.
'use strict';

const VERT = `#version 300 es
in vec2 p; out vec2 uv;
void main(){ uv = p*0.5+0.5; gl_Position = vec4(p,0.0,1.0); }`;

const PASS_A = `#version 300 es
precision highp float;
in vec2 uv; out vec4 o;
uniform sampler2D uSrc, uSmearTex, uPrevScene, uAE;
uniform vec4 uCrop;
uniform float uLod;
uniform vec2 uScene;
uniform float uCA, uSharp, uBloom, uGainN, uVHS, uTime, uTrail, uFirst, uCast, uNight;
uniform vec3 uWB;
const vec3 LW = vec3(0.299,0.587,0.114);
float lum(vec3 c){ return dot(c,LW); }
vec3 S(vec2 u, float l){ return textureLod(uSrc, uCrop.xy + u*uCrop.zw, l).rgb; }
vec3 sampleCA(vec2 u, float l){
  vec2 dir = u - 0.5;
  vec2 d = dir; d.x *= uScene.x/uScene.y;
  float r2 = dot(d,d);
  float k = uCA*0.007*(0.25 + r2*2.2);       // lateral CA, grows to the edges
  float le = l + r2*0.9*uCA;                  // lens softens toward corners
  float R = S(0.5 + dir*(1.0+k), le+0.2).r;
  float G = S(u, le).g;
  float B = S(0.5 + dir*(1.0-k*1.35), le+0.7*uCA).b;  // soft blue = purple fringing
  return vec3(R,G,B);
}
vec3 toYUV(vec3 c){ float y=lum(c); return vec3(y,(c.b-y)*0.565,(c.r-y)*0.713); }
vec3 toRGB(vec3 v){ float r=v.x+1.403*v.z; float b=v.x+1.770*v.y; float g=(v.x-0.299*r-0.114*b)/0.587; return vec3(r,g,b); }
// ---- RCA CKC021-style VHS-C camcorder (late 80s): ~240 TV lines of luma,
// very low-res colour-under chroma that lags to the right, strong horizontal
// edge enhancement, milky blacks, soft blooming highlights.
// Slow shutter + CCD lag: in low light camcorders blur and ghost motion, and
// bright lights leave trails that fade over several frames.
vec3 trail(vec3 col){
  vec3 p = textureLod(uPrevScene, uv, 0.0).rgb;
  float lp = lum(p);
  float w = uTrail*(0.38 + 0.5*smoothstep(0.5, 0.95, lp));
  w = min(w, 0.92)*(1.0-uFirst);
  return mix(col, p, w);
}
// Cheap-CCD low light colour: green-teal shadows, yellow-green highlights.
vec3 lowLight(vec3 col){
  float y = lum(col);
  col *= mix(vec3(1.0), vec3(0.86,1.04,0.95), uCast*(1.0-y));
  col += uCast*vec3(0.0,0.025,-0.035)*smoothstep(0.45,1.0,y);
  return col;
}
// NightShot-style infrared mode: everything turns phosphor green, lifted and glowing.
vec3 nightVision(vec3 col, vec2 u){
  if (uNight < 0.5) return col;
  // soft, gain-boosted image: shadows lifted hard, detail smeared by the high gain
  float y = mix(lum(col), lum(S(u, uLod+2.2)), 0.45);
  y = pow(clamp(y*1.45 + 0.02, 0.0, 1.2), 0.85);
  // any light source blooms into a wide glow (intensifier-style halo)
  vec2 px = vec2(1.0/uScene.x, 1.0/uScene.y);
  // halo only from real light sources (near-clipping), small and soft
  float glow = max(lum(S(u, uLod+2.5))-0.82, 0.0)*1.2;
  float jit = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898,78.233)) + uTime*7.0)*43758.5453)*0.785398;
  for (int i = 0; i < 8; i++) {
    float a = float(i)*0.785398 + jit;
    vec2 dir = vec2(cos(a), sin(a));
    glow += max(lum(S(u + dir*px*10.0, uLod+3.0))-0.8, 0.0)*0.22;
    glow += max(lum(S(u + dir*px*22.0, uLod+4.0))-0.75, 0.0)*0.12;
  }
  y += glow;
  vec3 c = vec3(0.30, 1.0, 0.40)*y + vec3(0.0, 0.04, 0.012);
  c = mix(c, vec3(0.85, 1.0, 0.85), smoothstep(0.95, 1.6, y));   // hot spots burn out toward white-green
  return c;
}
vec3 vhsA(vec2 u){
  float px = 1.0/uScene.x;
  float l0 = uLod + 1.0;
  // horizontally smeared luma (VHS bandwidth ~3 MHz)
  float Y = 0.0;
  Y += lum(sampleCA(u+vec2(-1.6*px,0.0), l0))*0.2;
  Y += lum(sampleCA(u, l0))*0.6;
  Y += lum(sampleCA(u+vec2( 1.6*px,0.0), l0))*0.2;
  float Yw = 0.0;
  for (int i=-3;i<=3;i++) Yw += lum(S(u+vec2(float(i)*2.2*px,0.0), l0+0.5));
  Yw /= 7.0;
  Y += clamp((Y-Yw)*uSharp*2.6, -0.2, 0.25);           // ringing halos left/right of edges
  // colour-under chroma: ~1/12 horizontal resolution, delayed ~4px
  vec2 cs = vec2(0.0);
  for (int i=-3;i<=3;i++){
    float row = floor(u.y*uScene.y);
    float wave = sin(row*0.9 + uTime*7.0)*0.8 + sin(row*0.13 - uTime*3.0)*1.2;   // chroma rows drift
    vec2 uc = u + vec2((float(i)*5.0 - 4.0 + wave)*px, 0.0);
    cs += toYUV(sampleCA(uc, uLod+2.6)).yz;
  }
  cs /= 7.0;
  vec3 col = toRGB(vec3(Y, cs*vec2(0.82,1.08)*1.3));        // weak blues, hot reds
  vec3 b1 = S(u, uLod+3.0), b2 = S(u, uLod+5.0);
  col += (max(b1-0.65,0.0)*1.5 + max(b2-0.6,0.0)*1.3)*uBloom;
  col *= uWB * vec3(1.04,1.0,0.93);
  col *= 1.0 + uGainN*0.45;
  float y2 = lum(col); col = y2 + (col-y2)*1.12;
  col = max(col,0.0);
  col = col*0.88 + 0.065;                               // milky lifted blacks, low contrast
  vec3 k = vec3(0.78);
  col = mix(col, k + (col-k)*0.5, step(k,col));
  return min(col, vec3(0.97));
}
void main(){
  float aeGain = textureLod(uAE, vec2(0.5), 0.0).b * 2.0;
  if (uVHS > 0.5) { o = vec4(trail(nightVision(lowLight(vhsA(uv)*aeGain), uv)), 1.0); return; }
  vec2 u = uv;
  float px = 1.0/uScene.x;
  vec3 c  = sampleCA(u, uLod+1.35);                     // CCD/lens softness at SD
  vec3 bl = sampleCA(u, uLod+2.8);
  vec3 sh = c + clamp((c-bl)*uSharp*1.9, -0.25, 0.25);   // camcorder detail circuit: bright outlines   // detail/edge enhancement halos
  float Y = lum(sh);
  // DV NTSC 4:1:1: chroma at 1/4 horizontal resolution, slightly late (shifted right)
  vec2 uc = vec2((floor(u.x*uScene.x*0.25)+0.5)*4.0*px - 3.0*px, u.y);
  vec3 yuv = toYUV(sampleCA(uc, uLod+2.3));
  yuv.yz *= 1.3;   // older CCDs: dense, saturated colour that bleeds
  yuv.x = Y;
  vec3 col = toRGB(yuv);
  // bloom around highlights
  vec3 b1 = S(u, uLod+3.5), b2 = S(u, uLod+5.5);
  col += (max(b1-0.72,0.0)*1.3 + max(b2-0.66,0.0)*1.1)*uBloom;
  // CCD vertical smear (per-column profile computed in the smear pass)
  // colour science: warm-ish Canon-style matrix, punchy reds, cyan-leaning blues
  col *= uWB;
  col *= 1.0 + uGainN*0.45;
  mat3 M = mat3(1.10,-0.04,-0.02,  -0.07,1.06,-0.10,  -0.03,-0.02,1.12);
  col = M*col;
  float y2 = lum(col); col = y2 + (col-y2)*1.12;
  col = max(col, 0.0);
  // A 1/4" CCD holds ~6 stops, not an iPhone's HDR: undo the flat HDR look,
  // crush shadows and push brights toward clipping.
  col = (col - 0.42)*1.12 + 0.44;
  col = max(col - 0.015, 0.0);
  col = pow(col, vec3(1.1));
  col = col*0.97 + 0.02;                       // slightly lifted video black
  vec3 k = vec3(0.80);                         // per-channel knee, then hard clip:
  col = mix(col, k + (col-k)*0.42, step(k,col)); // skies clip cyan, skin clips yellow
  col = min(col, vec3(0.985));
  o = vec4(trail(nightVision(lowLight(col*aeGain), u)),1.0);
}`;

const PASS_SMEAR = `#version 300 es
precision highp float;
in vec2 uv; out vec4 o;
uniform sampler2D uSrc;
uniform vec4 uCrop;
uniform float uLod, uSmear, uPx;
const vec3 LW = vec3(0.299,0.587,0.114);
void main(){
  // A CCD reads charge out down each column, so an overexposed point leaks a
  // vertical streak through the whole frame. Small hot points streak hardest.
  float pt = 0.0, area = 0.0;
  for (int i = 0; i < 120; i++) {
    vec2 s = uCrop.xy + vec2(uv.x, (float(i)+0.5)/120.0)*uCrop.zw;
    float l = dot(textureLod(uSrc, s, uLod+1.0).rgb, LW);
    vec2 dx = vec2(uPx*uCrop.z, 0.0);
    float w = max(dot(textureLod(uSrc, s-dx, uLod+1.0).rgb, LW), dot(textureLod(uSrc, s+dx, uLod+1.0).rgb, LW));
    float hit = smoothstep(0.93, 0.99, l);
    pt += hit*smoothstep(0.05, 0.35, l-w);   // isolated hot spot, not a big bright area
    area += hit;
  }
  float sm = (sqrt(pt/120.0)*1.6 + (area/120.0)*0.15)*uSmear;
  o = vec4(sm*vec3(1.0,0.84,0.93), 1.0);
}`;

const PASS_B = `#version 300 es
precision highp float;
in vec2 uv; out vec4 o;
uniform sampler2D uCur, uPrev;
uniform vec2 uScene;
uniform float uInterlace, uComp, uNoise, uGainN, uFrame, uVig, uVHS, uNight;
const vec3 LW = vec3(0.299,0.587,0.114);
float h(vec3 p){ p = fract(p*vec3(.1031,.1030,.0973)); p += dot(p, p.yxz+33.33); return fract((p.x+p.y)*p.z); }
vec3 toYUV(vec3 c){ float y=dot(c,LW); return vec3(y,(c.b-y)*0.565,(c.r-y)*0.713); }
vec3 toRGB(vec3 v){ float r=v.x+1.403*v.z; float b=v.x+1.770*v.y; float g=(v.x-0.299*r-0.114*b)/0.587; return vec3(r,g,b); }
// 60i on a modern screen: each frame shows one field (every other line),
// interpolated back to full height and alternating each frame. This gives the
// soft, slightly twittering vertical detail of deinterlaced camcorder video.
vec3 fieldSample(sampler2D t, float x, float y){
  if (uInterlace < 0.5) return textureLod(t, vec2(x, (y+0.5)/uScene.y), 0.0).rgb;
  float f = mod(uFrame, 2.0);
  float fy = (y - f)*0.5;
  float y0 = floor(fy)*2.0 + f;
  float k = fract(fy);
  vec3 a = textureLod(t, vec2(x, (y0+0.5)/uScene.y), 0.0).rgb;
  vec3 b = textureLod(t, vec2(x, (min(y0+2.0, uScene.y-1.0)+0.5)/uScene.y), 0.0).rgb;
  return mix(a, b, k);
}
float vn(float x){ float i=floor(x), f=fract(x); f=f*f*(3.0-2.0*f); return mix(h(vec3(i,3.0,7.0)), h(vec3(i+1.0,3.0,7.0)), f); }
// VHS playback: line timebase wobble, head-switching band, streaky snow,
// blotchy chroma noise, dropouts. uComp acts as "tape wear".
vec3 vhsB(){
  vec2 sp = floor(uv*uScene);
  float wear = uComp;
  float t = uFrame*0.37;
  float line = sp.y;
  float jit = (vn(line*0.045 + t) - 0.5)*1.6 + (h(vec3(line, uFrame, 2.0)) - 0.5)*0.7;
  jit *= 0.4 + wear*1.6;
  float hs = smoothstep(uScene.y*0.03, 0.0, line);      // bottom lines: head switching
  jit += hs*(8.0 + 10.0*h(vec3(line, uFrame, 9.0)))*(0.3+wear);
  vec2 su = vec2(uv.x + jit/uScene.x, (sp.y+0.5)/uScene.y);
  vec3 c = fieldSample(uCur, su.x, sp.y);
  vec3 yuv = toYUV(c);
  float amp = (0.035 + 0.06*uGainN) * uNoise * (0.6 + 1.0*(1.0-yuv.x));
  vec2 lp = vec2(floor(sp.x/2.0), sp.y);   // luma noise lives at half horizontal res, so it streaks
  float sn = (h(vec3(lp, uFrame)) + h(vec3(lp+50.0, uFrame+1.0)) + h(vec3(lp+90.0, uFrame+2.0)) - 1.5)*1.4;
  vec2 cb = vec2(floor((sp.x + h(vec3(sp.y,uFrame,4.0))*16.0)/16.0), sp.y);
  vec2 cn = vec2(h(vec3(cb, uFrame+7.7)), h(vec3(cb+31.0, uFrame+9.1)))*2.0-1.0;
  yuv.x += sn*amp;
  yuv.yz += cn*amp*1.1;
  // dropouts: short bright streaks on random lines
  float dl = h(vec3(line, floor(uFrame), 11.0));
  if (dl > 1.0 - 0.004*(0.2+wear*2.0)) {
    float x0 = h(vec3(line, uFrame, 12.0))*uScene.x, len = 8.0 + 60.0*h(vec3(line, uFrame, 13.0));
    float d = step(x0, sp.x)*step(sp.x, x0+len);
    yuv = mix(yuv, vec3(0.9 + 0.1*h(vec3(sp, uFrame)), 0.0, 0.0), d*0.85);
  }
  yuv.x += hs*(h(vec3(sp, uFrame+5.0))-0.5)*0.25;
  c = toRGB(yuv);
  // dark band down the right edge, where the signal blanks out (green drops first)
  float edge = smoothstep(1.0-0.019, 1.0-0.015, su.x);
  c = mix(c, vec3(0.035,0.0,0.045) + sn*amp*0.5, edge);
  vec2 d2 = uv-0.5;
  c *= 1.0 - uVig*0.8*dot(d2,d2);
  return clamp(c, 0.0, 1.0);
}
void main(){
  if (uVHS > 0.5) { o = vec4(vhsB(), 1.0); return; }
  vec2 sp = floor(uv*uScene);
  vec2 bu = (floor(sp/8.0)*8.0+4.0)/uScene;          // 8x8 DCT block centre
  vec3 c = fieldSample(uCur, uv.x, sp.y);
  vec3 blk = textureLod(uCur, bu, 3.0).rgb;
  // DV compression: coarse quantisation of detail inside each 8x8 block
  vec3 d = c - blk;
  float steps = mix(48.0, 7.0, uComp);
  vec3 dq = floor(d*steps+0.5)/steps;
  float busy = smoothstep(0.02, 0.14, length(d));
  c = mix(c, blk + dq, uComp*0.85*(0.3+0.7*busy));
  // CCD noise: luma grain, 4px-wide chroma blotches, fixed-pattern columns at high gain
  vec3 yuv = toYUV(c);
  float amp = (0.016 + 0.05*uGainN) * uNoise * (0.55 + 1.3*(1.0-yuv.x));
  float n = h(vec3(sp, uFrame)) + h(vec3(sp+17.0, uFrame+3.1)) - 1.0;
  vec2 cb = vec2(floor(sp.x/4.0), sp.y);
  vec2 cn = vec2(h(vec3(cb, uFrame+7.7)), h(vec3(cb+31.0, uFrame+9.1)))*2.0-1.0;
  if (uNight > 0.5) {
    // intensifier noise: coarse, crawling grain over everything, plus random sparkles
    vec2 gp = floor(sp/1.5);
    float gn = h(vec3(gp, uFrame)) + h(vec3(gp+11.0, uFrame+5.3)) + h(vec3(gp+23.0, uFrame+2.7)) - 1.5;
    float sparkle = step(0.9985, h(vec3(sp, uFrame+13.0)));
    float gy = yuv.x;
    c += vec3(0.30, 1.0, 0.40) * (gn*(0.10 + 0.08*(1.0-gy))*max(uNoise, 0.5) + sparkle*0.5);
  } else {
    yuv.x += n*amp;
    yuv.yz += cn*amp*0.8;
    c = toRGB(yuv);
  }
  vec2 d2 = uv-0.5;
  c *= 1.0 - uVig*0.7*dot(d2,d2);
  o = vec4(clamp(c,0.0,1.0),1.0);
}`;


// Slow auto exposure. The iPhone corrects exposure almost instantly; a camcorder
// lags. When the picture suddenly gets brighter or darker than its recent average,
// hold that change and let it fade out over about a second, instead of snapping back.
// State (1x1): r = slow average luma, g = held deviation (0.5 = none), b = gain/2.
const PASS_AE = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D uSrc, uState;
uniform float uDt, uFirst;
void main(){
  float A = max(dot(textureLod(uSrc, vec2(0.5), 12.0).rgb, vec3(0.299,0.587,0.114)), 0.02);
  vec4 st = textureLod(uState, vec2(0.5), 0.0);
  float Aref = uFirst > 0.5 ? A : max(st.r, 0.02);
  float Dh = uFirst > 0.5 ? 0.0 : (st.g - 0.5)*2.0;
  float dev = clamp(A/Aref - 1.0, -0.6, 0.9);
  bool grow = abs(dev) > abs(Dh) && sign(dev) == sign(Dh) || abs(Dh) < 0.02;
  Dh = grow ? dev : mix(Dh, dev, 1.0 - exp(-uDt/0.9));
  Aref = mix(Aref, A, 1.0 - exp(-uDt/1.6));
  float g = (1.0 + Dh)/(1.0 + dev);
  g = clamp(pow(g, 0.6), 0.75, 1.35);          // gentle: never more than about half a stop
  o = vec4(Aref, clamp(Dh*0.5 + 0.5, 0.0, 1.0), g*0.5, 1.0);
}`;
