"use client";

import { Link2, Plus, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";

import { addItemLinkAction, findLinkTargetsAction, removeItemLinkAction } from "@/app/items/actions";
import type { ItemIcon } from "@/modules/work-items/item-rules";
import type { StatusCategory } from "@/modules/workflows/workflow-rules";

import { buttonClass, inputClass } from "./fields";
import { TypeIcon } from "./item-icons";
import { StatusLozenge } from "./status-lozenge";

type LinkRow = {
  id: string;
  phrase: string;
  item: {
    id: string;
    key: string;
    summary: string;
    typeName: string;
    typeIcon: ItemIcon;
    statusName: string;
    statusCategory: StatusCategory;
  };
};
type LinkType = { id: string; outward: string; inward: string; symmetric: boolean };
type Target = { id: string; key: string; summary: string; typeName: string; typeIcon: ItemIcon };

/**
 * An item's links whose other end the reader can view, grouped by how they read from here (2.6,
 * Phase 9 D8 to D10). People who can edit the item add links to items they can view, found by key
 * or summary in any project they can browse, and remove them.
 */
export function ItemLinks({
  itemId,
  links,
  types,
  mayEdit,
}: {
  itemId: string;
  links: LinkRow[];
  types: LinkType[];
  mayEdit: boolean;
}) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const groups = new Map<string, LinkRow[]>();
  for (const link of links) groups.set(link.phrase, [...(groups.get(link.phrase) ?? []), link]);

  const remove = async (link: LinkRow) => {
    setPending(true);
    const result = await removeItemLinkAction({ itemId, linkId: link.id });
    setPending(false);
    setMessage(result.ok ? null : result.message);
    router.refresh();
  };

  return (
    <section aria-labelledby={`${itemId}-links`} className="mt-8">
      <h2 id={`${itemId}-links`} className="mb-2 flex items-center gap-2 text-lg font-semibold">
        <Link2 aria-hidden size={18} />
        Links
      </h2>
      {links.length === 0 && !adding && <p className="text-sm text-muted">No links.</p>}
      {[...groups].map(([phrase, rows]) => (
        <div key={phrase} className="mb-3">
          <h3 className="mb-1 text-sm font-medium first-letter:uppercase">{phrase}</h3>
          <ul aria-label={phrase} className="divide-y divide-line rounded-lg border border-line">
            {rows.map((link) => (
              <li key={link.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <TypeIcon icon={link.item.typeIcon} name={link.item.typeName} />
                <Link href={`/items/${link.item.key}`} className="text-link">
                  {link.item.key}
                </Link>
                <span className="min-w-0 flex-1 break-words">{link.item.summary}</span>
                <StatusLozenge name={link.item.statusName} category={link.item.statusCategory} />
                {mayEdit && (
                  <button
                    type="button"
                    disabled={pending}
                    aria-label={`Remove the link: ${phrase} ${link.item.key}`}
                    title="Remove link"
                    onClick={() => void remove(link)}
                    className="inline-flex size-8 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
                  >
                    <X aria-hidden size={16} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {message && (
        <p role="alert" className="mt-2 rounded-md border-l-4 border-danger bg-danger-soft px-3 py-2 text-sm">
          {message}
        </p>
      )}
      {mayEdit &&
        (adding ? (
          <AddLink
            itemId={itemId}
            types={types}
            onDone={(text) => {
              setMessage(text);
              if (!text) setAdding(false);
              router.refresh();
            }}
            onCancel={() => setAdding(false)}
          />
        ) : (
          <button
            type="button"
            className={`mt-1 ${buttonClass("secondary")}`}
            onClick={() => {
              setMessage(null);
              setAdding(true);
            }}
          >
            <Plus aria-hidden size={16} />
            Add link
          </button>
        ))}
    </section>
  );
}

function AddLink({
  itemId,
  types,
  onDone,
  onCancel,
}: {
  itemId: string;
  types: LinkType[];
  onDone: (problem: string | null) => void;
  onCancel: () => void;
}) {
  // Each type read both ways ("blocks", "is blocked by"), or once when it reads the same.
  const phrases = types.flatMap((type) =>
    type.symmetric
      ? [{ value: `${type.id}:out`, label: type.outward }]
      : [
          { value: `${type.id}:out`, label: type.outward },
          { value: `${type.id}:in`, label: type.inward },
        ],
  );
  const [phrase, setPhrase] = useState(phrases[0]?.value ?? "");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Target[]>([]);
  const [target, setTarget] = useState<Target | null>(null);
  const [pending, setPending] = useState(false);
  const phraseId = useId();
  const queryId = useId();

  useEffect(() => {
    if (target || query.trim().length < 2) return;
    const timer = setTimeout(async () => {
      const result = await findLinkTargetsAction({ itemId, query });
      setResults(result.ok ? result.value : []);
    }, 250);
    return () => clearTimeout(timer);
  }, [itemId, query, target]);

  const submit = async () => {
    if (!target || !phrase) return;
    const [linkTypeId, direction] = phrase.split(":");
    setPending(true);
    const result = await addItemLinkAction({ itemId, linkTypeId, otherItemId: target.id, outward: direction === "out" });
    setPending(false);
    if (!result.ok) onDone(result.message);
    else if (result.value.outcome === "too-many") onDone("One of these items has as many links as it can hold (500).");
    else onDone(null);
  };

  return (
    <div className="mt-2 rounded-lg border border-line p-3">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor={phraseId} className="mb-1 block text-sm font-medium">
            Link type
          </label>
          <select
            id={phraseId}
            value={phrase}
            onChange={(event) => setPhrase(event.target.value)}
            className={`py-1 text-sm ${inputClass}`}
          >
            {phrases.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-0 flex-1">
          <label htmlFor={queryId} className="mb-1 block text-sm font-medium">
            Item
          </label>
          {target ? (
            <p className="flex flex-wrap items-center gap-2 py-1 text-sm">
              <TypeIcon icon={target.typeIcon} name={target.typeName} />
              <span className="font-medium">{target.key}</span> {target.summary}
              <button type="button" className="text-link underline" onClick={() => setTarget(null)}>
                Change
              </button>
            </p>
          ) : (
            <input
              id={queryId}
              autoFocus
              autoComplete="off"
              maxLength={100}
              placeholder="Key or words"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                if (event.target.value.trim().length < 2) setResults([]);
              }}
              className={`w-full py-1 text-sm ${inputClass}`}
            />
          )}
        </div>
      </div>
      {!target && results.length > 0 && (
        <ul aria-label="Items found" className="mt-2 max-h-64 overflow-y-auto rounded-md border border-line">
          {results.map((result) => (
            <li key={result.id}>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-hover"
                onClick={() => {
                  setTarget(result);
                  setResults([]);
                }}
              >
                <TypeIcon icon={result.typeIcon} name={result.typeName} />
                <span className="font-medium">{result.key}</span>
                <span className="min-w-0 truncate">{result.summary}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex gap-2">
        <button type="button" disabled={!target || pending} onClick={() => void submit()} className={buttonClass("primary")}>
          Link
        </button>
        <button type="button" onClick={onCancel} className={buttonClass("secondary")}>
          Cancel
        </button>
      </div>
    </div>
  );
}
