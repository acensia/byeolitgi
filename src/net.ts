// Serverless multiplayer: the room creator's browser is the authority ("host").
// Other players connect to it peer-to-peer (WebRTC via PeerJS) and only receive masked views.
import Peer, { type DataConnection } from 'peerjs'
import { apply, botToMove, initialState, viewFor, type Action, type State } from './game'

const PREFIX = 'byeolitgi-v1-'
const hostKey = (code: string) => `byeolitgi-host-${code}`

export type Status = 'connecting' | 'online' | 'reconnecting' | 'no-room' | 'room-exists'

export interface Callbacks {
  onState: (view: State, me: string) => void
  onStatus: (s: Status) => void
  onError: (code: string) => void
  /** Host only: an AI player is stuck (bad key, network…) or, with null, running again. */
  onAi?: (problem: string | null) => void
}
export interface Room {
  send: (a: Action) => void
  close: () => void
  /** Host only: try the pending AI move again, e.g. after the API key was fixed. */
  retryAi?: () => void
}

type Msg =
  | { t: 'hello'; id: string; name: string }
  | { t: 'act'; action: Action }
  | { t: 'state'; view: State; me: string }
  | { t: 'err'; code: string }

export function newCode(): string {
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ'
  return Array.from({ length: 4 }, () => abc[Math.floor(Math.random() * abc.length)]).join('')
}

export function myId(): string {
  let id = sessionStorage.getItem('byeolitgi-pid')
  if (!id) {
    id = crypto.randomUUID()
    sessionStorage.setItem('byeolitgi-pid', id)
  }
  return id
}

export const isHostOf = (code: string) => sessionStorage.getItem(hostKey(code)) !== null
export const claimHost = (code: string) => sessionStorage.setItem(hostKey(code), JSON.stringify(initialState()))

/** Mask the key and swap real player ids for public ones, so nobody can impersonate another player. */
function publicView(s: State, pid: string): { view: State; me: string } {
  const v = viewFor(s, pid)
  return {
    view: { ...v, players: v.players.map((p, i) => ({ ...p, id: 'p' + i })) },
    me: 'p' + s.players.findIndex((p) => p.id === pid),
  }
}

