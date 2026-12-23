import React, { useEffect, useId, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Link } from 'react-router-dom'
import clsx from 'clsx'
import { Check, ChevronDown, Eye, EyeOff, Search, X } from 'lucide-react'
import { drawerVariants, popVariants, spring, swift } from '../../lib/motion.js'
import { acceptable, clampNumber, commitNumber, groupDigits, readNumber } from '../../lib/numeric.js'
import { t } from '../../lib/strings.js'
import type { InvoiceStatus, MaintenancePriority, MaintenanceStatus, PropertyStatus } from '../../lib/types.js'

export const cx = clsx

/* ------------------------------ Button ----------------------------- */
type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'gold' | 'danger'
  size?: 'sm' | 'md' | 'lg'
  icon?: React.ReactNode
  trailing?: React.ReactNode
  block?: boolean
}

const BUTTON_BASE =
  'relative inline-flex items-center justify-center gap-2 font-medium rounded-xl transition-[background-color,color,box-shadow,transform] duration-200 ease-swift select-none disabled:opacity-45 disabled:pointer-events-none active:scale-[0.985] whitespace-nowrap'

const BUTTON_VARIANTS: Record<NonNullable<ButtonProps['variant']>, string> = {
  primary: 'bg-navy-900 text-[rgb(var(--c-text-onrail))] hover:bg-navy-800 shadow-card dark:bg-gold dark:text-navy-950 dark:hover:bg-gold-strong',
  secondary: 'bg-surface-card text-ink border border-line hover:border-line-strong hover:bg-surface-raised',
  ghost: 'text-ink-secondary hover:text-ink hover:bg-surface-inset',
  gold: 'bg-gold text-white hover:bg-gold-strong shadow-card dark:text-navy-950',
  danger: 'bg-status-critical text-white hover:brightness-95',
}

/* Every size steps up on a phone: 32px is comfortable beside a pointer
   and too small beside a thumb, and Apple asks for 44. */
const BUTTON_SIZES = {
  sm: 'h-10 sm:h-8 px-3 text-[13px]',
  md: 'h-11 sm:h-10 px-4 text-sm',
  lg: 'h-12 px-6 text-[15px]',
}

export function Button({ variant = 'secondary', size = 'md', icon, trailing, block, className, children, ...rest }: ButtonProps) {
  return (
    <button type="button" className={cx(BUTTON_BASE, BUTTON_VARIANTS[variant], BUTTON_SIZES[size], block && 'w-full', className)} {...rest}>
      {icon}
      {children}
      {trailing}
    </button>
  )
}

/**
 * A link that looks like a button. A `<button>` wrapped round an `<a>`
 * is two controls in one place: two tab stops, and a press that lands on
 * the padding does nothing at all.
 */
export function ButtonLink({
  to, variant = 'secondary', size = 'md', icon, trailing, block, className, children, onClick,
}: Pick<ButtonProps, 'variant' | 'size' | 'icon' | 'trailing' | 'block' | 'className' | 'children'> & {
  to: string; onClick?: () => void
}) {
  return (
    <Link to={to} onClick={onClick} className={cx(BUTTON_BASE, BUTTON_VARIANTS[variant], BUTTON_SIZES[size], block && 'w-full', className)}>
      {icon}
      {children}
      {trailing}
    </Link>
  )
}

/**
 * Makes a table row openable by whoever is not holding a mouse: it takes
 * focus, and Enter or Space opens it. Presses on a control inside the row
 * are that control's, not the row's.
 */
export const pressable = (open: () => void, label: string) => ({
  tabIndex: 0,
  'aria-label': label,
  onClick: (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('a, button, input, select')) return
    open()
  },
  onKeyDown: (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
    e.preventDefault()
    open()
  },
})

