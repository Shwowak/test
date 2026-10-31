import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decode } from '../src/devices/adapters/modbus.js'
import { parseGa, encodeDpt, decodeDpt } from '../src/devices/adapters/knx.js'
import { mapExposes } from '../src/devices/adapters/zigbee2mqtt.js'
import { mapNode as mapZwave } from '../src/devices/adapters/zwavejs.js'
import { mapNode as mapMatter } from '../src/devices/adapters/matter.js'
import { siteDevices } from '../src/devices/adapters/evcc.js'
import { parseAlarm } from '../src/modules/alarm.js'
import { validateCommand, cap } from '../src/devices/model.js'

test('modbus decode', () => {
  assert.equal(decode([0xfff6], 'int16'), -10)
  assert.equal(decode([0x43e1, 0x8000], 'float32'), 451)
  assert.equal(decode([0x8000, 0x43e1], 'float32', 'little'), 451)
  assert.equal(decode([1, 0], 'uint32'), 65536)
})

test('knx group address and DPT roundtrip', () => {
  assert.equal(parseGa('1/2/3'), 2563)
  assert.equal(parseGa('x'), null)
  for (const v of [21.5, -30.2, 0, 670.4]) assert.ok(Math.abs(decodeDpt('9', 0, encodeDpt('9', v).data) - v) <= Math.abs(v) * 0.001)
  assert.equal(decodeDpt('5.001', 0, encodeDpt('5.001', 50).data), 50)
  assert.equal(decodeDpt('1', encodeDpt('1', true).small, Buffer.alloc(0)), true)
})

test('zigbee2mqtt exposes', () => {
  const m = mapExposes([{ type: 'light', features: [{ type: 'binary', property: 'state', access: 7 }, { type: 'numeric', property: 'brightness', access: 7 }] }, { type: 'numeric', property: 'linkquality', access: 1 }])
  assert.equal(m.type, 'light')
  assert.deepEqual(m.capabilities.map(c => c.id), ['onoff', 'brightness'])
})

test('zwave and matter node mapping', () => {
  assert.deepEqual(mapZwave({ values: [{ commandClass: 37, property: 'currentValue', value: true }] }).capabilities.map(c => c.id), ['onoff'])
  const eps = mapMatter({ node_id: 1, attributes: { '1/6/0': true, '2/1026/0': 2150 } })
  assert.equal(eps[0].type, 'switch')
  assert.equal(eps[1].state.temperature, 21.5)
})

test('evcc site devices', () => {
  const d = Object.fromEntries(siteDevices({ pvPower: 5000, gridPower: -100, batterySoc: 80.4, loadpoints: [{ title: 'Garage', mode: 'pv', chargePower: 3700, charging: true }] }).map(([id, def, s]) => [id, { def, s }]))
  assert.equal(d.pv.s.power, 5000)
  assert.equal(d.battery.s.battery, 80)
  assert.equal(d.lp1.s.mode, 'pv')
  assert.equal(validateCommand({ capabilities: d.lp1.def.capabilities }, 'mode', 'now'), null)
  assert.ok(validateCommand({ capabilities: d.lp1.def.capabilities }, 'mode', 'turbo'))
})

test('alarm payload parsing', () => {
  assert.deepEqual(parseAlarm({ keyword: 'B3', message: 'Rauch', address: 'Hauptstr. 1' }), { title: 'B3', text: 'Rauch', address: 'Hauptstr. 1', units: '' })
  assert.equal(parseAlarm('nur Text').text, 'nur Text')
  assert.equal(parseAlarm({ alarm: { title: 'THL' } }).title, 'THL')
})

test('command validation', () => {
  const caps = [cap('onoff', 'onoff'), cap('brightness', 'brightness')]
  assert.equal(validateCommand({ capabilities: caps }, 'onoff', true), null)
  assert.ok(validateCommand({ capabilities: caps }, 'brightness', 150))
})

test('nice device names', async () => {
  const { niceName } = await import('../src/modules/autogen.js')
  assert.equal(niceName('battery_discharge_energy'), 'Batterie Entladung Energie')
  assert.equal(niceName('sensor.pv_power_today'), 'PV Leistung heute')
  assert.equal(niceName('Deckenlicht Küche'), 'Deckenlicht Küche')
  assert.equal(niceName('grid_import_total'), 'Netz Bezug gesamt')
})

test('proxmox resources', async () => {
  const { mapResource } = await import('../src/devices/adapters/proxmox.js')
  const n = mapResource({ type: 'node', node: 'pve1', status: 'online', cpu: 0.237, mem: 8589934592, maxmem: 34359738368, disk: 50, maxdisk: 100, uptime: 90000 })
  assert.deepEqual([n.state.cpu, n.state.memory, n.state.disk, n.state.memory_used, n.state.uptime], [23.7, 25, 50, 8, '1 d 1 h'])
  const v = mapResource({ type: 'lxc', vmid: 101, name: 'homeassistant', node: 'pve1', status: 'stopped', cpu: 0.5, mem: 1, maxmem: 2 })
  assert.equal(v.state.running, false)
  assert.equal(v.state.cpu, 0)
})

