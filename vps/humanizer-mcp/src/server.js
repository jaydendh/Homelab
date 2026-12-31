import { createApp } from "./app.js";
import { humanize } from "./humanize.js";
import { readSettings } from "./settings.js";

try {
  const settings = readSettings(process.env);
  const apiKey = process.env.HUMANIZEAI_API_KEY?.trim();
  if (!apiKey) throw new Error("HUMANIZEAI_API_KEY is missing");
  const app = createApp({ ...settings, humanize: (text, options) => humanize(text, { ...options, apiKey }) });
  const server = app.listen(8080, (error) => {
    if (error) throw error;
    console.log(`The connector is running, with ${settings.terms.length} private terms.`);
  });
  const stop = () => server.close(() => process.exit(0));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
} catch (e) {
  console.error(`The connector can't start: ${e.message}`);
  process.exit(1);
}