export function IconButton({
  label, className, children, ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      aria-label={label}
      title={label}
      className={cx(
        /* 44px under a finger, 36px under a pointer. The glyph does not
           change size — only the area around it that counts as a press —
           so a toolbar stays a toolbar and a thumb still lands. */
        'inline-flex h-11 w-11 sm:h-9 sm:w-9 items-center justify-center rounded-xl text-ink-secondary transition-colors duration-200 hover:bg-surface-inset hover:text-ink',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  )
}

/* ------------------------------- Card ------------------------------ */
export function Card({ className, children, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cx('card', className)} {...rest}>
      {children}
    </div>
  )
}

export function CardHeader({
  title, subtitle, action, className,
}: { title: React.ReactNode; subtitle?: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cx('flex items-start justify-between gap-4 px-5 pt-5 sm:px-6 sm:pt-6', className)}>
      <div className="min-w-0">
        <h3 className="text-[15px] font-semibold leading-tight text-ink">{title}</h3>
        {subtitle && <p className="mt-1 text-[13px] leading-snug text-ink-muted">{subtitle}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  )
}

/* ------------------------------ Badges ----------------------------- */
export const PROPERTY_STATUS_META: Record<PropertyStatus, { label: string; dot: string; chip: string }> = {
  available: { label: 'Available', dot: 'bg-status-good', chip: 'bg-status-good-soft text-status-good-ink' },
  occupied: { label: 'Occupied', dot: 'bg-status-info', chip: 'bg-status-info-soft text-status-info-ink' },
  reserved: { label: 'Reserved', dot: 'bg-gold', chip: 'bg-gold-soft text-gold-ink' },
  maintenance: { label: 'Under maintenance', dot: 'bg-status-serious', chip: 'bg-status-serious-soft text-status-serious-ink' },
  inactive: { label: 'Inactive', dot: 'bg-ink-muted', chip: 'bg-surface-inset text-ink-muted' },
}

export const INVOICE_STATUS_META: Record<InvoiceStatus, { label: string; chip: string }> = {
  paid: { label: 'Paid', chip: 'bg-status-good-soft text-status-good-ink' },
  pending: { label: 'Pending', chip: 'bg-gold-soft text-gold-ink' },
  overdue: { label: 'Overdue', chip: 'bg-status-critical-soft text-status-critical-ink' },
  upcoming: { label: 'Upcoming', chip: 'bg-status-info-soft text-status-info-ink' },
  partial: { label: 'Part paid', chip: 'bg-status-serious-soft text-status-serious-ink' },
}

export const PRIORITY_META: Record<MaintenancePriority, { label: string; chip: string }> = {
  urgent: { label: 'Urgent', chip: 'bg-status-critical-soft text-status-critical-ink' },
  high: { label: 'High', chip: 'bg-status-serious-soft text-status-serious-ink' },
  medium: { label: 'Medium', chip: 'bg-gold-soft text-gold-ink' },
  low: { label: 'Low', chip: 'bg-surface-inset text-ink-secondary' },
}

export const MAINTENANCE_STATUS_META: Record<MaintenanceStatus, { label: string; chip: string }> = {
  reported: { label: 'Reported', chip: 'bg-surface-inset text-ink-secondary' },
  scheduled: { label: 'Scheduled', chip: 'bg-status-info-soft text-status-info-ink' },
  in_progress: { label: 'In progress', chip: 'bg-gold-soft text-gold-ink' },
  awaiting_parts: { label: 'Awaiting parts', chip: 'bg-status-serious-soft text-status-serious-ink' },
  completed: { label: 'Completed', chip: 'bg-status-good-soft text-status-good-ink' },
}

export function Chip({ className, children, dot }: { className?: string; children: React.ReactNode; dot?: string }) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-semibold leading-none tracking-[0.01em]',
        className,
      )}
    >
      {dot && <span className={cx('h-1.5 w-1.5 rounded-full', dot)} aria-hidden />}
      {children}
    </span>
  )
}

/** Status wording follows the interface language; the English label in
 *  PROPERTY_STATUS_META is the fallback. */
export const statusLabel = (status: PropertyStatus) => t(`status.${status}`)

/** `onImage` swaps to a legible dark pill for use over photography. */
export const StatusChip = ({ status, onImage }: { status: PropertyStatus; onImage?: boolean }) => {
  const m = PROPERTY_STATUS_META[status]
  return (
    <Chip className={onImage ? 'bg-navy-950/75 text-white ring-1 ring-white/15 backdrop-blur-sm' : m.chip} dot={m.dot}>
      {statusLabel(status)}
    </Chip>
  )
}

export const InvoiceChip = ({ status }: { status: InvoiceStatus }) => (
  <Chip className={INVOICE_STATUS_META[status].chip}>{INVOICE_STATUS_META[status].label}</Chip>
)

