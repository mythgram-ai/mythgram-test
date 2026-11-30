import React from 'react';
import { Crown, Users } from 'lucide-react';
import {
  DEFAULT_AGENT_LOGO,
  MULTI_AGENT_LEADER_ID,
  MultiAgentTeamView,
} from '../lib/multiAgents';

interface MultiAgentRailProps {
  team: MultiAgentTeamView;
  activeAgentId: string;
  onSelectAgent: (agentId: string) => void;
}

const AgentAvatar: React.FC<{ src?: string; size?: number }> = ({ src, size = 32 }) => {
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => setFailed(false), [src]);
  return (
    <span
      className="multi-agent-avatar"
      style={{ width: size, height: size }}
    >
      <img
        src={failed || !src ? DEFAULT_AGENT_LOGO : src}
        alt=""
        onError={() => setFailed(true)}
      />
    </span>
  );
};

export const MultiAgentRail: React.FC<MultiAgentRailProps> = ({
  team,
  activeAgentId,
  onSelectAgent,
}) => {
  return (
    <aside className="multi-agent-rail" aria-label="Multi-agent team">
      <div className="multi-agent-rail-head">
        <AgentAvatar src={team.logo} size={34} />
        <div className="multi-agent-rail-head-text">
          <strong>{team.name}</strong>
          <span>Multi-Agent Team</span>
        </div>
      </div>

      <div className="multi-agent-rail-section-label">
        <Crown size={11} />
        <span>Team Leader</span>
      </div>
      <button
        type="button"
        className={`multi-agent-member ${
          activeAgentId === MULTI_AGENT_LEADER_ID ? 'is-active' : ''
        }`}
        onClick={() => onSelectAgent(MULTI_AGENT_LEADER_ID)}
      >
        <AgentAvatar src={team.leader.logo} size={30} />
        <span className="multi-agent-member-text">
          <strong>{team.leader.name}</strong>
          <small>{team.leader.description || 'Leads the team'}</small>
        </span>
      </button>

      <div className="multi-agent-rail-section-label">
        <Users size={11} />
        <span>Team Members ({team.members.length})</span>
      </div>
      <div className="multi-agent-rail-members">
        {team.members.length === 0 && (
          <div className="multi-agent-rail-empty">
            This team has no members yet.
          </div>
        )}
        {team.members.map((member) => (
          <button
            type="button"
            key={member.id}
            className={`multi-agent-member ${
              activeAgentId === member.id ? 'is-active' : ''
            }`}
            onClick={() => onSelectAgent(member.id)}
          >
            <AgentAvatar src={member.logo} size={30} />
            <span className="multi-agent-member-text">
              <strong>{member.name}</strong>
              <small>{member.description || 'Team member'}</small>
            </span>
          </button>
        ))}
      </div>
    </aside>
  );
};
