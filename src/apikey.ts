// The host's Anthropic API key for AI players. Kept only in this browser's localStorage.
const KEY = 'byeolitgi-apikey'

export const getApiKey = () => localStorage.getItem(KEY) || ''
export const setApiKey = (k: string) => (k.trim() ? localStorage.setItem(KEY, k.trim()) : localStorage.removeItem(KEY))
