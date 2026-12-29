import React from 'react';
import { createRoot } from 'react-dom/client';
import { OnlyOfficeEditor, type OnlyOfficeEditorHandle } from './onlyoffice-editor';

// Keep the document and save channel private to the original parent window.
const editor = React.createRef<OnlyOfficeEditorHandle>();
let port: MessagePort | undefined;
let saving = false;
async function save() {
  if (saving) return;
  saving = true;
  port?.postMessage({ type: 'saving' });
  try {
    if (!editor.current) throw Error('Editor is starting');
    await editor.current.save();
  } catch (error) {
    port?.postMessage({ type: 'error', message: String(error) });
  } finally {
    saving = false;
  }
}
window.addEventListener('office-ctrl-s', save);
window.addEventListener('message', (e) => {
  if (port || e.source !== parent || !(e.data instanceof File) || !e.ports[0]) return;
  port = e.ports[0];
  port.onmessage = (e) => {
    if (e.data === 'save') void save();
  };
  createRoot(document.getElementById('root')!).render(
    <OnlyOfficeEditor
      file={e.data}
      title={e.data.name}
      ref={editor}
      editable={/\.(docx|xlsx|pptx)$/i.test(e.data.name)}
      onDirtyChange={(dirty) => {
        if (dirty) port?.postMessage({ type: 'dirty' });
      }}
      onSaveBytes={({ buffer }) => port?.postMessage({ type: 'bytes', buffer })}
    />,
  );
});
