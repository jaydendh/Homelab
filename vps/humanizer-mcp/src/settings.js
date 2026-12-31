// Reads the settings from the environment and stops with a clear message if one is missing.
import { readFileSync } from "node:fs";

export function readTerms(path) {
  if (!path) return [];
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    // Going on without the list would send private names.
    throw new Error("the list of private terms can't be read");
  }
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
}

export function readSettings(env) {
  const need = (name) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`${name} is missing`);
    return value;
  };
  const publicUrl = new URL(need("PUBLIC_URL"));
  if (publicUrl.protocol !== "https:" || publicUrl.pathname !== "/") throw new Error("PUBLIC_URL should look like https://name.example.com");
  return {
    publicUrl: publicUrl.origin,
    client: { id: need("OAUTH_CLIENT_ID"), secret: need("OAUTH_CLIENT_SECRET") },
    access: { team: need("ACCESS_TEAM"), aud: need("ACCESS_AUD"), email: need("ACCESS_EMAIL") },
    storePath: env.STORE_PATH ?? "/data/tokens.json",
    terms: readTerms(env.TERMS_FILE),
  };
}
