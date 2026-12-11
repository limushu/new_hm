import { Bot } from 'lucide-react';

/** One small, friendly face across the workspace entrance and conversation. */
export default function AssistantMark({ size = 22 }: { size?: number }) {
  return (
    <span aria-hidden="true" className="assistant-mark" style={{ width: size, height: size }}>
      <Bot size={size} strokeWidth={1.75} />
      <i />
      <i />
    </span>
  );
}