export const PriorityChip = ({ priority }: { priority: MaintenancePriority }) => (
  <Chip className={PRIORITY_META[priority].chip}>{PRIORITY_META[priority].label}</Chip>
)

export const MaintenanceChip = ({ status }: { status: MaintenanceStatus }) => (
  <Chip className={MAINTENANCE_STATUS_META[status].chip}>{MAINTENANCE_STATUS_META[status].label}</Chip>
)

/* ------------------------------ Inputs ----------------------------- */
export function Field({
  label, hint, error, children, className, id, action,
}: {
  label: string; hint?: string; error?: string
  children: React.ReactNode; className?: string; id?: string
  /** Sits opposite the label — a "Forgot password?" and little else. */
  action?: React.ReactNode
}) {
  /* The message belongs to the control, so whatever reads the control
     aloud reads the message with it. */
  const made = useId()
  const messageId = `${id ?? made}-message`
  const control = React.isValidElement<Record<string, unknown>>(children) && (error || hint)
    ? React.cloneElement(children, {
      'aria-describedby': messageId, ...(error ? { 'aria-invalid': true } : {}),
    })
    : children
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-[12.5px] font-medium text-ink-secondary">{label}</label>
        {action}
      </div>
      {control}
      {/* An error replaces the hint: two lines of small text under one
          field is where people stop reading either. */}
      {error
        ? <p id={messageId} role="alert" className="text-[11.5px] text-status-critical-ink">{error}</p>
        : hint && <p id={messageId} className="text-[11.5px] text-ink-muted">{hint}</p>}
    </div>
  )
}

/* text-base below sm, text-sm above: iOS zooms the whole page when a
   focused input is under 16px, which shoves the form off-screen mid-typing. */
const CONTROL =
  /* `line-control`, not `line`: the edge is the only thing that says
     where the field is — its fill is within 1.1:1 of the card behind it —
     so it is a control boundary and owes 3:1. The hairline that separates
     two cards owes nothing and stays `line`. */
  'h-10 w-full rounded-xl border border-line-control bg-surface-card px-3 text-base sm:text-sm text-ink placeholder:text-ink-muted transition-colors duration-200 hover:border-gold focus:border-gold focus:outline-none'

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...rest }, ref) => <input ref={ref} className={cx(CONTROL, className)} {...rest} />,
)
Input.displayName = 'Input'

/**
 * A number field you can actually empty.
 *
 * A plain `<input type="number">` bound to a number has a trap in it: the
 * moment the box is cleared, `Number('')` is 0, a `Math.max` floor snaps
 * it back to the minimum, and the digit reappears under the cursor. The
 * only way left to change a 3 into a 12 is to type in front of it.
 *
 * So the text being typed lives here, as text, and is only turned back
 * into a number for the caller. It is squared up against the bounds when
 * the field is left, not on every keystroke — which is what lets somebody
 * clear it, think, and type something else.
 */
