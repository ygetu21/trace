import { TraceError } from "../errors.ts";
import { accessToken } from "./chatgpt-account.ts";
import { reviewSchema, type Ask, type Review } from "./think.ts";

const API = "https://api.openai.com/v1";
const ANSWER_TIMEOUT_MS = 180_000;
export const usagePage = "https://chatgpt.com/settings/usage";

// Asks with the person's own ChatGPT plan.
export function askChatGPT(signal: AbortSignal, getToken = accessToken, api = API): Ask {
  let model: Promise<string> | undefined;
  return async ({ instructions, text, pictures }) => {
    const headers = { authorization: `Bearer ${await getToken()}`, "content-type": "application/json" };
    const response = await fetch(`${api}/responses`, {
      method: "POST",
      headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_TIMEOUT_MS)]),
      body: JSON.stringify({
        model: await (model ??= firstModel(api, headers)),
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
        // Required when a tool uses someone's plan. OpenAI does not keep the request.
        store: false,
        stream: true,
      }),
    });
    if (!response.ok) throw await explain(response);
    return JSON.parse(await readAnswer(response)) as Review;
  };
}

// The first one OpenAI lists for this account, so a new model needs no new version of Trace.
async function firstModel(api: string, headers: Record<string, string>): Promise<string> {
  const response = await fetch(`${api}/models`, { headers, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw await explain(response);
  const { models } = (await response.json()) as { models: { slug: string; visibility: string }[] };
  const model = models.find(({ visibility }) => visibility === "list");
  if (!model) throw new TraceError("Your ChatGPT account has no model that Trace can use.");
  return model.slug;
}

interface StreamEvent {
  type: string;
  delta?: string;
  response?: { error?: { code?: string } };
}

async function readAnswer(response: Response): Promise<string> {
  let answer = "";
  let unread = "";
  for await (const part of response.body!.pipeThrough(new TextDecoderStream())) {
    const lines = (unread + part).split("\n");
    unread = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith("data: {")) continue;
      const event = JSON.parse(line.slice("data: ".length)) as StreamEvent;
      if (event.type === "response.output_text.delta") answer += event.delta;
      if (event.type === "response.completed") return answer;
      if (["response.failed", "response.incomplete", "error"].includes(event.type)) {
        throw problemWith(event.response?.error?.code);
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
    return new TraceError(`You reached a usage limit of your ChatGPT plan. See ${usagePage}`);
  }
  if (code === "subscription_sharing_user_not_eligible") {
    return new TraceError("This ChatGPT account can't be used with other tools. It needs a Plus or Pro plan.");
  }
  return new TraceError(`ChatGPT could not answer (${code}). Try again later.`);
}
