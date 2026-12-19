// Keep the editor and its locale off the path to the document shell. No
// engine code is needed to close a slow load or open the original externally.
import {
  DocxEditor,
  LocaleProvider,
  useChromeTranslate,
  type DocxEditorRef,
} from '@docx-editor.dev/react';
import zhCN from '@docx-editor.dev/i18n/zh-CN';
import { useTheme } from '../../components/ThemeProvider';
import '@docx-editor.dev/react/styles.css';

const browserFonts = [] as const;
const fitWidth = { type: 'fit', fit: 'pageWidth', maxZoom: 1.4 } as const;
function EditingToolbar({ save }: { save: () => void }) {
  const t = useChromeTranslate();
  return <DocxEditor.Toolbar t={t} onSave={save} />;
}

export type WordInstance = NonNullable<ReturnType<DocxEditorRef['getEditor']>>;

export default function WordEngine({
  bytes,
  editing,
  paper = false,
  zoom,
  save,
  onReady,
  onEdit,
}: {
  bytes: Uint8Array<ArrayBuffer>;
  editing: boolean;
  paper?: boolean;
  zoom: string;
  save: () => void;
  onReady: (engine: WordInstance) => void;
  onEdit: () => void;
}) {
  const { theme } = useTheme();
  return (
    <LocaleProvider i18n={zhCN}>
      <DocxEditor.Root
        document={bytes}
        mode={editing ? 'edit' : 'view'}
        fonts={browserFonts}
        localFonts="detect"
        locale="zh-CN"
        colorMode={paper ? 'light' : theme}
        zoomMode={zoom === 'fit' ? fitWidth : { type: 'fixed' }}
        zoom={zoom === 'fit' ? undefined : Number(zoom)}
        onReady={onReady}
        onChange={(change) => {
          if (editing && !change.source) onEdit();
        }}
      >
        {editing && <EditingToolbar save={save} />}
        <DocxEditor.Viewport className="word-viewport">
          <DocxEditor.Content />
        </DocxEditor.Viewport>
        <DocxEditor.OpenFailure />
        {editing && <DocxEditor.RefusalNotice />}
      </DocxEditor.Root>
    </LocaleProvider>
  );
}
