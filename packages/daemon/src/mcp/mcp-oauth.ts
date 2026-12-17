/**
 * Universal MCP OAuth 2.1 + PKCE (S256) + Dynamic Client Registration (RFC 7591 / 8414 / 9728).
 *
 * Enables 1-click "Sign in with Notion / Linear / Stripe / Figma / Supabase / Vercel / Any MCP"
 * directly in the user's browser with ZERO manual API keys and ZERO developer portal setup.
 * Tokens are stored encrypted/restricted (0600) inside Neev's CredentialStore and refreshed silently.
 */
import { createHash, randomBytes } from "node:crypto";
import type { CredentialStore } from "../credentials.ts";

export interface StoredMcpOAuthBundle {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  resource?: string;
  scope?: string;
}

interface PendingOAuthFlow {
  serverId: string;
  serverName: string;
  mcpUrl: string;
  redirectUri: string;
  codeVerifier: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  resource?: string;
  scope?: string;
  createdAt: number;
}

interface OAuthDiscovery {
  resource: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  scopes: string[];
  supportsNoneAuth: boolean;
}

function vaultKeyForServer(serverId: string): string {
  return `MCP_OAUTH_${serverId.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}`;
}

function parseWwwAuthenticate(header: string | null): { resourceMetadata?: string; scope?: string } {
  if (!header) return {};
  const rm = /resource_metadata="([^"]+)"/i.exec(header);
  const sc = /scope="([^"]+)"/i.exec(header);
  return { resourceMetadata: rm?.[1], scope: sc?.[1] };
}

