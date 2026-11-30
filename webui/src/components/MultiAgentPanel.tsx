import React, { useMemo } from 'react';
import { Crown, Users, Loader2 } from 'lucide-react';

export interface TeamParticipant {
  id: string;
  name: string;
  description: string;
  logo: string | null;
  is_leader: boolean;
  stream_id: string;
  is_running: boolean;
  message_count?: number;
}

interface MultiAgentPanelProps {
  teamName: string;
  teamLogo?: string | null;
  participants: TeamParticipant[];
  selectedPersonaId: string | null;
  activePersonaIds: string[];
  onSelect: (personaId: string) => void;
  onClose: () => void;
}

const ParticipantLogo: React.FC<{ src: string | null; size: number; leader: boolean }> = ({
  src,
  size,
  leader,
}) => {
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => setFailed(false), [src]);
  return (
    <span
      className={`ma-avatar ${leader ? 'is-leader' : ''}`}
      style={{ width: size, height: size }}
    >
      <img
        src={failed || !src ? '/logo.svg' : src}
        alt=""
        onError={() => setFailed(true)}
      />
    </span>
  );
};

/**
 * Left-side team panel rendered inside the existing ChatPage.
 * The team leader is always first, followed by every team member.
 */
export const MultiAgentPanel: React.FC<MultiAgentPanelProps> = ({
  teamName,
  teamLogo,
  participants,
  selectedPersonaId,
  activePersonaIds,
  onSelect,
}) => {
  const ordered = useMemo(() => {
    const leader = participants.filter((p) => p.is_leader);
    const members = participants.filter((p) => !p.is_leader);
    return [...leader, ...members];
  }, [participants]);

  return (
    <div className="ma-team-panel">
      <div className="ma-team-panel-header">
        <span className="ma-team-logo">
          <img src={teamLogo || '/logo.svg'} alt="" />
        </span>
        <div style={{ minWidth: 0 }}>
          <div className="ma-team-name">{teamName}</div>
          <div className="ma-team-sub">
            {participants.filter((p) => p.is_leader).length > 0 ? 'Team Leader' : 'Team'} +{' '}
            {participants.filter((p) => !p.is_leader).length} member
            {participants.filter((p) => !p.is_leader).length === 1 ? '' : 's'}
          </div>
        </div>
      </div>

      <div className="ma-team-panel-section">LEADER</div>
      <div className="ma-participant-list">
        {ordered
          .filter((p) => p.is_leader)
          .map((participant) => (
            <ParticipantRow
              key={participant.id}
              participant={participant}
              selected={selectedPersonaId === participant.id}
              active={activePersonaIds.includes(participant.id)}
              onSelect={onSelect}
            />
          ))}
      </div>

      <div className="ma-team-panel-section">
        MEMBERS ({ordered.filter((p) => !p.is_leader).length})
      </div>
      <div className="ma-participant-list">
        {ordered.filter((p) => !p.is_leader).length === 0 && (
          <div className="ma-participant-empty">No team members yet.</div>
        )}
        {ordered
          .filter((p) => !p.is_leader)
          .map((participant) => (
            <ParticipantRow
              key={participant.id}
              participant={participant}
              selected={selectedPersonaId === participant.id}
              active={activePersonaIds.includes(participant.id)}
              onSelect={onSelect}
            />
          ))}
      </div>
    </div>
  );
};

const ParticipantRow: React.FC<{
  participant: TeamParticipant;
  selected: boolean;
  active: boolean;
  onSelect: (personaId: string) => void;
}> = ({ participant, selected, active, onSelect }) => (
  <button
    type="button"
    className={`ma-participant ${selected ? 'is-selected' : ''}`}
    onClick={() => onSelect(participant.id)}
    title={participant.description || participant.name}
  >
    <ParticipantLogo src={participant.logo} size={26} leader={participant.is_leader} />
    <span className="ma-participant-name">{participant.name}</span>
    {participant.is_running ? (
      <Loader2 size={12} className="spin ma-participant-status" />
    ) : active ? (
      <span className="ma-participant-status is-working" title="Involved in the current task">
        <Crown size={11} />
      </span>
    ) : participant.is_leader ? (
      <Crown size={11} className="ma-participant-crown" />
    ) : (
      <Users size={11} className="ma-participant-crown" />
    )}
  </button>
);