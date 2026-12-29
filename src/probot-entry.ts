import type { Probot } from "probot";
import { createAiProvider } from "./ai/client.js";
import { createApp } from "./app.js";

/**
 * Entry point for `probot run` (used by `npm run setup`). With no APP_ID set,
 * Probot serves its manifest flow at http://localhost:3000, registers the
 * GitHub App from app.yml and writes the credentials to .env. Day-to-day,
 * use `npm start`, which also serves the intake endpoints.
 */
export default (app: Probot) => createApp(createAiProvider(app.log))(app);