export function NumberInput({
  value, onChange, min, max, step = 1, stepper, suffix, money, className, id, ...rest
}: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'min' | 'max' | 'step' | 'type'> & {
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  /** Adds − / + buttons. Worth it for small counts on a phone. */
  stepper?: boolean
  /** A unit shown inside the field, e.g. "months".  */
  suffix?: string
  /**
   * Holds money, so a '.' or ',' is grouping rather than a decimal point,
   * and the committed figure is shown grouped. Shillings have no subunit
   * anybody uses; a separator here is somebody reading a written figure.
   */
  money?: boolean
}) {
  const [text, setText] = useState(() => (money ? groupDigits(value) : String(value)))
  const [editing, setEditing] = useState(false)

  /* While somebody is typing, what they have typed is the truth. Once they
     leave, the record is — including a correction the caller made. */
  useEffect(() => { if (!editing) setText(money ? groupDigits(value) : String(value)) }, [value, editing, money])

  const bounds = { min, max }

  const commit = () => {
    setEditing(false)
    const next = commitNumber(text, bounds, money)
    setText(money ? groupDigits(next) : String(next))
    if (next !== value) onChange(next)
  }

  const nudge = (by: number) => {
    const next = clampNumber((readNumber(text, money) ?? min ?? 0) + by, bounds)
    setText(money ? groupDigits(next) : String(next))
    onChange(next)
  }

  return (
    <div className="relative flex items-stretch">
      {stepper && (
        <button
          type="button"
          aria-label="Decrease"
          onClick={() => nudge(-step)}
          disabled={min !== undefined && value <= min}
          className="h-10 w-10 shrink-0 rounded-l-xl border border-r-0 border-line-control text-ink-secondary transition-colors hover:bg-surface-inset hover:text-ink disabled:opacity-40"
        >
          −
        </button>
      )}
      <input
        id={id}
        type="text"
        inputMode="decimal"
        value={text}
        onFocus={(e) => { setEditing(true); e.currentTarget.select() }}
        onChange={(e) => {
          const raw = e.target.value
          if (!acceptable(raw, money)) return
          setText(raw)
          /* Reported unclamped so a half-typed "1" on the way to "12" is not
             pulled up to the floor under the cursor. commit() squares it up. */
          const parsed = readNumber(raw, money)
          if (parsed !== null) onChange(parsed)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { commit(); return }
          if (e.key === 'ArrowUp') { e.preventDefault(); nudge(step) }
          if (e.key === 'ArrowDown') { e.preventDefault(); nudge(-step) }
        }}
        className={cx(
          CONTROL,
          'tnum',
          stepper && 'rounded-none text-center',
          suffix && 'pr-16',
          className,
        )}
        {...rest}
      />
      {suffix && !stepper && (
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-ink-muted">
          {suffix}
        </span>
      )}
      {stepper && (
        <button
          type="button"
          aria-label="Increase"
          onClick={() => nudge(step)}
          disabled={max !== undefined && value >= max}
          className="h-10 w-10 shrink-0 rounded-r-xl border border-l-0 border-line-control text-ink-secondary transition-colors hover:bg-surface-inset hover:text-ink disabled:opacity-40"
        >
          +
        </button>
      )}
    </div>
  )
}

/**
 * A password box you can read back.
 *
 * Masking was never much of a security measure — it stops nobody reading
 * over your shoulder for more than the last character — and it reliably
 * costs logins, because somebody who cannot check what they typed either
 * gives up or picks something simpler next time. So: masked by default,
 * with a control to reveal it.
 *
 * The accessible name stays "Show password" and the *state* moves, on
 * aria-pressed. Screen readers handle a changing state well and a
 * changing name badly — several will keep announcing the old name, or
 * pair the new name with the stale state.
 *
 * Caps Lock earns its warning here too. Every desktop OS shows one in its
 * own password fields and browsers mostly do not, so this is the last
 * place it can come from.
 */
export function PasswordField({
  id, value, onChange, autoComplete, autoFocus, describedBy, invalid, placeholder,
}: {
  id: string
  value: string
  onChange: (value: string) => void
  autoComplete: 'current-password' | 'new-password'
  autoFocus?: boolean
  describedBy?: string
  invalid?: boolean
  placeholder?: string
}) {
  const [shown, setShown] = useState(false)
  const [caps, setCaps] = useState(false)

  /* Read off any key event the field sees, including the one that turns
     Caps Lock on, so the warning appears on the keystroke rather than the
     one after it. */
  const readCaps = (e: React.KeyboardEvent<HTMLInputElement>) => {
    try { setCaps(e.getModifierState('CapsLock')) } catch { /* not all engines */ }
  }

  const capsId = `${id}-caps`
  const described = [describedBy, caps ? capsId : null].filter(Boolean).join(' ') || undefined

  return (
    <div>
      <div className="relative">
        <input
          id={id}
          name={id}
          /* Never autocomplete="off" here: it is ignored by browsers on
             password fields anyway, and defeating a password manager is a
             WCAG 2.2 failure under Accessible Authentication. */
          autoComplete={autoComplete}
          type={shown ? 'text' : 'password'}
          value={value}
          autoFocus={autoFocus}
          placeholder={placeholder}
          aria-invalid={invalid || undefined}
          aria-describedby={described}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={readCaps}
          onKeyUp={readCaps}
          onBlur={() => setCaps(false)}
          className={cx(CONTROL, 'pr-12')}
        />
        <button
          /* Buttons inside a form submit it by default; this one must not. */
          type="button"
          onClick={() => setShown((v) => !v)}
          aria-pressed={shown}
          aria-controls={id}
          /* A 44px square: the WCAG 2.2 floor is 24, but this is the one
             control on the page most often fingered on a phone. */
          className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-lg text-ink-muted transition-colors hover:text-ink"
        >
          {shown ? <EyeOff size={17} aria-hidden /> : <Eye size={17} aria-hidden />}
          <span className="sr-only">Show password</span>
        </button>
      </div>

      {/* Polite, so it waits its turn rather than cutting across whatever
          the screen reader is saying about the field itself. */}
      <p
        id={capsId}
        aria-live="polite"
        className={cx(
          'mt-1.5 flex items-center gap-1.5 text-[11.5px] text-status-serious-ink',
          !caps && 'sr-only',
        )}
      >
        {caps ? 'Caps Lock is on.' : ''}
      </p>
    </div>
  )
}

