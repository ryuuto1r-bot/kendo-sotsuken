#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rootDir = path.resolve(__dirname, '..');
const markerlessHtml = fs.readFileSync(path.join(rootDir, 'markerless.html'), 'utf8');
const tapeHtml = fs.readFileSync(path.join(rootDir, 'tape.html'), 'utf8');
const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');

// 1. Verify pure image-processing isolation (zero MediaPipe / YOLO / ONNX) and navigation links
assert.doesNotMatch(markerlessHtml, /@mediapipe\/|tasks-vision|pose\.js|onnxruntime|yolov8/i, 'markerless.html must not load any AI pose runtime');
assert.match(indexHtml, /href="\.\/markerless\.html"/, 'index.html should link to ./markerless.html');
assert.match(tapeHtml, /href="\.\/markerless\.html"/, 'tape.html should link to ./markerless.html');
assert.match(markerlessHtml, /href="\.\/tape\.html"/, 'markerless.html should link to ./tape.html');

// 2. Load KendoMarkerlessComparisonCore into Node VM
const scriptMatches = [...markerlessHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
assert.equal(scriptMatches.length, 1, 'Expected one inline script in markerless.html');

const sandbox = {
  console,
  Math,
  Number,
  String,
  Boolean,
  Array,
  Object,
  Map,
  Set,
  Uint8Array,
  Uint16Array,
  Uint8ClampedArray,
  Int32Array,
  Float32Array,
  Float64Array
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(scriptMatches[0][1], sandbox, { filename: 'markerless.html' });

const Core = sandbox.KendoMarkerlessComparisonCore;
assert.ok(Core, 'KendoMarkerlessComparisonCore should be exported');

// 3. Verify baseline HSV & timing defaults match graduation thesis constants
const def = Core.DEFAULT_MARKERLESS_PARAMS;
assert.equal(def.tapeHueTolerance, 24);
assert.equal(def.tapeSaturationMin, 0.35);
assert.equal(def.tapeValueMin, 0.65);
assert.equal(def.startRatioPercent, 3.0);
assert.equal(def.startMs, 12.5);
assert.equal(Core.tapeEndProfile(30, 'fps').percent, 9.8);
assert.equal(Core.tapeEndProfile(60, 'fps').percent, 6);
assert.equal(Core.tapeEndProfile(120, 'fps').percent, 3.5);
assert.equal(Core.tapeEndProfile(240, 'fps').percent, 2.5);

// Helper to draw anti-aliased thick segments and disks onto synthetic RGBA frames
function drawLineRgba(rgba, w, h, x0, y0, x1, y1, rgb, thickness = 3) {
  const steps = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2));
  const r = Math.max(1, Math.floor(thickness / 2));
  for (let s = 0; s <= steps; s++) {
    const cx = Math.round(x0 + ((x1 - x0) * s) / steps);
    const cy = Math.round(y0 + ((y1 - y0) * s) / steps);
    for (let dy = -r; dy <= r; dy++) {
      const y = cy + dy;
      if (y < 0 || y >= h) continue;
      for (let dx = -r; dx <= r; dx++) {
        const x = cx + dx;
        if (x < 0 || x >= w) continue;
        const p = (y * w + x) * 4;
        rgba[p] = rgb[0];
        rgba[p + 1] = rgb[1];
        rgba[p + 2] = rgb[2];
        rgba[p + 3] = 255;
      }
    }
  }
}

function drawDiskRgba(rgba, w, h, cx, cy, radius, rgb) {
  const rx = Math.round(cx), ry = Math.round(cy);
  for (let y = Math.max(2, ry - radius); y <= Math.min(h - 3, ry + radius); y++) {
    for (let x = Math.max(2, rx - radius); x <= Math.min(w - 3, rx + radius); x++) {
      if ((x - rx) * (x - rx) + (y - ry) * (y - ry) <= radius * radius) {
        const p = (y * w + x) * 4;
        rgba[p] = rgb[0];
        rgba[p + 1] = rgb[1];
        rgba[p + 2] = rgb[2];
        rgba[p + 3] = 255;
      }
    }
  }
}

// 4. Test A: Clean dark room + moving untaped white/bamboo diagonal shinai -> FrameDiff & EdgeHough detect tip, HSV does not
const W = 240, H = 160;
function makeCleanFrame(tipX, tipY) {
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const p = i * 4;
    rgba[p] = 28; rgba[p + 1] = 30; rgba[p + 2] = 35; rgba[p + 3] = 255;
  }
  // Diagonal untaped bright rod from handle (90, 115) to tip (tipX, tipY)
  drawLineRgba(rgba, W, H, 90, 115, tipX, tipY, [225, 225, 225], 3);
  return rgba;
}

