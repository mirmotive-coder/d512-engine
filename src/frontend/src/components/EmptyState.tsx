// ─── EMPTY STATE ─────────────────────────────────────────────────────────────

import { Loader2, Radio } from "lucide-react";

interface EmptyStateProps {
  message: string;
  subMessage?: string;
  loading?: boolean;
}

export function EmptyState({ message, subMessage, loading }: EmptyStateProps) {
  return (
    <div
      className="flex flex-col items-center justify-center py-24 gap-4"
      data-ocid="empty-state"
    >
      {loading ? (
        <Loader2 size={32} className="text-primary animate-spin" />
      ) : (
        <Radio size={32} className="text-muted-foreground/40" />
      )}
      <div className="text-center">
        <p className="font-mono text-sm text-muted-foreground">{message}</p>
        {subMessage && (
          <p className="text-xs text-muted-foreground/60 mt-1 max-w-md data-mono">
            {subMessage}
          </p>
        )}
      </div>
    </div>
  );
}
