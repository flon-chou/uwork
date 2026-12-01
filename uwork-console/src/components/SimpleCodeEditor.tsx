// 代码编辑器（Monaco/VS Code 内核；技能编辑器专用）：按文件扩展名映射语言，支持只读。
// 依赖 @monaco-editor/react（按需懒加载 Monaco；主题跟随浅色 vs）。

import MonacoEditor from '@monaco-editor/react';

/** 扩展名 → Monaco 语言标识（未命中回落 plaintext）。 */
const EXT_LANGUAGE_MAP: Record<string, string> = {
  md: 'markdown',
  markdown: 'markdown',
  yaml: 'yaml',
  yml: 'yaml',
  py: 'python',
  js: 'javascript',
  ts: 'typescript',
  json: 'json',
  sh: 'shell',
  bash: 'shell',
  sql: 'sql',
  html: 'html',
  xml: 'xml',
  css: 'css',
  txt: 'plaintext',
};

export function getLanguageFromFileName(fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  return EXT_LANGUAGE_MAP[ext] ?? 'plaintext';
}

export default function SimpleCodeEditor({
  value,
  onChange,
  fileName,
  readOnly = false,
  height = '100%',
}: {
  value: string;
  onChange?: (value: string) => void;
  fileName?: string;
  readOnly?: boolean;
  height?: string | number;
}) {
  const language = fileName ? getLanguageFromFileName(fileName) : 'plaintext';
  return (
    <div style={{height, minHeight: 0}}>
      <MonacoEditor
        theme="vs"
        language={language}
        value={value}
        onChange={next => onChange?.(next ?? '')}
        options={{
          readOnly,
          domReadOnly: readOnly,
          minimap: {enabled: false},
          fontSize: 12,
          lineHeight: 20,
          scrollBeyondLastLine: false,
          wordWrap: 'on',
          lineNumbers: 'on',
          glyphMargin: false,
          folding: true,
          renderLineHighlight: readOnly ? 'none' : 'line',
          overviewRulerLanes: 0,
          hideCursorInOverviewRuler: true,
          overviewRulerBorder: false,
          renderValidationDecorations: 'off',
          contextmenu: !readOnly,
          padding: {top: 12, bottom: 12},
          automaticLayout: true,
        }}
      />
    </div>
  );
}