export function hostRoom(code: string, name: string, cb: Callbacks): Room {
  const pid = myId()
  let closed = false
  let state: State = initialState()
  try {
    state = { ...state, ...JSON.parse(sessionStorage.getItem(hostKey(code)) || '{}') }
  } catch {
    /* start fresh */
  }
  // After a host refresh everyone has to reconnect.
  state.players = state.players.filter((p) => p.id !== pid).map((p) => ({ ...p, connected: !!p.bot }))
  state.players.unshift({ id: pid, name, team: null, role: 'scout', connected: true, host: true, ...prevSeat() })
  function prevSeat() {
    try {
      const old = (JSON.parse(sessionStorage.getItem(hostKey(code)) || '{}').players || []).find(
        (p: { id: string }) => p.id === pid,
      )
      return old ? { team: old.team, role: old.role } : {}
    } catch {
      return {}
    }
  }

  const conns = new Map<string, DataConnection>()

  const commit = (s: State) => {
    state = s
    sessionStorage.setItem(hostKey(code), JSON.stringify(s))
    for (const [id, c] of conns) if (c.open) c.send({ t: 'state', ...publicView(s, id) } satisfies Msg)
    const mine = publicView(s, pid)
    cb.onState(mine.view, mine.me)
    if (s.phase === 'lobby' && aiStuck) {
      aiStuck = false
      cb.onAi?.(null)
    }
    void driveBots()
  }

  // --- AI players: one move at a time, decided from the same masked view a human would get ---
  let aiBusy = false
  let aiStuck = false
  const stamp = (s: State) => `${s.phase}|${s.turn}|${s.log.length}`
  const driveBots = async () => {
    if (aiBusy || aiStuck || closed) return
    const bot = botToMove(state)
    if (!bot) return
    aiBusy = true
    const at = stamp(state)
    try {
      const snapshot = state
      // Loaded on demand: the Anthropic SDK is large and only hosts with AI players need it.
      const { decide } = await import('./ai')
      const { action, note } = await decide(viewFor(snapshot, bot.id), bot, (a) => {
        const r = apply(snapshot, bot.id, a)
        return typeof r === 'string' ? r : null
      })
      await new Promise((r) => setTimeout(r, 900)) // a beat so people can follow the AI's moves
      aiBusy = false
      if (closed || stamp(state) !== at) return void driveBots()
      const r = apply(state, bot.id, action)
      if (typeof r === 'string') throw new Error(r)
      cb.onAi?.(null)
      // Attach the AI's own account of the move to the log entry it just produced.
      commit(note ? { ...r, log: r.log.map((l, i) => (i === r.log.length - 1 ? { ...l, ai: note } : l)) } : r)
    } catch (e) {
      aiBusy = false
      if (closed || stamp(state) !== at) return void driveBots()
      aiStuck = true
      cb.onAi?.((e as { code?: string }).code?.startsWith('ai-') ? (e as { code: string }).code : 'ai-error')
    }
  }
  const act = (from: string, a: Action, fail: (code: string) => void) => {
    const r = apply(state, from, a)
    if (typeof r === 'string') fail(r)
    else commit(r)
  }
  const setConnected = (id: string, connected: boolean) =>
    commit({ ...state, players: state.players.map((p) => (p.id === id ? { ...p, connected } : p)) })

  let peer: Peer
  const open = () => {
    peer = new Peer(PREFIX + code)
    peer.on('open', () => cb.onStatus('online'))
    peer.on('disconnected', () => {
      if (closed) return
      cb.onStatus('reconnecting')
      setTimeout(() => !closed && !peer.destroyed && peer.reconnect(), 1500)
    })
    peer.on('error', (e) => {
      if (closed) return
      if (e.type === 'unavailable-id') {
        // Either the code is taken, or our own id is still registered from before a refresh.
        if (state.players.length > 1 || state.phase !== 'lobby') {
          peer.destroy()
          setTimeout(() => !closed && open(), 2000)
        } else cb.onStatus('room-exists')
      } else if (e.type === 'network' || e.type === 'server-error' || e.type === 'socket-error') {
        cb.onStatus('reconnecting')
      }
    })
    peer.on('connection', (conn) => {
      let id: string | null = null
      conn.on('data', (raw) => {
        const m = raw as Msg
        if (m.t === 'hello' && typeof m.id === 'string' && m.id !== pid) {
          id = m.id
          conns.get(id)?.close()
          conns.set(id, conn)
          const nm = String(m.name).slice(0, 16) || '?'
          const known = state.players.some((p) => p.id === id)
          commit({
            ...state,
            players: known
              ? state.players.map((p) => (p.id === id ? { ...p, name: nm, connected: true } : p))
              : [...state.players, { id, name: nm, team: null, role: 'scout', connected: true, host: false }],
          })
        } else if (m.t === 'act' && id) {
          act(id, m.action, (c) => conn.send({ t: 'err', code: c } satisfies Msg))
        }
      })
      conn.on('close', () => {
        if (id && conns.get(id) === conn) {
          conns.delete(id)
          setConnected(id, false)
        }
      })
    })
  }
  open()
  commit(state)

  return {
    send: (a) => act(pid, a, cb.onError),
    retryAi: () => {
      aiStuck = false
      cb.onAi?.(null)
      void driveBots()
    },
    close: () => {
      closed = true
      peer.destroy()
    },
  }
}

export function joinRoom(code: string, name: string, cb: Callbacks): Room {
  const pid = myId()
  let closed = false
  let conn: DataConnection | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let peer: Peer

  const retry = (status: Status) => {
    if (closed) return
    cb.onStatus(status)
    clearTimeout(timer)
    timer = setTimeout(connect, 2500)
  }
  const connect = () => {
    if (closed) return
    if (peer.destroyed) return start()
    if (peer.disconnected) {
      peer.reconnect()
      return retry('reconnecting')
    }
    conn?.close()
    const c = (conn = peer.connect(PREFIX + code, { reliable: true }))
    c.on('open', () => {
      cb.onStatus('online')
      c.send({ t: 'hello', id: pid, name } satisfies Msg)
    })
    c.on('data', (raw) => {
      const m = raw as Msg
      if (m.t === 'state') cb.onState(m.view, m.me)
      else if (m.t === 'err') cb.onError(m.code)
    })
    c.on('close', () => conn === c && retry('reconnecting'))
    c.on('error', () => conn === c && retry('reconnecting'))
  }
  const start = () => {
    peer = new Peer()
    peer.on('open', connect)
    peer.on('disconnected', () => retry('reconnecting'))
    peer.on('error', (e) => retry(e.type === 'peer-unavailable' ? 'no-room' : 'reconnecting'))
  }
  start()

  return {
    send: (a) => {
      if (conn?.open) conn.send({ t: 'act', action: a } satisfies Msg)
      else cb.onError('offline')
    },
    close: () => {
      closed = true
      clearTimeout(timer)
      peer.destroy()
    },
  }
}