export function Textarea({ className, ...rest }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cx(CONTROL, 'h-auto min-h-[88px] py-2.5 leading-relaxed', className)} {...rest} />
}

export function Select({
  className, children, ...rest
}: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className="relative">
      <select className={cx(CONTROL, 'appearance-none pr-9', className)} {...rest}>
        {children}
      </select>
      <ChevronDown size={15} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-muted" aria-hidden />
    </div>
  )
}

export function SearchInput({
  value, onChange, placeholder = 'Search…', className, shortcut,
}: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string; shortcut?: string }) {
  const id = useId()
  return (
    <div className={cx('relative', className)}>
      <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted" aria-hidden />
      <label htmlFor={id} className="sr-only">{placeholder}</label>
      <input
        id={id}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={cx(CONTROL, 'pl-9', shortcut && 'pr-12')}
      />
      {shortcut && (
        <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded-md border border-line bg-surface-inset px-1.5 py-0.5 text-[11px] font-medium text-ink-muted sm:block">
          {shortcut}
        </kbd>
      )}
    </div>
  )
}

export function Toggle({
  checked, onChange, label,
}: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cx(
        /* 24px tall is the WCAG 2.2 floor and no more than that, so the
           touch target is extended past the track rather than the track
           being fattened — the switch keeps its proportions and the
           finger gets its 44px. */
        'relative h-6 w-11 shrink-0 rounded-full border transition-colors duration-300 ease-premium',
        'after:absolute after:-inset-y-2.5 after:inset-x-0 after:content-[\'\']',
        checked ? 'border-transparent bg-gold' : 'border-line-control bg-surface-inset',
      )}
    >
      <motion.span
        layout
        transition={spring}
        className="absolute top-1/2 h-4.5 w-4.5 -translate-y-1/2 rounded-full bg-white shadow-sm"
        style={{ height: 18, width: 18, left: checked ? 24 : 3 }}
      />
    </button>
  )
}

/* -------------------------- SegmentedControl ------------------------ */
export function SegmentedControl<T extends string>({
  value, onChange, options, size = 'md', className, ariaLabel,
}: {
  value: T
  onChange: (v: T) => void
  options: Array<{ value: T; label: React.ReactNode; count?: number }>
  size?: 'sm' | 'md'
  className?: string
  ariaLabel: string
}) {
  const groupId = useId()
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cx('scroll-x inline-flex max-w-full items-center gap-0.5 rounded-xl border border-line bg-surface-inset p-1', className)}
    >
      {options.map((o) => {
        const active = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={cx(
              'relative shrink-0 whitespace-nowrap rounded-lg font-medium transition-colors duration-200',
              size === 'sm' ? 'px-2.5 py-1 text-[12.5px]' : 'px-3.5 py-1.5 text-[13px]',
              active ? 'text-ink' : 'text-ink-muted hover:text-ink-secondary',
            )}
          >
            {active && (
              <motion.span
                layoutId={`seg-${groupId}`}
                transition={spring}
                className="absolute inset-0 rounded-lg bg-surface-card shadow-sm ring-1 ring-[rgb(var(--c-border))]"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              {o.label}
              {o.count !== undefined && (
                <span className={cx('tnum text-[11px]', active ? 'text-ink-muted' : 'text-ink-muted/80')}>{o.count}</span>
              )}
            </span>
          </button>
        )
      })}
    </div>
  )
}

