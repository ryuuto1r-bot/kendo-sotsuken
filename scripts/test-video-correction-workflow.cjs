const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const functions = [
    'currentVideoStrikeRef', 'videoBoundaryAllowed', 'editVideoBoundary', 'nudgeVideoBoundary',
    'markVideoCurrentFrame', 'videoIntervalsOverlap', 'videoDegreeText', 'videoFormalDurationDisplay',
    'videoStrikeValidationTarget', 'videoStrikeOverviewItems', 'videoPhaseSummary',
    'savedVideoRecord', 'videoRangeSaved', 'videoRangeStatus',
    'linkSavedVideoRecord', 'saveConfirmedVideoRanges', 'saveVideoStrikeAsRecord', 'saveAllVideoStrikesAsRecords'
].map(name => {
    const start = html.indexOf('        function ' + name + '(');
    const end = html.indexOf('\n        }', start);
    assert.ok(start >= 0 && end > start, name);
    return html.slice(start, end + 10);
}).join('\n');

function setup() {
    const frames = Array.from({ length: 32 }, (_, i) => ({ timeMs: i * 16.65 + (i % 2) * 0.6 }));
    const strikes = [1, 11, 21].map(startFrame => ({
        startFrame, peakFrame: startFrame + 4, endFrame: startFrame + 7, manualAdjusted: true
    }));
    const data = { frames, strikes, ...strikes[0], manualTimingConfirmed: true, rejectedStrikes: [] };
    const state = {
        videoAnalysis: data, videoSelectedStrikeIndex: 0, videoSelectedStrikeRejected: false,
        records: [], videoEditUndoStack: [], videoEditRedoStack: [], firebaseAutoSync: true
    };
    const ui = { videoFrameSlider: { value: '1' }, videoCorrectionCanvas: { dataset: { frameIndex: '1' } } };
    const writes = [], syncs = [], messages = [];
    const ctx = vm.createContext({
        AppState: state, document: { getElementById: name => ui[name] },
        videoImageAspect: () => 1, researchAnglesFromFrame: frame => frame.angles, isHandSwingMode: () => false,
        showToast: message => messages.push(message),
        stopVideoSlowPlayback() {}, syncVideoAnalysisSliders() {},
        pushVideoEditUndo() { state.videoEditUndoStack.push(structuredClone(data)); },
        recomputeVideoAnalysisResult(options) { assert.equal(options.boundariesOnly, true); },
        setVideoAnalysisFrame(frame) { ui.videoFrameSlider.value = String(frame); },
        scheduleVideoCorrectionDraftSave() {}, refreshAfterVideoRecordSave() {}, updateVideoMultiStrikePanel() {},
        nextRecordId: () => 1 + Math.max(0, ...state.records.map(r => r.id)),
        validateVideoStrikeSummary: strike => ({ ok: !strike.invalid }),
        buildVideoRecordFromStrike: (d, strike) => ({
            source: 'video-multi-strike', recordType: 'formal', recordedAt: 'new',
            startFrameIndex: strike.startFrame, peakFrameIndex: strike.peakFrame, endFrameIndex: strike.endFrame
        }),
        persistRecords({ records, skipSync }) {
            assert.equal(skipSync, true);
            writes.push(structuredClone(records));
            return !state.quotaExceeded;
        },
        syncRecordToFirebase(record) { syncs.push(record.id); }
    });
    vm.runInContext(functions, ctx);
    return { ctx, state, data, ui, writes, syncs, messages };
}

test('boundary edits preserve the opposite endpoint and only draft the selected interval', () => {
    const { ctx, data, state } = setup();
    ctx.editVideoBoundary('start', 8);
    ctx.editVideoBoundary('end', 0);
    ctx.editVideoBoundary('start', -1);
    ctx.editVideoBoundary('start', 1);
    ctx.editVideoBoundary('end', 32);
    ctx.editVideoBoundary('start', 2.5);
    assert.equal(state.videoEditUndoStack.length, 0);
    assert.deepEqual([data.startFrame, data.endFrame], [1, 8]);
    state.videoBoundaryGesture = {};
    for (const frame of [2, 3, 4]) ctx.editVideoBoundary('start', frame);
    state.videoBoundaryGesture = null;
    assert.equal(state.videoEditUndoStack.length, 1);
    assert.equal(data.strikes[0].startFrame, 1);
    assert.equal(data.strikes[0].editDraft.startFrame, 4);
    assert.equal(data.strikes[1].editDraft, undefined);
    assert.equal(data.manualTimingConfirmed, false);
    assert.equal(ctx.saveVideoStrikeAsRecord(0), null);
    ctx.editVideoBoundary('start', 1);
    assert.equal(data.strikes[0].editDraft, undefined);
    assert.equal(data.manualTimingConfirmed, true);
    ctx.nudgeVideoBoundary('end', -1);
    assert.deepEqual([data.startFrame, data.endFrame], [1, 7]);
    assert.equal(data.manualTimingConfirmed, false);
});

