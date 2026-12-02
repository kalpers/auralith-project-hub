/** How a link reaches the user. Email is offered only when it is on. */
export function DeliveryChoice({ emailEnabled }: { emailEnabled: boolean }) {
  if (!emailEnabled) return <input type="hidden" name="delivery" value="shown" />;
  return (
    <label className="block">
      Send by
      <select name="delivery" defaultValue="email" className="mt-1 block border p-2">
        <option value="email">Email</option>
        <option value="shown">A link I hand over</option>
      </select>
    </label>
  );
}
