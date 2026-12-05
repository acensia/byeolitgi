import { useEffect, useRef, useState } from 'react'
import { startBlocker, type Action, type Kind, type State, type Team } from './game'
import { claimHost, hostRoom, isHostOf, joinRoom, newCode, type Room, type Status } from './net'
import { STR, type UiLang } from './i18n'
import { getApiKey, setApiKey } from './apikey'

type T = (typeof STR)['ko']
const wantsWatch = () => /watch$/i.test(location.hash)
const readCode = () => location.hash.replace(/^#/, '').replace(/-?watch$/i, '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4)

export default function App() {
  const [ui, setUi] = useState<UiLang>(() => (localStorage.getItem('byeolitgi-ui') as UiLang) || 'ko')
  const [name, setName] = useState(() => localStorage.getItem('byeolitgi-name') || '')
  const [code, setCode] = useState(readCode)
  const [entered, setEntered] = useState(
    () => !!readCode() && !!name && (isHostOf(readCode()) || sessionStorage.getItem('byeolitgi-room') === readCode()),
  )
  const t = STR[ui]

  useEffect(() => {
    const h = () => {
      setCode(readCode())
      setEntered(false)
    }
    addEventListener('hashchange', h)
    return () => removeEventListener('hashchange', h)
  }, [])
  useEffect(() => {
    localStorage.setItem('byeolitgi-ui', ui)
    document.documentElement.lang = ui
    document.title = t.title
  }, [ui, t])

  const enter = (c: string, asHost: boolean) => {
    localStorage.setItem('byeolitgi-name', name.trim())
    if (asHost) claimHost(c)
    sessionStorage.setItem('byeolitgi-room', c)
    history.replaceState(null, '', '#' + c + (wantsWatch() ? '-watch' : ''))
    setCode(c)
    setEntered(true)
  }
  const leave = () => {
    sessionStorage.removeItem('byeolitgi-room')
    history.replaceState(null, '', location.pathname)
    setCode('')
    setEntered(false)
  }

  return (
    <div className="app">
      <header className="top">
        <h1 onClick={leave}>
          <span className="spark">✦</span> {t.title}
        </h1>
        <button className="ghost" onClick={() => setUi(ui === 'ko' ? 'en' : 'ko')}>
          {ui === 'ko' ? 'English' : '한국어'}
        </button>
      </header>
      {entered && code.length === 4 ? (
        <RoomView key={code} code={code} name={name.trim()} t={t} onLeave={leave} />
      ) : (
        <Home t={t} name={name} setName={setName} code={code} onEnter={enter} />
      )}
    </div>
  )
}

function Home(p: { t: T; name: string; setName: (s: string) => void; code: string; onEnter: (c: string, host: boolean) => void }) {
  const { t } = p
  const [code, setCode] = useState(p.code)
  const ok = p.name.trim().length > 0
  return (
    <main className="home">
      <p className="tagline">{t.tagline}</p>
      <div className="panel">
        <label>
          {t.name}
          <input value={p.name} maxLength={16} onChange={(e) => p.setName(e.target.value)} autoFocus />
        </label>
        {!p.code && (
          <>
            <button className="primary" disabled={!ok} onClick={() => p.onEnter(newCode(), true)}>
              {t.create}
            </button>
            <div className="or">{t.or}</div>
          </>
        )}
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault()
            if (ok && code.length === 4) p.onEnter(code, isHostOf(code))
          }}
        >
          <input
            className="code"
            placeholder={t.code}
            value={code}
            maxLength={4}
            onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))}
          />
          <button className={p.code ? 'primary' : ''} disabled={!ok || code.length !== 4}>
            {t.join}
          </button>
        </form>
      </div>
      <Rules t={t} open />
    </main>
  )
}

