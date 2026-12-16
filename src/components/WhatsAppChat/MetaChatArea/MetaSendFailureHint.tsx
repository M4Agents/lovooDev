import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle } from 'lucide-react'
import { describeMetaSendFailure } from '../../../../api/lib/meta-whatsapp/metaOfficialSendFailure.js'

export const META_FAILURE_HINT_OPEN_MS = 300
export const META_FAILURE_HINT_CLOSE_MS = 160

type PointerKind = 'keyboard' | 'mouse' | 'touch'

interface PopoverPosition {
  top: number
  left: number
  placement: 'above' | 'below'
}

function prefersFineHover() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches
}

function placeNear(anchor: DOMRect, tip: DOMRect): PopoverPosition {
  const margin = 8
  const gap = 8
  const width = tip.width
  const height = tip.height
  let top = anchor.top - height - gap
  let placement: PopoverPosition['placement'] = 'above'
  if (top < margin) {
    top = anchor.bottom + gap
    placement = 'below'
  }
  if (top + height > window.innerHeight - margin) {
    top = Math.max(margin, window.innerHeight - height - margin)
  }
  let left = anchor.right - width
  if (left < margin) left = margin
  if (left + width > window.innerWidth - margin) {
    left = Math.max(margin, window.innerWidth - width - margin)
  }
  return { top, left, placement }
}

export function useMetaSendFailureHint(enabled: boolean, failureCode: number | null | undefined) {
  const tipId = useId()
  const reason = describeMetaSendFailure(enabled ? failureCode : null)
  const [open, setOpen] = useState(false)
  const [fineHover, setFineHover] = useState(prefersFineHover)
  const [position, setPosition] = useState<PopoverPosition | null>(null)
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)
  const openTimer = useRef<number | null>(null)
  const closeTimer = useRef<number | null>(null)
  const pointerKind = useRef<PointerKind>('keyboard')
  const openRef = useRef(false)
  const enabledRef = useRef(enabled)
  const fineRef = useRef(fineHover)
  openRef.current = open
  enabledRef.current = enabled
  fineRef.current = fineHover

  const clearTimer = useCallback((timer: { current: number | null }) => {
    if (timer.current == null) return
    window.clearTimeout(timer.current)
    timer.current = null
  }, [])

  const scheduleOpen = useCallback(() => {
    clearTimer(closeTimer)
    if (!enabledRef.current || !fineRef.current) return
    if (openRef.current || openTimer.current != null) return
    openTimer.current = window.setTimeout(() => {
      openTimer.current = null
      setOpen(true)
    }, META_FAILURE_HINT_OPEN_MS)
  }, [clearTimer])

  const scheduleClose = useCallback(() => {
    clearTimer(openTimer)
    if (!openRef.current || closeTimer.current != null) return
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null
      setOpen(false)
    }, META_FAILURE_HINT_CLOSE_MS)
  }, [clearTimer])

  useEffect(() => {
    if (!enabled) setOpen(false)
  }, [enabled])

  useEffect(() => {
    const onTab = (event: KeyboardEvent) => {
      if (event.key === 'Tab') pointerKind.current = 'keyboard'
    }
    document.addEventListener('keydown', onTab)
    return () => document.removeEventListener('keydown', onTab)
  }, [])

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(hover: hover) and (pointer: fine)')
    const apply = () => setFineHover(media.matches)
    apply()
    media.addEventListener?.('change', apply)
    return () => media.removeEventListener?.('change', apply)
  }, [])

  useEffect(() => () => {
    clearTimer(openTimer)
    clearTimer(closeTimer)
  }, [clearTimer])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (anchorRef.current?.contains(target)) return
      if (popRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    const onScroll = () => setOpen(false)
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open])

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null)
      return
    }
    const place = () => {
      const anchor = anchorRef.current?.getBoundingClientRect()
      const tip = popRef.current?.getBoundingClientRect()
      if (!anchor || !tip || tip.width === 0) return
      setPosition(placeNear(anchor, tip))
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open, reason.title, reason.code])

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    pointerKind.current = event.pointerType === 'touch' ? 'touch' : 'mouse'
  }

  const onFocus = () => {
    if (pointerKind.current !== 'keyboard') return
    clearTimer(closeTimer)
    setOpen(true)
  }

  const onBlur = (event: FocusEvent<HTMLButtonElement>) => {
    const next = event.relatedTarget
    if (next instanceof Node && popRef.current?.contains(next)) return
    setOpen(false)
  }

  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    if (pointerKind.current === 'touch' || !fineRef.current) {
      setOpen((current) => !current)
      return
    }
    setOpen(true)
  }

  const buttonProps = enabled
    ? {
      className: 'inline-flex items-center rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white',
      'aria-label': reason.title,
      'aria-expanded': open,
      'aria-describedby': open ? tipId : undefined,
      onMouseEnter: scheduleOpen,
      onPointerDown,
      onFocus,
      onBlur,
      onClick,
    }
    : null

  const popover = enabled && open
    ? createPortal(
      <div
        ref={popRef}
        id={tipId}
        role="tooltip"
        data-testid="meta-send-failure-hint"
        onMouseEnter={scheduleOpen}
        onMouseLeave={scheduleClose}
        className="fixed z-[80] w-[min(18rem,calc(100vw-1rem))] rounded-xl border border-slate-200 bg-white p-3 text-left text-slate-800 shadow-lg shadow-slate-900/10"
        style={{
          top: position?.top ?? 0,
          left: position?.left ?? 0,
          visibility: position ? 'visible' : 'hidden',
        }}
      >
        <div
          aria-hidden="true"
          className={position?.placement === 'below'
            ? 'absolute inset-x-0 bottom-full h-3'
            : 'absolute inset-x-0 top-full h-3'}
        />
        <div className="flex items-start gap-2">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
          <p className="text-sm font-semibold leading-snug text-slate-900">{reason.title}</p>
        </div>
        <p className="mt-1.5 text-sm leading-snug text-slate-600">{reason.description}</p>
        <p className="mt-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Como resolver</p>
        <p className="mt-1 text-sm leading-snug text-slate-700">{reason.action}</p>
        {reason.code != null && (
          <p className="mt-2 text-[11px] leading-none text-slate-400">Código do erro {reason.code}</p>
        )}
      </div>,
      document.body,
    )
    : null

  return {
    anchorRef,
    bubbleHandlers: enabled
      ? { onMouseEnter: scheduleOpen, onMouseLeave: scheduleClose }
      : {},
    buttonProps,
    popover,
  }
}
