import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export default function MessageMarkdown({ content }: { content: string }) {
  return <Markdown remarkPlugins={[remarkGfm]} components={{
    table: ({ children }) => <div className="markdown-table"><table>{children}</table></div>,
  }}>{content}</Markdown>;
}
