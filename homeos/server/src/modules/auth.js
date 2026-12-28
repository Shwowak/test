import { db } from '../core/db.js'
import {
  verifySecret, hashSecret, createSession, publicUser, loginBlocked, loginFailed, loginSucceeded,
  passwordProblem, pinProblem, SESSION_DAYS, can, userFromToken, ensureViewer, createApiToken,
} from '../core/auth.js'
import { getSetting, setSetting, isLanIp, isLocalIp } from '../core/settings.js'
import { setupAllowed, headless } from '../system/setupnet.js'
import { HttpError, badRequest, requirePerm } from '../core/http.js'
import { log } from '../core/logger.js'
import { LOCALES } from './registry.js'
import { randomBytes } from 'node:crypto'
import { networkInterfaces } from 'node:os'

const secure = process.env.HOMEOS_SECURE_COOKIE === 'true'

export default async function authModule(app) {
  app.post('/auth/login', {
    schema: {
      tags: ['auth'], summary: 'Login with password or PIN',
      body: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, password: { type: 'string' }, pin: { type: 'string' } } },
    },
    config: { public: true },
  }, async (req, reply) => {
    const { name, password, pin } = req.body
    const key = `${req.ip}:${String(name).toLowerCase()}`
    if (loginBlocked(key)) throw new HttpError(429, 'login.blocked')
    const user = db.prepare('SELECT * FROM users WHERE name = ? AND disabled = 0').get(String(name))
    const ok = user && (pin ? verifySecret(pin, user.pin) : verifySecret(password ?? '', user.password))
    if (!ok) {
      loginFailed(key, req.ip, name)
      await new Promise(r => setTimeout(r, 500))
      throw new HttpError(401, 'login.invalid')
    }
    loginSucceeded(key, user, req.ip, pin ? 'pin' : 'password')
    reply.setCookie('homeos_session', createSession(user.id), { path: '/', httpOnly: true, sameSite: 'strict', secure, maxAge: SESSION_DAYS * 86400 })
    return publicUser(user)
  })

  const remote = new Map()
  const lanIp = () => Object.values(networkInterfaces()).flat().find(a => a && a.family === 'IPv4' && !a.internal)?.address
  const pending = code => { const r = remote.get(String(code)); if (!r || Date.now() - r.at > 300000) { remote.delete(String(code)); return null } return r }
  const page = (code, msg = '') => `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SmartBoard</title><style>body{font:17px -apple-system,system-ui,sans-serif;background:#f2f2f7;margin:0;padding:40px 20px;color:#111}form{max-width:360px;margin:auto;background:#fff;border-radius:14px;padding:22px}input,button{width:100%;box-sizing:border-box;font-size:17px;padding:12px;margin:6px 0 12px;border:1px solid #ccc;border-radius:10px}button{background:#0a84ff;color:#fff;border:0}p{text-align:center}</style></head><body><form method="post" action="${code}"><h2>SmartBoard entsperren</h2><p>${msg}</p><label>Benutzer</label><input name="name" value="admin" autocapitalize="none"><label>Passwort</label><input name="password" type="password" autofocus><button>Entsperren</button></form></body></html>`

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body))))

  app.post('/auth/remote', { schema: { tags: ['auth'], summary: 'Start phone unlock' }, config: { public: true } }, async req => {
    for (const [c, r] of remote) if (Date.now() - r.at > 300000) remote.delete(c)
    if (remote.size > 50) throw new HttpError(429, 'login.blocked')
    const code = randomBytes(12).toString('hex')
    remote.set(code, { at: Date.now(), user: null })
    const port = /:(\d+)$/.exec(req.headers.host ?? '')?.[1]
    return { code, url: `http://${lanIp() ?? req.hostname}${port ? ':' + port : ''}/api/v1/auth/remote/${code}` }
  })

  app.get('/auth/remote/:code', { schema: { hide: true }, config: { public: true } }, async (req, reply) => {
    reply.type('text/html')
    return pending(req.params.code) ? page(req.params.code) : '<p style="font:20px sans-serif;text-align:center">Code abgelaufen</p>'
  })

  app.post('/auth/remote/:code', { schema: { hide: true }, config: { public: true } }, async (req, reply) => {
    reply.type('text/html')
    const r = pending(req.params.code)
    if (!r) return '<p style="font:20px sans-serif;text-align:center">Code abgelaufen</p>'
    const { name = '', password = '' } = req.body ?? {}
    const key = `${req.ip}:${String(name).toLowerCase()}`
    if (loginBlocked(key)) return page(req.params.code, 'Zu viele Versuche')
    const user = db.prepare('SELECT * FROM users WHERE name = ? AND disabled = 0').get(String(name))
    if (!user || !verifySecret(String(password), user.password)) {
      loginFailed(key, req.ip, name)
      await new Promise(res => setTimeout(res, 500))
      return page(req.params.code, 'Falsches Passwort')
    }
    loginSucceeded(key, user, req.ip, 'phone')
    r.user = user.id
    return '<p style="font:22px sans-serif;text-align:center;padding-top:60px">✅ Entsperrt</p>'
  })

  app.get('/auth/remote/:code/status', { schema: { tags: ['auth'], summary: 'Poll phone unlock' }, config: { public: true } }, async (req, reply) => {
    const r = pending(req.params.code)
    if (!r?.user) return { done: false }
    remote.delete(req.params.code)
    const user = db.prepare('SELECT * FROM users WHERE id = ? AND disabled = 0').get(r.user)
    if (!user) return { done: false }
    reply.setCookie('homeos_session', createSession(user.id), { path: '/', httpOnly: true, sameSite: 'strict', secure, maxAge: SESSION_DAYS * 86400 })
    return { done: true, user: publicUser(user) }
  })

  const setupNeeded = () => db.prepare('SELECT COUNT(*) c FROM users').get().c === 0
  const local = isLocalIp

  app.get('/auth/setup', { schema: { tags: ['auth'], summary: 'First-run setup needed?' }, config: { public: true } },
    async req => ({ needed: setupNeeded(), local: local(req.ip), codeRequired: false }))

  app.post('/auth/setup', {
    schema: {
      tags: ['auth'], summary: 'First-run: create the admin (only on the device display, only once)',
      body: { type: 'object', required: ['name', 'password'], properties: { name: { type: 'string', minLength: 1, maxLength: 40 }, password: { type: 'string' }, pin: { type: 'string' }, code: { type: 'string' } } },
    },
    config: { public: true },
  }, async (req, reply) => {
    if (!setupNeeded()) throw new HttpError(409, 'setup.done')
    if (!setupAllowed(req)) throw new HttpError(403, local(req.ip) ? 'setup.local_only' : 'setup.code_required')
    const pwErr = passwordProblem(req.body.password)
    if (pwErr) throw badRequest(pwErr)
    if (req.body.pin) { const pinErr = pinProblem(req.body.pin); if (pinErr) throw badRequest(pinErr) }
    const id = db.prepare("INSERT INTO users (name, password, pin, role) VALUES (?, ?, ?, 'admin')")
      .run(req.body.name.trim(), hashSecret(req.body.password), req.body.pin ? hashSecret(req.body.pin) : null).lastInsertRowid
    log('users', 'info', 'user.created', { name: req.body.name, role: 'admin', setup: true })
    ensureViewer(getSetting, setSetting)
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id)
    reply.setCookie('homeos_session', createSession(user.id), { path: '/', httpOnly: true, sameSite: 'strict', secure, maxAge: SESSION_DAYS * 86400 })
    return publicUser(user)
  })

  app.post('/auth/netcode', { schema: { tags: ['auth'], summary: 'Enter the network access code (if configured)', body: { type: 'object', required: ['code'], properties: { code: { type: 'string', maxLength: 64 } } } }, config: { public: true } }, async (req, reply) => {
    const net = getSetting('network_code')
    if (!net) return { ok: true }
    if (String(req.body.code) !== net) {
      await new Promise(r => setTimeout(r, 800))
      throw new HttpError(401, 'netcode.invalid')
    }
    reply.setCookie('homeos_netcode', net, { path: '/', httpOnly: true, sameSite: 'strict', secure, maxAge: 365 * 86400 })
    return { ok: true }
  })

  app.get('/auth/pin-users', { schema: { tags: ['auth'], summary: 'Users that can log in with PIN (names only)' }, config: { public: true } },
    async () => db.prepare('SELECT name, COALESCE(display_name, name) AS display_name FROM users WHERE pin IS NOT NULL AND disabled = 0 ORDER BY name').all())

  app.post('/auth/logout', { schema: { tags: ['auth'] } }, async (req, reply) => {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(req.cookies.homeos_session)
    reply.clearCookie('homeos_session', { path: '/' })
    log('security', 'info', 'logout', null, req.user.id)
    return { ok: true }
  })

  app.get('/auth/me', { schema: { tags: ['auth'], summary: 'Current user (or automatic login if enabled)' }, config: { public: true } }, async (req, reply) => {
    const session = userFromToken(req.cookies.homeos_session)
    const auto = getSetting('autologin')
    const allowed = auto?.user_id && (auto.scope === 'lan' ? isLanIp(req.ip) : isLocalIp(req.ip))
    if (session && !(allowed && session.role === 'guest' && session.id !== auto.user_id)) return publicUser(session)
    const net = getSetting('network_code')
    if (net && !local(req.ip) && req.cookies.homeos_netcode !== net) throw new HttpError(401, 'netcode.required')
    const user = allowed && db.prepare('SELECT * FROM users WHERE id = ? AND disabled = 0').get(auto.user_id)
    if (!user) throw new HttpError(401, 'unauthorized')
    reply.setCookie('homeos_session', createSession(user.id), { path: '/', httpOnly: true, sameSite: 'strict', secure, maxAge: SESSION_DAYS * 86400 })
    log('auth', 'info', 'login.auto', { name: user.name, ip: req.ip }, user.id)
    return publicUser(user)
  })

  app.put('/auth/me', {
    schema: {
      tags: ['auth'], summary: 'Update own profile',
      body: { type: 'object', properties: {
        display_name: { type: 'string', maxLength: 80 }, locale: { type: 'string' },
        current_password: { type: 'string' }, new_password: { type: 'string' }, pin: { type: ['string', 'null'] },
      } },
    },
    preHandler: requirePerm('profile.edit'),
  }, async req => {
    const u = req.user
    const b = req.body
    if (b.locale && !LOCALES.includes(b.locale)) throw badRequest('locale.invalid')
    if (b.new_password) {
      if (!verifySecret(b.current_password ?? '', u.password)) throw new HttpError(403, 'password.wrong')
      const p = passwordProblem(b.new_password)
      if (p) throw badRequest(p)
      db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hashSecret(b.new_password), u.id)
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(u.id, req.cookies.homeos_session)
      log('security', 'info', 'password.changed', null, u.id)
    }
    if (b.pin !== undefined) {
      if (b.pin === null || b.pin === '') db.prepare('UPDATE users SET pin = NULL WHERE id = ?').run(u.id)
      else {
        const p = pinProblem(b.pin)
        if (p) throw badRequest(p)
        db.prepare('UPDATE users SET pin = ? WHERE id = ?').run(hashSecret(b.pin), u.id)
      }
      log('security', 'info', 'pin.changed', null, u.id)
    }
    db.prepare('UPDATE users SET display_name = COALESCE(?, display_name), locale = COALESCE(?, locale) WHERE id = ?')
      .run(b.display_name ?? null, b.locale ?? null, u.id)
    return publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id))
  })

  app.get('/auth/tokens', { schema: { tags: ['auth'], summary: 'List API tokens' }, preHandler: requirePerm('users.manage') },
    async () => db.prepare('SELECT t.id, t.name, t.user_id, u.name user_name, t.created_at, t.last_used FROM api_tokens t JOIN users u ON u.id = t.user_id ORDER BY t.id').all())

  app.post('/auth/tokens', {
    schema: { tags: ['auth'], summary: 'Create API token', body: { type: 'object', required: ['name', 'user_id'], properties: { name: { type: 'string', minLength: 1, maxLength: 60 }, user_id: { type: 'integer' } } } },
    preHandler: requirePerm('users.manage'),
  }, async req => {
    if (!db.prepare('SELECT id FROM users WHERE id = ?').get(req.body.user_id)) throw badRequest('user.not_found')
    const token = createApiToken(req.body.name, req.body.user_id)
    log('security', 'info', 'token.created', { name: req.body.name, user_id: req.body.user_id }, req.user.id)
    return { token }
  })

  app.delete('/auth/tokens/:id', { schema: { tags: ['auth'], summary: 'Revoke API token' }, preHandler: requirePerm('users.manage') }, async req => {
    db.prepare('DELETE FROM api_tokens WHERE id = ?').run(Number(req.params.id))
    log('security', 'info', 'token.deleted', { id: Number(req.params.id) }, req.user.id)
    return { ok: true }
  })

  app.decorate('can', can)
}
