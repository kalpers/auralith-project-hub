"use client";

import { useEffect, useId, useRef, useState } from "react";

import { findAssigneesAction, findProjectPeopleAction } from "@/app/items/actions";
import { findFieldPeopleAction } from "@/app/items/field-actions";

import { inputClass } from "./fields";

export type PickedPerson = { id: string; name: string };

/**
 * Finds a person by name (D7): for an assignee, people who can be assigned and see the item; for a
 * restriction, people who can browse the project; for a person field, people who can view the item, or browse
 * the project for a new one (Phase 10 D8). Names only, at most 10, from 2 characters.
 */
export function PersonPicker({
  kind,
  projectId,
  itemId,
  label,
  exclude = [],
  onPick,
  autoFocus = false,
}: {
  kind: "assignee" | "project" | "field";
  projectId: string;
  itemId?: string;
  label: string;
  exclude?: string[];
  onPick: (person: PickedPerson) => void;
  autoFocus?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<PickedPerson[]>([]);
  const [searched, setSearched] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const latest = useRef(0);

  useEffect(() => {
    const text = query.trim();
    if ([...text].length < 2) return;
    const ticket = ++latest.current;
    const timer = setTimeout(async () => {
      const result =
        kind === "assignee"
          ? await findAssigneesAction({ projectId, itemId, query: text })
          : kind === "field"
            ? await findFieldPeopleAction({ projectId, itemId, query: text })
            : await findProjectPeopleAction({ projectId, query: text });
      if (ticket !== latest.current) return;
      setFound(result.ok ? result.value : []);
      setSearched(true);
      setActive(0);
    }, 250);
    return () => clearTimeout(timer);
  }, [query, kind, projectId, itemId]);

  const shown = [...query.trim()].length < 2 ? [] : found.filter((p) => !exclude.includes(p.id));
  const open = shown.length > 0;
  const pick = (person: PickedPerson) => {
    onPick(person);
    setQuery("");
    setFound([]);
    setSearched(false);
  };

  return (
    <div className="relative w-full max-w-md">
      <label className="block text-sm font-medium">
        {label}
        <input
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open ? `${listId}-${active}` : undefined}
          autoComplete="off"
          autoFocus={autoFocus}
          maxLength={100}
          placeholder="Type at least 2 letters of a name"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSearched(false);
          }}
          onKeyDown={(event) => {
            if (!open) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setActive((index) => (index + step + shown.length) % shown.length);
            } else if (event.key === "Enter") {
              event.preventDefault();
              pick(shown[Math.min(active, shown.length - 1)]);
            } else if (event.key === "Escape") {
              setFound([]);
            }
          }}
          className={`mt-1 text-base font-normal ${inputClass}`}
        />
      </label>
      <ul
        id={listId}
        role="listbox"
        aria-label={`${label}: matches`}
        hidden={!open}
        className="absolute z-20 mt-1 w-full rounded-md border border-line bg-raised py-1 shadow-md"
      >
        {shown.map((person, index) => (
          <li
            key={person.id}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={index === active}
            className={`cursor-pointer px-3 py-1.5 text-sm ${
              index === active ? "bg-accent-soft text-accent" : "hover:bg-hover"
            }`}
            onMouseDown={(event) => {
              event.preventDefault();
              pick(person);
            }}
          >
            {person.name}
          </li>
        ))}
      </ul>
      <p aria-live="polite" className="mt-1 text-sm text-muted">
        {searched && shown.length === 0 && [...query.trim()].length >= 2 ? "No one found." : ""}
      </p>
    </div>
  );
}