/* -------------------------------- Tabs ------------------------------ */
export function Tabs<T extends string>({
  value, onChange, tabs, ariaLabel,
}: { value: T; onChange: (v: T) => void; tabs: Array<{ value: T; label: string; count?: number }>; ariaLabel: string }) {
  const groupId = useId()
  /* One stop for Tab, then the arrows: how every other tab strip works. */
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex((x) => x.value === value)
    const to = e.key === 'ArrowRight' ? at + 1 : e.key === 'ArrowLeft' ? at - 1
      : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null
    if (to === null) return
    e.preventDefault()
    const next = (to + tabs.length) % tabs.length
    onChange(tabs[next]!.value)
    ;(e.currentTarget.children[next] as HTMLElement | undefined)?.focus()
  }
  return (
    <div role="tablist" aria-label={ariaLabel} onKeyDown={onKeyDown} className="scroll-x -mb-px flex items-end gap-1 border-b border-line">
      {tabs.map((t) => {
        const active = t.value === value
        return (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(t.value)}
            className={cx(
              'relative whitespace-nowrap px-3.5 pb-3 pt-2 text-[13.5px] font-medium transition-colors duration-200',
              active ? 'text-ink' : 'text-ink-muted hover:text-ink-secondary',
            )}
          >
            <span className="inline-flex items-center gap-1.5">
              {t.label}
              {t.count !== undefined && (
                <span className="tnum rounded-full bg-surface-inset px-1.5 py-0.5 text-[11px] text-ink-muted">{t.count}</span>
              )}
            </span>
            {active && (
              <motion.span layoutId={`tab-${groupId}`} transition={spring} className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-gold" />
            )}
          </button>
        )
      })}
    </div>
  )
}

