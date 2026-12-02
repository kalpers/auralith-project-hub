import { ensureOrganization } from "../modules/organization/ensure-organization";
import { emailInput, nameInput } from "../modules/organization/user-input";
import { createFirstAdmin } from "../modules/organization/users";
import { runLinkCommand } from "./command";

runLinkCommand(
  'npm run admin:create -- --email you@example.com --name "Your Name"',
  "Refused. There is already an active administrator, or this address belongs to another account.",
  async (database, values) => {
    const input = { email: emailInput.parse(values.email), name: nameInput.parse(values.name) };
    await ensureOrganization(database);
    return createFirstAdmin(database, input);
  },
);
