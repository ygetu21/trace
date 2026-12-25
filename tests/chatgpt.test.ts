import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { accessToken, connectedEmail, signOut, startSignIn, type Settings } from "../src/ai/chatgpt-account.ts";
import { askChatGPT, makeSureChatGPTAnswers } from "../src/ai/chatgpt.ts";
import type { Review } from "../src/ai/think.ts";

// Stands in for OpenAI, following its guide for open source tools.
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const review: Review = { about: "a shop", visitor: "", goal: "", strengths: [], advice: [] };
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

let settings: Settings;
let folder: string;
let expiresIn: number;
let signWith: typeof keys;
let scope: string;
let claims: object;
let challenge: { nonce: string; code: string };
let stream: string;
let tokenRequests: URLSearchParams[];
let question: Record<string, any>;

const openai = http.createServer(async (request, response) => {
  let body = "";
  for await (const part of request) body += part;
  const send = (value: object) => response.end(JSON.stringify(value));
  if (request.url === "/.well-known/jwks.json") {
    return send({ keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "1" }] });
  }
  if (request.url === "/models") {
    return send({ models: [{ slug: "gpt-9-astra", visibility: "list" }, { slug: "gpt-9-terra", visibility: "hide" }, { slug: "gpt-8-luna", visibility: "list" }, { slug: "gpt-8-terra", visibility: "list" }] });
  }
  if (request.url === "/responses") {
    question = { ...JSON.parse(body), authorization: request.headers.authorization };
    return response.end(stream);
  }
  if (request.url !== "/api/accounts/oauth/token") return response.end();

  const fields = new URLSearchParams(body);
  tokenRequests.push(fields);
  const isFirst = fields.get("grant_type") === "authorization_code";
  if (isFirst) assert.equal(createHash("sha256").update(fields.get("code_verifier")!).digest("base64url"), challenge.code);
  const content = `${encode({ alg: "RS256", kid: "1" })}.${encode({
    iss: settings.issuer, aud: "own-id", sub: "person", email: "me@example.com", nonce: challenge.nonce,
    exp: Date.now() / 1000 + 60, ...claims,
  })}`;
  send({
    id_token: `${content}.${sign("RSA-SHA256", Buffer.from(content), signWith.privateKey).toString("base64url")}`,
    access_token: `access-${tokenRequests.length}`,
    refresh_token: `refresh-${tokenRequests.length}`,
    expires_in: expiresIn,
    scope,
  });
});

before(() => new Promise<void>((ready) => openai.listen(0, "127.0.0.1", ready)));
after(() => openai.close());
afterEach(() => rm(folder, { recursive: true, force: true }));
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "trace-test-"));
  settings = { issuer: `http://127.0.0.1:${(openai.address() as AddressInfo).port}`, file: join(folder, "trace", "chatgpt.json") };
  expiresIn = 3600;
  signWith = keys;
  scope = "openid chatgpt.tokens.use.direct";
  claims = {};
  tokenRequests = [];
});

// What the person does in the browser: say yes, and be sent back to Trace.
async function signIn(answer: Record<string, string> = { code: "yes", client_id: "own-id" }): Promise<URL> {
  const { address, done } = await startSignIn(settings);
  const asked = new URL(address);
  const get = (name: string) => asked.searchParams.get(name)!;
  challenge = { nonce: get("nonce"), code: get("code_challenge") };
  const back = (state: string) => fetch(`${get("redirect_uri")}?${new URLSearchParams({ ...answer, state })}`);
  assert.equal((await back("someone else's")).status, 404);
  const [result] = await Promise.allSettled([done, back(get("state"))]);
  if (result.status === "rejected") throw result.reason;
  return asked;
}

test("signing in keeps the account in a file only this user can read", async () => {
  const first = await signIn();
  assert.equal(first.searchParams.get("client_id"), "dynamic_agent_client");
  assert.equal(await connectedEmail(settings), "me@example.com");
  assert.equal(await accessToken(settings), "access-1");
  if (process.platform !== "win32") assert.equal((await stat(settings.file)).mode & 0o777, 0o600);

  await signOut(settings);
  assert.equal(await connectedEmail(settings), null);
  assert.doesNotMatch(await readFile(settings.file, "utf8"), /access-1|refresh-1/);

  const again = await signIn({ code: "yes" });
  assert.equal(again.searchParams.get("client_id"), "own-id");
  assert.equal(again.searchParams.get("ext_agent_host_id"), first.searchParams.get("ext_agent_host_id"));
});

test("an answer that can't be trusted does not connect anything", async () => {
  signWith = otherKeys;
  await assert.rejects(signIn(), /could not be trusted/);
  signWith = keys;
  for (const wrong of [{ aud: "another-tool" }, { nonce: "old" }, { exp: 1 }, { iss: "https://example.com" }]) {
    claims = wrong;
    await assert.rejects(signIn(), /could not be trusted/, JSON.stringify(wrong));
  }
  assert.equal(await connectedEmail(settings), null);
});

test("saying no, or not allowing the plan, is explained", async () => {
  await assert.rejects(signIn({ error: "access_denied" }), /was not connected/);
  scope = "openid";
  await assert.rejects(signIn(), /not allowed to use your ChatGPT plan/);
});

test("an old token is renewed once, also when it is needed three times at once", async () => {
  expiresIn = 1;
  await signIn();
  expiresIn = 3600;
  const tokens = await Promise.all([1, 2, 3].map(() => accessToken(settings)));
  assert.deepEqual(tokens, ["access-2", "access-2", "access-2"]);
  assert.deepEqual(tokenRequests.map((fields) => fields.get("grant_type")), ["authorization_code", "refresh_token"]);
});

const event = (type: string, more = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`;
const ask = () => askChatGPT(AbortSignal.timeout(5_000), async () => "token", settings.issuer);
const asking = { instructions: "Review it", text: "A shop", pictures: [Buffer.from("picture")] };

test("a question uses a model that fits a plan, has a limit, and is not kept by OpenAI", async () => {
  const [start, end] = [JSON.stringify(review).slice(0, 9), JSON.stringify(review).slice(9)];
  stream = event("response.output_text.delta", { delta: start }) + event("response.output_text.delta", { delta: end }) + event("response.completed", { response: { usage: { total_tokens: 1234 } } });
  const askInOneCheck = ask();
  assert.deepEqual(await askInOneCheck(asking), { ...review, cost: "1 question to gpt-8-terra, 1,234 tokens" });
  await askInOneCheck(asking);
  assert.equal((await askInOneCheck(asking)).cost, "3 questions to gpt-8-terra, 3,702 tokens");
  await assert.rejects(askInOneCheck(asking), /too much/);
  assert.equal(question.authorization, "Bearer token");
  assert.deepEqual([question.model, question.store, question.stream], ["gpt-8-terra", false, true]);
  assert.match(question.input[0].content[1].image_url, /^data:image\/jpeg;base64,/);
});

test("a reached limit and a broken-off answer are errors, not advice", async () => {
  const error = { code: "subscription_sharing_usage_limit_exceeded" };
  // OpenAI sends both, in this order.
  stream = event("error", { error }) + event("response.failed", { response: { error } });
  await assert.rejects(ask()(asking), /reached its limit/);
  await assert.rejects(makeSureChatGPTAnswers(AbortSignal.timeout(5_000), async () => "token", settings.issuer), /reached its limit/);
  stream = event("response.failed", { response: { error } });
  await assert.rejects(ask()(asking), /reached its limit/);
  stream = event("response.output_text.delta", { delta: JSON.stringify(review) });
  await assert.rejects(ask()(asking), /middle of its answer/);
});
