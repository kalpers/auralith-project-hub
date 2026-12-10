"use client";

import { ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { transitionItemAction } from "@/app/items/actions";
import {
  REQUIRABLE_FIELD_LABELS,
  type RequirableField,
  type StatusCategory,
} from "@/modules/workflows/workflow-rules";

import { buttonClass, inputClass } from "./fields";
import { Menu, MenuHeading } from "./menu";
import { StatusLozenge } from "./status-lozenge";
import { newRequestKey } from "@/components/request-key";

export type StatusMove = {
  toStatusId: string;
  name: string;
  category: StatusCategory;
  label: string;
  missing: RequirableField[];
};

type Choice = { id: string; name: string };

/**
 * An item's status, with the moves its workflow offers this reader (3.5, 3.6, Phase 6 D18). A move
 * that needs empty fields is listed with them. Moving into Done asks for a resolution, Done by
 * default. Each attempt has its own idempotency key (D12).
 */
export function StatusField({
  itemId,
  status,
  moves,
  resolutions,
}: {
  itemId: string;
  status: { id: string; name: string; category: StatusCategory };
  moves: StatusMove[];
  resolutions: Choice[];
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [resolving, setResolving] = useState<StatusMove | null>(null);
  const [resolution, setResolution] = useState(resolutions[0]?.id ?? "");
  const selectId = useId();

  const move = async (target: StatusMove, resolutionId: string | null) => {
    setPending(true);
    try {
      const result = await transitionItemAction({
        itemId,
        shownStatusId: status.id,
        toStatusId: target.toStatusId,
        resolutionId,
        requestKey: newRequestKey(),
      });
      if (!result.ok) {
        setMessage(result.message);
        return;
      }
      if (result.value.outcome === "refused") {
        setMessage(result.value.message);
        if (result.value.stale) router.refresh();
        return;
      }
      setMessage(null);
      setResolving(null);
      router.refresh();
    } finally {
      setPending(false);
    }
  };

  const choose = (target: StatusMove) => {
    setMessage(null);
    if (target.category === "done" && resolutions.length > 0) {
      setResolution(resolutions[0].id);
      setResolving(target);
      return;
    }
    void move(target, null);
  };

  return (
    <div>
      {moves.length === 0 ? (
        <div className="pt-1">
          <StatusLozenge name={status.name} category={status.category} />
        </div>
      ) : (
        <Menu
          label={`Status: ${status.name}. Change status`}
          align="start"
          buttonClassName="inline-flex min-h-8 items-center gap-1 rounded-md px-1 hover:bg-hover disabled:opacity-60"
          button={
            <>
              <StatusLozenge name={status.name} category={status.category} />
              <ChevronDown aria-hidden size={16} className="text-muted" />
            </>
          }
        >
          <MenuHeading>Move to</MenuHeading>
          <ul>
            {moves.map((target) => (
              <li key={target.toStatusId}>
                <button
                  type="button"
                  disabled={pending || target.missing.length > 0}
                  onClick={() => choose(target)}
                  className="flex w-full flex-col items-start gap-1 rounded-md px-3 py-2 text-left text-sm hover:bg-hover disabled:cursor-not-allowed disabled:hover:bg-transparent"
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className={target.missing.length > 0 ? "text-muted" : undefined}>
                      {target.label}
                    </span>
                    <StatusLozenge name={target.name} category={target.category} />
                  </span>
                  {target.missing.length > 0 && (
                    <span className="text-xs text-muted">
                      Needs {target.missing.map((field) => REQUIRABLE_FIELD_LABELS[field].toLowerCase()).join(", ")}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </Menu>
      )}
      {resolving && (
        <div className="mt-2 rounded-md border border-line p-2">
          <label htmlFor={selectId} className="text-sm font-medium">
            Resolution for {resolving.name}
          </label>
          <select
            id={selectId}
            autoFocus
            value={resolution}
            onChange={(event) => setResolution(event.target.value)}
            className={`mt-1 py-1 text-sm ${inputClass}`}
          >
            {resolutions.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
              </option>
            ))}
          </select>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() => void move(resolving, resolution || null)}
              className={buttonClass("primary")}
            >
              Move to {resolving.name}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => setResolving(null)}
              className={buttonClass("secondary")}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      <div aria-live="polite">
        {message && (
          <p role="alert" className="mt-2 rounded-md border-l-4 border-warning bg-warning-soft px-3 py-2 text-sm">
            {message}
          </p>
        )}
      </div>
    </div>
  );
}
