import assert from 'node:assert/strict'
import {
    buildTimeline,
    formatFrameTime,
    frameModeLabel,
    frameSpanLabel,
    nearestFrameIndex,
    parseTs,
    toneForLevel,
    trendOf,
} from '../common/timeline.js'
import { createProjector, objectTone, projectObjects } from '../common/geo.js'

const history = {
    series: {
        water_level: {
            points: [
                { ts: '2026-10-27T10:00:00', value: 184.2 },
                { ts: '2026-10-27T10:10:00', value: 184.4 },
            ],
        },
        water_level_down: {
            points: [
                { ts: '2026-10-27T10:00:00', value: 167.3 },
                { ts: '2026-10-27T10:10:00', value: 167.4 },
            ],
        },
        rainfall: { points: [{ ts: '2026-10-27T10:10:00', value: 3.2 }] },
        gate: { points: [] },
    },
}

const context = {
    history,
    forecast: {
        available: true,
        issued_at: '2026-10-27T10:00:00',
        rain_source: '测试预报',
        predicted: [
            { ts: '2026-10-27T11:00:00', level: 184.9 },
            { ts: '2026-10-27T12:00:00', level: 185.2 },
        ],
    },
}

const built = buildTimeline(context)
assert.equal(built.frames.length, 4)
assert.equal(built.historyCount, 2)
assert.equal(built.nowIndex, 1)
assert.equal(built.forecastCount, 2)
assert.equal(built.hasForecast, true)
assert.equal(built.frames[0].level, 184.2)
assert.equal(built.frames[0].rain, undefined)
assert.equal(built.frames[1].rain, 3.2)
assert.equal(built.frames[2].source, 'forecast')
assert.equal(built.frames[3].level, 185.2)
assert.equal(frameModeLabel(built.frames[0], built.nowIndex), '历史')
assert.equal(frameModeLabel(built.frames[1], built.nowIndex), '实时')
assert.equal(frameModeLabel(built.frames[2], built.nowIndex), '预报')
assert.match(frameSpanLabel(built.frames, built.nowIndex), /预报 2 帧/)
assert.equal(trendOf(built.frames, 1), 'rising')
assert.equal(toneForLevel(184.2, 185), 'normal')
assert.equal(toneForLevel(184.7, 185), 'warn')
assert.equal(toneForLevel(185.2, 185), 'danger')
assert.equal(nearestFrameIndex(built.frames, '2026-10-27T11:00:00'), 2)
assert.equal(formatFrameTime('2026-10-27T10:10:00'), '10-27 10:10')
assert.equal(formatFrameTime(''), '暂无时间')
// 业务时区：无时区后缀按 +08:00 解释
assert.equal(parseTs('2026-10-27T10:00:00'), Date.parse('2026-10-27T10:00:00+08:00'))
assert.equal(parseTs('2026-10-27T02:00:00Z'), Date.parse('2026-10-27T02:00:00Z'))
// 面板按像素反算时刻后会直接传毫秒时间戳，数入必须原样返回。
assert.equal(parseTs(1793008800000), 1793008800000)
assert(Number.isNaN(parseTs(Number.NaN)), '非法毫秒时间戳返回 NaN')
assert.equal(nearestFrameIndex([{ ts: '2026-10-27T10:00:00' }, { ts: '2026-10-27T11:00:00' }], parseTs('2026-10-27T10:40:00')), 1, '毫秒时间戳可用于最近帧定位')
assert.deepEqual(buildTimeline(null).frames, [])

const noForecast = buildTimeline({
    history,
    forecast: { available: false, reason: '暂无预报记录' },
})
assert.equal(noForecast.forecastCount, 0)
assert.equal(noForecast.hasForecast, false)
assert.equal(noForecast.frames.length, 2)

// 地理配准：锚点原位、东向 +X、北向 -Z
const anchor = { lon: 119.7985, lat: 30.2485, x: 0, z: 66, metersPerUnit: 4, rotationDeg: 0 }
const project = createProjector(anchor)
const origin = project(119.7985, 30.2485)
assert.ok(Math.abs(origin.x) < 1e-9 && Math.abs(origin.z - 66) < 1e-9)
const east = project(119.7986, 30.2485)
assert.ok(east.x > 0 && Math.abs(east.z - 66) < 0.2)
const north = project(119.7985, 30.2486)
assert.ok(north.z < 66)
assert.equal(createProjector(null)(119, 30), null)

const objects = projectObjects(
    [
        { id: 1, kind: 'inspection', name: '坝顶', lon: 119.798811, lat: 30.2485, status: 'normal' },
        { id: 2, kind: 'risk', name: '无坐标', lon: null, lat: null, status: 'open', risk_level: 'high' },
    ],
    anchor,
)
assert.equal(objects.length, 1)
assert.equal(objects[0].tone, 'normal')
assert.equal(objectTone({ kind: 'risk', status: 'open', risk_level: 'major' }), 'danger')
assert.equal(objectTone({ kind: 'dike', status: 'abnormal', risk_level: 'low' }), 'danger')
assert.equal(objectTone({ kind: 'video', status: 'not_configured' }), 'warn')
assert.equal(objectTone({ kind: 'video', status: 'online' }), 'normal')

console.log('timeline checks passed')
