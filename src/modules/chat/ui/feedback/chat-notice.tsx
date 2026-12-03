import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export function ChatNotice({
  icon: Icon,
  tone = 'warning',
  message,
  role,
  children,
}: {
  icon: LucideIcon;
  tone?: 'warning' | 'error';
  message: string;
  role?: 'status' | 'alert';
  children?: ReactNode;
}) {
  return (
    <div className="chat-notice" data-tone={tone}>
      <Icon size={16} aria-hidden="true" />
      <p role={role}>{message}</p>
      {children}
    </div>
  );
}
