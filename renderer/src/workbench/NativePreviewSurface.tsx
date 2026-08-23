import { useEffect, useId, useRef, useState } from 'react'
import { getHostKind, host } from '../host-api'

interface NativePreviewSurfaceProps {
  url: string
  workspaceId: string
  reloadToken: number
  onStatus?(status: 'loading' | 'ready' | 'fallback' | 'error', message?: string): void
  onWebviewLabel?(label: string | null): void
}

function safeLabel(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 80)
}

export function NativePreviewSurface({ url, workspaceId, reloadToken, onStatus, onWebviewLabel }: Readonly<NativePreviewSurfaceProps>) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const id = useId()
  const [fallback, setFallback] = useState(getHostKind() !== 'tauri')

  useEffect(() => {
    if (getHostKind() !== 'tauri' || !containerRef.current) {
      setFallback(true)
      onWebviewLabel?.(null)
      onStatus?.('fallback', 'Native preview is available in the desktop application.')
      return
    }
    let disposed = false
    let child: import('@tauri-apps/api/webview').Webview | null = null
    let resizeObserver: ResizeObserver | null = null
    let scheduled = 0
    onStatus?.('loading')

    const position = async () => {
      scheduled = 0
      if (!child || disposed || !containerRef.current) return
      const rect = containerRef.current.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) return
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

    void Promise.all([
      import('@tauri-apps/api/webview'),
      import('@tauri-apps/api/window'),
      host.preview.profileDir(workspaceId),
    ]).then(([{ Webview }, { getCurrentWindow }, dataDirectory]) => {
      if (disposed || !containerRef.current) return
      const rect = containerRef.current.getBoundingClientRect()
      const label = safeLabel(`workbench-preview-${workspaceId}-${id}-${reloadToken}`)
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
      child.once('tauri://created', () => {
        if (!disposed) {
          onWebviewLabel?.(label)
          onStatus?.('ready')
        }
      })
      child.once('tauri://error', event => {
        if (disposed) return
        setFallback(true)
        onStatus?.('error', String(event.payload || 'Native preview failed to start.'))
      })
      resizeObserver = new ResizeObserver(schedulePosition)
      resizeObserver.observe(containerRef.current)
      window.addEventListener('resize', schedulePosition)
      schedulePosition()
    }).catch(error => {
      if (disposed) return
      void host.debug.log(`[WorkbenchPreview] native webview failed: ${String(error)}`).catch(() => {})
      setFallback(true)
      onStatus?.('error', error instanceof Error ? error.message : String(error))
    })

    return () => {
      disposed = true
      if (scheduled) cancelAnimationFrame(scheduled)
      resizeObserver?.disconnect()
      window.removeEventListener('resize', schedulePosition)
      onWebviewLabel?.(null)
      if (child) void child.close().catch(() => {})
    }
  }, [id, onStatus, onWebviewLabel, reloadToken, url, workspaceId])

  return (
    <div className="workbench-preview-surface" ref={containerRef}>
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
