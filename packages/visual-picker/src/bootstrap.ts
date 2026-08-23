import { WORKBENCH_PROTOCOL_VERSION, type WorkspaceDescriptor } from '../../shared-protocol/src'

export interface VisualPickerBootstrapOptions {
  endpoint: string
  token: string
  workspace: WorkspaceDescriptor
}

function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/**
 * Returns a self-contained picker runtime for host-side `Webview::eval`.
 * It deliberately has no Tauri imports or global token field: the untrusted
 * preview can only POST a bounded packet to its short-lived loopback session.
 */
export function buildVisualPickerBootstrap(options: VisualPickerBootstrapOptions): string {
  const configuration = safeJson({ ...options, version: WORKBENCH_PROTOCOL_VERSION })
  return `(() => {
    const configuration = ${configuration};
    const boot = () => {
      try { window.__claudeWorkbenchPicker?.stop?.(); } catch {}
      const styleProperties = [
        'display','position','width','height','margin','padding','gap','align-items','justify-content',
        'grid-template-columns','flex-direction','font-family','font-size','font-weight','line-height',
        'letter-spacing','color','background-color','border','border-radius','box-shadow','opacity',
        'overflow','z-index'
      ];
      const secret = /(authorization|cookie|token|secret|password|passwd|api[-_]?key|credential)/i;
      const id = () => globalThis.crypto?.randomUUID?.() || 'visual-' + Date.now() + '-' + Math.random().toString(16).slice(2);
      const escapeCss = value => globalThis.CSS?.escape ? CSS.escape(value) : String(value).replace(/[^a-zA-Z0-9_-]/g, character => '\\\\' + character);
      const overlay = document.createElement('div');
      overlay.dataset.claudeWorkbenchPicker = 'overlay';
      Object.assign(overlay.style, {
        position: 'fixed', pointerEvents: 'none', border: '1px solid #4f9f86',
        background: 'rgba(79,159,134,.12)', zIndex: '2147483646', display: 'none',
        boxSizing: 'border-box', transition: 'transform 45ms ease-out,width 45ms ease-out,height 45ms ease-out'
      });
      const label = document.createElement('div');
      label.dataset.claudeWorkbenchPicker = 'label';
      Object.assign(label.style, {
        position: 'fixed', pointerEvents: 'none', zIndex: '2147483647', display: 'none',
        padding: '3px 6px', borderRadius: '3px', background: '#18352c', color: '#d9f5ea',
        font: '11px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace', boxShadow: '0 1px 4px rgba(0,0,0,.35)'
      });
      document.documentElement.append(overlay, label);
      const selected = [];
      let hovered = null;
      const issues = [];

      const safeUrl = raw => {
        try {
          const url = new URL(raw);
          for (const key of [...url.searchParams.keys()]) if (secret.test(key)) url.searchParams.set(key, '[redacted]');
          if (secret.test(url.hash)) url.hash = '#[redacted]';
          return url.toString();
        } catch { return String(raw).slice(0, 2000); }
      };
      const componentName = value => {
        if (typeof value === 'string') return value;
        if (typeof value === 'function') return value.displayName || value.name || undefined;
        if (value && typeof value === 'object') return value.displayName || value.name || componentName(value.render) || componentName(value.type);
      };
      const fiberFor = element => {
        const key = Object.keys(element).find(name => name.startsWith('__reactFiber$') || name.startsWith('__reactInternalInstance$'));
        return key ? element[key] : null;
      };
      const reactDetails = element => {
        let fiber = fiberFor(element);
        const hierarchy = [];
        let source;
        let propsSummary;
        for (let depth = 0; fiber && depth < 24; depth += 1, fiber = fiber.return || fiber._debugOwner || null) {
          const name = componentName(fiber.elementType) || componentName(fiber.type);
          if (name && !/^[a-z][a-z0-9-]*$/.test(name) && hierarchy[hierarchy.length - 1] !== name) hierarchy.push(name);
          const debugSource = fiber._debugSource;
          if (!source && debugSource?.fileName && debugSource?.lineNumber) {
            source = { path: debugSource.fileName, line: debugSource.lineNumber, column: debugSource.columnNumber || 1 };
          }
          if (!propsSummary && fiber.memoizedProps) {
            propsSummary = {};
            for (const [key, value] of Object.entries(fiber.memoizedProps).slice(0, 40)) {
              if (key === 'children' || secret.test(key)) continue;
              if (value == null || ['string','number','boolean'].includes(typeof value)) propsSummary[key] = value;
              else if (Array.isArray(value)) propsSummary[key] = '[array:' + value.length + ']';
              else if (typeof value === 'function') propsSummary[key] = '[function]';
              else propsSummary[key] = '[object]';
            }
          }
        }
        return { componentName: hierarchy[0], componentHierarchy: hierarchy.length ? hierarchy : undefined, source, propsSummary };
      };
      const selectorFor = element => {
        if (element.id) return '#' + escapeCss(element.id);
        const parts = [];
        let current = element;
        while (current && current !== document.documentElement && parts.length < 6) {
          let part = current.tagName.toLowerCase();
          const stableClass = [...current.classList].find(name => !/[0-9a-f]{8,}/i.test(name));
          if (stableClass) part += '.' + escapeCss(stableClass);
          const parent = current.parentElement;
          if (parent) {
            const peers = [...parent.children].filter(child => child.tagName === current.tagName);
            if (peers.length > 1) part += ':nth-of-type(' + (peers.indexOf(current) + 1) + ')';
          }
          parts.unshift(part);
          current = parent;
        }
        return parts.join(' > ');
      };
      const excerptFor = element => {
        const clone = element.cloneNode(true);
        const nodes = [clone, ...clone.querySelectorAll('*')];
        for (const node of nodes) {
          for (const attribute of [...node.attributes]) {
            if (secret.test(attribute.name) || /^(value|srcdoc)$/i.test(attribute.name)) node.setAttribute(attribute.name, '[redacted]');
          }
          if (node.matches('input,textarea,select,option')) node.textContent = '';
        }
        clone.querySelectorAll('script,style').forEach(node => node.remove());
        return clone.outerHTML.slice(0, 8000);
      };
      const accessibilityFor = element => {
        const role = element.getAttribute('role') || undefined;
        const name = element.getAttribute('aria-label') || element.getAttribute('title') || element.innerText?.trim().slice(0, 180) || undefined;
        const keyboardReachable = element.tabIndex >= 0 || /^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(element.tagName);
        const found = [];
        if (/^(BUTTON|A|INPUT)$/.test(element.tagName) && !name) found.push('Interactive element has no accessible name.');
        if ((role === 'button' || element.tagName === 'BUTTON') && !keyboardReachable) found.push('Button is not keyboard reachable.');
        const aria = Object.fromEntries([...element.attributes].filter(attribute => attribute.name.startsWith('aria-')).slice(0, 30).map(attribute => [attribute.name, attribute.value]));
        return { role, name, keyboardReachable, aria, issues: found };
      };
      const describe = element => {
        const rect = element.getBoundingClientRect();
        const computed = getComputedStyle(element);
        const computedStyles = Object.fromEntries(styleProperties.map(property => [property, computed.getPropertyValue(property)]));
        const cssVariables = {};
        for (let index = 0; index < computed.length && Object.keys(cssVariables).length < 60; index += 1) {
          const property = computed[index];
          if (property.startsWith('--')) cssVariables[property] = computed.getPropertyValue(property).trim();
        }
        return {
          id: id(), selector: selectorFor(element), domExcerpt: excerptFor(element),
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          tagName: element.tagName.toLowerCase(), ...reactDetails(element),
          classes: [...element.classList].slice(0, 80), computedStyles, cssVariables,
          stylesheetReferences: [...document.styleSheets].map(sheet => safeUrl(sheet.href || '')).filter(Boolean).slice(0, 30),
          accessibility: accessibilityFor(element)
        };
      };
      const packet = () => ({
        version: configuration.version, packetId: id(), workspace: configuration.workspace,
        page: { url: safeUrl(location.href), title: document.title.slice(0, 500), viewport: { width: innerWidth, height: innerHeight, deviceScaleFactor: devicePixelRatio || 1 } },
        elements: selected.slice(0, 12).map(describe),
        runtime: { console: issues.slice(-50), network: [] }, capturedAt: Date.now(), truncated: selected.length > 12
      });
      const deliver = payload => fetch(configuration.endpoint, {
        method: 'POST', mode: 'cors', cache: 'no-store', credentials: 'omit',
        headers: { 'Content-Type': 'application/json', 'X-Workbench-Token': configuration.token },
        body: JSON.stringify(payload)
      });
      const send = async () => {
        label.textContent = 'Sending selection…';
        try {
          const result = await deliver(packet());
          if (!result.ok) throw new Error('bridge returned ' + result.status);
          label.textContent = selected.length + ' selected · Shift-click to add';
        } catch (error) {
          label.textContent = 'Selection bridge blocked by preview policy';
          console.warn('[Claude Workbench] visual selection could not be delivered', error);
        }
      };
      const draw = target => {
        if (!target) return;
        const rect = target.getBoundingClientRect();
        overlay.style.display = 'block';
        overlay.style.transform = 'translate3d(' + rect.x + 'px,' + rect.y + 'px,0)';
        overlay.style.width = rect.width + 'px'; overlay.style.height = rect.height + 'px';
        const react = reactDetails(target);
        label.textContent = (react.componentName || target.tagName.toLowerCase()) + ' · ' + Math.round(rect.width) + '×' + Math.round(rect.height);
        label.style.display = 'block';
        label.style.left = Math.max(4, Math.min(innerWidth - 260, rect.x)) + 'px';
        label.style.top = Math.max(4, rect.y - 25) + 'px';
      };
      const move = event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target || target.closest('[data-claude-workbench-picker]')) return;
        hovered = target; draw(target);
      };
      const click = event => {
        if (!hovered) return;
        event.preventDefault(); event.stopImmediatePropagation();
        if (!event.shiftKey) selected.splice(0);
        if (!selected.includes(hovered)) selected.push(hovered);
        void send();
      };
      const key = event => {
        if (event.key === 'Escape') {
          event.preventDefault(); event.stopImmediatePropagation();
          void deliver({ ...packet(), elements: [], cancelled: true }).catch(() => {});
          stop(); return;
        }
        if (!hovered || !['ArrowUp','ArrowDown'].includes(event.key)) return;
        event.preventDefault(); event.stopImmediatePropagation();
        hovered = event.key === 'ArrowUp' ? hovered.parentElement || hovered : hovered.firstElementChild || hovered;
        draw(hovered);
      };
      const onWindowError = event => issues.push({ level: 'error', message: String(event.message || 'Unhandled preview error').slice(0, 2000), source: safeUrl(event.filename || ''), line: event.lineno || undefined, timestamp: Date.now() });
      const onRejection = event => issues.push({ level: 'error', message: String(event.reason?.message || event.reason || 'Unhandled promise rejection').slice(0, 2000), timestamp: Date.now() });
      const stop = () => {
        document.removeEventListener('mousemove', move, true); document.removeEventListener('click', click, true); document.removeEventListener('keydown', key, true);
        window.removeEventListener('error', onWindowError); window.removeEventListener('unhandledrejection', onRejection);
        overlay.remove(); label.remove();
        try { delete window.__claudeWorkbenchPicker; } catch { window.__claudeWorkbenchPicker = undefined; }
      };
      document.addEventListener('mousemove', move, true); document.addEventListener('click', click, true); document.addEventListener('keydown', key, true);
      window.addEventListener('error', onWindowError); window.addEventListener('unhandledrejection', onRejection);
      window.__claudeWorkbenchPicker = { stop, clear: () => selected.splice(0) };
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();
  })();`
}

export function buildVisualPickerStopScript(): string {
  return `(() => { try { window.__claudeWorkbenchPicker?.stop?.(); } catch {} })();`
}