async function fetchJsonSafe(url: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export class McpOAuthManager {
  private creds: CredentialStore;
  private pending = new Map<string, PendingOAuthFlow>();

  constructor(creds: CredentialStore) {
    this.creds = creds;
  }

  private readBundle(serverId: string): StoredMcpOAuthBundle | null {
    const raw = this.creds.getSecret(vaultKeyForServer(serverId));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredMcpOAuthBundle;
    } catch {
      return null;
    }
  }

  private writeBundle(serverId: string, bundle: StoredMcpOAuthBundle): void {
    this.creds.set(vaultKeyForServer(serverId), JSON.stringify(bundle));
  }

  hasStoredToken(serverId: string): boolean {
    return Boolean(this.readBundle(serverId)?.accessToken);
  }

  clearToken(serverId: string): void {
    this.creds.set(vaultKeyForServer(serverId), "");
  }

  /**
   * Returns a valid access token for `serverId`, silently refreshing via `refresh_token`
   * if within 90 seconds of expiration.
   */
  async getValidAccessToken(serverId: string): Promise<string | null> {
    const bundle = this.readBundle(serverId);
    if (!bundle?.accessToken) return null;

    if (!bundle.expiresAt || Date.now() < bundle.expiresAt - 90_000) {
      return bundle.accessToken;
    }

    if (!bundle.refreshToken || !bundle.tokenEndpoint || !bundle.clientId) {
      return bundle.accessToken;
    }

    try {
      const form = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: bundle.refreshToken,
        client_id: bundle.clientId,
      });
      if (bundle.clientSecret) form.set("client_secret", bundle.clientSecret);
      if (bundle.resource) form.set("resource", bundle.resource);

      const res = await fetch(bundle.tokenEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: form.toString(),
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) return null;
      const tok = (await res.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
      };
      if (!tok.access_token) return null;
      const next: StoredMcpOAuthBundle = {
        ...bundle,
        accessToken: tok.access_token,
        refreshToken: tok.refresh_token ?? bundle.refreshToken,
        expiresAt: tok.expires_in ? Date.now() + tok.expires_in * 1000 : undefined,
      };
      this.writeBundle(serverId, next);
      return next.accessToken;
    } catch {
      return null;
    }
  }

  /**
   * RFC 9728 + RFC 8414 automatic OAuth 2.1 discovery for any remote MCP endpoint.
   */
  async discoverOAuth(mcpUrl: string): Promise<OAuthDiscovery> {
    const u = new URL(mcpUrl);
    const origin = u.origin;

    // 1. Probe the MCP endpoint unauthenticated to capture `WWW-Authenticate` hints
    let wwwAuth: { resourceMetadata?: string; scope?: string } = {};
    try {
      const probe = await fetch(mcpUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
        signal: AbortSignal.timeout(10_000),
      });
      wwwAuth = parseWwwAuthenticate(probe.headers.get("www-authenticate"));
    } catch {
      // Fall back to well-known URLs directly
    }

    // 2. Fetch Protected Resource Metadata (RFC 9728)
    const prmCandidates = [
      wwwAuth.resourceMetadata,
      `${origin}/.well-known/oauth-protected-resource${u.pathname.replace(/\/+$/, "")}`,
      `${origin}/.well-known/oauth-protected-resource`,
    ].filter((x): x is string => Boolean(x));

    let prm: Record<string, unknown> | null = null;
    for (const cand of prmCandidates) {
      prm = await fetchJsonSafe(cand);
      if (prm) break;
    }

    const resource = typeof prm?.resource === "string" ? prm.resource : mcpUrl;
    const authServers = Array.isArray(prm?.authorization_servers) ? prm.authorization_servers.map(String) : [];
    const authServerOrigin = (authServers[0] || origin).replace(/\/+$/, "");

    // 3. Fetch Authorization Server Metadata (RFC 8414 / OIDC fallback)
    const asmCandidates = [
      `${authServerOrigin}/.well-known/oauth-authorization-server`,
      `${authServerOrigin}/.well-known/openid-configuration`,
    ];
    let asm: Record<string, unknown> | null = null;
    for (const cand of asmCandidates) {
      asm = await fetchJsonSafe(cand);
      if (asm && typeof asm.authorization_endpoint === "string" && typeof asm.token_endpoint === "string") break;
    }

    if (!asm || typeof asm.authorization_endpoint !== "string" || typeof asm.token_endpoint !== "string") {
      throw new Error(`Server ${mcpUrl} does not advertise MCP OAuth 2.1 metadata. Use a Vault API Token instead.`);
    }

    const prmScopes = Array.isArray(prm?.scopes_supported) ? prm.scopes_supported.map(String) : [];
    const wwwScopes = wwwAuth.scope ? wwwAuth.scope.split(/\s+/).filter(Boolean) : [];
    const asmScopes = Array.isArray(asm.scopes_supported) ? asm.scopes_supported.map(String) : [];
    const scopes = wwwScopes.length > 0 ? wwwScopes : prmScopes.length > 0 ? prmScopes : asmScopes.slice(0, 3);

    const authMethods = Array.isArray(asm.token_endpoint_auth_methods_supported)
      ? asm.token_endpoint_auth_methods_supported.map(String)
      : ["none"];

    return {
      resource,
      authorizationEndpoint: String(asm.authorization_endpoint),
      tokenEndpoint: String(asm.token_endpoint),
      registrationEndpoint: typeof asm.registration_endpoint === "string" ? asm.registration_endpoint : undefined,
      scopes,
      supportsNoneAuth: authMethods.includes("none") || authMethods.length === 0,
    };
  }

  /**
   * Starts a full PKCE (S256) + Dynamic Client Registration OAuth 2.1 browser flow.
   */
  async startLogin(input: {
    serverId: string;
    serverName: string;
    mcpUrl: string;
    callbackBaseUrl: string;
  }): Promise<{ authUrl: string; message: string }> {
    const redirectUri = `${input.callbackBaseUrl.replace(/\/+$/, "")}/api/mcp/oauth/callback`;
    const disc = await this.discoverOAuth(input.mcpUrl);

    // Reuse existing registered clientId if we already have one, else register dynamically (RFC 7591)
    const existing = this.readBundle(input.serverId);
    let clientId = existing?.clientId ?? "";
    let clientSecret = existing?.clientSecret;

    if (!clientId) {
      if (!disc.registrationEndpoint) {
        throw new Error(
          `${input.serverName} requires a pre-registered OAuth client (no Dynamic Client Registration endpoint). Paste a Bearer token instead.`,
        );
      }
      const regBody = {
        client_name: "Neev Personal Company OS",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: disc.supportsNoneAuth ? "none" : "client_secret_post",
      };
      const regRes = await fetch(disc.registrationEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(regBody),
        signal: AbortSignal.timeout(12_000),
      });
      if (!regRes.ok) {
        const errText = await regRes.text();
        throw new Error(`Dynamic Client Registration failed (${regRes.status}): ${errText.slice(0, 180)}`);
      }
      const regJson = (await regRes.json()) as { client_id?: string; client_secret?: string };
      if (!regJson.client_id) {
        throw new Error(`Registration endpoint did not return a client_id for ${input.serverName}.`);
      }
      clientId = regJson.client_id;
      clientSecret = regJson.client_secret;
    }

    // Generate PKCE S256 verifier + challenge + state
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
    const state = randomBytes(16).toString("hex");
    const scopeStr = disc.scopes.join(" ").trim();

    // Purge stale flows (> 10m)
    const now = Date.now();
    for (const [k, v] of this.pending.entries()) {
      if (now - v.createdAt > 10 * 60_000) this.pending.delete(k);
    }

    this.pending.set(state, {
      serverId: input.serverId,
      serverName: input.serverName,
      mcpUrl: input.mcpUrl,
      redirectUri,
      codeVerifier,
      tokenEndpoint: disc.tokenEndpoint,
      clientId,
      clientSecret,
      resource: disc.resource,
      scope: scopeStr || undefined,
      createdAt: now,
    });

    const authU = new URL(disc.authorizationEndpoint);
    authU.searchParams.set("response_type", "code");
    authU.searchParams.set("client_id", clientId);
    authU.searchParams.set("redirect_uri", redirectUri);
    authU.searchParams.set("code_challenge", codeChallenge);
    authU.searchParams.set("code_challenge_method", "S256");
    authU.searchParams.set("state", state);
    if (scopeStr) authU.searchParams.set("scope", scopeStr);
    if (disc.resource) authU.searchParams.set("resource", disc.resource);

    return {
      authUrl: authU.toString(),
      message: `Opening ${input.serverName} sign-in in your browser — click Allow and Neev will connect automatically!`,
    };
  }

  /**
   * Exchanges the OAuth authorization `code` + PKCE verifier at `token_endpoint`
   * and saves tokens encrypted in Neev's 0600 Vault.
   */
  async handleCallback(
    code: string,
    state: string,
  ): Promise<{ ok: boolean; serverId?: string; serverName?: string; error?: string }> {
    const flow = this.pending.get(state);
    if (!flow) {
      return { ok: false, error: "OAuth session expired or invalid state. Please click Sign In again from Neev." };
    }
    this.pending.delete(state);

    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: flow.redirectUri,
      client_id: flow.clientId,
      code_verifier: flow.codeVerifier,
    });
    if (flow.clientSecret) form.set("client_secret", flow.clientSecret);
    if (flow.resource) form.set("resource", flow.resource);

    try {
      const res = await fetch(flow.tokenEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: form.toString(),
        signal: AbortSignal.timeout(15_000),
      });
      const text = await res.text();
      if (!res.ok) {
        return {
          ok: false,
          serverId: flow.serverId,
          serverName: flow.serverName,
          error: `Token exchange failed (${res.status}): ${text.slice(0, 200)}`,
        };
      }
      const tok = JSON.parse(text) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        scope?: string;
      };
      if (!tok.access_token) {
        return { ok: false, serverId: flow.serverId, serverName: flow.serverName, error: "No access_token returned." };
      }

      this.writeBundle(flow.serverId, {
        accessToken: tok.access_token,
        refreshToken: tok.refresh_token,
        expiresAt: tok.expires_in ? Date.now() + tok.expires_in * 1000 : undefined,
        tokenEndpoint: flow.tokenEndpoint,
        clientId: flow.clientId,
        clientSecret: flow.clientSecret,
        resource: flow.resource,
        scope: tok.scope ?? flow.scope,
      });

      return { ok: true, serverId: flow.serverId, serverName: flow.serverName };
    } catch (err) {
      return {
        ok: false,
        serverId: flow.serverId,
        serverName: flow.serverName,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
