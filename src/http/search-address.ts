import { z } from "zod";

import type { SearchAddress } from "@/components/search/search-screen";
import { MAX_FILTER_TEXT } from "@/modules/filters/filter-language";

type Query = Record<string, string | string[] | undefined>;

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
const uuid = (value: string | undefined) => (value && z.uuid().safeParse(value).success ? value : null);

/** The search list's address (D14). Anything malformed is left out, as if it weren't there. */
export function parseSearchAddress(query: Query): SearchAddress {
  const q = one(query.q);
  const page = one(query.page);
  const open = one(query.open) ?? "";
  return {
    q: q === undefined ? null : q.slice(0, MAX_FILTER_TEXT),
    filter: uuid(one(query.filter)),
    columns: one(query.columns)?.slice(0, 2000) || null,
    page: page && /^\d{1,4}$/.test(page) ? Number(page) : 1,
    open: /^[A-Za-z]{2,10}-\d{1,9}$/.test(open) ? open.toUpperCase() : "",
    bulk: uuid(one(query.bulk)),
  };
}
