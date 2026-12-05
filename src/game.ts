// Pure game rules. The host runs these; clients only ever receive a masked view.
import { KO_WORDS } from './words/ko'
import { EN_WORDS } from './words/en'

export type Team = 'A' | 'B' // A = amber guild, B = teal guild
export type Kind = Team | 'N' | 'X' // N = drifting star (neutral), X = black hole
export type Role = 'guide' | 'scout'
export type Lang = 'ko' | 'en'
export type Phase = 'lobby' | 'clue' | 'guess' | 'over'

export interface Player {
  id: string
  name: string
  team: Team | null
  role: Role
  connected: boolean
  host: boolean
  /** An AI player, driven by the host's browser. */
  bot?: boolean
  /** Watching only: sees the whole key and the AI players' reasoning, and can never take a seat mid-game. */
  spectator?: boolean
}

export interface LogEntry {
  team: Team
  type: 'clue' | 'guess' | 'pass'
  name: string
  word?: string
  count?: number
  kind?: Kind
  /** An AI player's own account of the move. A guide's note stays hidden until the game is over. */
  ai?: AiNote
}

export interface AiNote {
  reason: string
  /** Cards the guide was aiming at. */
  targets?: string[]
  /** Summary of the model's thinking, when it thought before answering. */
  thinking?: string
}

export interface State {
  phase: Phase
  lang: Lang
  players: Player[]
  words: string[]
  key: (Kind | null)[] // null = hidden from this viewer
  revealed: boolean[]
  turn: Team
  clue: { word: string; count: number } | null
  guessesLeft: number
  winner: Team | null
  winReason: 'all' | 'blackhole' | null
  log: LogEntry[]
  /** Stars each guild still has to find; filled in by viewFor, since viewers cannot count a masked key. */
  left: Record<Team, number>
}

export type Action =
  | { type: 'seat'; team: Team; role: Role }
  | { type: 'watch' }
  | { type: 'lang'; lang: Lang }
  | { type: 'start' }
  | { type: 'clue'; word: string; count: number }
  | { type: 'guess'; index: number }
  | { type: 'pass' }
  | { type: 'lobby' }
  | { type: 'addBot'; team: Team; role: Role }
  | { type: 'removeBot'; seat: number } // seat = index into players

export const SIZE = 25
export const BOT_NAMES = ['AI 견우', 'AI 직녀', 'AI 샛별', 'AI 미리내', 'AI 은하', 'AI 북극성']
export const other = (t: Team): Team => (t === 'A' ? 'B' : 'A')

export function initialState(): State {
  return {
    phase: 'lobby',
    lang: 'ko',
    players: [],
    words: [],
    key: [],
    revealed: [],
    turn: 'A',
    clue: null,
    guessesLeft: 0,
    winner: null,
    winReason: null,
    log: [],
    left: { A: 0, B: 0 },
  }
}

