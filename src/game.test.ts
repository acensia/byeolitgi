import { describe, expect, it } from 'vitest'
import { apply, botToMove, initialState, remaining, viewFor, other, type State, type Action, type Team } from './game'

function setup(): State {
  let s = initialState()
  s.players = ['h', 'a2', 'b1', 'b2'].map((id, i) => ({
    id, name: id, team: null, role: 'scout' as const, connected: true, host: i === 0,
  }))
  const seats: [string, Action][] = [
    ['h', { type: 'seat', team: 'A', role: 'guide' }],
    ['a2', { type: 'seat', team: 'A', role: 'scout' }],
    ['b1', { type: 'seat', team: 'B', role: 'guide' }],
    ['b2', { type: 'seat', team: 'B', role: 'scout' }],
  ]
  for (const [p, a] of seats) s = apply(s, p, a) as State
  return s
}
const ok = (r: State | string): State => {
  if (typeof r === 'string') throw new Error(r)
  return r
}
const guide = (t: Team) => (t === 'A' ? 'h' : 'b1')
const scout = (t: Team) => (t === 'A' ? 'a2' : 'b2')

describe('game', () => {
  it('blocks start until teams are complete, and a second guide', () => {
    let s = initialState()
    s.players = [{ id: 'h', name: 'h', team: null, role: 'scout', connected: true, host: true }]
    expect(apply(s, 'h', { type: 'start' })).toBe('teams-incomplete')
    s = setup()
    expect(apply(s, 'a2', { type: 'seat', team: 'A', role: 'guide' })).toBe('guide-taken')
    expect(apply(s, 'a2', { type: 'start' })).toBe('host-only')
  })

  it('deals 9/8/7/1 with 25 unique words and hides the key from scouts', () => {
    const s = ok(apply(setup(), 'h', { type: 'start' }))
    expect(new Set(s.words).size).toBe(25)
    expect(remaining(s, s.turn)).toBe(9)
    expect(remaining(s, other(s.turn))).toBe(8)
    expect(s.key.filter((k) => k === 'N').length).toBe(7)
    expect(s.key.filter((k) => k === 'X').length).toBe(1)
    expect(viewFor(s, 'a2').key.every((k) => k === null)).toBe(true)
    expect(viewFor(s, 'h').key.every((k) => k !== null)).toBe(true)
    expect(viewFor(s, 'nobody').key.every((k) => k === null)).toBe(true)
  })

  it('runs turns: correct guess continues, neutral ends, limit is count+1', () => {
    let s = ok(apply(setup(), 'h', { type: 'start' }))
    const t = s.turn
    expect(apply(s, scout(t), { type: 'guess', index: 0 })).toBe('not-your-turn')
    expect(apply(s, guide(other(t)), { type: 'clue', word: 'zzz', count: 1 })).toBe('not-your-turn')
    expect(apply(s, guide(t), { type: 'clue', word: s.words[0], count: 1 })).toBe('clue-on-board')
    expect(apply(s, guide(t), { type: 'clue', word: 'two words', count: 1 })).toBe('bad-clue')
    s = ok(apply(s, guide(t), { type: 'clue', word: 'zzz', count: 1 }))
    expect(apply(s, scout(t), { type: 'pass' })).toBe('must-guess')
    const mine = s.key.map((k, i) => (k === t ? i : -1)).filter((i) => i >= 0)
    s = ok(apply(s, scout(t), { type: 'guess', index: mine[0] }))
    expect(s.phase).toBe('guess')
    s = ok(apply(s, scout(t), { type: 'guess', index: mine[1] })) // count+1 used up
    expect(s.phase).toBe('clue')
    expect(s.turn).toBe(other(t))
    const t2 = s.turn
    s = ok(apply(s, guide(t2), { type: 'clue', word: 'qqq', count: 3 }))
    s = ok(apply(s, scout(t2), { type: 'guess', index: s.key.indexOf('N') }))
    expect(s.turn).toBe(t)
    expect(s.phase).toBe('clue')
  })

  it('black hole loses immediately; revealing all of a team wins', () => {
    let s = ok(apply(setup(), 'h', { type: 'start' }))
    const t = s.turn
    s = ok(apply(s, guide(t), { type: 'clue', word: 'zzz', count: 9 }))
    const lost = ok(apply(s, scout(t), { type: 'guess', index: s.key.indexOf('X') }))
    expect(lost.phase).toBe('over')
    expect(lost.winner).toBe(other(t))
    expect(lost.winReason).toBe('blackhole')
    for (const i of s.key.map((k, i) => (k === t ? i : -1)).filter((i) => i >= 0)) {
      if (s.phase === 'clue') s = ok(apply(s, guide(t), { type: 'clue', word: 'zzz', count: 9 }))
      s = ok(apply(s, scout(t), { type: 'guess', index: i }))
    }
    expect(s.phase).toBe('over')
    expect(s.winner).toBe(t)
    expect(viewFor(s, 'a2').key.every((k) => k !== null)).toBe(true)
  })

  it('AI players: host adds them, and an AI scout defers to human scouts', () => {
    let s = initialState()
    s.players = [{ id: 'h', name: 'h', team: null, role: 'scout', connected: true, host: true }]
    for (const team of ['A', 'B'] as Team[]) {
      s = ok(apply(s, 'h', { type: 'addBot', team, role: 'guide' }))
      s = ok(apply(s, 'h', { type: 'addBot', team, role: 'scout' }))
    }
    expect(apply(s, 'h', { type: 'addBot', team: 'A', role: 'guide' })).toBe('guide-taken')
    expect(apply(s, s.players[1].id, { type: 'addBot', team: 'A', role: 'scout' })).toBe('host-only')
    expect(ok(apply(s, 'h', { type: 'removeBot', seat: 0 })).players.length).toBe(5) // seat 0 is human
    expect(ok(apply(s, 'h', { type: 'removeBot', seat: 4 })).players.length).toBe(4)
    s = ok(apply(s, 'h', { type: 'start' }))
    const g = botToMove(s)!
    expect(g.role).toBe('guide')
    expect(g.team).toBe(s.turn)
    s = ok(apply(s, g.id, { type: 'clue', word: 'zzz', count: 1 }))
    expect(botToMove(s)!.role).toBe('scout')
    // a guide's AI note is hidden from every seat until the game is over; a scout's is not
    const noted: State = { ...s, log: s.log.map((l) => ({ ...l, ai: { reason: 'secret', targets: ['x'] } })) }
    for (const p of noted.players) expect(viewFor(noted, p.id).log[0].ai).toBeUndefined()
    expect(viewFor({ ...noted, phase: 'over' }, 'h').log[0].ai?.reason).toBe('secret')
    const picked: State = { ...noted, log: [...noted.log, { team: s.turn, type: 'guess', name: 'b', word: 'w', kind: 'N', ai: { reason: 'open' } }] }
    expect(viewFor(picked, 'h').log[1].ai?.reason).toBe('open')
    // a spectator sees the key and the guide's note live, and cannot sit down mid-game
    const w = ok(apply(noted, 'h', { type: 'watch' }))
    expect(viewFor(w, 'h').key.every((k) => k !== null)).toBe(true)
    expect(viewFor(w, 'h').log[0].ai?.reason).toBe('secret')
    expect(apply(w, 'h', { type: 'seat', team: 'A', role: 'scout' })).toBe('not-lobby')
    expect(apply(setup(), 'a2', { type: 'start' })).toBe('host-only')
    const running = ok(apply(setup(), 'h', { type: 'start' }))
    expect(apply(running, 'a2', { type: 'watch' })).toBe('not-lobby') // seated players may not switch
    // a human scout on the same guild takes over the picking
    s = { ...s, players: s.players.map((p) => (p.id === 'h' ? { ...p, team: s.turn } : p)) }
    expect(botToMove(s)).toBeNull()
  })
})
