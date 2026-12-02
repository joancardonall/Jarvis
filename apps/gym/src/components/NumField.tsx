import { useState } from 'react'
import { fmtKg } from '../lib/format'

/** Numeric input that keeps the user's raw text while typing ("22." stays "22.") and saves parsed numbers. */
export function NumField({
  value,
  placeholder,
  onCommit,
  decimal = false,
  className,
  label,
}: {
  value?: number
  placeholder?: number
  onCommit: (v: number | undefined) => void
  decimal?: boolean
  className: string
  label: string
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const shown = draft ?? (value === undefined ? '' : fmtKg(value))
  return (
    <input
      type="text"
      inputMode={decimal ? 'decimal' : 'numeric'}
      maxLength={8}
      aria-label={label}
      value={shown}
      placeholder={placeholder === undefined ? '' : fmtKg(placeholder)}
      onFocus={(e) => {
        setDraft(shown)
        e.target.select()
      }}
      onBlur={() => setDraft(null)}
      onChange={(e) => {
        const text = e.target.value.replace(',', '.')
        if (!/^\d*\.?\d*$/.test(text)) return
        setDraft(text)
        const n = parseFloat(text)
        onCommit(text === '' || Number.isNaN(n) ? undefined : decimal ? n : Math.round(n))
      }}
      className={`${className} w-full min-w-0 text-center text-text outline-none placeholder:text-[#3d434a] focus:outline-2 focus:outline-accent`}
    />
  )
}