test('only the frame actually displayed can be marked; a split may share its boundary', () => {
    const { ctx, data, ui } = setup();
    ui.videoFrameSlider.value = '3';
    ctx.markVideoCurrentFrame('start');
    assert.equal(data.startFrame, 1);
    ui.videoCorrectionCanvas.dataset.frameIndex = '3';
    ctx.markVideoCurrentFrame('start');
    assert.equal(data.startFrame, 3);
    assert.equal(ctx.videoIntervalsOverlap(data, { startFrame: 8, endFrame: 15 }), false);
    assert.equal(ctx.videoIntervalsOverlap(data, { startFrame: 7, endFrame: 15 }), true);
    assert.equal(ctx.videoDegreeText(0), '0.0°');
    assert.equal(ctx.videoDegreeText(null), '---');
    assert.equal(ctx.videoFormalDurationDisplay(data, 379.16667), '379.2 ms');
    assert.equal(ctx.videoStrikeValidationTarget({ manualAdjusted: true, timingCoreSummary: {} }).manualAdjusted, true);
});

test('filtering retains each original index and keeps excluded trials out of the measured group', () => {
    const { ctx, data } = setup();
    data.strikes[1].editDraft = { startFrame: 12, endFrame: 18 };
    data.rejectedStrikes = [{ startFrame: 3, endFrame: 8 }];
    const get = name => ctx.videoStrikeOverviewItems(data, name);
    assert.equal(get('all').length, 3);
    assert.equal(get('pending')[0].index, 1);
    assert.equal(get('confirmed')[1].index, 2);
    assert.equal(get('rejected')[0].strike, data.rejectedStrikes[0]);
    assert.equal(get('rejected')[0].rejected, true);
});

test('screen, CSV and print use the selected timestamps, distinguish zero from missing and respect hand mode', () => {
    const { ctx, data } = setup();
    data.frames[data.peakFrame].angles = { rightElbow: 141.66, torso: 0, hasuji: 12.6 };
    data.frames[data.endFrame].timeMs += 2.7;
    const { display, rows } = ctx.videoPhaseSummary(data);
    const elapsed = data.frames[8].timeMs - data.frames[1].timeMs;
    assert.equal(rows[1][2][2], elapsed);
    assert.equal(display[1][1][2], elapsed.toFixed(1));
    assert.equal(display[2][1][1], '141.7°');
    assert.equal(display[3][1][0], '---');
    assert.equal(display[3][1][1], '0.0°');
    assert.equal(display[4][1][1], '12.6°');
    ctx.isHandSwingMode = () => true;
    assert.equal(ctx.videoPhaseSummary(data).rows.length, 4);
});

test('a failed batch does not mutate or sync records, and retry omits drafts and unconfirmed trials', () => {
    const { ctx, data, state, syncs, writes } = setup();
    const [first, second, third] = data.strikes;
    second.editDraft = { startFrame: 12, endFrame: 18 };
    third.manualAdjusted = false;
    state.quotaExceeded = true;
    ctx.saveAllVideoStrikesAsRecords();
    assert.equal(state.records.length, 0);
    assert.equal(first.savedRecordId, undefined);
    assert.deepEqual(syncs, []);
    state.quotaExceeded = false;
    ctx.saveAllVideoStrikesAsRecords();
    assert.deepEqual(syncs, [1]);
    assert.equal(ctx.videoRangeSaved(first), true);
    assert.equal(ctx.videoRangeStatus(second), '編集中（変更前）');
    assert.equal(ctx.videoRangeStatus(third), '未確定');
    ctx.saveAllVideoStrikesAsRecords();
    ctx.saveVideoStrikeAsRecord(0);
    assert.equal(writes.length, 2);
    delete second.editDraft;
    third.manualAdjusted = true;
    ctx.saveAllVideoStrikesAsRecords();
    assert.deepEqual(syncs, [1, 2, 3]);
    assert.equal(writes.length, 3);
    assert.equal(state.records.length, 3);
});