/* ------------------------------- Modal ------------------------------ */
export function Modal({
  open, onClose, title, subtitle, children, footer, size = 'md',
}: {
  open: boolean
  onClose: () => void
  title: string
  subtitle?: string
  children: React.ReactNode
  footer?: React.ReactNode
  size?: 'sm' | 'md' | 'lg'
}) {
  const panel = useDialog(open, onClose)
  const widths = { sm: 'max-w-md', md: 'max-w-xl', lg: 'max-w-3xl' }
  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center p-0 sm:items-center sm:p-6">
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={swift}
            onClick={onClose}
            className="absolute inset-0 bg-navy-950/50 backdrop-blur-[3px]"
          />
          <motion.div
            ref={panel} tabIndex={-1}
            role="dialog" aria-modal="true" aria-label={title}
            variants={popVariants} initial="initial" animate="animate" exit="exit"
            className={cx('relative w-full overflow-hidden rounded-t-3xl border border-line bg-surface-card shadow-lift outline-none sm:rounded-2xl', widths[size])}
          >
            <div className="flex items-start justify-between gap-4 border-b border-line px-6 py-5">
              <div>
                <h2 className="font-display text-lg font-semibold text-ink">{title}</h2>
                {subtitle && <p className="mt-1 text-[13px] text-ink-muted">{subtitle}</p>}
              </div>
              <IconButton label="Close" onClick={onClose}><X size={17} /></IconButton>
            </div>
            <div className="max-h-[64vh] overflow-y-auto px-6 py-5">{children}</div>
            {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line bg-surface-inset/60 px-6 py-4">{footer}</div>}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  )
}

/* ------------------------------- Drawer ----------------------------- */
export function Drawer({
  open, onClose, title, subtitle, children, footer, width = 'max-w-lg',
}: {
  open: boolean
  onClose: () => void
  title: string
  subtitle?: React.ReactNode
  children: React.ReactNode
  footer?: React.ReactNode
  width?: string
}) {
  const panel = useDialog(open, onClose)
  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[70]">
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={swift}
            onClick={onClose} className="absolute inset-0 bg-navy-950/45 backdrop-blur-[3px]"
          />
          <motion.aside
            ref={panel} tabIndex={-1}
            role="dialog" aria-modal="true" aria-label={title}
            variants={drawerVariants} initial="initial" animate="animate" exit="exit"
            className={cx('absolute inset-y-0 right-0 flex w-full flex-col border-l border-line bg-surface-card shadow-lift outline-none', width)}
          >
            <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4 sm:px-6">
              <div className="min-w-0">
                <h2 className="truncate font-display text-lg font-semibold text-ink">{title}</h2>
                {subtitle && <div className="mt-1 text-[13px] text-ink-muted">{subtitle}</div>}
              </div>
              <IconButton label="Close panel" onClick={onClose}><X size={17} /></IconButton>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">{children}</div>
            {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line bg-surface-inset/60 px-5 py-4 sm:px-6">{footer}</div>}
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  )
}

/* ----------------------------- Empty state -------------------------- */
export function EmptyState({
  icon, title, body, action,
}: { icon: React.ReactNode; title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="relative mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-surface-inset text-ink-muted">
        <div className="absolute inset-x-3 -bottom-px h-px gold-rule" aria-hidden />
        {icon}
      </div>
      <h3 className="font-display text-base font-semibold text-ink">{title}</h3>
      <p className="mt-1.5 max-w-sm text-[13.5px] leading-relaxed text-ink-muted">{body}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  )
}

/* ------------------------------- Avatar ----------------------------- */
export function Avatar({ name, size = 36, tone = 'navy' }: { name: string; size?: number; tone?: 'navy' | 'gold' | 'soft' }) {
  const label = name
    .replace(/[^A-Za-z ]/g, '')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('')
  const tones = {
    navy: 'bg-navy-900 text-[rgb(var(--c-text-onrail))] dark:bg-navy-800',
    gold: 'bg-gold-soft text-gold-ink',
    soft: 'bg-surface-inset text-ink-secondary',
  }
  return (
    <span
      className={cx('inline-flex shrink-0 items-center justify-center rounded-full font-semibold', tones[tone])}
      /* The initials are a graphic — aria-hidden, because the name is
         always beside them — but they are still read by eye, so they keep
         the same 11px floor as everything else. */
      style={{ height: size, width: size, fontSize: Math.max(11, size * 0.34) }}
      aria-hidden
    >
      {label}
    </span>
  )
}

/* ------------------------------- Meter ------------------------------ */
export function Meter({
  value, max = 100, tone = 'gold', label, className,
}: { value: number; max?: number; tone?: 'gold' | 'good' | 'critical' | 'info'; label?: string; className?: string }) {
  const pctVal = Math.max(0, Math.min(100, (value / max) * 100))
  const fills = {
    gold: 'bg-gold',
    good: 'bg-status-good',
    critical: 'bg-status-critical',
    info: 'bg-status-info',
  }
  return (
    <div className={cx('h-1.5 w-full overflow-hidden rounded-full bg-surface-inset', className)} role="img" aria-label={label ?? `${Math.round(pctVal)}%`}>
      <motion.div
        className={cx('h-full rounded-full', fills[tone])}
        initial={{ width: 0 }}
        animate={{ width: `${pctVal}%` }}
        transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
      />
    </div>
  )
}

/* ------------------------------ Checkbox ---------------------------- */
export function Checkbox({
  checked, onChange, label,
}: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button" role="checkbox" aria-checked={checked} onClick={() => onChange(!checked)}
      className="inline-flex items-center gap-2.5 text-left text-[13.5px] text-ink-secondary transition-colors hover:text-ink"
    >
      <span
        className={cx(
          'flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-md border transition-all duration-200',
          checked ? 'border-gold bg-gold text-white' : 'border-line-control bg-surface-card',
        )}
      >
        <AnimatePresence>
          {checked && (
            <motion.span initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.4, opacity: 0 }} transition={{ duration: 0.14 }}>
              <Check size={12} strokeWidth={3} />
            </motion.span>
          )}
        </AnimatePresence>
      </span>
      {label}
    </button>
  )
}

