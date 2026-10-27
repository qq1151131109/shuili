import assert from 'node:assert/strict'
import { buildReplayFrames, formatFrameTime, frameSpanLabel, toneForLevel, trendOf } from '../common/replay.js'

const snapshot = {
    stations: [
        {
            metric: 'water_level',
            series: [
                { ts: '2026-10-27T10:00:00', value: 184.2 },
                { ts: '2026-10-27T09:50:00', value: 184.1 },
                { ts: '2026-10-27T10:10:00', value: 184.4 },
            ],
        },
        {
            metric: 'water_level_down',
            series: [
                { ts: '2026-10-27T10:00:00', value: 167.3 },
                { ts: '2026-10-27T10:10:00', value: 167.4 },
            ],
        },
    ],
}

const frames = buildReplayFrames(snapshot)
assert.equal(frames.length, 3)
assert.deepEqual(frames.map((frame) => frame.ts), [
    '2026-10-27T09:50:00',
    '2026-10-27T10:00:00',
    '2026-10-27T10:10:00',
])
assert.equal(frames[0].tailwater, null)
assert.equal(frames[1].tailwater, 167.3)
assert.equal(frames[2].tailwater, 167.4)
assert.equal(frames[2].level, 184.4)
assert.equal(formatFrameTime('2026-10-27T10:10:00'), '10-27 10:10')
assert.equal(formatFrameTime(''), '暂无时间')
assert.match(frameSpanLabel(frames), /3 个快照/)
assert.equal(toneForLevel(184.2, 185), 'normal')
assert.equal(toneForLevel(184.7, 185), 'warn')
assert.equal(toneForLevel(185.2, 185), 'danger')
assert.equal(trendOf(frames, 1), 'rising')
assert.equal(trendOf([{ level: 185 }, { level: 184.5 }], 1), 'falling')
assert.deepEqual(buildReplayFrames(null), [])
console.log('replay checks passed')
