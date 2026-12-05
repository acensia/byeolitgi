// AI players. Runs only in the host's browser, with the host's own Anthropic API key.
// Each move is one Claude call that sees exactly what a human in that seat would see.
import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { z } from 'zod'
import type { Action, AiNote, Player, State, Team } from './game'
import { getApiKey } from './apikey'

const MODEL = 'claude-opus-5-5'

/** Error codes shown to the host. */
export type AiError = 'ai-key' | 'ai-key-bad' | 'ai-rate' | 'ai-error'
export class AiFailure extends Error {
  constructor(public code: AiError) {
    super(code)
  }
}

const RULES = `You are a player in a team word-association board game.
Two guilds, Amber and Teal, share a table of 25 word cards. Each card secretly belongs to Amber, to Teal, is a neutral "drifting star", or is the single "black hole".
Each guild has a guide, who knows every card's owner, and scouts, who do not.
On its turn the guide gives a clue: exactly one word plus a number, the number being how many of their guild's cards the clue points to.
The scouts then pick cards one at a time, up to the number plus one. Picking their own guild's card lets them continue. A drifting star or the other guild's card ends the turn (and the other guild's card counts for the other guild). Picking the black hole loses the game at once.
The first guild to have all its cards picked wins.
Clue rules: one word, no spaces; it may not be a word still on the table, contain one, or be contained in one.`

const GuideMove = z.object({
  targets: z.array(z.string()).describe('The cards of your guild this clue is meant to point to'),
  clue: z.string().describe('The single clue word'),
  count: z.number().int().describe('How many cards the clue points to, 1-9'),
  reason: z.string().describe('One or two sentences explaining this choice to the other players, written in the language of the table words'),
})
const ScoutMove = z.object({
  action: z.enum(['pick', 'pass']),
  word: z.string().describe('The card to pick, copied exactly from the table; empty when passing'),
  reason: z.string().describe('One or two sentences explaining this choice to the other players, written in the language of the table words'),
})

const guild = (t: Team) => (t === 'A' ? 'Amber' : 'Teal')
const list = (w: string[]) => (w.length ? w.join(', ') : '(none)')

function history(s: State): string {
  if (!s.log.length) return '(nothing yet)'
  const kind = { A: 'Amber card', B: 'Teal card', N: 'drifting star', X: 'black hole' }
  return s.log
    .map((l) =>
      l.type === 'clue'
        ? `${guild(l.team)} guide's clue: "${l.word}" ${l.count}`
        : l.type === 'guess'
          ? `  ${guild(l.team)} picked "${l.word}": ${kind[l.kind!]}`
          : `  ${guild(l.team)} ended the turn`,
    )
    .join('\n')
}

function guidePrompt(s: State, me: Player, feedback: string): string {
  const of = (k: string) => s.words.filter((_, i) => !s.revealed[i] && s.key[i] === k)
  const mine = me.team!
  return `You are the ${guild(mine)} guide. The table's words are in ${s.lang === 'ko' ? 'Korean' : 'English'}; give your clue in that language.

Cards still on the table:
- Your guild's (${guild(mine)}): ${list(of(mine))}
- Other guild's: ${list(of(mine === 'A' ? 'B' : 'A'))}
- Drifting stars: ${list(of('N'))}
- Black hole: ${list(of('X'))}

Game so far:
${history(s)}

Give the clue that lets your scouts safely find the most of your cards. Stay well clear of the black hole, and prefer a smaller sure clue to a larger risky one.${feedback}`
}

function scoutPrompt(s: State, me: Player, mustPick: boolean, feedback: string): string {
  const open = s.words.filter((_, i) => !s.revealed[i])
  return `You are a ${guild(me.team!)} scout. You do not know which cards are whose.

Cards still on the table: ${list(open)}

Game so far:
${history(s)}

Your guide's current clue is "${s.clue!.word}" ${s.clue!.count}. You have ${s.guessesLeft} pick(s) left this turn. ${
    mustPick
      ? 'You must pick a card now.'
      : 'Pick the next card, or pass if no remaining card fits a clue well enough to be worth the risk. Earlier clues from your guide that were not fully used are still worth a pick.'
  }${feedback}`
}

async function ask<T extends z.ZodType>(apiKey: string, schema: T, prompt: string, effort: 'low' | 'medium') {
  // The key belongs to the host and never leaves their browser except to call Anthropic directly,
  // which is why direct browser access is switched on here.
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true })
  try {
    const res = await client.beta.messages.parse({
      model: MODEL,
      // If a safety classifier declines a request, the API re-runs it on a fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      max_tokens: 16000,
      system: RULES,
      // Ask for a readable summary of the thinking so it can be shown in the game log.
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort, format: zodOutputFormat(schema) },
      messages: [{ role: 'user', content: prompt }],
    })
    const out = res.stop_reason === 'refusal' ? null : (res.parsed_output as z.infer<T> | null)
    if (!out) return null
    const thinking = res.content
      .map((b) => (b.type === 'thinking' ? b.thinking : ''))
      .filter(Boolean)
      .join('\n\n')
    return { out, thinking: thinking || undefined }
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
      throw new AiFailure('ai-key-bad')
    if (e instanceof Anthropic.RateLimitError) throw new AiFailure('ai-rate')
    throw new AiFailure('ai-error')
  }
}

/**
 * Decide the bot's move. `view` must be the masked view for that bot (viewFor), so a scout
 * bot cannot see the key. `tryAction` checks a move against the rules without applying it.
 */
export async function decide(
  view: State,
  me: Player,
  tryAction: (a: Action) => string | null,
): Promise<{ action: Action; note?: AiNote }> {
  const apiKey = getApiKey()
  if (!apiKey) throw new AiFailure('ai-key')
  let feedback = ''

  if (me.role === 'guide') {
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await ask(apiKey, GuideMove, guidePrompt(view, me, feedback), 'medium')
      if (r) {
        const m = r.out
        const a: Action = { type: 'clue', word: m.clue.trim(), count: Math.min(9, Math.max(1, Math.round(m.count))) }
        const err = tryAction(a)
        if (!err) return { action: a, note: { reason: m.reason, targets: m.targets, thinking: r.thinking } }
        feedback = `\n\nYour previous clue "${m.clue}" was rejected (${err}). Remember the clue rules and give a different one.`
      }
    }
    // Last resort so the game cannot get stuck: a harmless placeholder clue.
    return { action: { type: 'clue', word: view.lang === 'ko' ? '글쎄' : 'hmm', count: 1 } }
  }

  const mustPick = view.guessesLeft === view.clue!.count + 1
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await ask(apiKey, ScoutMove, scoutPrompt(view, me, mustPick, feedback), 'low')
    if (r) {
      const m = r.out
      const note: AiNote = { reason: m.reason, thinking: r.thinking }
      if (m.action === 'pass' && !mustPick) return { action: { type: 'pass' }, note }
      const index = view.words.findIndex((w, i) => !view.revealed[i] && w.toLowerCase() === m.word.trim().toLowerCase())
      if (index >= 0) return { action: { type: 'guess', index }, note }
      feedback = `\n\n"${m.word}" is not a card on the table. Copy a word exactly from the list.`
    }
  }
  if (!mustPick) return { action: { type: 'pass' } }
  const open = view.words.map((_, i) => i).filter((i) => !view.revealed[i])
  return { action: { type: 'guess', index: open[Math.floor(Math.random() * open.length)] } }
}
