/**
 * Where a customer or visitor writes to Altier.
 *
 * Set at build time (VITE_CONTACT_EMAIL) and empty until it is, so the
 * product never prints an address nobody has confirmed they read. Every
 * place that uses it has words for when there is none.
 */
export const CONTACT_EMAIL: string = import.meta.env?.VITE_CONTACT_EMAIL ?? ''
