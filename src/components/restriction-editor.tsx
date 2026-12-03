"use client";

import { X } from "lucide-react";
import { useState } from "react";

import { removeRestrictionAction, setRestrictionAction } from "@/app/items/actions";

import { ActionForm } from "./action-form";
import { Checkbox, Notice } from "./fields";
import { PersonPicker, type PickedPerson } from "./person-picker";

type Named = { id: string; name: string };

/**
 * Who can see an item (12.5, D21, D23): people who can browse the project, and groups that hold a
 * role on it or that the editor belongs to. The editor must stay in, directly or through a group.
 */
export function RestrictionEditor({
  itemId,
  projectId,
  me,
  restricted,
  people,
  groups,
  availableGroups,
}: {
  itemId: string;
  projectId: string;
  me: Named;
  restricted: boolean;
  people: Named[];
  groups: Named[];
  availableGroups: Named[];
}) {
  const [chosen, setChosen] = useState<PickedPerson[]>(restricted ? people : [me]);
  const [chosenGroups, setChosenGroups] = useState<Set<string>>(
    new Set(groups.map((group) => group.id)),
  );
  const offered = [
    ...availableGroups,
    ...groups.filter((group) => !availableGroups.some((other) => other.id === group.id)),
  ];

  return (
    <div>
      <ActionForm
        action={setRestrictionAction}
        submit={restricted ? "Save restriction" : "Restrict this item"}
      >
        <input type="hidden" name="itemId" value={itemId} />
        {chosen.map((person) => (
          <input key={person.id} type="hidden" name="userId" value={person.id} />
        ))}
        {[...chosenGroups].map((groupId) => (
          <input key={groupId} type="hidden" name="groupId" value={groupId} />
        ))}
        <fieldset className="w-full">
          <legend className="mb-1 text-sm font-semibold">People</legend>
          <ul aria-label="People who can see this item" className="mb-2 flex flex-wrap gap-1.5">
            {chosen.map((person) => (
              <li
                key={person.id}
                className="inline-flex items-center gap-1 rounded-full border border-line py-0.5 pr-1 pl-2.5 text-sm"
              >
                {person.name}
                {person.id === me.id && <span className="text-muted">(you)</span>}
                <button
                  type="button"
                  aria-label={`Remove ${person.name}`}
                  title={`Remove ${person.name}`}
                  onClick={() => setChosen((list) => list.filter((p) => p.id !== person.id))}
                  className="inline-flex size-6 items-center justify-center rounded-full hover:bg-hover"
                >
                  <X aria-hidden size={14} />
                </button>
              </li>
            ))}
          </ul>
          <PersonPicker
            kind="project"
            projectId={projectId}
            label="Add a person"
            exclude={chosen.map((person) => person.id)}
            onPick={(person) => setChosen((list) => [...list, person])}
          />
        </fieldset>
        {offered.length > 0 && (
          <fieldset>
            <legend className="mb-1 text-sm font-semibold">Groups</legend>
            {offered.map((group) => (
              <Checkbox
                key={group.id}
                label={group.name}
                checked={chosenGroups.has(group.id)}
                onChange={(event) => {
                  const next = new Set(chosenGroups);
                  if (event.target.checked) next.add(group.id);
                  else next.delete(group.id);
                  setChosenGroups(next);
                }}
              />
            ))}
          </fieldset>
        )}
        <Notice kind="info">
          Only these people, and members of these groups who can browse the project, will see the
          item and its subtasks. Keep yourself in.
        </Notice>
      </ActionForm>
      {restricted && (
        <ActionForm action={removeRestrictionAction} submit="Remove restriction">
          <input type="hidden" name="itemId" value={itemId} />
        </ActionForm>
      )}
    </div>
  );
}
