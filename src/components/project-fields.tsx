import {
  PROJECT_COLORS,
  type ProjectColor,
} from "@/modules/permissions/project-permissions";

import { Select } from "./fields";
import { PROJECT_COLOR_NAMES } from "./project-avatar";

/** The avatar color picker (Phase 4 D12). */
export function ColorChoice({ selected }: { selected: ProjectColor }) {
  return (
    <Select label="Color" name="color" defaultValue={selected}>
      {PROJECT_COLORS.map((color) => (
        <option key={color} value={color}>
          {PROJECT_COLOR_NAMES[color]}
        </option>
      ))}
    </Select>
  );
}

/** People to choose a lead from (D13). */
export function LeadChoice({
  people,
  selected,
}: {
  people: { id: string; name: string; email: string | null }[];
  selected?: string;
}) {
  return (
    <Select label="Lead" name="leadUserId" defaultValue={selected} required>
      {people.map((person) => (
        <option key={person.id} value={person.id}>
          {person.name}
          {person.email ? ` (${person.email})` : ""}
        </option>
      ))}
    </Select>
  );
}
