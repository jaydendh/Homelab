// Sends one text to humanizeai.pro and returns the rewrite.

const URL = "https://api.humanizeai.pro/v1/humanize";
const WAITS = [2_000, 8_000];
const ONE_TRY = 60_000;

/** `stop` means that the next paragraph would fail as well. The message never holds text or the token. */
export class ApiError extends Error {
  constructor(message, stop = false) {
    super(message);
    this.stop = stop;
  }
}

const STOP = {
  401: "humanizeai.pro doesn't accept the API token",
  402: "humanizeai.pro says the plan has no words left",
  403: "humanizeai.pro refused this server or this plan",
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function humanize(text, { apiKey, signal, fetch = globalThis.fetch, sleep = wait, oneTry = ONE_TRY }) {
  let problem;
  for (let turn = 0; turn <= WAITS.length; turn++) {
    if (turn) await sleep(WAITS[turn - 1]);
    signal?.throwIfAborted();
    const limit = AbortSignal.timeout(oneTry);
    let answer;
    try {
      answer = await fetch(URL, {
        method: "POST",
        redirect: "error",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        // "quality" is the setting that stays closest to the original.
        body: JSON.stringify({ text, style: "formal", mode: "quality" }),
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
    } catch {
      // The site may have done the work and counted the words, so a slow answer isn't asked for again.
      if (limit.aborted || signal?.aborted) throw new ApiError("humanizeai.pro took too long");
      problem = "humanizeai.pro can't be reached";
      continue;
    }
    if (answer.ok) {
      const data = await answer.json().catch(() => null);
      const rewritten = data?.result?.[0]?.text;
      if (typeof rewritten === "string") return rewritten;
      throw new ApiError("humanizeai.pro sent an answer this connector doesn't understand");
    }
    await answer.body?.cancel();
    if (STOP[answer.status]) throw new ApiError(STOP[answer.status], true);
    problem = `humanizeai.pro answered with error ${answer.status}`;
    if (answer.status !== 429 && answer.status < 500) break;
  }
  throw new ApiError(problem);
}
