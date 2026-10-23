import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const moduleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const stationsSource = await readFile(new URL('../data/stations.js', import.meta.url), 'utf8')
const simulationSource = await readFile(new URL('../data/simulation.js', import.meta.url), 'utf8')
const { gateDischarge, overflowDischarge, totalDischarge, volumeWan, buildStationReadings } = await import(
  moduleUrl(simulationSource.replace("'./stations.js'", JSON.stringify(moduleUrl(stationsSource)))),
)

assert.equal(gateDischarge(168, 100), 0)
assert.equal(gateDischarge(182, 100), 0)
assert.equal(gateDischarge(187, 0), 0)
assert.equal(overflowDischarge(185.6), 0)
assert(gateDischarge(187, 65) > gateDischarge(187, 25))
assert(volumeWan(168.1) > volumeWan(168))
for (let h = 168; h < 190; h += 0.1) assert(volumeWan(h + 0.1) > volumeWan(h))
const stations = buildStationReadings({ level: 187, rain: 8.6, gate: 65, noise: false })
assert.equal(stations.find(s => s.id === 'out').value, totalDischarge(187, 65))
assert.equal(stations.find(s => s.id === 'level').value, 187)
assert.equal(stations.find(s => s.id === 'gate').value, 65)
console.log('通过：低水位无出流、闭闸无闸孔出流、堰顶边界、库容单调、流量读数一致。')
