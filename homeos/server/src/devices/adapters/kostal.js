import { cap, measurement } from '../model.js'
import { ModbusClient, decode } from './modbus.js'

export const REGISTERS = [
  ['inverter', 'pv_power', 100, 'float32', 'W'],
  ['inverter', 'ac_power', 172, 'float32', 'W'],
  ['inverter', 'dc1_power', 260, 'float32', 'W'],
  ['inverter', 'dc2_power', 270, 'float32', 'W'],
  ['inverter', 'dc3_power', 280, 'float32', 'W'],
  ['inverter', 'yield_day', 322, 'float32', 'kWh', 0.001],
  ['inverter', 'yield_month', 326, 'float32', 'kWh', 0.001],
  ['inverter', 'yield_year', 324, 'float32', 'kWh', 0.001],
  ['inverter', 'yield_total', 320, 'float32', 'kWh', 0.001],
  ['inverter', 'temperature', 98, 'float32', '°C'],
  ['inverter', 'state', 56, 'uint32'],
  ['home', 'consumption', 0, 'sum', 'W'],
  ['home', 'from_pv', 116, 'float32', 'W'],
  ['home', 'from_battery', 106, 'float32', 'W'],
  ['home', 'from_grid', 108, 'float32', 'W'],
  ['grid', 'grid_power', 252, 'float32', 'W'],
  ['battery', 'battery_soc', 210, 'float32', '%'],
  ['battery', 'battery_power', 582, 'int16', 'W'],
  ['battery', 'battery_temperature', 214, 'float32', '°C'],
]

const STATES = ['off', 'init', 'iso_measure', 'grid_check', 'start_up', 'unknown', 'feed_in', 'throttled', 'ext_switch_off', 'update', 'standby', 'grid_sync', 'grid_precheck', 'grid_switch_off', 'overheating', 'shutdown', 'improper_dc', 'esb']
export const stateName = n => STATES[n] ?? `state_${n}`

const round = v => (v == null || Number.isNaN(v) ? null : Math.round(v * 100) / 100)

export function compute(raw) {
  const out = { inverter: {}, home: {}, grid: {}, battery: {} }
  for (const [dev, key, , type, , scale] of REGISTERS) {
    if (type === 'sum' || raw[key] == null) continue
    out[dev][key] = key === 'state' ? stateName(raw[key]) : round(raw[key] * (scale ?? 1))
  }
  const h = out.home
  if (h.from_pv != null || h.from_grid != null || h.from_battery != null) h.consumption = round((h.from_pv ?? 0) + (h.from_grid ?? 0) + (h.from_battery ?? 0))
  if (out.grid.grid_power != null) { out.grid.grid_import = Math.max(0, out.grid.grid_power); out.grid.grid_export = Math.max(0, -out.grid.grid_power) }
  return out
}

const DEVICES = {
  inverter: ['Wechselrichter', 'pv'],
  home: ['Hausverbrauch', 'energy_meter'],
  grid: ['Netz', 'energy_meter'],
  battery: ['Batterie', 'battery'],
}

export default class KostalAdapter {
  static fields = [
    { key: 'host', type: 'text', required: true },
    { key: 'port', type: 'number' },
    { key: 'unit_id', type: 'number' },
    { key: 'word_order', type: 'select', options: ['little', 'big'] },
    { key: 'interval', type: 'number' },
  ]

  constructor(integration, ctx) {
    this.cfg = integration.config
    this.ctx = ctx
    this.known = new Set()
    this.client = new ModbusClient(String(this.cfg.host ?? '').trim(), Number(this.cfg.port) || 1502, 4000)
  }

  async read() {
    const unit = Number(this.cfg.unit_id) || 71
    const raw = {}
    let ok = 0
    for (const [, key, addr, type] of REGISTERS) {
      if (type === 'sum') continue
      try {
        raw[key] = decode(await this.client.readRegisters(unit, 'holding', addr, type === 'int16' ? 1 : 2), type, this.cfg.word_order || 'little')
        ok++
      } catch (e) {
        if (/timeout|ECONN|closed|EHOST|ENET/.test(e.message)) throw e
      }
    }
    if (!ok) throw new Error('no registers readable')
    return compute(raw)
  }

  async poll() {
    try {
      const data = await this.read()
      let n = 0
      for (const [dev, values] of Object.entries(data)) {
        const keys = Object.keys(values)
        if (!keys.length) continue
        const id = `kostal/${dev}`
        if (!this.known.has(id)) {
          const units = Object.fromEntries(REGISTERS.map(r => [r[1], r[4]]))
          const caps = keys.map(k => (k === 'state' ? cap('state', 'text') : measurement(k, units[k] ?? 'W')))
          this.ctx.upsert(id, { name: `Kostal ${DEVICES[dev][0]}`, type: DEVICES[dev][1], capabilities: caps, manufacturer: 'KOSTAL', model: 'PLENTICORE / PIKO IQ', meta: { area: 'Energie' } })
          this.known.add(id)
        }
        this.ctx.update(id, values, { connection: 'online' })
        n++
      }
      this.ctx.setStatus('connected', null, { devices: n })
    } catch (e) {
      this.client.close()
      for (const id of this.known) this.ctx.update(id, {}, { connection: 'offline' })
      this.ctx.setStatus('error', e.message)
    }
  }

  async start() {
    await this.poll()
    this.timer = setInterval(() => this.poll(), Math.max(5, Number(this.cfg.interval) || 10) * 1000)
  }

  async command() { throw new Error('readonly') }

  async stop() { clearInterval(this.timer); this.client.close() }
}
