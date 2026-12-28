import { Fragment, useLayoutEffect, useRef, type CSSProperties } from 'react';

export interface FlowStep {
  label: string;
  detail?: string;
}

export function FlowDiagram({
  steps,
  label,
  compact = false,
  className = '',
}: {
  steps: Array<string | FlowStep>;
  label: string;
  compact?: boolean;
  className?: string;
}) {
  const normalized = steps.map((step) => (typeof step === 'string' ? { label: step } : step));
  const rootRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const markWrappedArrows = () => {
      const arrows = root.querySelectorAll<HTMLElement>('.flow-arrow');
      arrows.forEach((arrow) => {
        const prev = arrow.previousElementSibling;
        const next = arrow.nextElementSibling;
        if (!prev || !next) return;
        const a = prev.getBoundingClientRect();
        const b = next.getBoundingClientRect();
        const sameRow = Math.abs(a.top - b.top) < Math.min(a.height, b.height) / 2;
        arrow.classList.toggle('is-wrapped', !sameRow);
      });
    };
    markWrappedArrows();
    const observer = new ResizeObserver(markWrappedArrows);
    observer.observe(root);
    document.fonts?.ready.then(markWrappedArrows).catch(() => {});
    return () => observer.disconnect();
  });
  return (
    <div
      ref={rootRef}
      className={`flow-diagram ${compact ? 'flow-compact' : ''} ${className}`.trim()}
      role="list"
      aria-label={label}
    >
      {normalized.map((step, index) => (
        <Fragment key={`${index}-${step.label}`}>
          <span className="flow-node" role="listitem" style={{ '--flow-i': index } as CSSProperties}>
            <span className="flow-node-main">
              <span className="flow-node-no" aria-hidden="true">
                {String(index + 1).padStart(2, '0')}
              </span>
              {step.label}
            </span>
            {step.detail && <small>{step.detail}</small>}
          </span>
          {index < normalized.length - 1 && (
            <span className="flow-arrow" aria-hidden="true">
              →
            </span>
          )}
        </Fragment>
      ))}
    </div>
  );
}
