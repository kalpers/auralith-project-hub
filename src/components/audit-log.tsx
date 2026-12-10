import Link from "next/link";

import type { AuditListing } from "@/modules/auditing/audit-log";
import { AUDIT_KIND_NAMES, AUDIT_KINDS } from "@/modules/auditing/audit-labels";
import { filterParams, type AuditFilter } from "@/modules/auditing/audit-rules";

import { AuditDownload } from "./audit-download";
import { DateText } from "./dates";
import { buttonClass, Empty } from "./fields";

const selectClass = "mt-1 block w-full rounded-md border border-control bg-canvas px-2 py-1.5";
const fieldClass = "block text-sm font-medium";

function query(base: string, values: Record<string, string>): string {
  const params = new URLSearchParams(Object.entries(values).filter(([, value]) => value !== ""));
  const text = params.toString();
  return text ? `${base}?${text}` : base;
}

/**
 * The audit log for organization admins and SBU admins (16.3, Phase 20 D9 to D11). Only what the
 * viewer may see is named; the module has already replaced the rest with a kind of thing.
 */
export function AuditLog({
  base,
  listing,
  filter,
  sbus,
  names,
  exportScope,
}: {
  base: string;
  listing: AuditListing;
  filter: AuditFilter;
  /** For the SBU filter, organization admins only. */
  sbus?: { id: string; name: string }[];
  /** Labels for the person and item filters, from the entries. */
  names: { actor?: string; target?: string };
  exportScope: { scope: "organization" } | { scope: "sbu"; sbuId: string };
}) {
  const params = filterParams(filter);
  const without = (name: keyof typeof params) => query(base, { ...params, [name]: "" });
  const filtered = Object.values(params).some((value) => value !== "");

  return (
    <>
      <form autoComplete="off" method="get" aria-label="Filter the audit log" className="mt-4 rounded-lg border border-line bg-sidebar p-4">
        <div className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <label className={fieldClass}>
            From (UTC)
            <input type="date" name="from" defaultValue={filter.from} className={selectClass} />
          </label>
          <label className={fieldClass}>
            To (UTC)
            <input type="date" name="to" defaultValue={filter.to} className={selectClass} />
          </label>
          <label className={fieldClass}>
            Kind of event
            <select name="kind" defaultValue={filter.kind ?? ""} className={selectClass}>
              <option value="">Any</option>
              {AUDIT_KIND_NAMES.map((kind) => (
                <option key={kind} value={kind}>
                  {AUDIT_KINDS[kind].label}
                </option>
              ))}
            </select>
          </label>
          {sbus && (
            <label className={fieldClass}>
              SBU
              <select name="sbu" defaultValue={filter.sbuId ?? ""} className={selectClass}>
                <option value="">Any, or none</option>
                {sbus.map((sbu) => (
                  <option key={sbu.id} value={sbu.id}>
                    {sbu.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {filter.actorUserId && <input type="hidden" name="actor" value={filter.actorUserId} />}
        {filter.targetId && <input type="hidden" name="target" value={filter.targetId} />}
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          <button type="submit" className={buttonClass("primary")}>
            Show
          </button>
          {filter.actorUserId && (
            <span>
              Done by {names.actor ?? "this person"} (<Link href={without("actor")} className="text-link">any</Link>)
            </span>
          )}
          {filter.targetId && (
            <span>
              About {names.target ?? "this item"} (<Link href={without("target")} className="text-link">anything</Link>)
            </span>
          )}
          {filtered && (
            <Link href={base} className="text-link">
              Clear filters
            </Link>
          )}
        </div>
      </form>

      <AuditDownload
        fields={{
          scope: exportScope.scope,
          sbuId: exportScope.scope === "sbu" ? exportScope.sbuId : "",
          ...params,
        }}
      />

      {listing.entries.length === 0 ? (
        <Empty>No events{filtered ? " match these filters" : ""}.</Empty>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th scope="col">Time (UTC)</th>
                <th scope="col">Event</th>
                <th scope="col">By</th>
                <th scope="col">About</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {listing.entries.map((entry) => (
                <tr key={entry.id} className="border-t border-line align-top">
                  <td className="whitespace-nowrap py-2 pr-3">
                    <DateText value={entry.at} time />
                  </td>
                  <td className="py-2 pr-3">
                    {entry.label}
                    {entry.sbu && <span className="block text-xs text-muted">{entry.sbu}</span>}
                  </td>
                  <td className="py-2 pr-3">
                    {entry.actor.id ? (
                      <Link href={query(base, { ...params, actor: entry.actor.id })} className="text-link">
                        {entry.actor.label}
                      </Link>
                    ) : (
                      entry.actor.label
                    )}
                  </td>
                  <td className="py-2 pr-3">
                    <Link href={query(base, { ...params, target: entry.target.id })} className="text-link">
                      {entry.target.label}
                    </Link>
                  </td>
                  <td className="py-2">
                    {entry.details.length > 0 && (
                      <dl className="grid grid-cols-[auto_1fr] gap-x-2">
                        {entry.details.map((detail) => (
                          <div key={detail.label} className="contents">
                            <dt className="text-muted">{detail.label}</dt>
                            <dd>{detail.value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <nav aria-label="Pages of the audit log" className="mt-4 flex gap-4 text-sm">
        {listing.newer && (
          <Link href={query(base, { ...params, newer: listing.newer })} className="text-link">
            Newer
          </Link>
        )}
        {listing.older && (
          <Link href={query(base, { ...params, older: listing.older })} className="text-link">
            Older
          </Link>
        )}
      </nav>
    </>
  );
}
