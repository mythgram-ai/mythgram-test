import React, { useEffect, useState } from 'react';
import { DEFAULT_LOGO } from './types';

export const AgentLogo: React.FC<{
  src: string;
  size: number;
  radius?: number;
  ring?: boolean;
}> = ({ src, size, radius = 10, ring = false }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return (
    <span
      className={`ma-agent-logo${ring ? ' is-ring' : ''}`}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
      }}
    >
      <img
        src={failed ? DEFAULT_LOGO : src || DEFAULT_LOGO}
        alt=""
        onError={() => setFailed(true)}
      />
    </span>
  );
};

export const AgentStatusDot: React.FC<{ status: string }> = ({ status }) => (
  <span className={`ma-status-dot is-${status}`} title={status} aria-label={status} />
);