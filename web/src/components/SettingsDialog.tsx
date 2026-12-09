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

// Human-only settings, split in two dialogs' worth of content: the tag list and
// the role capability matrix. Each opens on its own section and loads only that
// section's data; a failed read keeps the last good list on screen.
export function SettingsDialog({
  open,
  section,
  onOpenChange,
}: {
  open: boolean;
  section: 'tags' | 'roles';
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
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    let live = true;
    const fail = (err: unknown) => {
      if (live) setError(failureText(err, `Could not load the ${section}`));
    };
    if (section === 'tags') {
      fetchTags()
        .then((next) => {
          if (!live) return;
          setTags(next);
          setError('');
        })
        .catch(fail);
    } else {
      fetchRoles()
        .then((next) => {
          if (!live) return;
          setRoles(next);
          setDrafts(Object.fromEntries(next.map((row) => [row.role, row.capabilities])));
          setError('');
        })
        .catch(fail);
    }
    return () => {
      live = false;
    };
  }, [open, section]);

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

  // One Save for the whole matrix: every role whose draft differs from what the
  // server holds is PUT in turn. Roles are separate rows server-side, so a
  // refusal stops the rest and leaves the earlier saves standing.
  const dirty = roles.filter((row) => {
    const draft = [...(drafts[row.role] ?? row.capabilities)].sort().join(',');
    return draft !== [...row.capabilities].sort().join(',');
  });

  const saveAll = async () => {
    if (dirty.length === 0 || saving) return;
    setSaving(true);
    setError('');
    for (const row of dirty) {
      const draft = drafts[row.role] ?? row.capabilities;
      try {
        const saved = await saveRole(
          row.role,
          CAPABILITIES.filter((capability) => draft.includes(capability)),
        );
        setRoles((prev) => prev.map((item) => (item.role === saved.role ? saved : item)));
        setDrafts((prev) => ({ ...prev, [saved.role]: saved.capabilities }));
      } catch (err) {
        setError(failureText(err, `Could not save the ${row.role} role`));
        break;
      }
    }
    setSaving(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{section === 'tags' ? 'Tags' : 'Roles'}</DialogTitle>
          <DialogDescription>
            {section === 'tags'
              ? 'Tags are shared across every project and label tasks.'
              : 'Capabilities decide what each role may do on the task board.'}
          </DialogDescription>
        </DialogHeader>

        {error !== '' && <p className="text-sm text-destructive">{error}</p>}

        {section === 'tags' && (
          <section className="flex flex-col gap-2">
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
        )}

        {section === 'roles' && (
          <section className="flex flex-col gap-3">
            {roles.map((row) => {
              const checked = drafts[row.role] ?? row.capabilities;
              const locked = row.role === 'human' || row.role === 'system';
              return (
                <div
                  key={row.role}
                  role="group"
                  aria-label={row.role}
                  className="flex flex-col gap-1.5"
                >
                  <span className="text-sm font-medium">
                    {row.role}
                    {locked ? ' (immutable)' : ''}
                  </span>
                  <div className="flex flex-wrap gap-x-4 gap-y-1.5 pl-4">
                    {CAPABILITIES.map((capability) => (
                      <label key={capability} className="flex items-center gap-1.5 text-xs">
                        <Checkbox
                          aria-label={capability}
                          checked={checked.includes(capability)}
                          disabled={saving || locked}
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
            <div className="flex items-center justify-end gap-2">
              <span className="text-xs text-muted-foreground">
                {dirty.length > 0 ? `${dirty.length} changed` : ''}
              </span>
              <Button size="sm" disabled={dirty.length === 0 || saving} onClick={() => void saveAll()}>
                Save
              </Button>
            </div>
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
}