test('locale texts have no i18n syntax traps', async () => {
  const { readFileSync, readdirSync } = await import('node:fs')
  const dir = new URL('../../web/src/locales/', import.meta.url)
  const bad = []
  const walk = (o, p) => { for (const [k, v] of Object.entries(o)) typeof v === 'object' ? walk(v, p + k + '.') : /@(?!\.)/.test(v.replace(/\{'@'\}/g, '')) && bad.push(p + k) }
  for (const f of readdirSync(dir)) walk(JSON.parse(readFileSync(new URL(f, dir), 'utf8')), f + ':')
  assert.deepEqual(bad, [])
})

test('device sorting by name and topic', async () => {
  const { roomFromName, topicOf } = await import('../src/modules/autogen.js')
  assert.equal(roomFromName('Deckenlicht Wohnzimmer'), 'Wohnzimmer')
  assert.equal(roomFromName('sensor.kueche_temp'), 'Küche')
  assert.equal(roomFromName('PV Anlage'), null)
  const m = (q, u) => ({ id: q, kind: 'measurement', quantity: q, unit: u })
  assert.equal(topicOf({ name: 'Wechselrichter Leistung', type: 'sensor', capabilities: [m('power', 'W')], meta: {} }), 'energy')
  assert.equal(topicOf({ name: 'Bad Temperatur', type: 'sensor', capabilities: [m('temperature', '°C')], meta: {} }), 'climate')
  assert.equal(topicOf({ name: 'Haustür', type: 'door', capabilities: [{ id: 'contact', kind: 'binary' }], meta: {} }), 'security')
  assert.equal(topicOf({ name: 'pve', type: 'other', capabilities: [m('cpu', '%')], meta: { proxmox: 'node' } }), 'server')
})

test('fritzbox AHA parsing and login', async () => {
  const { parseDevices, loginResponse } = await import('../src/devices/adapters/fritzbox.js')
  const xml = `<devicelist version="1"><device identifier="08761 0000434" id="17" functionbitmask="35712" fwversion="04.16" manufacturer="AVM" productname="FRITZ!DECT 200"><present>1</present><name>Waschmaschine</name><switch><state>1</state><mode>manuell</mode><lock>0</lock></switch><powermeter><voltage>229744</voltage><power>1250000</power><energy>75519</energy></powermeter><temperature><celsius>235</celsius><offset>0</offset></temperature></device><device identifier="09995 0335100" id="20" functionbitmask="320" manufacturer="AVM" productname="FRITZ!DECT 301"><present>1</present><name>Bad Heizung</name><temperature><celsius>210</celsius></temperature><hkr><tist>42</tist><tsoll>44</tsoll><battery>80</battery><windowopenactiv>0</windowopenactiv></hkr></device></devicelist>`
  const [plug, hkr] = parseDevices(xml)
  assert.equal(plug.ain, '087610000434')
  assert.deepEqual([plug.state.onoff, plug.state.power, plug.state.energy, plug.state.voltage, plug.state.temperature], [true, 1250, 75.519, 229.7, 23.5])
  assert.equal(hkr.type, 'thermostat')
  assert.equal(hkr.state.target_temperature, 22)
  assert.equal(hkr.state.battery, 80)
  assert.equal(loginResponse('1234567z', 'äbc'), '1234567z-9e224a41eeefa284df7bb0f26c2913e2')
  assert.equal(loginResponse('2$10000$5A1711$2000$5A1722', '1example!'), '5A1722$1798a1672bca7c6463d6b245f82b53703b0f50813401b03e4045a5861e689adb')
})

test('ical recurring events', async () => {
  const { parseIcal, expandEvents } = await import('../src/modules/sources-adapters.js')
  const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'SUMMARY:Geburtstag Oma', 'DTSTART;VALUE=DATE:20200315', 'DTEND;VALUE=DATE:20200316', 'RRULE:FREQ=YEARLY', 'END:VEVENT',
    'BEGIN:VEVENT', 'SUMMARY:Training', 'DTSTART:20260105T180000Z', 'DTEND:20260105T193000Z', 'RRULE:FREQ=WEEKLY;BYDAY=MO,TH', 'END:VEVENT',
    'BEGIN:VEVENT', 'SUMMARY:Einmalig', 'DTSTART:20261020T100000Z', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
  const from = Date.parse('2026-10-12T00:00:00Z'), to = Date.parse('2027-04-01T00:00:00Z')
  const ev = expandEvents(parseIcal(ics), from, to)
  assert.ok(ev.some(e => e.title === 'Geburtstag Oma' && e.start.startsWith('2027-03-1')))
  assert.ok(ev.filter(e => e.title === 'Training').length > 40)
  assert.ok(ev.some(e => e.title === 'Einmalig'))
  assert.ok(ev.every(e => Date.parse(e.start) <= to))
})

