<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { store, loadDevices } from '../devices.js'

const props = defineProps({ widget: Object })
const { t } = useI18n()
if (!store.loaded) loadDevices().catch(() => {})

function alle() {
  return Object.values(store.devices).filter(d => d.adopted)
}
function passt(d, muster) {
  const s = (d.name + ' ' + (d.model ?? '')).toLowerCase()
  return muster.some(m => s.includes(m))
}
function messe(d, einheit) {
  const c = d.capabilities.find(x => x.kind === 'measurement' && (x.unit ?? '') === einheit)
  const v = c ? d.state[c.id] : null
  return typeof v === 'number' ? v : null
}
function waehle(key, muster) {
  const ids = props.widget.config?.[key]
  if (Array.isArray(ids) && ids.length) return ids.map(i => store.devices[i]).filter(Boolean)
  return alle().filter(d => passt(d, muster))
}

const netz = computed(() => {
  const d = waehle('grid', ['netzbezug', 'grid power', 'netz'])[0]
  return d ? messe(d, 'W') : null
})
const pv = computed(() => {
  const d = waehle('pv', ['pv power', 'solar power', 'photovolt'])[0]
  return d ? messe(d, 'W') : null
})
const haus = computed(() => {
  const d = waehle('home', ['home power', 'hausverbrauch', 'verbrauch'])[0]
  return d ? messe(d, 'W') : null
})

const speicher = computed(() => waehle('batteries', ['zendure', 'solarflow', 'byd', 'batterie', 'battery'])
  .map(d => ({
    id: d.id,
    name: d.name,
    soc: messe(d, '%') ?? 0,
    watt: messe(d, 'W') ?? 0,
    offline: d.connection === 'offline',
  }))
  .sort((a, b) => a.name.localeCompare(b.name)))

const stoerung = computed(() => speicher.value.some(s => s.offline))

function w(v) {
  if (v == null) return '—'
  return Math.abs(v) >= 1000 ? (v / 1000).toFixed(2).replace('.', ',') + ' kW' : Math.round(v) + ' W'
}
function farbe(soc) {
  return soc > 60 ? '#22c55e' : soc > 25 ? 'var(--gold)' : '#ef4444'
}
</script>

<template>
  <div class="sp no-drag">
    <div class="leds">
      <span class="led"><i class="pkt" :class="netz > 20 ? 'rot' : 'gruen'" />{{ t('storage.grid') }} {{ w(netz) }}</span>
      <span class="led"><i class="pkt" :class="pv > 20 ? 'gruen' : 'grau'" />{{ t('storage.pv') }} {{ w(pv) }}</span>
      <span class="led"><i class="pkt" :class="stoerung ? 'rot blink' : 'gruen'" />{{ stoerung ? t('storage.fault') : t('storage.ok') }}</span>
    </div>

    <ul class="liste">
      <li v-for="s in speicher" :key="s.id" :class="{ off: s.offline }">
        <span class="nm">{{ s.name }}</span>
        <span class="bar"><i :style="{ width: Math.max(0, Math.min(100, s.soc)) + '%', background: farbe(s.soc) }" /></span>
        <span class="soc">{{ Math.round(s.soc) }} %</span>
        <span class="val">{{ w(s.watt) }}</span>
      </li>
      <li v-if="!speicher.length" class="leer">{{ t('storage.none') }}</li>
    </ul>

    <div v-if="haus != null" class="fuss">{{ t('storage.home') }} {{ w(haus) }}</div>
  </div>
</template>

<style scoped>
.sp { height: 100%; display: flex; flex-direction: column; gap: 10px; overflow: hidden; }
.leds { display: flex; flex-wrap: wrap; gap: 8px; flex: none; }
.led { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--dim); white-space: nowrap; }
.pkt { width: 9px; height: 9px; border-radius: 50%; flex: none; background: #475569; }
.pkt.gruen { background: #22c55e; box-shadow: 0 0 8px #22c55e; }
.pkt.rot { background: #ef4444; box-shadow: 0 0 9px #ef4444; }
.pkt.grau { background: #475569; }
.pkt.blink { animation: bl .7s steps(1, end) infinite; }
@keyframes bl { 0%, 49% { opacity: 1 } 50%, 100% { opacity: .15 } }

.liste { list-style: none; margin: 0; padding: 0; flex: 1; min-height: 0; overflow-y: auto; }
.liste li { display: flex; align-items: center; gap: 10px; min-height: 44px; border-bottom: 1px solid rgba(148, 163, 184, 0.08); }
.liste li.off { opacity: .45; }
.nm { flex: 1; font-size: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar { width: 72px; height: 6px; flex: none; background: rgba(148, 163, 184, 0.14); border-radius: 3px; overflow: hidden; }
.bar i { display: block; height: 100%; border-radius: 3px; transition: width .6s ease; }
.soc { width: 46px; text-align: right; font-family: var(--mono); color: var(--dim); font-size: 14px; }
.val { width: 72px; text-align: right; font-family: var(--mono); color: var(--cyan); }
.leer { color: var(--dim); }
.fuss { flex: none; font-size: 12px; color: var(--dim); text-align: right; }
</style>