const f0 = makeCleanFrame(145, 42);
const f1 = makeCleanFrame(154, 52);
const g0 = Core.rgbaToSmoothedGray(f0, W, H, true);
const g1 = Core.rgbaToSmoothedGray(f1, W, H, true);

const cleanHsv = Core.detectHsvTapeTip(f1, W, H, def, null, 16.6, false);
assert.equal(cleanHsv.hit, null, 'Untaped white rod must not trigger HSV yellow tape detector');

const cleanDiff = Core.detectFrameDiffTip(g1, g0, W, H, def, null, 16.6, true);
assert.ok(cleanDiff.hit, 'Frame differencing should detect moving untaped rod');
assert.ok(Math.hypot(cleanDiff.hit.x - 154, cleanDiff.hit.y - 52) < 25, `FrameDiff tip should be near rod tip, got (${cleanDiff.hit.x}, ${cleanDiff.hit.y})`);

const cleanHough = Core.detectEdgeHoughTip(g1, g0, W, H, { ...def, houghMinVotes: 16 }, null, 16.6, true);
assert.ok(cleanHough.hit && cleanHough.lineSegments.length >= 1, 'Edge+Hough should detect untaped diagonal rod line');
assert.ok(Math.hypot(cleanHough.hit.x - 154, cleanHough.hit.y - 52) < 20, `Hough tip should be near rod tip, got (${cleanHough.hit.x}, ${cleanHough.hit.y})`);

// 5. Test B: Realistic gym scene (strong static wall/railing lines + stationary kamae + yellow-taped strike)
const fps = 60;
const nFrames = 48; // 800 ms
const gymRgbas = [];
const timeMsList = [];

for (let i = 0; i < nFrames; i++) {
  const t = (i * 1000) / fps;
  timeMsList.push(t);
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let k = 0; k < W * H; k++) {
    const p = k * 4;
    rgba[p] = 52; rgba[p + 1] = 48; rgba[p + 2] = 44; rgba[p + 3] = 255;
  }
  // Strong static gym balcony railing & vertical wall column lines (bright architectural contrast)
  drawLineRgba(rgba, W, H, 12, 18, 228, 18, [235, 235, 240], 2);
  drawLineRgba(rgba, W, H, 215, 15, 215, 148, [230, 230, 235], 2);

  // Kendo strike trajectory with stationary periods at start (0..180ms) and end (560..800ms)
  let tipX = 135, tipY = 85;
  if (t >= 180 && t < 320) {
    const u = (t - 180) / 140;
    const s = u * u * (3 - 2 * u);
    tipY = 85 - 50 * s;
    tipX = 135 - 22 * s;
  } else if (t >= 320 && t < 360) {
    tipY = 35; tipX = 113;
  } else if (t >= 360 && t <= 560) {
    const u = (t - 360) / 200;
    const s = u * u * (3 - 2 * u);
    tipY = 35 + 88 * s;
    tipX = 113 + 58 * s;
  } else if (t > 560) {
    tipY = 123; tipX = 171;
  }

  // Faint bamboo shaft + yellow tip tape
  drawLineRgba(rgba, W, H, 88, 108, tipX, tipY, [115, 105, 88], 2);
  drawDiskRgba(rgba, W, H, tipX, tipY, 4, [246, 224, 42]);
  gymRgbas.push(rgba);
}

const comp = Core.runThreeMethodComparisonPure(gymRgbas, timeMsList, W, H, fps, def);
assert.equal(comp.methods.hsv_tape.result.series.hitRate, 1, 'HSV yellow tape should detect 100% of frames including stationary kamae');
assert.equal(comp.methods.hsv_tape.result.strikes.length, 1, 'HSV yellow tape should produce 1 valid strike');
assert.ok(comp.methods.frame_diff.result.series.hitRate < 0.75, 'Frame differencing must miss stationary kamae/end frames');
assert.ok(comp.methods.edge_hough.accuracy.nearMatchRate < comp.methods.hsv_tape.accuracy.nearMatchRate, 'Static Edge+Hough in gym should have lower tip agreement than HSV tape due to background architectural lines');

console.log('test-markerless-comparison: PASS');
