import { isEmailEnabled } from "../config/runtime";
import { emailInput } from "../modules/organization/user-input";
import { recoverAdmin } from "../modules/organization/users";
import { runLinkCommand } from "./command";

runLinkCommand(
  "npm run admin:recover -- --email you@example.com [--remove-two-step]",
  "Refused. There is no active administrator with this address.",
  (database, values) =>
    recoverAdmin(database, {
      email: emailInput.parse(values.email),
      removeTwoStep: values["remove-two-step"] === true,
      emailEnabled: isEmailEnabled(),
    }),
);
