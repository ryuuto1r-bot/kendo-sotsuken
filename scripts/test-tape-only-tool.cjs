#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rootDir = path.resolve(__dirname, '..');
const tapeHtml = fs.readFileSync(path.join(rootDir, 'tape.html'), 'utf8');
const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');

// 1. Ensure tape.html does not load any skeleton/AI runtime (MediaPipe / YOLO / ONNX)
assert.doesNotMatch(tapeHtml, /@mediapipe\/|tasks-vision|pose\.js|onnxruntime|yolov8/i, 'tape.html must be pure image processing with zero skeleton AI dependencies');
assert.match(indexHtml, /href="\.\/tape\.html"/, 'index.html should link to ./tape.html in navigation');

// 2. Extract inline script and load KendoTapeAnalyzerCore into Node VM
const scriptMatches = [...tapeHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
assert.equal(scriptMatches.length, 1, 'Expected one inline script in tape.html');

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
  Uint8ClampedArray,
  Int32Array,
  Float64Array
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(scriptMatches[0][1], sandbox, { filename: 'tape.html' });

const Core = sandbox.KendoTapeAnalyzerCore;
assert.ok(Core, 'KendoTapeAnalyzerCore should be exported');

// 3. Verify defaults match graduation research index.html constants
const def = Core.DEFAULT_TAPE_PARAMS;
assert.equal(def.tapeColor, 'yellow');
assert.equal(def.hueCenter, 55);
assert.equal(def.hueWindowMode, 'thesis');
assert.equal(def.tapeHueTolerance, 24);
assert.equal(def.tapeSaturationMin, 0.35);
assert.equal(def.tapeValueMin, 0.65);
assert.equal(def.tapeMinPixels, 8);
assert.equal(def.tapeMaxPixels, 1200);
assert.equal(def.maxBoxPx, 70);
assert.equal(def.startRatioPercent, 3.0);
assert.equal(def.startMs, 12.5);
assert.equal(def.tapeEndMode, 'fps');

// FPS-dependent end thresholds matching index.html tapeEndProfile
assert.equal(Core.tapeEndProfile(30, 'fps').percent, 9.8);
assert.equal(Core.tapeEndProfile(60, 'fps').percent, 6);
assert.equal(Core.tapeEndProfile(120, 'fps').percent, 3.5);
assert.equal(Core.tapeEndProfile(240, 'fps').percent, 2.5);
assert.equal(Core.tapeEndProfile(60, 'fixed').percent, 2.5);
assert.equal(Core.tapeEndProfile(60, 'custom', 4.5).percent, 4.5);

// 4. Synthetic RGBA image test: yellow tape blob detection & parameter comparison
function makeSyntheticFrame(w, h, blobCenter, rgb = [245, 225, 45], radius = 4) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    data[p] = 38;
    data[p + 1] = 42;
    data[p + 2] = 50;
    data[p + 3] = 255;
  }
  if (blobCenter) {
    const cx = Math.round(blobCenter.x);
    const cy = Math.round(blobCenter.y);
    for (let y = Math.max(2, cy - radius); y <= Math.min(h - 3, cy + radius); y++) {
      for (let x = Math.max(2, cx - radius); x <= Math.min(w - 3, cx + radius); x++) {
        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= radius * radius) {
          const idx = (y * w + x) * 4;
          data[idx] = rgb[0];
          data[idx + 1] = rgb[1];
          data[idx + 2] = rgb[2];
          data[idx + 3] = 255;
        }
      }
    }
  }
  return data;
}

const W = 320;
const H = 180;
// Slightly desaturated warm yellow under indoor gym lighting: RGB(230, 215, 130) -> S ~= 0.435, V ~= 0.90
const warmYellowFrame = makeSyntheticFrame(W, H, { x: 160, y: 80 }, [230, 215, 130], 3);
const detDefault = Core.detectTapeBlobInImageData(warmYellowFrame, W, H, def, null, 0, true);
assert.ok(detDefault.hit, 'Default thesis parameters (S_min=0.35) should detect indoor yellow tape');
assert.ok(Math.abs(detDefault.hit.x - 160) <= 1.5 && Math.abs(detDefault.hit.y - 80) <= 1.5);
assert.ok(detDefault.visualMask && detDefault.matchedPixelTotal >= 8);

// Tightening S_min to 0.60 for comparison should reject the S=0.435 blob
const detStrictSat = Core.detectTapeBlobInImageData(
  warmYellowFrame,
  W,
  H,
  { ...def, tapeSaturationMin: 0.60 },
  null,
  0,
  false
);
assert.equal(detStrictSat.hit, null, 'Raising S_min to 0.60 should filter out low-saturation yellow blob');

// 5. Synthetic 120fps Kendo strike trajectory -> pure tape strike timing detection
const fps = 120;
const totalFrames = 96; // 800 ms
const frames = [];
let prevHit = null;
for (let i = 0; i < totalFrames; i++) {
  const timeMs = (i * 1000) / fps;
  // Rest (0..150ms) -> Upswing (150..310ms, y: 95 -> 32) -> Top pause (310..355ms) -> Downswing strike (355..535ms, y: 32 -> 132) -> Stop (535..800ms)
  let x = 150;
  let y = 95;
  if (timeMs >= 150 && timeMs < 310) {
    const u = (timeMs - 150) / 160;
    const s = u * u * (3 - 2 * u);
    y = 95 - 63 * s;
    x = 150 - 24 * s;
  } else if (timeMs >= 310 && timeMs < 355) {
    y = 32;
    x = 126;
  } else if (timeMs >= 355 && timeMs <= 535) {
    const u = (timeMs - 355) / 180;
    const s = u * u * (3 - 2 * u);
    y = 32 + 100 * s;
    x = 126 + 68 * s;
  } else if (timeMs > 535) {
    y = 132;
    x = 194;
  }
  const rgba = makeSyntheticFrame(W, H, { x, y }, [248, 224, 40], 4);
  const det = Core.detectTapeBlobInImageData(rgba, W, H, def, prevHit, timeMs, false);
  if (det.hit) prevHit = det.hit;
  frames.push({
    frameIndex: i,
    rawTimeMs: timeMs,
    timeMs,
    tapePoint: det.hit ? { x: det.hit.nx, y: det.hit.ny, source: 'tape' } : null,
    tapeConfidence: det.hit ? det.hit.quality : 0,
    pixelCount: det.hit ? det.hit.count : 0
  });
}

const fullMotionRes = Core.detectTapeStrikesPure(frames, W, H, fps, def);
assert.equal(fullMotionRes.strikes.length, 1, 'Should detect 1 valid full-motion strike from pure tape trajectory');
const strikeFull = fullMotionRes.strikes[0];
assert.ok(strikeFull.durationMs >= 280 && strikeFull.durationMs <= 420, `Unexpected full-motion duration: ${strikeFull.durationMs}`);

const downswingRes = Core.detectTapeStrikesPure(frames, W, H, fps, { ...def, strikeTimingMode: 'downswing' });
assert.equal(downswingRes.strikes.length, 1, 'Should detect 1 valid downswing strike');
const strikeDown = downswingRes.strikes[0];
assert.ok(strikeDown.durationMs < strikeFull.durationMs, 'Downswing duration should be shorter than full-motion duration');

console.log('test-tape-only-tool: PASS');
