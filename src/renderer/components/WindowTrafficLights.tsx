import React from 'react';

interface WindowTrafficLightsProps {
  className?: string;
}

/** Interactive window controls mirroring macOS traffic lights on non-macOS frames. */
export function WindowTrafficLights({ className }: WindowTrafficLightsProps): React.ReactElement | null {
  if (window.gphotos?.platform === 'darwin') return null;

  return (
    <div
      className={className ? `ap-traffic ${className}` : 'ap-traffic'}
      role="group"
      aria-label="Window controls"
    >
      <button
        type="button"
        className="ap-tl-close"
        aria-label="Close window"
        title="Close"
        onClick={() => void window.gphotos?.closeWindow()}
      >
        <span aria-hidden="true">×</span>
      </button>
      <button
        type="button"
        className="ap-tl-min"
        aria-label="Minimize window"
        title="Minimize"
        onClick={() => void window.gphotos?.minimizeWindow()}
      >
        <span aria-hidden="true">−</span>
      </button>
      <button
        type="button"
        className="ap-tl-max"
        aria-label="Maximize or restore window"
        title="Maximize / Restore"
        onClick={() => void window.gphotos?.toggleMaximizeWindow()}
      >
        <span aria-hidden="true">+</span>
      </button>
    </div>
  );
}
