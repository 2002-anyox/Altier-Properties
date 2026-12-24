/**
 * What somebody was using, in the words they would use for it.
 *
 * Browsers describe themselves by pretending to be each other: Edge and
 * Opera both say Chrome, and Chrome says Safari. So the narrower names
 * are looked for first.
 */
const BROWSERS: Array<[RegExp, string]> = [
  [/Edg(e|A|iOS)?\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/SamsungBrowser\//, 'Samsung Internet'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Safari\//, 'Safari'],
]

const SYSTEMS: Array<[RegExp, string]> = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android.*Mobile/, 'Android phone'],
  [/Android/, 'Android tablet'],
  [/Windows/, 'Windows'],
  [/Macintosh/, 'Mac'],
  [/CrOS/, 'Chromebook'],
  [/Linux/, 'Linux'],
]

const first = (list: Array<[RegExp, string]>, agent: string) =>
  list.find(([pattern]) => pattern.test(agent))?.[1]

export function deviceName(agent: string | null) {
  const browser = first(BROWSERS, agent ?? '')
  const system = first(SYSTEMS, agent ?? '')
  if (browser && system) return `${browser} on ${system}`
  return browser ?? system ?? 'Unknown device'
}

/** Whether to draw it as something held in the hand. */
export const isHandheld = (agent: string | null) => /iPhone|iPad|Android/.test(agent ?? '')
