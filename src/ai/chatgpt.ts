import { TraceError } from "../errors.ts";
import { accessToken } from "./chatgpt-account.ts";
import { reviewSchema, type Ask, type Review } from "./think.ts";

const API = "https://api.openai.com/v1";
const ANSWER_TIMEOUT_MS = 180_000;
// What one check may ask: two reviews and one check of them.
const MAX_QUESTIONS = 3;
// The families that can look at pictures without using up a plan, best choice first. A plan allows few
// questions to the largest models, so Trace never falls back to one.
// https://developers.openai.com/codex/pricing
const modelFamilies = ["terra", "luna", "sol"];
export const usagePage = "https://chatgpt.com/settings/usage";

// Asks with the person's own ChatGPT plan.
export function askChatGPT(signal: AbortSignal, getToken = accessToken, api = API): Ask {
  let questions = 0;
  let allTokens = 0;
  return async ({ instructions, text, pictures }) => {
    // A mistake in Trace must never use up someone's plan.
    questions += 1;
    if (questions > MAX_QUESTIONS) throw new TraceError("Trace tried to ask ChatGPT too much in one check, so it was stopped.");
    const headers = headersWith(await getToken());
    const model = await chooseModel(api, headers);
    const { answer, tokens } = await send(api, headers, signal, {
      model,
      instructions,
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text },
            ...pictures.map((picture) => ({
              type: "input_image",
              image_url: `data:image/jpeg;base64,${picture.toString("base64")}`,
            })),
          ],
        },
      ],
      reasoning: { effort: "medium" },
      text: { format: { type: "json_schema", name: "review", strict: true, schema: reviewSchema } },
    });
    allTokens += tokens;
    return {
      ...(JSON.parse(answer) as Review),
      cost: `${questions} question${questions === 1 ? "" : "s"} to ${model}, ${allTokens.toLocaleString("en-US")} tokens`,
    };
  };
}

// A check takes minutes, so a used-up plan has to show before it starts. Only a real question tells.
export async function makeSureChatGPTAnswers(signal: AbortSignal, getToken = accessToken, api = API): Promise<void> {
  const headers = headersWith(await getToken());
  await send(api, headers, signal, {
    model: await chooseModel(api, headers),
    instructions: "Answer with OK.",
    input: [{ role: "user", content: [{ type: "input_text", text: "OK?" }] }],
    reasoning: { effort: "low" },
  });
}

function headersWith(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function send(api: string, headers: Record<string, string>, signal: AbortSignal, question: object): Promise<Answer> {
  const response = await fetch(`${api}/responses`, {
    method: "POST",
    headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_TIMEOUT_MS)]),
    // Both are required when a tool uses someone's plan. OpenAI does not keep the request.
    body: JSON.stringify({ ...question, store: false, stream: true }),
  });
  if (!response.ok) throw await explain(response);
  return readAnswer(response);
}

// Chosen by family, so a new version of a model needs no new version of Trace.
async function chooseModel(api: string, headers: Record<string, string>): Promise<string> {
  const response = await fetch(`${api}/models`, { headers, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw await explain(response);
  const { models } = (await response.json()) as { models: { slug: string; visibility: string }[] };
  const names = models.filter(({ visibility }) => visibility === "list").map(({ slug }) => slug);
  const model = modelFamilies.map((family) => names.find((name) => name.includes(family))).find(Boolean);
  if (!model) throw new TraceError("Your ChatGPT account has no model that Trace can use.");
  return model;
}

interface Answer {
  answer: string;
  tokens: number;
}

interface StreamEvent {
  type: string;
  delta?: string;
  // An "error" event has it here, and "response.failed" inside the response.
  error?: { code?: string };
  response?: { error?: { code?: string }; usage?: { total_tokens: number } };
}

async function readAnswer(response: Response): Promise<Answer> {
  let answer = "";
  let unread = "";
  for await (const part of response.body!.pipeThrough(new TextDecoderStream())) {
    const lines = (unread + part).split("\n");
    unread = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith("data: {")) continue;
      const event = JSON.parse(line.slice("data: ".length)) as StreamEvent;
      if (event.type === "response.output_text.delta") answer += event.delta;
      if (event.type === "response.completed") return { answer, tokens: event.response?.usage?.total_tokens ?? 0 };
      if (["response.failed", "response.incomplete", "error"].includes(event.type)) {
        throw problemWith((event.error ?? event.response?.error)?.code);
      }
    }
  }
  throw new TraceError("ChatGPT stopped in the middle of its answer. Try again.");
}

async function explain(response: Response): Promise<TraceError> {
  const body = (await response.json().catch(() => ({}))) as { error?: { code?: string } };
  return problemWith(body.error?.code ?? `HTTP ${response.status}`);
}

function problemWith(code = "no reason given"): TraceError {
  if (code === "subscription_sharing_usage_limit_exceeded") {
    return new TraceError(`Your ChatGPT plan has reached its limit for tools like Trace. See when you can use it again: ${usagePage}`);
  }
  if (code === "subscription_sharing_user_not_eligible") {
    return new TraceError("This ChatGPT account can't be used with other tools. It needs a Plus or Pro plan.");
  }
  return new TraceError(`ChatGPT could not answer (${code}). Try again later.`);
}
