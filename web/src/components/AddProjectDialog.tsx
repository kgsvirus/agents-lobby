'use client';

import { useEffect, useState } from 'react';
import { ApiError } from '../lib/api';
import {
  addProject,
  fetchAvailableProjects,
  fetchProjects,
  removeProject,
  type ProjectCandidate,
  type RegisteredProject,
} from '../lib/projects';
import { Button } from './ui/button';
import type { TaskCounts } from '../lib/tasks';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';

const failureText = (err: unknown, fallback: string): string =>
  err instanceof ApiError ? err.message : fallback;

// Human-only project registry: add a folder offered by the server (the
// projects/ children and the lobby repository itself), and remove a project
// without touching its tasks. Both lists load on open; a failed read keeps the
// last good lists on screen. A project whose tasks total is non-zero cannot be
// removed: its Remove action is disabled with the count, mirroring the server.
export function AddProjectDialog({
  open,
  onOpenChange,
  onChanged,
  counts,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
  counts: TaskCounts;
}) {
  const [projects, setProjects] = useState<RegisteredProject[]>([]);
  const [available, setAvailable] = useState<ProjectCandidate[]>([]);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [addingPath, setAddingPath] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<number | null>(null);
  const [error, setError] = useState('');

  const taskTotal = (name: string): number =>
    (counts[name]?.phases ?? []).reduce((sum, n) => sum + n, 0);

  useEffect(() => {
    if (!open) return;
    let live = true;
    // A reopened dialog starts clean: no stale confirmation or error text.
    setConfirming(null);
    setError('');
    Promise.all([fetchProjects(), fetchAvailableProjects()])
      .then(([nextProjects, nextAvailable]) => {
        if (!live) return;
        setProjects(nextProjects);
        setAvailable(nextAvailable);
        setError('');
      })
      .catch((err) => {
        if (live) setError(failureText(err, 'Could not load projects'));
      });
    return () => {
      live = false;
    };
  }, [open]);

  const add = async (candidate: ProjectCandidate) => {
    if (addingPath !== null) return;
    setAddingPath(candidate.path);
    setError('');
    try {
      const created = await addProject({ name: candidate.name, path: candidate.path });
      setProjects((prev) => [...prev, created]);
      setAvailable((prev) => prev.filter((row) => row.path !== candidate.path));
      onChanged();
    } catch (err) {
      setError(failureText(err, 'Could not add the project'));
    } finally {
      setAddingPath(null);
    }
  };

  const remove = async (project: RegisteredProject) => {
    setRemovingId(project.id);
    setError('');
    try {
      await removeProject(project.id);
      setProjects((prev) => prev.filter((row) => row.id !== project.id));
      setAvailable((prev) => [...prev, { name: project.name, path: project.path }]);
      setConfirming(null);
      onChanged();
    } catch (err) {
      setError(failureText(err, 'Could not remove the project'));
      setConfirming(null);
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Projects</DialogTitle>
          <DialogDescription>
            Register a folder so agents can work in it: a folder under projects/ or this lobby
            repository itself. Removing a project keeps its tasks.
          </DialogDescription>
        </DialogHeader>

        {error !== '' && <p className="text-sm text-destructive">{error}</p>}

        <section aria-labelledby="add-project-available" className="flex flex-col gap-2">
          <h2 id="add-project-available" className="text-sm font-medium">
            Available
          </h2>
          <ul className="flex flex-col gap-1">
            {available.map((candidate) => (
              <li key={candidate.path} className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{candidate.name}</p>
                  <p className="truncate text-xs text-muted-foreground">{candidate.path}</p>
                </div>
                <Button
                  size="sm"
                  aria-label={`Add ${candidate.name}`}
                  disabled={addingPath !== null}
                  onClick={() => void add(candidate)}
                >
                  Add
                </Button>
              </li>
            ))}
            {available.length === 0 && (
              <li className="text-sm text-muted-foreground">No folders left to add.</li>
            )}
          </ul>
        </section>

        <section aria-labelledby="add-project-added" className="flex flex-col gap-2">
          <h2 id="add-project-added" className="text-sm font-medium">
            Added
          </h2>
          <ul className="flex flex-col gap-1">
            {projects.map((project) => {
              const tasks = taskTotal(project.name);
              return (
                <li key={project.id} className="flex items-center gap-2">
                  {confirming === project.id ? (
                    <>
                      <span className="min-w-0 flex-1 text-sm">
                        Remove {project.name}? Its tasks are kept.
                      </span>
                      <Button
                        size="sm"
                        disabled={removingId === project.id}
                        onClick={() => void remove(project)}
                      >
                        Confirm
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={removingId === project.id}
                        onClick={() => setConfirming(null)}
                      >
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm">{project.name}</p>
                        <p className="truncate text-xs text-muted-foreground">{project.path}</p>
                      </div>
                      {tasks > 0 && (
                        <span className="text-xs text-muted-foreground">
                          {tasks} {tasks === 1 ? 'task' : 'tasks'}
                        </span>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Remove ${project.name}`}
                        // A task-bearing project is refused by the server; the
                        // count above explains the disabled action.
                        disabled={tasks > 0}
                        onClick={() => setConfirming(project.id)}
                      >
                        Remove
                      </Button>
                    </>
                  )}
                </li>
              );
            })}
            {projects.length === 0 && (
              <li className="text-sm text-muted-foreground">No projects registered yet.</li>
            )}
          </ul>
        </section>
      </DialogContent>
    </Dialog>
  );
}
