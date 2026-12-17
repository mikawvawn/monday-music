// One-time Spotify re-authorization. Spotify refresh tokens now expire 6 months
// after the user authorizes (https://developer.spotify.com/blog/2026-06-18-refresh-token-expiration),
// so this has to be re-run roughly twice a year.
//
// Usage (on a machine with a browser):
//   set -a && source .env && set +a && npm run build && npm run auth
//   npm run auth -- --set-secret   # also pushes the token to the GitHub repo secret via `gh`
//
// The redirect URI must be listed in the Spotify app's dashboard settings.
// Default: http://127.0.0.1:8888/callback (override with SPOTIFY_REDIRECT_URI).

import { createServer } from "http";
import { randomBytes } from "crypto";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { execFileSync, spawnSync } from "child_process";

const SCOPES = ["user-read-recently-played", "user-top-read"];
const REPO = "mikawvawn/monday-music";

async function main() {
  const { SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET } = process.env;
  if (!SPOTIFY_CLIENT_ID || !SPOTIFY_CLIENT_SECRET) {
    throw new Error("Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET (source .env first)");
  }
  const redirectUri = process.env.SPOTIFY_REDIRECT_URI || "http://127.0.0.1:8888/callback";
  const redirect = new URL(redirectUri);
  const state = randomBytes(16).toString("hex");

  const authUrl =
    "https://accounts.spotify.com/authorize?" +
    new URLSearchParams({
      client_id: SPOTIFY_CLIENT_ID,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: SCOPES.join(" "),
      state,
    }).toString();

  const code = await new Promise<string>((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", redirectUri);
      if (url.pathname !== redirect.pathname) {
        res.writeHead(404).end();
        return;
      }
      const err = url.searchParams.get("error");
      const got = url.searchParams.get("code");
      if (err || !got || url.searchParams.get("state") !== state) {
        res.writeHead(400).end("Authorization failed. Check the terminal.");
        server.close();
        reject(new Error(`Authorization failed: ${err ?? "missing code or state mismatch"}`));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" }).end("Done. You can close this tab.");
      server.close();
      resolve(got);
    });
    server.listen(Number(redirect.port || 80), redirect.hostname, () => {
      console.log(`Open this URL to authorize Spotify:\n\n${authUrl}\n`);
      if (process.platform === "darwin") spawnSync("open", [authUrl]);
    });
  });

  const creds = Buffer.from(`${SPOTIFY_CLIENT_ID}:${SPOTIFY_CLIENT_SECRET}`).toString("base64");
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${creds}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri }),
  });
  if (!res.ok) throw new Error(`Token exchange failed: ${await res.text()}`);
  const data = (await res.json()) as { refresh_token?: string };
  if (!data.refresh_token) throw new Error("Spotify returned no refresh token");
  const token = data.refresh_token;

  if (existsSync(".env")) {
    const env = readFileSync(".env", "utf8");
    const line = `SPOTIFY_REFRESH_TOKEN=${token}`;
    const next = /^SPOTIFY_REFRESH_TOKEN=.*$/m.test(env)
      ? env.replace(/^SPOTIFY_REFRESH_TOKEN=.*$/m, line)
      : `${env.trimEnd()}\n${line}\n`;
    writeFileSync(".env", next);
    console.log("Updated SPOTIFY_REFRESH_TOKEN in .env");
  } else {
    console.log("No .env here. New refresh token:\n" + token);
  }

  if (process.argv.includes("--set-secret")) {
    execFileSync("gh", ["secret", "set", "SPOTIFY_REFRESH_TOKEN", "--repo", REPO], {
      input: token,
      stdio: ["pipe", "inherit", "inherit"],
    });
    console.log(`Updated SPOTIFY_REFRESH_TOKEN secret on ${REPO}`);
  } else {
    console.log(`Next: gh secret set SPOTIFY_REFRESH_TOKEN --repo ${REPO}  (or re-run with --set-secret)`);
  }
  console.log(`Authorized ${new Date().toISOString().slice(0, 10)}. Spotify expires this token in about 6 months.`);
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
