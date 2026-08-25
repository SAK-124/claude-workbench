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
        position: 'fixed', top: '0', left: '0', pointerEvents: 'none', border: '0', outline: '2px dashed #60a5fa', outlineOffset: '-2px',
        background: 'rgba(59,130,246,.18)', zIndex: '2147483646', display: 'none', opacity: '0',
        boxSizing: 'border-box', boxShadow: '0 0 0 1px rgba(255,255,255,.7),0 0 0 4px rgba(59,130,246,.14)',
        transformOrigin: 'top left', willChange: 'transform,width,height,opacity',
        transition: 'transform 140ms cubic-bezier(.2,.8,.2,1),width 140ms cubic-bezier(.2,.8,.2,1),height 140ms cubic-bezier(.2,.8,.2,1),opacity 90ms ease-out'
      });
      const label = document.createElement('div');
      label.dataset.claudeWorkbenchPicker = 'label';
      Object.assign(label.style, {
        position: 'fixed', pointerEvents: 'none', zIndex: '2147483647', display: 'none',
        maxWidth: 'min(420px,calc(100vw - 8px))', padding: '5px 8px', border: '1px solid rgba(147,197,253,.72)',
        borderRadius: '5px', background: '#172554', color: '#eff6ff', whiteSpace: 'nowrap', overflow: 'hidden',
        textOverflow: 'ellipsis', font: '11px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace',
        boxShadow: '0 4px 12px rgba(0,0,0,.4)'
      });
      const composer = document.createElement('div');
      composer.dataset.claudeWorkbenchPicker = 'composer';
      Object.assign(composer.style, {
        position: 'fixed', zIndex: '2147483647', display: 'none', width: 'min(440px,calc(100vw - 20px))',
        padding: '10px', border: '1px solid rgba(147,197,253,.8)', borderRadius: '14px',
        background: '#1f1728', color: '#f5f3ff', boxShadow: '0 14px 40px rgba(0,0,0,.42)', boxSizing: 'border-box'
      });
      const composerTag = document.createElement('div');
      Object.assign(composerTag.style, { marginBottom: '7px', color: '#93c5fd', font: '600 12px/1.3 ui-sans-serif,system-ui,sans-serif' });
      const composerRow = document.createElement('div');
      Object.assign(composerRow.style, { display: 'flex', alignItems: 'flex-end', gap: '8px' });
      const composerInput = document.createElement('textarea');
      composerInput.placeholder = 'Describe the change'; composerInput.rows = 2;
      Object.assign(composerInput.style, { minWidth: '0', minHeight: '42px', maxHeight: '120px', flex: '1', resize: 'vertical', padding: '2px', border: '0', outline: '0', background: 'transparent', color: '#fff', font: '14px/1.45 ui-sans-serif,system-ui,sans-serif' });
      const composerSend = document.createElement('button'); composerSend.type = 'button'; composerSend.textContent = '↑'; composerSend.title = 'Send selection and prompt to Claude';
      Object.assign(composerSend.style, { width: '30px', height: '30px', flex: '0 0 30px', border: '0', borderRadius: '50%', background: '#f8fafc', color: '#172554', font: '700 18px/1 ui-sans-serif,system-ui,sans-serif', cursor: 'pointer' });
      const composerClose = document.createElement('button'); composerClose.type = 'button'; composerClose.textContent = '×'; composerClose.title = 'Close selection prompt';
      Object.assign(composerClose.style, { position: 'absolute', top: '7px', right: '9px', width: '22px', height: '22px', border: '0', background: 'transparent', color: '#c4b5fd', font: '18px/1 sans-serif', cursor: 'pointer' });
      composerRow.append(composerInput, composerSend); composer.append(composerTag, composerRow, composerClose);
      document.documentElement.append(overlay, label, composer);
      const selected = [];
      let hovered = null;
      const issues = [];
      const networkIssues = [];
      const nativeFetch = window.fetch.bind(window);
      const originalConsole = { error: console.error, warn: console.warn, info: console.info };
      const stringifyLog = values => values.map(value => {
        if (value instanceof Error) return value.stack || value.message;
        if (typeof value === 'string') return value;
        try { return JSON.stringify(value); } catch { return String(value); }
      }).join(' ').slice(0, 2000);
      const pushIssue = (level, values) => {
        issues.push({ level, message: stringifyLog(values), timestamp: Date.now() });
        if (issues.length > 100) issues.splice(0, issues.length - 100);
      };
      const pushNetworkIssue = issue => {
        networkIssues.push(issue);
        if (networkIssues.length > 100) networkIssues.splice(0, networkIssues.length - 100);
      };
      console.error = (...values) => { pushIssue('error', values); originalConsole.error.apply(console, values); };
      console.warn = (...values) => { pushIssue('warning', values); originalConsole.warn.apply(console, values); };
      console.info = (...values) => { pushIssue('info', values); originalConsole.info.apply(console, values); };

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
      // React 18 exposes _debugSource; React 19 moved authored call sites to
      // _debugStack. This three-channel resolver is adapted from the
      // MIT-licensed agent-devtools fiber resolver (see THIRD_PARTY_NOTICES).
      const normalizeSource = raw => {
        if (!raw || typeof raw !== 'object' || typeof raw.fileName !== 'string' || !raw.fileName || !Number.isFinite(raw.lineNumber)) return undefined;
        return { path: raw.fileName, line: raw.lineNumber, column: Number.isFinite(raw.columnNumber) ? raw.columnNumber : 1 };
      };
      const normalizeFramePath = raw => {
        const value = String(raw || '').trim();
        if (/^https?:\\/\\//i.test(value)) {
          try {
            const url = new URL(value);
            const path = decodeURIComponent(url.pathname).replace(/^\\/+/, '');
            return path.startsWith('@fs/') ? path.slice(3) : path;
          } catch { return ''; }
        }
        if (/^file:\\/\\//i.test(value)) {
          try { return decodeURIComponent(new URL(value).pathname); } catch { return ''; }
        }
        return value.replace(/[?#].*$/, '');
      };
      const reactInternalFrame = path => !path || path.includes('react_jsx-runtime') || path.includes('react_jsx-dev-runtime') || path.includes('react/jsx-runtime') || path.includes('react/jsx-dev-runtime') || path.includes('react-dom/') || /(?:^|[/\\\\])\\.vite[/\\\\]deps[/\\\\]react[._-]/.test(path) || /(?:^|[/\\\\])react[/\\\\](?:cjs[/\\\\])?react\\./.test(path);
      const stackSource = holder => {
        const stack = holder && typeof holder.stack === 'string' ? holder.stack : '';
        for (const line of stack.split('\\n')) {
          const match = /\\bat\\s+.+?\\s+\\((.+):(\\d+):(\\d+)\\)\\s*$/.exec(line) || /\\bat\\s+(.+):(\\d+):(\\d+)\\s*$/.exec(line);
          if (!match) continue;
          const path = normalizeFramePath(match[1]);
          if (reactInternalFrame(path)) continue;
          const lineNumber = Number.parseInt(match[2], 10); const columnNumber = Number.parseInt(match[3], 10);
          if (path && Number.isFinite(lineNumber)) return { path, line: lineNumber, column: Number.isFinite(columnNumber) ? columnNumber : 1 };
        }
      };
      const sourceFor = fiber => normalizeSource(fiber?._debugSource) || stackSource(fiber?._debugStack) || normalizeSource(fiber?.memoizedProps?.__source);
      const reactHasHandler = (element, handler) => {
        let fiber = fiberFor(element);
        for (let depth = 0; fiber && depth < 4; depth += 1, fiber = fiber.return || null) {
          if (typeof fiber.memoizedProps?.[handler] === 'function') return true;
        }
        return false;
      };
      const reactDetails = element => {
        let fiber = fiberFor(element);
        const hierarchy = [];
        let source;
        let propsSummary;
        for (let depth = 0; fiber && depth < 24; depth += 1, fiber = fiber.return || fiber._debugOwner || null) {
          const name = componentName(fiber.elementType) || componentName(fiber.type);
          if (name && !/^[a-z][a-z0-9-]*$/.test(name) && hierarchy[hierarchy.length - 1] !== name) hierarchy.push(name);
          if (!source) source = sourceFor(fiber);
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
        const clickInteractive = typeof element.onclick === 'function' || reactHasHandler(element, 'onClick');
        const found = [];
        if (/^(BUTTON|A|INPUT)$/.test(element.tagName) && !name) found.push('Interactive element has no accessible name.');
        if ((role === 'button' || element.tagName === 'BUTTON') && !keyboardReachable) found.push('Button is not keyboard reachable.');
        if (element.tagName === 'IMG' && !element.getAttribute('alt')) found.push('Image has no alt text.');
        if (/^(INPUT|SELECT|TEXTAREA)$/.test(element.tagName) && !element.getAttribute('aria-label') && !element.labels?.length) found.push('Form control has no associated label.');
        const parseRgb = raw => { const match = /rgba?\\((\\d+(?:\\.\\d+)?)[, ]+(\\d+(?:\\.\\d+)?)[, ]+(\\d+(?:\\.\\d+)?)/.exec(raw); return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null; };
        const luminance = rgb => { const channels = rgb.map(value => { const normalized = value / 255; return normalized <= .03928 ? normalized / 12.92 : Math.pow((normalized + .055) / 1.055, 2.4); }); return .2126 * channels[0] + .7152 * channels[1] + .0722 * channels[2]; };
        const style = getComputedStyle(element); const foreground = parseRgb(style.color); let backgroundElement = element; let background = null;
        if ((clickInteractive || style.cursor === 'pointer') && !keyboardReachable && !role) found.push('Clickable element has no keyboard access or interactive role.');
        while (backgroundElement && !background) { const candidate = getComputedStyle(backgroundElement).backgroundColor; if (candidate && !/^rgba\\([^)]*,\\s*0(?:\\.0+)?\\s*\\)$/.test(candidate) && candidate !== 'transparent') background = parseRgb(candidate); backgroundElement = backgroundElement.parentElement; }
        const contrastRatio = foreground && background ? (Math.max(luminance(foreground), luminance(background)) + .05) / (Math.min(luminance(foreground), luminance(background)) + .05) : undefined;
        if (contrastRatio && element.innerText?.trim()) { const large = Number.parseFloat(style.fontSize) >= 24 || (Number.parseFloat(style.fontSize) >= 18.66 && Number.parseInt(style.fontWeight, 10) >= 700); if (contrastRatio < (large ? 3 : 4.5)) found.push('Text contrast is below WCAG AA.'); }
        const aria = Object.fromEntries([...element.attributes].filter(attribute => attribute.name.startsWith('aria-')).slice(0, 30).map(attribute => [attribute.name, attribute.value]));
        return { role, name, contrastRatio, keyboardReachable, aria, issues: found };
      };
      // The expanded DOM serialization and persistent selected-element
      // overlays are adapted from Stagewise (AGPL-3.0; see notices).
      const attributesFor = element => Object.fromEntries([...element.attributes].slice(0, 80).map(attribute => [attribute.name, secret.test(attribute.name) || /^(value|srcdoc)$/i.test(attribute.name) ? '[redacted]' : attribute.value.slice(0, 2000)]));
      const xpathFor = element => {
        if (element.id) return '//*[@id=' + JSON.stringify(element.id) + ']';
        const parts = []; let current = element;
        while (current && current.nodeType === Node.ELEMENT_NODE && parts.length < 16) {
          const parent = current.parentElement; const tag = current.tagName.toLowerCase();
          if (!parent) { parts.unshift(tag); break; }
          const peers = [...parent.children].filter(child => child.tagName === current.tagName);
          parts.unshift(peers.length > 1 ? tag + '[' + (peers.indexOf(current) + 1) + ']' : tag);
          current = parent;
        }
        return '/' + parts.join('/');
      };
      const pseudoFor = (element, pseudo) => {
        const computed = getComputedStyle(element, pseudo); const content = computed.getPropertyValue('content');
        if (!content || content === 'none' || content === 'normal') return undefined;
        return Object.fromEntries(['content','display','position','width','height','color','background-color','border','border-radius','font-family','font-size'].map(property => [property, computed.getPropertyValue(property)]));
      };
      const matchesState = (element, selector) => { try { return element.matches(selector); } catch { return false; } };
      const stagewiseDetails = element => {
        const parent = element.parentElement;
        return {
          xpath: xpathFor(element), attributes: attributesFor(element), innerText: element.innerText?.trim().slice(0, 4000) || undefined,
          pseudoElements: { before: pseudoFor(element, '::before'), after: pseudoFor(element, '::after') },
          interactionState: { hover: matchesState(element, ':hover'), active: matchesState(element, ':active'), focus: matchesState(element, ':focus'), focusWithin: matchesState(element, ':focus-within') },
          parent: parent ? { tagName: parent.tagName.toLowerCase(), attributes: attributesFor(parent) } : undefined,
          siblings: parent ? [...parent.children].filter(child => child !== element).slice(0, 20).map(child => ({ tagName: child.tagName.toLowerCase() })) : undefined,
          children: [...element.children].slice(0, 30).map(child => ({ tagName: child.tagName.toLowerCase() }))
        };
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
          tagName: element.tagName.toLowerCase(), ...stagewiseDetails(element), ...reactDetails(element),
          classes: [...element.classList].slice(0, 80), computedStyles, cssVariables,
          stylesheetReferences: [...document.styleSheets].map(sheet => safeUrl(sheet.href || '')).filter(Boolean).slice(0, 30),
          accessibility: accessibilityFor(element)
        };
      };
      const packet = prompt => ({
        version: configuration.version, packetId: id(), workspace: configuration.workspace,
        page: { url: safeUrl(location.href), title: document.title.slice(0, 500), viewport: { width: innerWidth, height: innerHeight, deviceScaleFactor: devicePixelRatio || 1 } },
        elements: selected.slice(0, 12).map(describe),
        ...(prompt ? { prompt: String(prompt).trim().slice(0, 4000) } : {}),
        runtime: { console: issues.slice(-50), network: networkIssues.slice(-50) }, capturedAt: Date.now(), truncated: selected.length > 12
      });
      const scrubClone = (source, clone) => {
        if (!(source instanceof Element) || !(clone instanceof Element)) return;
        clone.removeAttribute('value'); clone.removeAttribute('srcdoc');
        if (/^(INPUT|TEXTAREA|SELECT|OPTION)$/.test(clone.tagName)) clone.textContent = '';
        const computed = getComputedStyle(source); clone.setAttribute('style', [...computed].slice(0, 220).map(property => property + ':' + computed.getPropertyValue(property) + ';').join(''));
        const sourceChildren = [...source.children]; const cloneChildren = [...clone.children];
        sourceChildren.slice(0, 600).forEach((child, index) => scrubClone(child, cloneChildren[index]));
        clone.querySelectorAll('script,style,[data-claude-workbench-picker]').forEach(node => node.remove());
      };
      // Browser-side screenshot capture follows Stagewise's hide-overlay,
      // bounded-image, per-element evidence model without importing Electron.
      const rasterize = async (element, viewport = false) => {
        try {
          const rect = element.getBoundingClientRect(); const padding = 0; const sourceWidth = viewport ? innerWidth : Math.max(1, Math.ceil(rect.width)); const sourceHeight = viewport ? innerHeight : Math.max(1, Math.ceil(rect.height));
          if (sourceWidth < 2 || sourceHeight < 2) return undefined;
          const scale = Math.min(1, 1440 / sourceWidth, 1000 / sourceHeight); const width = Math.max(1, Math.round(sourceWidth * scale)); const height = Math.max(1, Math.round(sourceHeight * scale));
          const clone = element.cloneNode(true); scrubClone(element, clone);
          const wrapper = document.createElement('div'); wrapper.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml'); wrapper.style.width = sourceWidth + 'px'; wrapper.style.height = sourceHeight + 'px'; wrapper.style.boxSizing = 'border-box'; wrapper.style.padding = padding + 'px'; wrapper.style.overflow = 'hidden'; wrapper.style.background = viewport ? (getComputedStyle(document.documentElement).backgroundColor || '#fff') : (getComputedStyle(element.parentElement || element).backgroundColor || '#fff');
          if (viewport) { clone.style.transform = 'translate(' + (-scrollX) + 'px,' + (-scrollY) + 'px)'; clone.style.transformOrigin = 'top left'; }
          wrapper.appendChild(clone);
          const serialized = new XMLSerializer().serializeToString(wrapper);
          const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + sourceWidth + '" height="' + sourceHeight + '"><foreignObject width="100%" height="100%">' + serialized + '</foreignObject></svg>';
          const image = new Image(); image.decoding = 'async'; image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
          await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error('Unable to rasterize DOM')); });
          const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height; const context = canvas.getContext('2d'); if (!context) return undefined;
          context.drawImage(image, 0, 0, width, height); return canvas.toDataURL('image/jpeg', .68);
        } catch { return undefined; }
      };
      const packetWithScreenshots = async prompt => {
        selectedOverlays.forEach(item => { item.style.visibility = 'hidden'; }); overlay.style.visibility = 'hidden'; label.style.visibility = 'hidden'; composer.style.visibility = 'hidden';
        try {
          const payload = packet(prompt); payload.page.screenshotDataUrl = await rasterize(document.documentElement, true);
          for (let index = 0; index < payload.elements.length; index += 1) payload.elements[index].elementScreenshotDataUrl = await rasterize(selected[index]);
          return payload;
        } finally { selectedOverlays.forEach(item => { item.style.visibility = ''; }); overlay.style.visibility = ''; label.style.visibility = ''; composer.style.visibility = ''; }
      };
      const deliver = payload => nativeFetch(configuration.endpoint, {
        method: 'POST', mode: 'cors', cache: 'no-store', credentials: 'omit',
        headers: { 'Content-Type': 'application/json', 'X-Workbench-Token': configuration.token },
        body: JSON.stringify(payload)
      });
      const deliverWithRetry = async payload => {
        let lastError;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            const result = await deliver(payload);
            if (result.ok) return result;
            const detail = (await result.text().catch(() => '')).trim();
            lastError = new Error('bridge returned ' + result.status + (detail ? ': ' + detail : ''));
            if (result.status < 500) break;
          } catch (error) {
            lastError = error;
          }
          if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 180 * (attempt + 1)));
        }
        throw lastError || new Error('selection bridge unavailable');
      };
      const send = async prompt => {
        label.textContent = 'Sending selection…';
        try {
          const payload = await packetWithScreenshots(prompt);
          await deliverWithRetry(payload);
          label.textContent = selected.length + ' selected · Shift-click to add';
          if (prompt) { composerInput.value = ''; composer.style.display = 'none'; }
        } catch (error) {
          label.textContent = 'Selection could not be sent · try again';
          console.warn('[Claude Workbench] visual selection could not be delivered', error);
        }
      };
      const draw = target => {
        if (!target) return;
        const rect = target.getBoundingClientRect();
        overlay.style.display = 'block';
        requestAnimationFrame(() => { overlay.style.opacity = '1'; });
        overlay.style.transform = 'translate3d(' + rect.x + 'px,' + rect.y + 'px,0)';
        overlay.style.width = rect.width + 'px'; overlay.style.height = rect.height + 'px';
        const react = reactDetails(target);
        const tag = target.tagName.toLowerCase();
        const identifier = (target.id ? '#' + target.id : '') + [...target.classList].slice(0, 2).map(name => '.' + name).join('');
        const accessibleName = (target.getAttribute('aria-label') || target.getAttribute('title') || '').trim();
        label.textContent = (react.componentName || tag) + (react.componentName ? ' · ' + tag : '') + identifier + (accessibleName ? ' · “' + accessibleName.slice(0, 60) + '”' : '') + ' · ' + Math.round(rect.width) + '×' + Math.round(rect.height) + ' · click to select';
        label.style.display = 'block';
        label.style.left = Math.max(4, Math.min(innerWidth - Math.min(420, innerWidth - 8), rect.x)) + 'px';
        label.style.top = (rect.y >= 36 ? rect.y - 32 : Math.min(innerHeight - 32, rect.bottom + 4)) + 'px';
      };
      const selectedOverlays = [];
      let selectionTimer = 0;
      const syncSelectedOverlays = () => {
        while (selectedOverlays.length > selected.length) selectedOverlays.pop()?.remove();
        while (selectedOverlays.length < selected.length) {
          const selectedOverlay = document.createElement('div'); selectedOverlay.dataset.claudeWorkbenchPicker = 'selected';
          Object.assign(selectedOverlay.style, { position: 'fixed', top: '0', left: '0', pointerEvents: 'none', zIndex: '2147483645', border: '0', outline: '2px dashed #3b82f6', outlineOffset: '-2px', background: 'rgba(37,99,235,.14)', borderRadius: '3px', boxSizing: 'border-box', boxShadow: '0 0 0 1px rgba(255,255,255,.78),0 0 0 4px rgba(37,99,235,.18)', willChange: 'transform,width,height', transition: 'transform 140ms cubic-bezier(.2,.8,.2,1),width 140ms cubic-bezier(.2,.8,.2,1),height 140ms cubic-bezier(.2,.8,.2,1)' });
          document.documentElement.appendChild(selectedOverlay); selectedOverlays.push(selectedOverlay);
        }
        selected.forEach((element, index) => {
          const rect = element.getBoundingClientRect(); const selectedOverlay = selectedOverlays[index];
          selectedOverlay.style.transform = 'translate3d(' + rect.x + 'px,' + rect.y + 'px,0)'; selectedOverlay.style.width = rect.width + 'px'; selectedOverlay.style.height = rect.height + 'px';
        });
      };
      let hoverFrame = 0;
      let pendingHover = null;
      const move = event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target || target.closest('[data-claude-workbench-picker]')) {
          if (!composer.contains(event.target)) { overlay.style.opacity = '0'; label.style.display = 'none'; }
          return;
        }
        pendingHover = target;
        if (hoverFrame) return;
        hoverFrame = requestAnimationFrame(() => {
          hoverFrame = 0;
          if (!pendingHover) return;
          hovered = pendingHover; draw(hovered);
        });
      };
      const click = event => {
        if (event.target instanceof Element && event.target.closest('[data-claude-workbench-picker]')) return;
        const target = event.target instanceof Element ? event.target : hovered;
        if (!target) return;
        hovered = target;
        draw(target);
        event.preventDefault(); event.stopImmediatePropagation();
        if (!event.shiftKey) selected.splice(0);
        if (!selected.includes(hovered)) selected.push(hovered);
        syncSelectedOverlays();
        const rect = hovered.getBoundingClientRect(); const react = reactDetails(hovered); const selectionName = react.componentName || hovered.getAttribute('aria-label') || hovered.tagName.toLowerCase();
        composerTag.textContent = '▱ ' + selectionName + (selected.length > 1 ? ' +' + (selected.length - 1) : '');
        composer.style.left = Math.max(10, Math.min(innerWidth - Math.min(440, innerWidth - 20) - 10, rect.x)) + 'px';
        composer.style.top = (rect.bottom + 118 < innerHeight ? rect.bottom + 10 : Math.max(10, rect.y - 112)) + 'px';
        composer.style.display = 'block';
        window.setTimeout(() => composerInput.focus(), 0);
      };
      const submitComposer = event => {
        event?.preventDefault?.(); event?.stopPropagation?.();
        const prompt = composerInput.value.trim();
        if (prompt && selected.length) void send(prompt);
      };
      composerSend.addEventListener('click', submitComposer);
      composerClose.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); composer.style.display = 'none'; });
      composerInput.addEventListener('keydown', event => {
        event.stopPropagation();
        if (event.key === 'Enter' && !event.shiftKey) submitComposer(event);
        if (event.key === 'Escape') { event.preventDefault(); composer.style.display = 'none'; }
      });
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
      window.fetch = async (input, init) => {
        const started = performance.now(); const method = String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase(); const url = safeUrl(input instanceof Request ? input.url : String(input));
        try { const result = await nativeFetch(input, init); pushNetworkIssue({ method, url, status: result.status, durationMs: Math.round(performance.now() - started) }); return result; }
        catch (error) { pushNetworkIssue({ method, url, durationMs: Math.round(performance.now() - started), error: String(error?.message || error).slice(0, 500) }); throw error; }
      };
      const xhrOpen = XMLHttpRequest.prototype.open; const xhrSend = XMLHttpRequest.prototype.send; const xhrMeta = new WeakMap();
      XMLHttpRequest.prototype.open = function(method, url, ...rest) { xhrMeta.set(this, { method: String(method).toUpperCase(), url: safeUrl(String(url)), started: 0 }); return xhrOpen.call(this, method, url, ...rest); };
      XMLHttpRequest.prototype.send = function(...args) { const meta = xhrMeta.get(this); if (meta) { meta.started = performance.now(); this.addEventListener('loadend', () => { pushNetworkIssue({ method: meta.method, url: meta.url, status: this.status || undefined, durationMs: Math.round(performance.now() - meta.started), error: this.status ? undefined : 'Network request failed' }); }, { once: true }); } return xhrSend.apply(this, args); };
      const stop = () => {
        document.removeEventListener('pointermove', move, true); document.removeEventListener('pointerover', move, true); document.removeEventListener('click', click, true); document.removeEventListener('keydown', key, true);
        window.removeEventListener('error', onWindowError); window.removeEventListener('unhandledrejection', onRejection);
        window.fetch = nativeFetch; XMLHttpRequest.prototype.open = xhrOpen; XMLHttpRequest.prototype.send = xhrSend;
        console.error = originalConsole.error; console.warn = originalConsole.warn; console.info = originalConsole.info;
        clearInterval(selectionTimer); if (hoverFrame) cancelAnimationFrame(hoverFrame); selectedOverlays.forEach(item => item.remove()); overlay.remove(); label.remove(); composer.remove();
        try { delete window.__claudeWorkbenchPicker; } catch { window.__claudeWorkbenchPicker = undefined; }
      };
      document.addEventListener('pointermove', move, true); document.addEventListener('pointerover', move, true); document.addEventListener('click', click, true); document.addEventListener('keydown', key, true);
      window.addEventListener('error', onWindowError); window.addEventListener('unhandledrejection', onRejection);
      selectionTimer = window.setInterval(syncSelectedOverlays, 140);
      window.__claudeWorkbenchPicker = {
        stop,
        clear: () => { selected.splice(0); syncSelectedOverlays(); },
        remove: selector => {
          const index = selected.findIndex(element => selectorFor(element) === selector);
          if (index >= 0) selected.splice(index, 1);
          syncSelectedOverlays();
          if (!selected.length) composer.style.display = 'none';
        },
        capture: () => send()
      };
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();
  })();`
}

export function buildVisualPickerStopScript(): string {
  return `(() => { try { window.__claudeWorkbenchPicker?.stop?.(); } catch {} })();`
}

export function buildVisualPickerClearScript(): string {
  return `(() => { try { window.__claudeWorkbenchPicker?.clear?.(); } catch {} })();`
}

export function buildVisualPickerCaptureScript(): string {
  return `(() => { try { window.__claudeWorkbenchPicker?.capture?.(); } catch {} })();`
}

export function buildVisualPickerPrepareNativeCaptureScript(): string {
  return `(() => {
    document.querySelectorAll('[data-claude-workbench-picker="overlay"],[data-claude-workbench-picker="label"],[data-claude-workbench-picker="composer"]').forEach(element => {
      element.dataset.claudeWorkbenchCaptureVisibility = element.style.visibility || '';
      element.style.visibility = 'hidden';
    });
  })();`
}

export function buildVisualPickerFinishNativeCaptureScript(): string {
  return `(() => {
    document.querySelectorAll('[data-claude-workbench-picker][data-claude-workbench-capture-visibility]').forEach(element => {
      element.style.visibility = element.dataset.claudeWorkbenchCaptureVisibility || '';
      delete element.dataset.claudeWorkbenchCaptureVisibility;
    });
  })();`
}

export function buildVisualPickerRemoveScript(selector: string): string {
  return `(() => { try { window.__claudeWorkbenchPicker?.remove?.(${safeJson(selector)}); } catch {} })();`
}
