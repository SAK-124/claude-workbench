import {
  ArrowClockwise,
  ArrowLeft,
  ArrowRight,
  Desktop,
  SelectionForeground,
  X,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { buildVisualPickerBootstrap, buildVisualPickerFinishNativeCaptureScript, buildVisualPickerPrepareNativeCaptureScript, buildVisualPickerStopScript } from '../../../packages/visual-picker/src/bootstrap'
import { validateProtocolVersion, type VisualContextPacketV1 } from '../../../packages/shared-protocol/src'
import { host } from '../host-api'
import { formatErrorMessage } from '../utils/error-message'
import { NativePreviewSurface } from './NativePreviewSurface'

export interface DetachedPreviewConfiguration {
  workspaceId: string
  workspaceRoot: string
  workspaceName: string
  url: string
  width: number
}

const VIEWPORTS = [375, 768, 1024, 1440] as const

function configurationFor(workspaceId: string): DetachedPreviewConfiguration | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(`workbench.detachedPreview.${workspaceId}`) || 'null') as DetachedPreviewConfiguration | null
    if (!parsed || parsed.workspaceId !== workspaceId || !parsed.workspaceRoot || !parsed.url) return null
    return parsed
  } catch {
    return null
  }
}

export function DetachedPreviewApp({ workspaceId }: Readonly<{ workspaceId: string }>) {
  const [configuration, setConfiguration] = useState(() => configurationFor(workspaceId))
  const [url, setUrl] = useState(configuration?.url || '')
  const [loadedUrl, setLoadedUrl] = useState(configuration?.url || '')
  const [width, setWidth] = useState(configuration?.width || 1024)
  const [reloadToken, setReloadToken] = useState(0)
  const [designMode, setDesignMode] = useState(true)
  const [webviewLabel, setWebviewLabel] = useState<string | null>(null)
  const [status, setStatus] = useState('Loading preview…')
  const [selectionCount, setSelectionCount] = useState(0)
  const bridgeSessionRef = useRef<string | null>(null)

  useEffect(() => {
    const refresh = () => {
      const next = configurationFor(workspaceId)
      if (!next) return
      setConfiguration(next)
      setUrl(next.url)
      setLoadedUrl(next.url)
      setWidth(next.width)
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [workspaceId])

  useEffect(() => {
    const notifyClosed = () => {
      void import('@tauri-apps/api/event').then(({ emit }) => emit('workbench:detached-preview-closed', { workspaceId }))
    }
    window.addEventListener('beforeunload', notifyClosed)
    return () => window.removeEventListener('beforeunload', notifyClosed)
  }, [workspaceId])

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    void import('@tauri-apps/api/event').then(({ listen }) => listen<{ workspaceId?: string }>(
      'workbench:detached-preview-close-requested',
      event => {
        if (event.payload?.workspaceId === workspaceId) void getCurrentWindow().close()
      },
    )).then(stop => {
      if (disposed) stop()
      else unlisten = stop
    })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [workspaceId])

  useEffect(() => host.preview.onVisualPacket(({ sessionId, packet }: { sessionId: string, packet: unknown }) => {
    if (sessionId !== bridgeSessionRef.current || !packet || typeof packet !== 'object') return
    if ((packet as { cancelled?: boolean }).cancelled) {
      setDesignMode(false)
      setStatus('Inspect mode paused')
      return
    }
    const visualPacket = packet as VisualContextPacketV1
    setSelectionCount(visualPacket.elements?.length || 0)
    setStatus(`${visualPacket.elements?.length || 0} element${visualPacket.elements?.length === 1 ? '' : 's'} selected`)
    void (async () => {
      if (webviewLabel) {
        try {
          await host.preview.evalPicker(webviewLabel, buildVisualPickerPrepareNativeCaptureScript())
          await new Promise(resolve => window.setTimeout(resolve, 40))
          const screenshot = await host.preview.capture(webviewLabel)
          const path = await host.image.saveTempDataUrl(screenshot, `detached-rendered-page-${visualPacket.packetId}.png`)
          visualPacket.page = { ...visualPacket.page, screenshotPath: path }
        } catch { /* the main window can fall back to the browser-provided evidence */ }
        finally { await host.preview.evalPicker(webviewLabel, buildVisualPickerFinishNativeCaptureScript()).catch(() => {}) }
      }
      const { emit } = await import('@tauri-apps/api/event')
      await emit('workbench:detached-visual-packet', { workspaceId, packet: visualPacket })
    })()
  }), [webviewLabel, workspaceId])

  useEffect(() => {
    if (!configuration || !designMode || !webviewLabel) return
    let cancelled = false
    let sessionId: string | null = null
    let pickerHeartbeat = 0
    const start = async () => {
      try {
        const origin = new URL(loadedUrl).origin
        const bridge = await host.preview.startBridge(workspaceId, configuration.workspaceRoot, origin) as {
          sessionId: string
          endpoint: string
          token: string
          protocolVersion: string
        }
        if (cancelled) {
          await host.preview.stopBridge(bridge.sessionId).catch(() => {})
          return
        }
        const version = validateProtocolVersion(bridge.protocolVersion)
        if (!version.compatible) throw new Error(version.message || 'Incompatible visual bridge')
        sessionId = bridge.sessionId
        bridgeSessionRef.current = bridge.sessionId
        const script = buildVisualPickerBootstrap({
          endpoint: bridge.endpoint,
          token: bridge.token,
          workspace: { id: workspaceId, rootPath: configuration.workspaceRoot, backend: 'local' },
        })
        await host.preview.evalPicker(webviewLabel, script)
        pickerHeartbeat = window.setInterval(() => {
          void host.preview.evalPicker(webviewLabel, `if (!window.__claudeWorkbenchPicker) { ${script} }`).catch(() => {})
        }, 1600)
        if (!cancelled) setStatus('Inspecting · hover for blue outline · click to attach')
      } catch (error) {
        if (!cancelled) setStatus(formatErrorMessage(error, 'Inspect mode could not start. Reload the preview and retry.'))
      }
    }
    void start()
    return () => {
      cancelled = true
      if (pickerHeartbeat) window.clearInterval(pickerHeartbeat)
      void host.preview.evalPicker(webviewLabel, buildVisualPickerStopScript()).catch(() => {})
      if (sessionId) void host.preview.stopBridge(sessionId).catch(() => {})
      if (bridgeSessionRef.current === sessionId) bridgeSessionRef.current = null
    }
  }, [configuration, designMode, loadedUrl, reloadToken, webviewLabel, workspaceId])

  const handleSurfaceStatus = useCallback((next: 'loading' | 'ready' | 'fallback' | 'error', message?: string) => {
    if (next === 'loading') setStatus('Loading preview…')
    if (next === 'ready') setStatus('Preview ready')
    if (next === 'fallback' || next === 'error') setStatus(message || 'Preview unavailable')
  }, [])

  const navigate = () => {
    try {
      const parsed = new URL(url)
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) throw new Error('Only localhost previews can be embedded.')
      setLoadedUrl(parsed.toString())
      setReloadToken(value => value + 1)
    } catch (error) {
      setStatus(formatErrorMessage(error, 'Enter a valid localhost URL.'))
    }
  }

  if (!configuration) {
    return <div className="wb-detached-preview-error"><Desktop size={36} /><h1>Preview configuration expired</h1><p>Re-attach the preview in Claude Workbench, then pop it out again.</p></div>
  }

  return (
    <div className="wb-detached-preview-root">
      <header data-tauri-drag-region>
        <div><Desktop size={16} /><strong>{configuration.workspaceName}</strong><span>Preview</span></div>
        <button title="Close detached preview" onClick={() => { void getCurrentWindow().close() }}><X size={15} /></button>
      </header>
      <div className="wb-detached-preview-toolbar">
        <button disabled={!webviewLabel} title="Back" onClick={() => { if (webviewLabel) void host.preview.evalPicker(webviewLabel, 'history.back()') }}><ArrowLeft size={14} /></button>
        <button disabled={!webviewLabel} title="Forward" onClick={() => { if (webviewLabel) void host.preview.evalPicker(webviewLabel, 'history.forward()') }}><ArrowRight size={14} /></button>
        <button title="Reload" onClick={() => setReloadToken(value => value + 1)}><ArrowClockwise size={14} /></button>
        <label><input aria-label="Preview URL" value={url} onChange={event => setUrl(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') navigate() }} /></label>
        <div className="wb-detached-viewports">{VIEWPORTS.map(value => <button key={value} className={width === value ? 'active' : ''} onClick={() => setWidth(value)}>{value}</button>)}</div>
        <button className={designMode ? 'active inspect' : 'inspect'} onClick={() => setDesignMode(value => !value)}><SelectionForeground size={14} /> Inspect</button>
      </div>
      <div className="wb-detached-preview-status"><i className={designMode ? 'active' : ''} />{selectionCount ? `${selectionCount} selected · ` : ''}{status}</div>
      <main>
        <div style={{ width: `min(100%, ${width}px)` }}>
          <NativePreviewSurface
            url={loadedUrl}
            workspaceId={workspaceId}
            reloadToken={reloadToken}
            onStatus={handleSurfaceStatus}
            onWebviewLabel={setWebviewLabel}
          />
        </div>
      </main>
    </div>
  )
}
