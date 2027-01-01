import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/theme.css';

import { ToastHost } from './components/ToastHost';
import { GlobalContextMenu } from './components/GlobalContextMenu';

import { readBrowserPopoutPayload } from './lib/preview-popout';
import { applyPreferencesToDocument, readPreferences } from './lib/preferences';
import { installExternalLinkInterceptor } from './lib/external-links';

applyPreferencesToDocument(readPreferences());
installExternalLinkInterceptor();
const popoutPayload = window.__VCORE_PREVIEW_POPOUT__ ?? readBrowserPopoutPayload();
const pilotWindow = window.__VCORE_PILOT_WINDOW__;
if (pilotWindow) {
  document.documentElement.setAttribute('data-pilot-window', pilotWindow);
  document.documentElement.style.setProperty('background', 'transparent', 'important');
  document.body.style.setProperty('background', 'transparent', 'important');
  document.getElementById('root')?.style.setProperty('background', 'transparent', 'important');
}

async function mount() {
  if (window.__TAURI_INTERNALS__) {
    const base = await window.__TAURI_INTERNALS__.invoke<string>('get_server_url');
    localStorage.setItem('vcore.apiBase', base);
  }
  const root = createRoot(document.getElementById('root')!);
  if (pilotWindow === 'bar') {
    const { PilotBar } = await import('./pilot/PilotBar');
    root.render(
      <StrictMode>
        <PilotBar />
      </StrictMode>,
    );
    return;
  }
  if (pilotWindow === 'overlay') {
    const { PilotOverlay } = await import('./pilot/PilotOverlay');
    root.render(
      <StrictMode>
        <PilotOverlay />
      </StrictMode>,
    );
    return;
  }
  if (pilotWindow === 'review') {
    const { PilotReview } = await import('./pilot/PilotReview');
    root.render(
      <StrictMode>
        <PilotReview />
      </StrictMode>,
    );
    return;
  }
  if (!popoutPayload) {
    const [{ App }, { startPerformance }] = await Promise.all([
      import('./App'),
      import('./lib/performance-mode'),
    ]);
    startPerformance();
    root.render(
      <StrictMode>
        <App />
        <ToastHost />
        <GlobalContextMenu />
      </StrictMode>,
    );
    return;
  }
  const { PreviewPopout } = await import('./components/PreviewPopout');
  root.render(
    <StrictMode>
      <PreviewPopout initialPayload={popoutPayload} />
      <ToastHost />
      <GlobalContextMenu />
    </StrictMode>,
  );
}
void mount();
