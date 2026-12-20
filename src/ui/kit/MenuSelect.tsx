import type { ReactNode } from 'react'
import { Button as AriaButton } from 'react-aria-components'
import { selectTriggerClass } from './Controls'
import { ChevronIcon } from './icons'
import { MenuPopover, MenuTrigger } from './Menu'

/**
 * A field that looks like `Select` but opens a Menu: for choices that mix options with actions (load, remove)
 * or nest (submenus). The caller fills it with `MenuItem` / `MenuSection` / `SubmenuTrigger`.
 */
export function MenuSelect({
  value,
  children,
  'aria-label': ariaLabel,
  isDisabled,
}: {
  /** What the field shows now. */
  value: ReactNode
  children: ReactNode
  'aria-label': string
  isDisabled?: boolean
}) {
  return (
    <MenuTrigger>
      <AriaButton aria-label={ariaLabel} isDisabled={isDisabled} className={selectTriggerClass()}>
        <span className="min-w-0 truncate">{value}</span>
        <ChevronIcon className="h-4 w-4 flex-none text-ink-muted" />
      </AriaButton>
      <MenuPopover aria-label={ariaLabel} placement="bottom start" menuClassName="min-w-[--trigger-width]">
        {children}
      </MenuPopover>
    </MenuTrigger>
  )
}
