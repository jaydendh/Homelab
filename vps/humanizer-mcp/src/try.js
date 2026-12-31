// Sends one harmless sentence to humanizeai.pro: docker compose run --rm --no-deps humanizer src/try.js
import { humanize } from "./humanize.js";
import { preview, rewrite } from "./rewrite.js";

const text = "All staff must lock their screens when they leave their desks, and they should report a lost laptop within 24 hours, as AC-11 says.";
const paragraphs = [{ id: "test", kind: "body", text }];
const apiKey = process.env.HUMANIZEAI_API_KEY?.trim();
let answer = "(nothing)";

console.log(`Sent:     ${preview(paragraphs, []).items[0].sends}`);
const [item] = await rewrite(paragraphs, [], async (t, options) => (answer = await humanize(t, { ...options, apiKey })));
console.log(`Answer:   ${answer}`);
console.log(`Result:   ${item.status}${item.reason ? ` (${item.reason})` : ""}`);
console.log(`Text:     ${item.text}`);
process.exit(item.status === "rewritten" ? 0 : 1);
