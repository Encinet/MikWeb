import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export function ChatNotice({
  icon: Icon,
  message,
  children,
}: {
  icon: LucideIcon;
  message: string;
  children?: ReactNode;
}) {
  return (
    <div className="chat-notice">
      <span className="chat-notice__icon" aria-hidden="true">
        <Icon size={16} />
      </span>
      <p className="chat-notice__copy" role="status">
        {message}
      </p>
      {children}
    </div>
  );
}
