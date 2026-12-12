import { useProjects } from '../../hooks/useProjects';
import type { Navigate } from '../../lib/hash-route';
import { FolderIcon } from '../icons';

/** Grouping metadata only; opening a project performs fresh member reads. */
export function ProjectsSidebar({ agentId, navigate }: { agentId: string; navigate: Navigate }) {
  const view = useProjects(agentId, null);
  return (
    <nav aria-label="Projects" className="session-projects">
      <div className="project-row">
        <h3>Projects</h3>
        <button
          type="button"
          className="studio-tool-button"
          onClick={() => navigate({ kind: 'project', projectId: null })}
        >
          {view.projects.length ? 'View all' : 'New project'}
        </button>
      </div>
      {view.projects.length > 0 && (
        <div className="session-project-list">
          {view.projects.map((project) => (
            <button
              key={project.id}
              type="button"
              className="session-row-button"
              onClick={() => navigate({ kind: 'project', projectId: project.id })}
            >
              <FolderIcon size={15} />
              <span className="session-title">{project.title}</span>
            </button>
          ))}
        </div>
      )}
      {view.error && <p role="status">Project list unavailable.</p>}
    </nav>
  );
}
