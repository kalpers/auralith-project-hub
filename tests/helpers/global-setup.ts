import { loadLocalEnv, requireTestDatabaseUrl } from "../../src/config/tooling-env";
import { recreateTestDatabase } from "./test-database";

export default async function setup() {
  loadLocalEnv();
  await recreateTestDatabase(requireTestDatabaseUrl());
}
