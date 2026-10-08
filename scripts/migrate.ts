/**
 * Applies the checked-in migrations and the required reference data.
 *
 * Connects as the schema OWNER (OWNER_DATABASE_URL), never as the application role:
 * the running application must not be able to change the schema.
 */
import { runMigrations } from "./devdb";

const url = process.env.OWNER_DATABASE_URL;
if (!url) {
  console.error("Set OWNER_DATABASE_URL to the owner role's connection string. The application's DATABASE_URL is not accepted here.");
  process.exit(1);
}
await runMigrations(url);
console.log("Migrations and required reference data are up to date.");