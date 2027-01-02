import { memo, useCallback, useRef, useState, type DragEvent, type PointerEvent, type RefObject } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { Check, FileCode2, RotateCcw, TriangleAlert } from 'lucide-react';
import { Action } from './Controls';
import { SimpleDiff } from './SimpleDiff';

const BASIC_SETUP = {
  foldGutter: false,
  highlightActiveLineGutter: false,
} as const;

type AiEdit = { before: string; after: string; created?: boolean };

type Props = {
  editorKey: string;
  value: string;
  extensions: Extension[];
  editorRef: RefObject<EditorView | null>;
  activeAiEdit?: AiEdit;
  tabId: string;
  onChange: (value: string) => void;
  onAcceptAiEdit: (tabId: string) => void;
  onUndoAiEdit: (tabId: string) => void;
  onDropSqlFile?: (name: string, sql: string) => void;
  onSplitterPointerDown: (e: PointerEvent, editorEl: HTMLDivElement | null) => void;
};

export const SqlEditorPane = memo(function SqlEditorPane({
  editorKey,
  value,
  extensions,
  editorRef,
  activeAiEdit,
  tabId,
  onChange,
  onAcceptAiEdit,
  onUndoAiEdit,
  onDropSqlFile,
  onSplitterPointerDown,
}: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [dropActive, setDropActive] = useState(false);

  const handleCreateEditor = useCallback(
    (v: EditorView) => {
      editorRef.current = v;
    },
    [editorRef],
  );

  function handleDragOver(e: DragEvent) {
    if (!onDropSqlFile) return;
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      if (!dropActive) setDropActive(true);
    }
  }

  function handleDragLeave(e: DragEvent) {
    if (wrapRef.current && !wrapRef.current.contains(e.relatedTarget as Node)) {
      setDropActive(false);
    }
  }

  function handleDrop(e: DragEvent) {
    if (!onDropSqlFile) return;
    setDropActive(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (!/\.(sql|txt)$/i.test(file.name)) return;
    e.preventDefault();
    void file.text().then((txt) => {
      onDropSqlFile(file.name.replace(/\.(sql|txt)$/i, ''), txt);
    });
  }

  return (
    <div
      ref={wrapRef}
      className={'db-editor' + (dropActive ? ' db-editor-drop' : '')}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="db-editor-split">
        <div className="db-editor-code">
          <CodeMirror
            key={editorKey}
            height="100%"
            theme="none"
            value={value}
            extensions={extensions}
            onCreateEditor={handleCreateEditor}
            onChange={onChange}
            basicSetup={BASIC_SETUP}
          />
        </div>
        {activeAiEdit && (
          <div className="db-diff-pane">
            <div className="db-diff-bar">
              <TriangleAlert size={12} />
              <strong className="grow">AI edit</strong>
              <Action
                icon={Check}
                label="Accept"
                primary
                title="Accept AI changes"
                click={() => onAcceptAiEdit(tabId)}
              />
              <Action
                icon={RotateCcw}
                label="Undo"
                title="Undo AI changes and restore previous SQL"
                click={() => onUndoAiEdit(tabId)}
              />
            </div>
            <div className="db-diff-body">
              <SimpleDiff before={activeAiEdit.before} after={activeAiEdit.after} fill />
            </div>
          </div>
        )}
      </div>
      {dropActive && (
        <div className="db-drop-overlay">
          <FileCode2 size={20} /> Drop .sql file to open in a new tab
        </div>
      )}
      <div
        className="db-split db-horizontal"
        onPointerDown={(e) => onSplitterPointerDown(e, wrapRef.current)}
      />
    </div>
  );
});