test('re-edit updates only its linked record; undo and an unrelated reused id cannot redirect the update', () => {
    const { ctx, state, data, syncs } = setup();
    state.videoEditUndoStack.push(structuredClone(data));
    const first = ctx.saveVideoStrikeAsRecord(0);
    assert.equal(state.videoEditUndoStack[0].strikes[0].savedRecordId, first.id);
    assert.equal(state.videoEditUndoStack[0].strikes[1].savedRecordId, undefined);
    first.memo = 'training';
    first.firebaseDocId = 'doc-1';
    data.strikes[0].startFrame++;
    state.quotaExceeded = true;
    ctx.saveVideoStrikeAsRecord(0);
    assert.equal(state.records[0].startFrameIndex, 1);
    state.quotaExceeded = false;
    const updated = ctx.saveVideoStrikeAsRecord(0);
    assert.equal(state.records.length, 1);
    assert.equal(updated.id, first.id);
    assert.equal(updated.memo, first.memo);
    assert.equal(updated.firebaseDocId, first.firebaseDocId);
    assert.equal(updated.startFrameIndex, 2);
    updated.recordedAt = 'unrelated';
    ctx.saveVideoStrikeAsRecord(0);
    assert.equal(state.records.length, 2);
    assert.equal(state.records[0].recordedAt, 'unrelated');
    assert.deepEqual(syncs, [1, 1, 2]);
});

test('mode toggle round-trip preserves per-mode edits, undo stacks and record links without cross-overwriting', () => {
    const extraFns = [
        'videoEditSnapshot', 'restoreVideoEditSnapshot', 'videoModeWorkspaceKey',
        'syncVideoModeTimingSeries', 'switchVideoHandModeWorkspace', 'redetectVideoRanges', 'markVideoTimingAuto'
    ].map(name => {
        const start = html.indexOf('        function ' + name + '(');
        const end = html.indexOf('\n        }', start);
        assert.ok(start >= 0 && end > start, name);
        return html.slice(start, end + 10);
    }).join('\n');

    const { ctx, state, data } = setup();
    data.handSwingMode = false;
    data.officialSpeedSource = 'tape';
    data.strikeMode = 'multi';
    ctx.VIDEO_TAPE_RULE = { id: 'tip-first-threshold-v3' };
    ctx.Params = { videoStrikeSensitivity: 'normal', strikeTimingMode: 'full-motion', officialSpeedSource: 'tape', targetFps: 240 };
    ctx.clamp = (v, min, max) => Math.max(min, Math.min(max, v));
    ctx.cloneVideoEditPayload = v => structuredClone(v);
    ctx.strikeTimingModeOf = () => 'full-motion';
    ctx.videoEffectiveTimingFps = (_d, fps) => fps;
    ctx.tapeEndProfile = fps => ({ effectiveFps: fps, percent: 2.5 });
    ctx.buildTapeTimingSeries = d => ({ reliable: true, speeds: d.frames.map((_f, idx) => idx * 0.25) });
    ctx.normalizeVideoStrikeBuckets = d => {
        // Mirror real bucket check: sword strikes lose promotion if videoTapeTimingRule was left null
        if (!d.handSwingMode && d.videoTapeTimingRule !== 'tip-first-threshold-v3') {
            d.rejectedStrikes = d.strikes.splice(0).map(s => ({ ...s, rejected: true }));
        }
    };
    ctx.recomputeVideoAnalysisResult = () => {};
    ctx.updateVideoEditUndoRedoButtons = () => {};
    ctx.updateVideoReportSummary = () => {};
    ctx.drawVideoAnalysisFrame = () => {};
    ctx.safeText = () => {};
    ctx.detectVideoStrikes = d => {
        ctx.syncVideoModeTimingSeries(d);
        return d.handSwingMode
            ? [{ startFrame: 14, peakFrame: 18, endFrame: 22, manualAdjusted: false }]
            : [{ startFrame: 1, peakFrame: 5, endFrame: 8, manualAdjusted: false }];
    };
    vm.runInContext(extraFns, ctx);
    ctx.syncVideoModeTimingSeries(data);

    // Confirm and link a sword record (#2..#9), plus an undo snapshot
    data.startFrame = 2;
    data.endFrame = 9;
    data.strikes[0].startFrame = 2;
    data.strikes[0].endFrame = 9;
    data.strikes[0].manualAdjusted = true;
    const savedSword = ctx.saveVideoStrikeAsRecord(0);
    assert.equal(savedSword.id, 1);
    state.videoEditUndoStack.push(ctx.videoEditSnapshot('sword-undo'));

    // Switch sword -> hand: isolated unconfirmed hand range, unlinked from sword record, tape series cleared
    ctx.Params.officialSpeedSource = 'wrist';
    ctx.switchVideoHandModeWorkspace(data, false, true);
    assert.equal(data.handSwingMode, true);
    assert.equal(data.videoTapeTimingRule, null);
    assert.equal(data.frames[4].tapeTimingSpeed, null);
    assert.equal(data.startFrame, 14);
    assert.equal(data.endFrame, 22);
    assert.equal(data.savedRecordId, null);
    assert.equal(state.videoEditUndoStack.length, 0);

    // Switch hand -> sword: restores tape timing series, confirmed sword edits (#2..#9), promotion in data.strikes, record link #1, and undo stack
    ctx.Params.officialSpeedSource = 'tape';
    ctx.switchVideoHandModeWorkspace(data, true, false);
    assert.equal(data.handSwingMode, false);
    assert.equal(data.videoTapeTimingRule, 'tip-first-threshold-v3');
    assert.equal(data.frames[4].tapeTimingSpeed, 1);
    assert.equal(data.strikes.length, 3);
    assert.equal(data.rejectedStrikes?.length || 0, 0);
    assert.equal(data.startFrame, 2);
    assert.equal(data.endFrame, 9);
    assert.equal(data.savedRecordId, 1);
    assert.equal(data.manualTimingConfirmed, true);
    assert.equal(state.videoEditUndoStack.length, 1);
});

