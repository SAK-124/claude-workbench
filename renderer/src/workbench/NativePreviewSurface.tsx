import { useEffect, useId, useRef, useState } from 'react'
import { getHostKind, host } from '../host-api'

interface NativePreviewSurfaceProps {
  url: string
  workspaceId: string
  surfaceId?: string
  reloadToken: number
  visible?: boolean
  onStatus?(status: 'loading' | 'ready' | 'fallback' | 'error', message?: string): void
  onWebviewLabel?(label: string | null): void
}

function safeLabel(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 80)
}

export function NativePreviewSurface({ url, workspaceId, surfaceId, reloadToken, visible = true, onStatus, onWebviewLabel }: Readonly<NativePreviewSurfaceProps>) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const childRef = useRef<import('@tauri-apps/api/webview').Webview | null>(null)
  const lifecycleRef = useRef<Promise<void>>(Promise.resolve())
  const syncPositionRef = useRef<(() => Promise<void>) | null>(null)
  const visibleRef = useRef(visible)
  const onStatusRef = useRef(onStatus)
  const onWebviewLabelRef = useRef(onWebviewLabel)
  const id = useId()
  const [fallback, setFallback] = useState(getHostKind() !== 'tauri')

  useEffect(() => { onStatusRef.current = onStatus }, [onStatus])
  useEffect(() => { onWebviewLabelRef.current = onWebviewLabel }, [onWebviewLabel])

  useEffect(() => {
    visibleRef.current = visible
    const child = childRef.current
    if (!child) return
    void (async () => {
      if (!visible) {
        await child.hide().catch(() => {})
        return
      }
      await syncPositionRef.current?.().catch(() => {})
      if (childRef.current === child && visibleRef.current) await child.show().catch(() => {})
    })()
  }, [visible])

  useEffect(() => {
    if (getHostKind() !== 'tauri' || !containerRef.current) {
      setFallback(true)
      onWebviewLabelRef.current?.(null)
      onStatusRef.current?.('fallback', 'Native preview is available in the desktop application.')
      return
    }
    let disposed = false
    let child: import('@tauri-apps/api/webview').Webview | null = null
    let resizeObserver: ResizeObserver | null = null
    let mutationObserver: MutationObserver | null = null
    let scheduled = 0
    let lastBounds = ''
    onStatusRef.current?.('loading')

    const position = async () => {
      scheduled = 0
      if (!child || disposed || !containerRef.current) return
      const rect = containerRef.current.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) return
      const bounds = [rect.left, rect.top, rect.width, rect.height].map(value => Math.round(value * 2) / 2).join(':')
      if (bounds === lastBounds) return
      lastBounds = bounds
      const { LogicalPosition, LogicalSize } = await import('@tauri-apps/api/dpi')
      await Promise.all([
        child.setPosition(new LogicalPosition(rect.left, rect.top)),
        child.setSize(new LogicalSize(rect.width, rect.height)),
      ])
    }
    const schedulePosition = () => {
      if (scheduled) return
      scheduled = requestAnimationFrame(() => { void position() })
    }
    syncPositionRef.current = position

    const launch = async () => {
      try {
        const [{ Webview }, { getCurrentWindow }, dataDirectory] = await Promise.all([
          import('@tauri-apps/api/webview'),
          import('@tauri-apps/api/window'),
          host.preview.profileDir(workspaceId),
        ])
        if (disposed || !containerRef.current) return
        const rect = containerRef.current.getBoundingClientRect()
        const label = safeLabel(`workbench-preview-${surfaceId || workspaceId}-${id}-${reloadToken}`)
        child = new Webview(getCurrentWindow(), label, {
          url,
          x: rect.left,
          y: rect.top,
          width: Math.max(2, rect.width),
          height: Math.max(2, rect.height),
          focus: false,
          dragDropEnabled: false,
          devtools: true,
          dataDirectory,
          generalAutofillEnabled: false,
        })
        childRef.current = child
        child.once('tauri://created', () => {
          if (disposed) {
            void child?.hide().then(() => child?.close()).catch(() => {})
            return
          }
          void (async () => {
            await position().catch(() => {})
            if (child) await (visibleRef.current ? child.show() : child.hide()).catch(() => {})
          })()
          onWebviewLabelRef.current?.(label)
          onStatusRef.current?.('ready')
        })
        child.once('tauri://error', event => {
          if (disposed) return
          setFallback(true)
          onStatusRef.current?.('error', String(event.payload || 'Native preview failed to start.'))
        })
        resizeObserver = new ResizeObserver(schedulePosition)
        resizeObserver.observe(containerRef.current)
        mutationObserver = new MutationObserver(schedulePosition)
        mutationObserver.observe(document.body, { attributes: true, childList: true, subtree: true })
        window.addEventListener('resize', schedulePosition)
        document.addEventListener('scroll', schedulePosition, true)
        document.addEventListener('transitionrun', schedulePosition, true)
        document.addEventListener('transitionend', schedulePosition, true)
        schedulePosition()
      } catch (error) {
        if (disposed) return
        void host.debug.log(`[WorkbenchPreview] native webview failed: ${String(error)}`).catch(() => {})
        setFallback(true)
        onStatusRef.current?.('error', error instanceof Error ? error.message : String(error))
      }
    }
    lifecycleRef.current = lifecycleRef.current.catch(() => {}).then(launch)

    return () => {
      disposed = true
      if (scheduled) cancelAnimationFrame(scheduled)
      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
      window.removeEventListener('resize', schedulePosition)
      document.removeEventListener('scroll', schedulePosition, true)
      document.removeEventListener('transitionrun', schedulePosition, true)
      document.removeEventListener('transitionend', schedulePosition, true)
      onWebviewLabelRef.current?.(null)
      if (childRef.current === child) childRef.current = null
      if (syncPositionRef.current === position) syncPositionRef.current = null
      lifecycleRef.current = lifecycleRef.current.catch(() => {}).then(async () => {
        if (!child) return
        await child.hide().catch(() => {})
        await child.close().catch(() => {})
      })
    }
  }, [id, reloadToken, surfaceId, url, workspaceId])

  return (
    <div className="workbench-preview-surface" ref={containerRef} style={visible ? undefined : { visibility: 'hidden' }}>
      {fallback && (
        <iframe
          key={`${url}:${reloadToken}`}
          title="Application preview"
          src={url}
          sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"
          referrerPolicy="no-referrer"
        />
      )}
    </div>
  )
}
