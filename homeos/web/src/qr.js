const EC = [0, [19, 7], [34, 10], [55, 15], [80, 20], [108, 26]]
const mul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x } return z & 255 }

function rs(data, deg) {
  const div = Array(deg).fill(0); div[deg - 1] = 1
  let root = 1
  for (let i = 0; i < deg; i++) {
    for (let j = 0; j < deg; j++) { div[j] = mul(div[j], root); if (j + 1 < deg) div[j] ^= div[j + 1] }
    root = mul(root, 2)
  }
  const res = Array(deg).fill(0)
  for (const b of data) { const f = b ^ res.shift(); res.push(0); for (let i = 0; i < deg; i++) res[i] ^= mul(div[i], f) }
  return res
}

export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(text)]
  const ver = EC.findIndex((e, i) => i && e[0] >= bytes.length + 2)
  if (ver < 1) throw new Error('qr too long')
  const [cap, ecLen] = EC[ver]
  const bits = []
  const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1) }
  put(4, 4); put(bytes.length, 8); bytes.forEach(b => put(b, 8))
  put(0, Math.min(4, cap * 8 - bits.length))
  while (bits.length % 8) bits.push(0)
  const data = []
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2))
  for (let p = 0; data.length < cap; p++) data.push(p % 2 ? 0x11 : 0xec)
  const all = [...data, ...rs(data, ecLen)]
  const n = 17 + 4 * ver
  const m = Array.from({ length: n }, () => Array(n).fill(false))
  const fn = Array.from({ length: n }, () => Array(n).fill(false))
  const set = (x, y, v) => { m[y][x] = v; fn[y][x] = true }
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy))
      if (x >= 0 && y >= 0 && x < n && y < n) set(x, y, d !== 2 && d !== 4)
    }
  }
  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0) }
  finder(3, 3); finder(n - 4, 3); finder(3, n - 4)
  if (ver > 1) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(n - 7 + dx, n - 7 + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
  let rem = 1 << 3
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  const fmt = ((1 << 13) | rem) ^ 0x5412
  const b = i => ((fmt >>> i) & 1) === 1
  for (let i = 0; i <= 5; i++) set(8, i, b(i))
  set(8, 7, b(6)); set(8, 8, b(7)); set(7, 8, b(8))
  for (let i = 9; i < 15; i++) set(14 - i, 8, b(i))
  for (let i = 0; i < 8; i++) set(n - 1 - i, 8, b(i))
  for (let i = 8; i < 15; i++) set(8, n - 15 + i, b(i))
  set(8, n - 8, true)
  let k = 0
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let v = 0; v < n; v++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? n - 1 - v : v
      if (fn[y][x]) continue
      const bit = k < all.length * 8 ? ((all[k >>> 3] >>> (7 - (k & 7))) & 1) === 1 : false
      k++
      m[y][x] = bit !== ((x + y) % 2 === 0)
    }
  }
  return m
}

export function qrSvg(text) {
  const m = qrMatrix(text), n = m.length
  let d = ''
  m.forEach((row, y) => row.forEach((on, x) => { if (on) d += `M${x + 4} ${y + 4}h1v1h-1z` }))
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n + 8} ${n + 8}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`
}
