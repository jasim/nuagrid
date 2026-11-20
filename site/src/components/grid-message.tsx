import type { ReactNode } from "react";

export function GridMessage({ children }: { children: ReactNode }) {
  return (
    <div className="homepage-grid-message flex h-64 items-center justify-center gap-3 border border-docs-rule bg-docs-surface p-4 text-[0.92rem] text-docs-muted max-[760px]:min-h-56 max-[760px]:flex-col max-[760px]:items-start">
      {children}
    </div>
  );
}
