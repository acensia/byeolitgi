// The host's AI settings. Kept only in this browser's localStorage.
const KEY = 'byeolitgi-apikey'
const ENGINE = 'byeolitgi-engine'
const BRIDGE = 'byeolitgi-bridge'

/** 'api' = Anthropic API with the host's key; 'cli' = the Claude CLI on the host's machine, via bridge/server.mjs. */
export type Engine = 'api' | 'cli'
export const DEFAULT_BRIDGE = 'http://localhost:8765'

export const getApiKey = () => localStorage.getItem(KEY) || ''
export const setApiKey = (k: string) => (k.trim() ? localStorage.setItem(KEY, k.trim()) : localStorage.removeItem(KEY))
export const getEngine = (): Engine => (localStorage.getItem(ENGINE) === 'cli' ? 'cli' : 'api')
export const setEngine = (e: Engine) => localStorage.setItem(ENGINE, e)
export const getBridge = () => localStorage.getItem(BRIDGE) || DEFAULT_BRIDGE
export const setBridge = (u: string) => (u.trim() ? localStorage.setItem(BRIDGE, u.trim().replace(/\/+$/, '')) : localStorage.removeItem(BRIDGE))

export async function bridgeOk(): Promise<boolean> {
  try {
    const r = await fetch(getBridge() + '/health', { signal: AbortSignal.timeout(3000) })
    return r.ok
  } catch {
    return false
  }
}
