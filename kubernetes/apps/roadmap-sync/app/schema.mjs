// The names in Anytype are the contract between the sync, the picking
// instructions and the owner's views. They live here and nowhere else in code.
export const TYPE = { name: "Roadmap task", plural: "Roadmap tasks", layout: "action" };

export const SYNC_PROPS = [
  { name: "Roadmap ID", format: "text" },
  { name: "File", format: "text" },
  { name: "Heading", format: "text" },
  { name: "Place", format: "number" },
  { name: "Ticked in GitHub", format: "checkbox" },
  { name: "Done on", format: "date" },
];

export const CLAUDE_PROPS = [
  { name: "List", format: "select", options: ["Today", "This week", "Roadmap"] },
  { name: "Why", format: "text" },
];

// Anytype's built-in checkbox on the action layout.
export const DONE = "done";
export const DONE_NAME = "Done";

export const STATUS = { name: "Sync status", allow: "Allow this" };