function Rules({ t, open }: { t: T; open?: boolean }) {
  return (
    <details className="rules" open={open}>
      <summary>{t.how}</summary>
      <ol>
        {t.rules.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ol>
    </details>
  )
}

function RoomView({ code, name, t, onLeave }: { code: string; name: string; t: T; onLeave: () => void }) {
  const [state, setState] = useState<State | null>(null)
  const [me, setMe] = useState('')
  const [status, setStatus] = useState<Status>('connecting')
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [aiProblem, setAiProblem] = useState<string | null>(null)
  const room = useRef<Room | null>(null)
  const autoWatch = useRef(wantsWatch())

  useEffect(() => {
    let errTimer: ReturnType<typeof setTimeout>
    const cb = {
      onState: (v: State, id: string) => {
        setState(v)
        setMe(id)
      },
      onStatus: setStatus,
      onAi: setAiProblem,
      onError: (c: string) => {
        setError(c)
        clearTimeout(errTimer)
        errTimer = setTimeout(() => setError(''), 3500)
      },
    }
    const r = (isHostOf(code) ? hostRoom : joinRoom)(code, name, cb)
    room.current = r
    return () => {
      clearTimeout(errTimer)
      r.close()
    }
  }, [code, name])

  const send = (a: Action) => room.current?.send(a)
  const copy = async (watch: boolean) => {
    await navigator.clipboard?.writeText(location.href.replace(/#.*/, '') + '#' + code + (watch ? '-watch' : ''))
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  // Arriving through a spectator link: start watching as soon as we are in the room.
  const self = state?.players.find((p) => p.id === me)
  useEffect(() => {
    if (autoWatch.current && self) {
      autoWatch.current = false
      if (!self.team && !self.spectator) room.current?.send({ type: 'watch' })
    }
  }, [self])

  return (
    <main>
      <div className="roombar">
        <span>
          {t.room} <b className="roomcode">{code}</b>
        </span>
        <button className="ghost" onClick={() => copy(false)}>
          {copied ? t.copied : t.copyLink}
        </button>
        <button className="ghost" onClick={() => copy(true)}>
          {t.copyWatch}
        </button>
        <button className="ghost" onClick={onLeave}>
          {t.leave}
        </button>
      </div>
      {t.status[status] && <div className="notice">{t.status[status]}</div>}
      {error && <div className="notice err">{t.err[error] || error}</div>}
      {aiProblem && (
        <div className="notice err">
          {t.ai[aiProblem] || aiProblem}
          <ApiKeyField t={t} />
          <button onClick={() => room.current?.retryAi?.()}>{t.aiRetry}</button>
        </div>
      )}
      {state &&
        (state.phase === 'lobby' ? (
          <Lobby s={state} me={me} t={t} send={send} />
        ) : (
          <Game s={state} me={me} t={t} send={send} />
        ))}
    </main>
  )
}

interface ViewProps {
  s: State
  me: string
  t: T
  send: (a: Action) => void
}
const teamName = (t: T, team: Team) => (team === 'A' ? t.teamA : t.teamB)

function Lobby({ s, me, t, send }: ViewProps) {
  const self = s.players.find((p) => p.id === me)
  const blocker = startBlocker(s)
  const idle = s.players.filter((p) => !p.team && !p.spectator)
  const watchers = s.players.filter((p) => !p.team && p.spectator)
  const hasBot = s.players.some((p) => p.bot)
  const [hasKey, setHasKey] = useState(() => !!getApiKey())
  const host = !!self?.host
  const person = (p: State['players'][number]) => (
    <span key={p.id}>
      <Person p={p} me={me} t={t} />
      {host && p.bot && (
        <button className="ghost x" title={t.removeAi} aria-label={t.removeAi} onClick={() => send({ type: 'removeBot', seat: s.players.indexOf(p) })}>
          ×
        </button>
      )}
    </span>
  )
  return (
    <>
      <div className="teams">
        {(['A', 'B'] as Team[]).map((team) => {
          const members = s.players.filter((p) => p.team === team)
          const guide = members.find((p) => p.role === 'guide')
          return (
            <section key={team} className={'team team' + team}>
              <h2>{teamName(t, team)}</h2>
              <h3>{t.guide}</h3>
              {guide ? (
                person(guide)
              ) : (
                <div className="row">
                  <button onClick={() => send({ type: 'seat', team, role: 'guide' })}>{t.beGuide}</button>
                  {host && <button onClick={() => send({ type: 'addBot', team, role: 'guide' })}>{t.addAi}</button>}
                </div>
              )}
              <h3>{t.scout}</h3>
              {members
                .filter((p) => p.role === 'scout')
                .map(person)}
              <div className="row">
                {!(self?.team === team && self.role === 'scout') && (
                  <button onClick={() => send({ type: 'seat', team, role: 'scout' })}>{t.beScout}</button>
                )}
                {host && <button onClick={() => send({ type: 'addBot', team, role: 'scout' })}>{t.addAi}</button>}
              </div>
            </section>
          )
        })}
      </div>
      {idle.length > 0 && (
        <div className="idle">
          {t.spectators}: {idle.map((p) => <Person key={p.id} p={p} me={me} t={t} />)}
        </div>
      )}
      <div className="idle">
        {t.watching}: {watchers.map((p) => <Person key={p.id} p={p} me={me} t={t} />)}
        {self && !(self.spectator && !self.team) && (
          <button className="ghost" title={t.watchNote} onClick={() => send({ type: 'watch' })}>
            {t.watch}
          </button>
        )}
      </div>
      <div className="panel">
        {self?.host ? (
          <>
            <label className="row">
              {t.wordLang}
              <select value={s.lang} onChange={(e) => send({ type: 'lang', lang: e.target.value as 'ko' | 'en' })}>
                <option value="ko">한국어</option>
                <option value="en">English</option>
              </select>
            </label>
            {hasBot && (
              <>
                <ApiKeyField t={t} onChange={setHasKey} />
                <p className="hint small">{t.aiKeyNote}</p>
                <p className="hint small">{t.aiScoutNote}</p>
              </>
            )}
            <button className="primary" disabled={!!blocker || (hasBot && !hasKey)} onClick={() => send({ type: 'start' })}>
              {t.start}
            </button>
            {blocker ? (
              <p className="hint">{blocker === 'guide' ? t.needGuide : t.needScout}</p>
            ) : (
              hasBot && !hasKey && <p className="hint">{t.aiKeyNeeded}</p>
            )}
          </>
        ) : (
          <p className="hint">{t.waitHost}</p>
        )}
      </div>
      <Rules t={t} />
    </>
  )
}

function ApiKeyField({ t, onChange }: { t: T; onChange?: (has: boolean) => void }) {
  const [key, setKey] = useState(getApiKey)
  return (
    <label>
      {t.aiKey}
      <input
        type="password"
        autoComplete="off"
        placeholder="sk-ant-…"
        value={key}
        onChange={(e) => {
          setKey(e.target.value)
          setApiKey(e.target.value)
          onChange?.(!!e.target.value.trim())
        }}
      />
    </label>
  )
}

function Person({ p, me, t }: { p: State['players'][number]; me: string; t: T }) {
  return (
    <span className={'person' + (p.id === me ? ' self' : '') + (p.connected ? '' : ' off')}>
      {p.name}
      {p.host && <small> · {t.host}</small>}
      {!p.connected && <small> · {t.offline}</small>}
    </span>
  )
}

const MARK: Record<Kind, string> = { A: '◆', B: '●', N: '·', X: '✕' }

function Game({ s, me, t, send }: ViewProps) {
  const self = s.players.find((p) => p.id === me)
  const [picked, setPicked] = useState<number | null>(null)
  const [word, setWord] = useState('')
  const [count, setCount] = useState(1)
  const over = s.phase === 'over'
  const myTurn = !!self && self.team === s.turn
  const canGuess = myTurn && s.phase === 'guess' && self.role === 'scout'
  const canClue = myTurn && s.phase === 'clue' && self.role === 'guide'
  const turnKey = s.turn + s.phase + s.log.length
  useEffect(() => setPicked(null), [turnKey])

  const tap = (i: number) => {
    if (!canGuess || s.revealed[i]) return
    if (picked === i) send({ type: 'guess', index: i })
    else setPicked(i)
  }

  return (
    <>
      <div className="score">
        {(['A', 'B'] as Team[]).map((team) => (
          <div key={team} className={'pill team' + team + (s.turn === team && !over ? ' active' : '')}>
            <b>{s.left[team]}</b>
            <span>
              {teamName(t, team)}
              <small>
                {s.players
                  .filter((p) => p.team === team)
                  .map((p) => (p.role === 'guide' ? '★' : '') + p.name)
                  .join(', ')}
              </small>
            </span>
          </div>
        ))}
      </div>

      <div className={'banner team' + (over ? s.winner : s.turn)}>
        {over ? (
          <>
            <strong>{t.wins(teamName(t, s.winner!))}</strong> {s.winReason === 'blackhole' ? t.byHole : t.byAll}
          </>
        ) : s.phase === 'clue' ? (
          canClue ? t.yourClue : t.cluePhase(teamName(t, s.turn))
        ) : (
          <>
            <span className="clue">
              {s.clue!.word} <b>{s.clue!.count}</b>
            </span>
            <span>
              {canGuess ? t.yourGuess : t.guessPhase(teamName(t, s.turn))} · {t.guessesLeft(s.guessesLeft)}
            </span>
          </>
        )}
      </div>

      <div className="grid">
        {s.words.map((w, i) => {
          const k = s.key[i]
          const cls = ['card']
          if (s.revealed[i]) cls.push('shown', 'k' + k)
          else if (k) cls.push('peek', 'k' + k)
          if (picked === i) cls.push('picked')
          if (canGuess && !s.revealed[i]) cls.push('can')
          return (
            <button key={i} className={cls.join(' ')} onClick={() => tap(i)} style={{ fontSize: fit(w) }}>
              {k && <i className="mark">{MARK[k]}</i>}
              {w}
            </button>
          )
        })}
      </div>

      {canClue && (
        <form
          className="row clueform"
          onSubmit={(e) => {
            e.preventDefault()
            send({ type: 'clue', word, count })
            setWord('')
            setCount(1)
          }}
        >
          <input placeholder={t.clueWord} value={word} maxLength={20} onChange={(e) => setWord(e.target.value)} />
          <select value={count} onChange={(e) => setCount(+e.target.value)}>
            {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
          <button className="primary" disabled={!word.trim()}>
            {t.give}
          </button>
        </form>
      )}
      {canGuess && (
        <div className="row">
          <button onClick={() => send({ type: 'pass' })}>{t.pass}</button>
        </div>
      )}
      {s.players.some((p) => p.spectator && !p.team) && (
        <div className="idle">
          {t.watching}:{' '}
          {s.players.filter((p) => p.spectator && !p.team).map((p) => <Person key={p.id} p={p} me={me} t={t} />)}
        </div>
      )}
      {!over && self && !self.team && !self.spectator && (
        <div className="row">
          {(['A', 'B'] as Team[]).map((team) => (
            <button key={team} onClick={() => send({ type: 'seat', team, role: 'scout' })}>
              {teamName(t, team)} · {t.joinLate}
            </button>
          ))}
          <button title={t.watchNote} onClick={() => send({ type: 'watch' })}>
            {t.watch}
          </button>
        </div>
      )}
      {self?.host && (
        <div className="row">
          {over && (
            <button
              className="primary"
              onClick={() => {
                send({ type: 'lobby' })
                send({ type: 'start' })
              }}
            >
              {t.again}
            </button>
          )}
          <button className="ghost" onClick={() => send({ type: 'lobby' })}>
            {t.toLobby}
          </button>
        </div>
      )}

      <div className="legend">
        {(['A', 'B', 'N', 'X'] as Kind[]).map((k) => (
          <span key={k} className={'k' + k}>
            <i>{MARK[k]}</i> {t.legend[k]}
          </span>
        ))}
      </div>

      {s.log.length > 0 && (
        <section className="log">
          <h3>{t.log}</h3>
          {!over && !self?.spectator && s.players.some((p) => p.bot && p.role === 'guide') && <p className="hint small">{t.aiGuideHidden}</p>}
          <ul>
            {s.log
              .slice()
              .reverse()
              .map((l, i) => (
                <li key={s.log.length - i} className={'team' + l.team}>
                  <b>{l.name}</b>{' '}
                  {l.type === 'clue' ? (
                    <span className="clue">
                      {l.word} {l.count}
                    </span>
                  ) : l.type === 'guess' ? (
                    <span className={'k' + l.kind}>
                      → {l.word} {MARK[l.kind!]}
                    </span>
                  ) : (
                    t.passed
                  )}
                  {l.ai && (
                    <div className="ainote">
                      {l.ai.targets && l.ai.targets.length > 0 && (
                        <div>
                          {t.aiTargets}: {l.ai.targets.join(', ')}
                        </div>
                      )}
                      <div>{l.ai.reason}</div>
                      {l.ai.thinking && (
                        <details>
                          <summary>{t.aiThinking}</summary>
                          <p>{l.ai.thinking}</p>
                        </details>
                      )}
                    </div>
                  )}
                </li>
              ))}
          </ul>
        </section>
      )}
    </>
  )
}

/** Shrink long words so they stay on one line of a narrow card. */
function fit(w: string): string {
  const units = [...w].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e80 ? 1.7 : 1), 0)
  return `clamp(0.6rem, ${(17 / Math.max(units, 5)).toFixed(2)}vw, 1.25rem)`
}