test('proxmox datacenter manager resources', async () => {
  const { flattenPdm, mapResource } = await import('../src/devices/adapters/proxmox.js')
  const list = flattenPdm([{ remote: 'lichtheck', resources: [
    { type: 'pve-node', id: 'remote/lichtheck/node/pve1', node: 'pve1', cpu: 0.2, maxcpu: 8, mem: 4, maxmem: 16, uptime: 3600, status: 'online' },
    { type: 'pve-qemu', id: 'x', vmid: 101, name: 'web', node: 'pve1', status: 'running', cpu: 0.1, mem: 1, maxmem: 2 },
    { type: 'pve-storage', storage: 'local', node: 'pve1', disk: 50, maxdisk: 100, status: 'available' },
    { type: 'pve-sdn-zone', name: 'z' },
  ] }])
  assert.equal(list.length, 3)
  const n = mapResource(list[0])
  assert.equal(n.id, 'node/lichtheck/pve1')
  assert.equal(n.state.memory, 25)
  assert.equal(mapResource(list[2]).state.disk, 50)
})

test('cloudflare summarize', async () => {
  const { summarize, tunnelState } = await import('../src/devices/adapters/cloudflare.js')
  const s = summarize([
    { sum: { requests: 900, cachedRequests: 450, bytes: 1073741824, threats: 3, pageViews: 100, responseStatusMap: [{ edgeResponseStatus: 200, requests: 880 }, { edgeResponseStatus: 404, requests: 15 }, { edgeResponseStatus: 502, requests: 5 }] }, uniq: { uniques: 40 } },
    { sum: { requests: 100, cachedRequests: 50, bytes: 0, threats: 0, pageViews: 10, responseStatusMap: [] }, uniq: { uniques: 10 } },
  ])
  assert.deepEqual(s, { requests: 1000, visitors: 50, page_views: 110, threats: 3, traffic: 1, cached: 50, errors_4xx: 15, errors_5xx: 5, error_rate: 2 })
  assert.equal(tunnelState('healthy'), 'online')
  assert.equal(tunnelState('down'), 'offline')
})

test('kostal compute and modbus read', async () => {
  const net = await import('node:net')
  const { default: KostalAdapter, compute, stateName } = await import('../src/devices/adapters/kostal.js')
  const c = compute({ pv_power: 5000, from_pv: 800, from_grid: 100, from_battery: 0, grid_power: -3000, yield_day: 12345, state: 6, battery_soc: 87 })
  assert.equal(c.home.consumption, 900)
  assert.equal(c.grid.grid_export, 3000)
  assert.equal(c.inverter.yield_day, 12.35)
  assert.equal(c.inverter.state, 'feed_in')
  assert.equal(stateName(10), 'standby')
  const regs = { 100: 4200.5, 172: 4000, 210: 55 }
  const srv = net.createServer(s => s.on('data', f => {
    const addr = f.readUInt16BE(8), cnt = f.readUInt16BE(10), tx = f.readUInt16BE(0)
    if (!(addr in regs) && addr !== 582) { const e = Buffer.from([0, 0, 0, 0, 0, 3, 71, 0x83, 2]); e.writeUInt16BE(tx, 0); return s.write(e) }
    const b = Buffer.alloc(4); b.writeFloatBE(regs[addr] ?? 0)
    const data = cnt === 1 ? Buffer.from([0, 0xc8]) : Buffer.concat([b.subarray(2), b.subarray(0, 2)])
    const h = Buffer.alloc(9); h.writeUInt16BE(tx, 0); h.writeUInt16BE(3 + data.length, 4); h[6] = 71; h[7] = 3; h[8] = data.length
    s.write(Buffer.concat([h, data]))
  }))
  await new Promise(r => srv.listen(0, r))
  const devs = {}
  const a = new KostalAdapter({ config: { host: '127.0.0.1', port: srv.address().port } }, { upsert: (id, i) => { devs[id] = { ...i } }, update: (id, v) => Object.assign(devs[id], { v }), setStatus: (s, e) => { devs.status = [s, e] } })
  await a.poll(); a.client.close(); srv.close()
  assert.deepEqual(devs.status, ['connected', null])
  assert.equal(devs['kostal/inverter'].v.pv_power, 4200.5)
  assert.equal(devs['kostal/battery'].v.battery_soc, 55)
  assert.equal(devs['kostal/battery'].v.battery_power, 200)
})
