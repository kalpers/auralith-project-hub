import { Select } from "./fields";

/** How a link reaches the user. Email is offered only when it is on. */
export function DeliveryChoice({ emailEnabled }: { emailEnabled: boolean }) {
  if (!emailEnabled) return <input type="hidden" name="delivery" value="shown" />;
  return (
    <Select label="Send by" name="delivery" defaultValue="email">
      <option value="email">Email</option>
      <option value="shown">A link I hand over</option>
    </Select>
  );
}