test('single analysis FPS selector automatically infers slow-motion factor without sticky carryover', () => {
    const fpsFns = [
        'readVideoSlowMotionSettings', 'updateVideoSlowMotionUi', 'inferVideoSlowMotionFromWebCodecs'
    ].map(name => {
        const start = html.indexOf('        function ' + name + '(');
        const end = html.indexOf('\n        }', start);
        assert.ok(start >= 0 && end > start, name);
        return html.slice(start, end + 10);
    }).join('\n');

    const els = {
        videoAnalysisFpsSelect: { value: '240' },
        videoSlowMotionSelect: { value: 'auto' },
        videoCaptureFpsInput: { value: '240' },
        videoPlaybackFpsInput: { value: '30' },
        videoSlowMotionStatus: { textContent: '' },
        videoSlowMotionCustomControls: { classList: { toggle() {} } }
    };
    const fpsCtx = vm.createContext({
        Params: { targetFps: 240, videoSlowMotionMode: 'auto', videoSlowMotionFactor: 1 },
        AppState: {},
        document: { getElementById: id => els[id] || null },
        clamp: (v, min, max) => Math.max(min, Math.min(max, v))
    });
    vm.runInContext(fpsFns, fpsCtx);

    // 1) 240fps selected + 30.08fps slow-motion MP4 (even without Apple QuickTime metadata) -> factor 8
    const slowRes = fpsCtx.inferVideoSlowMotionFromWebCodecs({ nativeFps: 30.08, highFrameRateSlowMotionIntent: false });
    assert.equal(slowRes.autoDetected, true);
    assert.equal(slowRes.settings.factor, 8);
    assert.equal(els.videoSlowMotionSelect.value, 'auto');

    // 2) 240fps selected + 239.9fps native HFR MOV -> factor 1 (no double division)
    const nativeHfrRes = fpsCtx.inferVideoSlowMotionFromWebCodecs({ nativeFps: 239.9, highFrameRateSlowMotionIntent: false });
    assert.equal(nativeHfrRes.autoDetected, false);
    assert.equal(nativeHfrRes.settings.factor, 1);

    // 3) Switch back to 60fps on a 30fps normal video -> factor 1 (no sticky 8x carryover)
    els.videoAnalysisFpsSelect.value = '60';
    fpsCtx.Params.targetFps = 60;
    fpsCtx.updateVideoSlowMotionUi({ resetAutoFactor: true });
    const normalRes = fpsCtx.inferVideoSlowMotionFromWebCodecs({ nativeFps: 30.0, highFrameRateSlowMotionIntent: false });
    assert.equal(normalRes.autoDetected, false);
    assert.equal(normalRes.settings.factor, 1);
    assert.equal(els.videoSlowMotionStatus.textContent, '60 fps');
});
