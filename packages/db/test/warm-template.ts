import { migratedTemplate } from "./pglite";

// Builds the template file every test database starts from, so test processes started together don't each build it.
await migratedTemplate();
