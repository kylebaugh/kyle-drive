import { useLayoutEffect, useRef } from 'react'

export interface MenuOption {
  label: string
  onSelect: () => void
  danger?: boolean
  disabled?: boolean
  opensDialog?: boolean
}

export function Menu({ x, y, label, options, trigger, onClose, align = 'left' }: {
  x: number
  y: number
  label: string
  options: MenuOption[]
  trigger: HTMLElement
  onClose: (restoreFocus: boolean) => void
  align?: 'left' | 'right'
}) {
  const menuRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const rect = menu.getBoundingClientRect()
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`
    menu.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus()

    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !menu?.contains(event.target) && !trigger.contains(event.target)) {
        onClose(false)
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose(true)
        return
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      const buttons = Array.from(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])
      if (buttons.length === 0) return
      event.preventDefault()
      const current = buttons.findIndex((button) => button === document.activeElement)
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
        event.key === 'ArrowDown' ? (current + 1) % buttons.length : (current - 1 + buttons.length) % buttons.length
      buttons[next]?.focus()
    }
    function onScroll(event: Event) {
      if (event.target instanceof Node && menu?.contains(event.target)) return
      onClose(false)
    }
    const onResize = () => onClose(false)
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [x, y, trigger, onClose])

  return (
    <div id="explorer-menu" className={`popup-menu menu-align-${align}`} ref={menuRef} role="menu" aria-label={label}
      style={{ left: x, top: y }}>
      {options.map((option) => (
        <button key={option.label} role="menuitem" type="button" disabled={option.disabled}
          className={option.danger ? 'menu-option danger-text' : 'menu-option'}
          onClick={() => {
            onClose(!option.opensDialog)
            option.onSelect()
          }}>
          {option.label}
        </button>
      ))}
    </div>
  )
}
