import { Button, Field } from "./fields";

/** A plain search form (Phase 4 C5). Results are loaded by the page it is on. */
export function PeopleSearch({ query }: { query: string }) {
  return (
    <form
      autoComplete="off"
      method="get"
      role="search"
      className="my-3 flex flex-col items-start gap-3"
    >
      <Field
        label="Find a person by name or email"
        name="find"
        defaultValue={query}
        minLength={2}
        maxLength={100}
      />
      <Button kind="secondary">Find</Button>
    </form>
  );
}
