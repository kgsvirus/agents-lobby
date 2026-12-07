'use client';

import { useEffect, useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { ApiError } from '../lib/api';
import {
  CAPABILITIES,
  createTag,
  deleteTag,
  fetchRoles,
  fetchTags,
  renameTag,
  saveRole,
  type RoleRow,
  type Tag,
} from '../lib/tasks';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { Input } from './ui/input';

const failureText = (err: unknown, fallback: string): string =>
  err instanceof ApiError ? err.message : fallback;

// Human-only settings: the tag list and the role capability matrix. Both
// sections load on open; a failed read keeps the last good lists on screen.
export function SettingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [tags, setTags] = useState<Tag[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string[]>>({});
  const [newTag, setNewTag] = useState('');
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [savingRole, setSavingRole] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    Promise.all([fetchTags(), fetchRoles()])
      .then(([nextTags, nextRoles]) => {
        if (!live) return;
        setTags(nextTags);
        setRoles(nextRoles);
        setDrafts(Object.fromEntries(nextRoles.map((row) => [row.role, row.capabilities])));
        setError('');
      })
      .catch((err) => {
        if (live) setError(failureText(err, 'Could not load settings'));
      });
    return () => {
      live = false;
    };
  }, [open]);

  const addTag = async () => {
    const name = newTag.trim();
    if (name === '' || adding) return;
    setAdding(true);
    setError('');
    try {
      const created = await createTag(name);
      setTags((prev) => [...prev.filter((tag) => tag.id !== created.id), created]);
      setNewTag('');
    } catch (err) {
      setError(failureText(err, 'Could not create the tag'));
    } finally {
      setAdding(false);
    }
  };

  const submitRename = async () => {
    if (editing === null) return;
    const name = editing.name.trim();
    if (name === '') return;
    setRenaming(true);
    setError('');
    try {
      const next = await renameTag(editing.id, name);
      setTags((prev) => prev.map((tag) => (tag.id === next.id ? next : tag)));
      setEditing(null);
    } catch (err) {
      setError(failureText(err, 'Could not rename the tag'));
    } finally {
      setRenaming(false);
    }
  };

  const removeTag = async (tag: Tag) => {
    setDeletingId(tag.id);
    setError('');
    try {
      await deleteTag(tag.id);
      setTags((prev) => prev.filter((row) => row.id !== tag.id));
    } catch (err) {
      setError(failureText(err, 'Could not delete the tag'));
    } finally {
      setDeletingId(null);
    }
  };

  const toggleCapability = (row: RoleRow, capability: string) => {
    const current = drafts[row.role] ?? row.capabilities;
    const next = current.includes(capability)
      ? current.filter((name) => name !== capability)
      : [...current, capability];
    setDrafts((prev) => ({ ...prev, [row.role]: next }));
  };

  const persistRole = async (row: RoleRow) => {
    setSavingRole(row.role);
    setError('');
    const draft = drafts[row.role] ?? row.capabilities;
    try {
      const saved = await saveRole(
        row.role,
        CAPABILITIES.filter((capability) => draft.includes(capability)),
      );
      setRoles((prev) => prev.map((item) => (item.role === saved.role ? saved : item)));
      setDrafts((prev) => ({ ...prev, [saved.role]: saved.capabilities }));
    } catch (err) {
      setError(failureText(err, 'Could not save the role'));
    } finally {
      setSavingRole(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Tags &amp; roles</DialogTitle>
          <DialogDescription>
            Tags are shared across every project; capabilities decide what each role may do on
            the task board.
          </DialogDescription>
        </DialogHeader>

        {error !== '' && <p className="text-sm text-destructive">{error}</p>}

        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-medium">Tags</h2>
          <ul className="flex flex-col gap-1">
            {tags.map((tag) => (
              <li key={tag.id} className="flex items-center gap-1.5">
                {editing?.id === tag.id ? (
                  <>
                    <Input
                      aria-label={`Rename ${tag.name}`}
                      value={editing.name}
                      onChange={(e) => setEditing({ id: tag.id, name: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void submitRename();
                        if (e.key === 'Escape') setEditing(null);
                      }}
                    />
                    <Button size="sm" disabled={renaming} onClick={() => void submitRename()}>
                      Save
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setEditing(null)}>
                      Cancel
                    </Button>
                  </>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 truncate text-sm">{tag.name}</span>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Rename ${tag.name}`}
                      onClick={() => setEditing({ id: tag.id, name: tag.name })}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Delete ${tag.name}`}
                      disabled={deletingId === tag.id}
                      onClick={() => void removeTag(tag)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </>
                )}
              </li>
            ))}
            {tags.length === 0 && (
              <li className="text-sm text-muted-foreground">No tags yet.</li>
            )}
          </ul>

          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void addTag();
            }}
          >
            <label htmlFor="new-tag-name" className="sr-only">
              New tag name
            </label>
            <Input
              id="new-tag-name"
              value={newTag}
              onChange={(e) => setNewTag(e.target.value)}
              placeholder="New tag"
              autoComplete="off"
            />
            <Button type="submit" size="sm" disabled={adding || newTag.trim() === ''}>
              Add
            </Button>
          </form>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-medium">Roles</h2>
          {roles.map((row) => {
            const checked = drafts[row.role] ?? row.capabilities;
            const saving = savingRole === row.role;
            return (
              <div key={row.role} role="group" aria-label={row.role} className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">{row.role}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={saving}
                    onClick={() => void persistRole(row)}
                  >
                    Save
                  </Button>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                  {CAPABILITIES.map((capability) => (
                    <label key={capability} className="flex items-center gap-1.5 text-xs">
                      <Checkbox
                        aria-label={capability}
                        checked={checked.includes(capability)}
                        disabled={saving}
                        onCheckedChange={() => toggleCapability(row, capability)}
                      />
                      {capability}
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
          {roles.length === 0 && (
            <p className="text-sm text-muted-foreground">No roles yet.</p>
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}