/* ------------------------------ Toaster ----------------------------- */
export function Toaster({
  toasts, onDismiss,
}: { toasts: Array<{ id: number; title: string; body?: string; tone?: string }>; onDismiss: (id: number) => void }) {
  const tones: Record<string, string> = {
    default: 'border-line',
    success: 'border-[rgb(var(--c-status-good)/0.4)]',
    warning: 'border-[rgb(var(--c-status-serious)/0.4)]',
    critical: 'border-[rgb(var(--c-status-critical)/0.4)]',
  }
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[90] flex w-[min(360px,calc(100vw-2rem))] flex-col gap-2" aria-live="polite">
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout
            initial={{ opacity: 0, y: 16, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, x: 24, scale: 0.97 }}
            transition={spring}
            className={cx('pointer-events-auto rounded-2xl border bg-surface-raised px-4 py-3 shadow-lift', tones[t.tone ?? 'default'] ?? tones.default)}
          >
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-semibold text-ink">{t.title}</p>
                {t.body && <p className="mt-0.5 text-[12.5px] leading-snug text-ink-muted">{t.body}</p>}
              </div>
              <IconButton label="Dismiss" className="-mr-1.5 -mt-1 h-7 w-7" onClick={() => onDismiss(t.id)}>
                <X size={14} />
              </IconButton>
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}

/* ------------------------------- hooks ------------------------------ */
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]'

/** Dialogs on screen, innermost last: only that one answers the keyboard. */
const openDialogs: symbol[] = []

/**
 * What a dialog owes somebody on a keyboard: focus moves into it when it
 * opens, stays in it while it is up, and goes back to where it was when
 * it closes. Escape closes the one on top and not the one beneath.
 */
export function useDialog(open: boolean, onClose: () => void) {
  const panel = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useLockBody(open)
  useEffect(() => {
    if (!open) return
    const me = Symbol('dialog')
    openDialogs.push(me)
    const cameFrom = document.activeElement as HTMLElement | null
    const reachable = () => [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]
      .filter((el) => el.offsetParent !== null)
    if (!panel.current?.contains(document.activeElement)) {
      /* The first field if there is one, or the panel itself, so a form is
         ready to type in and a reading dialog is read from the top. */
      const field = panel.current?.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled]), textarea:not([disabled])')
      ;(field && window.matchMedia('(pointer: fine)').matches ? field : panel.current)?.focus({ preventScroll: true })
    }
    const onKey = (e: KeyboardEvent) => {
      if (openDialogs[openDialogs.length - 1] !== me) return
      if (e.key === 'Escape') { e.preventDefault(); close.current(); return }
      if (e.key !== 'Tab') return
      const all = reachable()
      if (!all.length) { e.preventDefault(); return }
      const first = all[0]!; const last = all[all.length - 1]!
      const at = document.activeElement
      if (!panel.current?.contains(at)) { e.preventDefault(); first.focus() }
      else if (e.shiftKey && (at === first || at === panel.current)) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus() }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      openDialogs.splice(openDialogs.indexOf(me), 1)
      if (cameFrom?.isConnected) cameFrom.focus({ preventScroll: true })
    }
  }, [open])
  return panel
}

export function useLockBody(active: boolean) {
  useEffect(() => {
    if (!active) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [active])
}

export function useEscape(active: boolean, fn: () => void) {
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') fn() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, fn])
}

/** Counts a number up on mount — used once per figure, never on every re-render. */
export function useCountUp(target: number, duration = 900) {
  const [value, setValue] = useState(0)
  const raf = useRef<number>()
  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduce) { setValue(target); return }
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration)
      const eased = 1 - Math.pow(1 - t, 3)
      setValue(target * eased)
      if (t < 1) raf.current = requestAnimationFrame(tick)
    }
    raf.current = requestAnimationFrame(tick)
    return () => { if (raf.current) cancelAnimationFrame(raf.current) }
  }, [target, duration])
  return value
}

/**
 * A long list, a screenful at a time. Everything can be reached: a list
 * that stops at sixty and says to narrow the filters is a list with
 * records nobody can open.
 */
export function usePages<T>(rows: T[], size = 50) {
  const [shown, setShown] = useState(size)
  const more = rows.length > shown ? (
    <div className="flex items-center justify-between gap-3 border-t border-line px-5 py-3 text-[12.5px] text-ink-muted sm:px-6">
      <span>Showing {shown} of {rows.length}</span>
      <Button size="sm" variant="secondary" onClick={() => setShown((n) => n + size)}>Show more</Button>
    </div>
  ) : null
  return { rows: rows.slice(0, shown), more }
}

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia?.(query).matches ?? false)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const handler = () => setMatches(mq.matches)
    handler()
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [query])
  return matches
}
