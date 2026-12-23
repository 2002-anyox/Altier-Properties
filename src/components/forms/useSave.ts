import { useState } from 'react'
import { useStore } from '../../lib/store.js'

/** `save`, with whether it is still going, for the button that called it. */
export function useSave() {
  const { save } = useStore()
  const [busy, setBusy] = useState(false)
  const run: typeof save = async (call, done, key) => {
    setBusy(true)
    try { return await save(call, done, key) } finally { setBusy(false) }
  }
  return { busy, run }
}