export function shuffle<T>(arr: T[], rnd: () => number = Math.random): T[] {
  const a = arr.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

export function remaining(s: State, team: Team): number {
  return s.key.filter((k, i) => k === team && !s.revealed[i]).length
}

/** Why the game cannot start yet, or null when it can. */
export function startBlocker(s: State): 'guide' | 'scout' | null {
  for (const t of ['A', 'B'] as Team[]) {
    const members = s.players.filter((p) => p.team === t)
    if (members.filter((p) => p.role === 'guide').length !== 1) return 'guide'
    if (!members.some((p) => p.role === 'scout')) return 'scout'
  }
  return null
}

function deal(s: State, rnd: () => number): State {
  const pool = s.lang === 'ko' ? KO_WORDS : EN_WORDS
  const first: Team = rnd() < 0.5 ? 'A' : 'B'
  const kinds: Kind[] = [
    ...Array<Kind>(9).fill(first),
    ...Array<Kind>(8).fill(other(first)),
    ...Array<Kind>(7).fill('N'),
    'X',
  ]
  return {
    ...s,
    phase: 'clue',
    words: shuffle([...new Set(pool)], rnd).slice(0, SIZE),
    key: shuffle(kinds, rnd),
    revealed: Array(SIZE).fill(false),
    turn: first,
    clue: null,
    guessesLeft: 0,
    winner: null,
    winReason: null,
    log: [],
  }
}

const endTurn = (s: State): State => ({ ...s, phase: 'clue', turn: other(s.turn), clue: null, guessesLeft: 0 })

/** Apply an action from player `pid`. Returns the new state, or an error code string. */
export function apply(s: State, pid: string, a: Action, rnd: () => number = Math.random): State | string {
  const me = s.players.find((p) => p.id === pid)
  if (!me) return 'unknown-player'

  switch (a.type) {
    case 'seat': {
      // Late arrivals may still join a running game, but only as scouts.
      // Spectators have seen the key, so they cannot sit down until the next lobby.
      if (s.phase !== 'lobby' && (me.team !== null || a.role !== 'scout' || me.spectator)) return 'not-lobby'
      if (a.role === 'guide' && s.players.some((p) => p.id !== pid && p.team === a.team && p.role === 'guide'))
        return 'guide-taken'
      return { ...s, players: s.players.map((p) => (p.id === pid ? { ...p, team: a.team, role: a.role, spectator: false } : p)) }
    }
    case 'watch': {
      // Mid-game only someone without a seat may start watching; a seated player would see the key.
      if (s.phase !== 'lobby' && me.team !== null) return 'not-lobby'
      return { ...s, players: s.players.map((p) => (p.id === pid ? { ...p, team: null, role: 'scout', spectator: true } : p)) }
    }
    case 'lang':
      if (!me.host) return 'host-only'
      if (s.phase !== 'lobby') return 'not-lobby'
      return { ...s, lang: a.lang }
    case 'start':
      if (!me.host) return 'host-only'
      if (s.phase !== 'lobby') return 'not-lobby'
      if (startBlocker(s)) return 'teams-incomplete'
      return deal(s, rnd)
    case 'lobby':
      if (!me.host) return 'host-only'
      return { ...initialState(), lang: s.lang, players: s.players }
    case 'addBot': {
      if (!me.host) return 'host-only'
      if (s.phase !== 'lobby') return 'not-lobby'
      if (a.role === 'guide' && s.players.some((p) => p.team === a.team && p.role === 'guide')) return 'guide-taken'
      if (s.players.filter((p) => p.bot).length >= BOT_NAMES.length) return 'too-many-bots'
      const name = BOT_NAMES.find((n) => !s.players.some((p) => p.name === n))!
      const id = 'bot-' + Math.floor(rnd() * 1e12).toString(36)
      return { ...s, players: [...s.players, { id, name, team: a.team, role: a.role, connected: true, host: false, bot: true }] }
    }
    case 'removeBot':
      if (!me.host) return 'host-only'
      if (s.phase !== 'lobby') return 'not-lobby'
      return { ...s, players: s.players.filter((p, i) => !(p.bot && i === a.seat)) }
    case 'clue': {
      if (s.phase !== 'clue' || me.team !== s.turn || me.role !== 'guide') return 'not-your-turn'
      const word = a.word.trim()
      if (!word || /\s/.test(word) || word.length > 20) return 'bad-clue'
      if (!Number.isInteger(a.count) || a.count < 1 || a.count > 9) return 'bad-count'
      const w = word.toLowerCase()
      // A clue may not be, contain, or be contained in a word still on the table.
      // (One-letter table words only block an exact match, or Korean clues would be nearly impossible.)
      const clash = (x: string) => x === w || (x.length > 1 && (x.includes(w) || w.includes(x)))
      if (s.words.some((x, i) => !s.revealed[i] && clash(x.toLowerCase()))) return 'clue-on-board'
      return {
        ...s,
        phase: 'guess',
        clue: { word, count: a.count },
        guessesLeft: a.count + 1,
        log: [...s.log, { team: s.turn, type: 'clue', name: me.name, word, count: a.count }],
      }
    }
    case 'guess': {
      if (s.phase !== 'guess' || me.team !== s.turn || me.role !== 'scout') return 'not-your-turn'
      const i = a.index
      if (!Number.isInteger(i) || i < 0 || i >= SIZE || s.revealed[i]) return 'bad-card'
      const kind = s.key[i] as Kind
      let n: State = {
        ...s,
        revealed: s.revealed.map((r, j) => r || j === i),
        guessesLeft: s.guessesLeft - 1,
        log: [...s.log, { team: s.turn, type: 'guess', name: me.name, word: s.words[i], kind }],
      }
      if (kind === 'X') return { ...n, phase: 'over', winner: other(s.turn), winReason: 'blackhole' }
      for (const t of [s.turn, other(s.turn)])
        if (remaining(n, t) === 0) return { ...n, phase: 'over', winner: t, winReason: 'all' }
      if (kind !== s.turn || n.guessesLeft <= 0) n = endTurn(n)
      return n
    }
    case 'pass': {
      if (s.phase !== 'guess' || me.team !== s.turn || me.role !== 'scout') return 'not-your-turn'
      // At least one guess is required before passing.
      if (s.clue && s.guessesLeft === s.clue.count + 1) return 'must-guess'
      return endTurn({ ...s, log: [...s.log, { team: s.turn, type: 'pass', name: me.name }] })
    }
  }
}

/**
 * Which AI player has to move now, if any. An AI scout only picks when its guild has no
 * human scout; otherwise it leaves the choice to the humans.
 */
export function botToMove(s: State): Player | null {
  if (s.phase !== 'clue' && s.phase !== 'guess') return null
  const team = s.players.filter((p) => p.team === s.turn)
  if (s.phase === 'clue') return team.find((p) => p.role === 'guide' && p.bot) ?? null
  const scouts = team.filter((p) => p.role === 'scout')
  return scouts.some((p) => !p.bot) ? null : (scouts[0] ?? null)
}

/** What a given player is allowed to see. Only guides and spectators (and everyone after the game) see the full key. */
export function viewFor(s: State, pid: string): State {
  const me = s.players.find((p) => p.id === pid)
  const watching = !!me?.spectator && me.team === null
  const full = s.phase === 'over' || watching || (me?.role === 'guide' && me.team !== null)
  const v: State = { ...s, left: { A: remaining(s, 'A'), B: remaining(s, 'B') } }
  // A guide's reasoning names its targets and the cards to avoid, so no player sees it mid-game.
  if (s.phase !== 'over' && !watching) v.log = s.log.map((l) => (l.type === 'clue' && l.ai ? { ...l, ai: undefined } : l))
  return full ? v : { ...v, key: s.key.map((k, i) => (s.revealed[i] ? k : null)) }
}
