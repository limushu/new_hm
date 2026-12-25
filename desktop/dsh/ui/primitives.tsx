import { createContext, useContext, type ReactNode, type ButtonHTMLAttributes } from 'react';
import ReactMarkdown, { type ExtraProps } from 'react-markdown';
import markdown from '@deepseek-ai/dsh-client-ui-primitives/src/client/markdown/MarkdownText.module.css';
import remarkGfm from 'remark-gfm';
export {
  Check as IconCheckOutlineRegular,
  ChevronDown as IconChevronDownOutlineRegular,
  ChevronLeft as IconChevronLeftOutlineRegular,
  ChevronRight as IconChevronRightOutlineRegular,
  ChevronUp as IconChevronUpOutlineRegular,
  X as IconCloseOutlineRegular,
  SquarePen as IconEditOutlineRegular,
} from 'lucide-react';
export const clsx = (...classes: unknown[]) => classes.filter(Boolean).join(' ');
export function Button({
  variant,
  icon,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant: string; icon?: ReactNode }) {
  return (
    <button type="button" className={clsx('dsh-button', 'dsh-' + variant, className)} {...props}>
      {icon}
      {children}
    </button>
  );
}
type FileLink = {
  path: (href: string) => string | undefined;
  render: (path: string, children: ReactNode) => ReactNode;
};
const FileLinks = createContext<FileLink | undefined>(undefined);
// Keep the renderer identity stable while a file action is in flight. No raw
// URL is ever put on a browser anchor, image, or other auto-loading element.
function MarkdownLink({ href, children }: { href?: string; children?: ReactNode }) {
  const links = useContext(FileLinks);
  return links && href ? links.render(href, children) : <>{children}</>;
}
function MarkdownTable({ children, node }: ExtraProps & { children?: ReactNode }) {
  const head = node?.children.find((item) => item.type === 'element' && item.tagName === 'thead');
  const row = head?.type === 'element' && head.children.find((item) => item.type === 'element');
  const wide = row && row.children.filter((item) => item.type === 'element').length >= 4;
  return (
    <div
      className={clsx(
        'dsh-table',
        markdown.tableScroll,
        wide ? 'md-table-wide' : markdown.tableFill,
      )}
      tabIndex={wide ? 0 : undefined}
      role="region"
      aria-label="表格"
    >
      <table>{children}</table>
    </div>
  );
}
type CodeBlock = (language: string, source: string) => ReactNode;
const CodeBlocks = createContext<CodeBlock | undefined>(undefined);
function MarkdownCode({ node, children, ...props }: ExtraProps & { children?: ReactNode }) {
  const codeBlock = useContext(CodeBlocks);
  const code = node?.children[0];
  if (codeBlock && code?.type === 'element' && code.tagName === 'code') {
    const classes = code.properties.className;
    const data = code.children[0];
    const language =
      Array.isArray(classes) &&
      classes.find((s) => typeof s === 'string' && s.startsWith('language-'));
    if (typeof language === 'string' && data?.type === 'text') {
      const view = codeBlock(language.slice(9), data.value);
      if (view != null) return <>{view}</>;
    }
  }
  return <pre {...props}>{children}</pre>;
}
export function MarkdownText({
  text,
  fileLink,
  codeBlock,
}: {
  text: string;
  labels?: unknown;
  fileLink?: FileLink;
  codeBlock?: CodeBlock;
}) {
  return (
    <FileLinks.Provider value={fileLink}>
      <CodeBlocks.Provider value={codeBlock}>
        <div className={markdown.markdown}>
          <ReactMarkdown
            skipHtml
            remarkPlugins={[remarkGfm]}
            urlTransform={(url, key, element) =>
              key === 'href' && element.tagName === 'a' ? (fileLink?.path(url) ?? '') : ''
            }
            components={{
              img: () => null,
              a: MarkdownLink,
              table: MarkdownTable,
              pre: MarkdownCode,
            }}
          >
            {text}
          </ReactMarkdown>
        </div>
      </CodeBlocks.Provider>
    </FileLinks.Provider>
  );
}
export function extractMarkdownPlainText(text: string, { mode }: { mode: string }) {
  return text.split(mode === 'first-line' ? /\n/ : /\n\n/)[0].replace(/^[#>*\s]+/, '');
}
export { StateDot } from './StateDot';
export function Tooltip({
  children,
  label,
}: {
  children: ReactNode;
  label: string;
  side?: string;
  portal?: boolean;
  delayMs?: number;
  disabled?: boolean;
}) {
  return <span title={label}>{children}</span>;
}
