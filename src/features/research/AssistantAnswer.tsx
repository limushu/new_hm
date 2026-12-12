import { memo } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const plugins = [remarkGfm];
const elements: Components = {
  h1: ({ children }) => <h3>{children}</h3>,
  h2: ({ children }) => <h3>{children}</h3>,
  a: ({ children, href }) =>
    href && /^https?:\/\//i.test(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <>{children}</>
    ),
  img: ({ alt }) => <>{alt}</>,
  table: ({ children }) => (
    <div className="ca-table-scroll" role="region" aria-label="答复中的表格" tabIndex={0}>
      <table>{children}</table>
    </div>
  ),
};

export default memo(function AssistantAnswer({ text }: { text: string }) {
  return (
    <div className="ca-answer">
      <Markdown remarkPlugins={plugins} components={elements}>
        {text}
      </Markdown>
    </div>
  );
});
