import { createHash, createPublicKey, randomBytes, randomUUID, verify, type JsonWebKey } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { TraceError } from "../errors.ts";

// "Continue with ChatGPT" for open source tools. The person signs in at OpenAI, and Trace gets
// permission to use their plan. Trace never sees their password or their conversations.
// https://developers.openai.com/siwc/token-sharing-open-source

const RESOURCE = "https://api.openai.com/v1";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
// Only for the very first sign-in. OpenAI answers with an id of this person's own.
const FIRST_CLIENT_ID = "dynamic_agent_client";
const CALLBACK_PATH = "/auth/callback";
const SIGN_IN_MINUTES = 10;
const REQUEST_TIMEOUT_MS = 20_000;
const REFRESH_EARLY_MS = 5 * 60_000;

export interface Settings {
  issuer: string;
  file: string;
}

const defaults: Settings = {
  issuer: "https://auth.openai.com",
  file: join(homedir(), ".config", "trace", "chatgpt.json"),
};

interface SavedAccount {
  // Stays the same for this computer, also after signing out.
  hostId: string;
  clientId?: string;
  subject?: string;
  email?: string;
  session?: Session;
}

interface Session {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

interface TokenAnswer {
  id_token?: string;
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
}

export interface SignIn {
  // Where the person signs in.
  address: string;
  // Settles when they are done. Rejects when they say no or take too long.
  done: Promise<void>;
  cancel(): void;
}

export async function connectedEmail(settings = defaults): Promise<string | null> {
  const { session, email } = await readAccount(settings);
  return session ? (email ?? "your account") : null;
}

export async function startSignIn(settings = defaults): Promise<SignIn> {
  const account = await readAccount(settings);
  // Saved before the first sign-in, so this computer never gets two ids.
  await saveAccount(settings, account);

  const state = randomText();
  const nonce = randomText();
  const verifier = randomText();
  const clientId = account.clientId ?? FIRST_CLIENT_ID;
  const callback = await waitForCallback(state);

  const address = new URL("/api/accounts/authorize", settings.issuer);
  address.search = new URLSearchParams({
    client_id: clientId,
    ...(account.clientId ? {} : { agent_name_hint: "Trace" }),
    ...(account.email && { login_hint: account.email }),
    ext_agent_host_id: account.hostId,
    response_type: "code",
    redirect_uri: callback.address,
    scope: SCOPES,
    resource: RESOURCE,
    state,
    nonce,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  }).toString();

  const finish = async () => {
    const { code, clientId: issuedId } = await callback.answer;
    if (account.clientId && issuedId && issuedId !== account.clientId) {
      throw new TraceError("ChatGPT answered for another account. Try again.");
    }
    const ownId = account.clientId ?? issuedId;
    if (!ownId) throw new TraceError("ChatGPT did not finish the sign-in. Try again.");

    const answer = await askForTokens(settings, {
      grant_type: "authorization_code",
      client_id: ownId,
      code,
      code_verifier: verifier,
      redirect_uri: callback.address,
      resource: RESOURCE,
    });
    const person = await readIdToken(settings, answer.id_token ?? "", ownId, nonce);
    if (account.subject && account.subject !== person.subject) {
      throw new TraceError("That is another ChatGPT account than last time. Sign in with the same one.");
    }
    if (!answer.scope?.split(" ").includes(PLAN_SCOPE) || !answer.refresh_token) {
      throw new TraceError("Trace was not allowed to use your ChatGPT plan. Connect it again and allow that.");
    }
    await saveAccount(settings, {
      hostId: account.hostId,
      clientId: ownId,
      ...person,
      session: sessionFrom(answer, answer.refresh_token),
    });
  };
  return { address: address.href, done: finish().finally(callback.stop), cancel: callback.stop };
}

export async function signOut(settings = defaults): Promise<void> {
  const { session, ...account } = await readAccount(settings);
  if (!session) return;
  // Signing out here must also work without a connection, so a failure does not stop it.
  await fetch(new URL("/api/accounts/oauth/revoke", settings.issuer), {
    method: "POST",
    body: new URLSearchParams({
      token: session.refreshToken,
      token_type_hint: "refresh_token",
      client_id: account.clientId ?? "",
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  }).catch(() => {});
  await saveAccount(settings, account);
}

// A refresh token only works once, so questions at the same moment share one refresh.
let refreshing: Promise<string> | undefined;

export async function accessToken(settings = defaults): Promise<string> {
  const { session } = await readAccount(settings);
  if (!session) throw new TraceError("Connect ChatGPT first.");
  if (session.expiresAt - REFRESH_EARLY_MS > Date.now()) return session.accessToken;
  refreshing ??= refresh(settings).finally(() => (refreshing = undefined));
  return refreshing;
}

async function refresh(settings: Settings): Promise<string> {
  const { session, ...account } = await readAccount(settings);
  try {
    const answer = await askForTokens(settings, {
      grant_type: "refresh_token",
      client_id: account.clientId!,
      refresh_token: session!.refreshToken,
      resource: RESOURCE,
    });
    const renewed = sessionFrom(answer, answer.refresh_token ?? session!.refreshToken);
    await saveAccount(settings, { ...account, session: renewed });
    return renewed.accessToken;
  } catch (error) {
    // The session ended. A connection problem keeps it, because it may work again in a minute.
    if (error instanceof RefusedByOpenAI && error.status < 500) await saveAccount(settings, account);
    throw error;
  }
}

function sessionFrom(answer: TokenAnswer, refreshToken: string): Session {
  return { accessToken: answer.access_token, refreshToken, expiresAt: Date.now() + answer.expires_in * 1000 };
}

class RefusedByOpenAI extends TraceError {
  readonly status: number;
  constructor(status: number) {
    super(`ChatGPT did not accept the sign-in (HTTP ${status}). Connect it again.`);
    this.status = status;
  }
}

async function askForTokens({ issuer }: Settings, fields: Record<string, string>): Promise<TokenAnswer> {
  const response = await fetch(new URL("/api/accounts/oauth/token", issuer), {
    method: "POST",
    body: new URLSearchParams(fields),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new RefusedByOpenAI(response.status);
  return (await response.json()) as TokenAnswer;
}

// Checks that the token really comes from OpenAI and was made for this sign-in.
async function readIdToken({ issuer }: Settings, token: string, clientId: string, nonce: string) {
  const refuse = () => new TraceError("The answer from ChatGPT could not be trusted. Try again.");
  const [header = "", payload = "", signature = ""] = token.split(".");
  const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString() || "{}");

  const { alg, kid } = read(header);
  const response = await fetch(new URL("/.well-known/jwks.json", issuer), { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const { keys } = (await response.json()) as { keys: (JsonWebKey & { kid?: string })[] };
  const key = keys.find((candidate) => candidate.kid === kid);
  if (alg !== "RS256" || !key) throw refuse();
  const isSigned = verify(
    "RSA-SHA256",
    Buffer.from(`${header}.${payload}`),
    createPublicKey({ key, format: "jwk" }),
    Buffer.from(signature, "base64url"),
  );

  const claims = read(payload);
  const isForTrace = [claims.aud].flat().includes(clientId) && claims.iss === issuer && claims.nonce === nonce;
  if (!isSigned || !isForTrace || !(claims.exp * 1000 > Date.now()) || !claims.sub) throw refuse();
  return { subject: String(claims.sub), ...(claims.email && { email: String(claims.email) }) };
}

// OpenAI sends the person back to this computer with a code. Only this computer can reach it.
async function waitForCallback(state: string) {
  const { promise: answer, resolve, reject } = Promise.withResolvers<{ code: string; clientId?: string }>();
  // Nobody may be waiting yet when it fails.
  answer.catch(() => {});

  const server = http.createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url!, "http://127.0.0.1");
    // A wrong state means that this is not the answer to our question.
    if (pathname !== CALLBACK_PATH || searchParams.get("state") !== state) return void response.writeHead(404).end();
    const code = searchParams.get("code");
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", connection: "close" });
    response.end(`<!doctype html><html lang="en" style="color-scheme: light dark"><title>Trace</title><p style="margin: 20vh 20px; text-align: center; font: 18px system-ui, sans-serif">${code ? "You can close this tab and go back to Trace." : "ChatGPT was not connected. You can close this tab."}</p>`);
    if (code) resolve({ code, clientId: searchParams.get("client_id") ?? undefined });
    else reject(new TraceError("ChatGPT was not connected."));
  });
  await new Promise<void>((ready, failed) => {
    server.once("error", failed);
    server.listen(0, "127.0.0.1", ready);
  });
  const stop = () => {
    clearTimeout(timeLimit);
    server.close();
    reject(new TraceError("The sign-in was stopped."));
  };
  const timeLimit = setTimeout(() => {
    reject(new TraceError(`The sign-in took longer than ${SIGN_IN_MINUTES} minutes. Try again.`));
    stop();
  }, SIGN_IN_MINUTES * 60_000);
  const { port } = server.address() as AddressInfo;
  return { address: `http://127.0.0.1:${port}${CALLBACK_PATH}`, answer, stop };
}

async function readAccount({ file }: Settings): Promise<SavedAccount> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as SavedAccount;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new TraceError(`Trace could not read ${file}. Delete it and connect ChatGPT again.`);
    }
    return { hostId: `urn:uuid:${randomUUID()}` };
  }
}

// Written to a new file first, so a crash never leaves half an account. Only this user can read it.
async function saveAccount({ file }: Settings, account: SavedAccount): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const newFile = `${file}.${randomUUID()}`;
  await writeFile(newFile, JSON.stringify(account, null, 2), { mode: 0o600 });
  await rename(newFile, file);
}

function randomText(): string {
  return randomBytes(32).toString("base64url");
}
