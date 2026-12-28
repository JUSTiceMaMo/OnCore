import { Fragment, type CSSProperties } from 'react';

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
  return (
    <div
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
