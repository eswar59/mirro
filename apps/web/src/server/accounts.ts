import {
  type Access,
  AccessError,
  bearerToken,
  hashPassword,
  requireAccess,
  signToken,
  verifyPassword,
  verifyToken,
  wastePasswordCheck,
} from "@mirro/auth";
import {
  ConflictError,
  addWorkspaceMember,
  createAccount,
  createBoard,
  createShareLink,
  createWorkspace,
  findUserByEmail,
  getUser,
  getWorkspaceRole,
  listBoardMembers,
  listShareLinks,
  listWorkspaceMembers,
  redeemShareLink,
  removeBoardMember,
  removeWorkspaceMember,
  revokeShareLink,
  setBoardMemberRole,
  setWorkspaceRole,
} from "@mirro/db";
import {
  type Permission,
  boardInputSchema,
  can,
  inviteSchema,
  linkRoleChangeSchema,
  loginSchema,
  redeemSchema,
  roleChangeSchema,
  shareLinkInputSchema,
  signupSchema,
  workspaceInputSchema,
} from "@mirro/shared";
import type { ApiDeps } from "./api";
import { problem, readBody } from "./http";
import { LIMITS, checkLimits, clientIp } from "./limits";
import { SESSION_COOKIE, clearedSessionCookie, readCookie, sessionCookie } from "./session";

/** The token the board page hands to the browser for the WebSocket: shorter-lived than the cookie. */
const CONNECT_TOKEN_LIFETIME = "12h";

interface SessionUser {
  userId: string;
  name: string;
  email: string | null;
}

/** Accounts, workspaces and sharing, as plain functions like createApi. */
export function createAccountsApi(deps: ApiDeps) {
  const { db, authSecret } = deps;
  const limits = { ...LIMITS, ...deps.limits };
  const ipOf = (request: Request) => clientIp(request, deps.trustProxy ?? false);

  /** The Bearer header (tests, scripts) or else the session cookie (the browser). */
  function tokenOf(request: Request): { token: string | null; fromCookie: boolean } {
    const bearer = bearerToken(request.headers.get("authorization"));
    if (bearer) return { token: bearer, fromCookie: false };
    return { token: readCookie(request.headers.get("cookie"), SESSION_COOKIE), fromCookie: true };
  }

  /**
   * A browser sends cookies with every request to this site, even a POST made by
   * another site's form. Such a form cannot send a JSON content type, so a POST
   * authorised by the cookie must come with one. (PATCH and DELETE cannot come
   * from a form, and the browser asks this site first before another site's
   * script may send them.)
   */
  function crossSiteRisk(request: Request, fromCookie: boolean): Response | null {
    const json = request.headers.get("content-type")?.startsWith("application/json");
    return fromCookie && request.method === "POST" && !json ? problem(415, "Send JSON") : null;
  }

  async function signedIn(request: Request): Promise<SessionUser | Response> {
    const { token, fromCookie } = tokenOf(request);
    const risk = crossSiteRisk(request, fromCookie);
    if (risk) return risk;
    const user = await userFromToken(token);
    return user ?? problem(401, "Log in first");
  }

  async function userFromToken(token: string | null | undefined): Promise<SessionUser | null> {
    try {
      const userId = await verifyToken(token, authSecret);
      const user = await getUser(db, userId);
      return user ? { userId: user.id, name: user.name, email: user.email } : null;
    } catch {
      return null;
    }
  }

  async function onBoard(request: Request, boardId: string, permission: Permission): Promise<Access | Response> {
    const { token, fromCookie } = tokenOf(request);
    const risk = crossSiteRisk(request, fromCookie);
    if (risk) return risk;
    try {
      return await requireAccess(db, authSecret, token, boardId, permission);
    } catch (error) {
      if (error instanceof AccessError) return problem(error.status, error.message);
      throw error;
    }
  }

  async function inWorkspace(request: Request, workspaceId: string, permission: Permission) {
    const user = await signedIn(request);
    if (user instanceof Response) return user;
    const role = await getWorkspaceRole(db, workspaceId, user.userId);
    if (!role) return problem(404, "Workspace not found");
    if (!can(role, permission)) return problem(403, `A ${role} cannot ${permission} this workspace`);
    return { ...user, role };
  }

  /** Tells the sync server, so open connections of this person get the new role now. */
  async function accessChanged(userId: string): Promise<void> {
    try {
      await fetch(`${deps.syncHttpUrl}/internal/users/${encodeURIComponent(userId)}/access-changed`, {
        method: "POST",
        headers: { authorization: `Bearer ${deps.internalSecret}` },
        signal: AbortSignal.timeout(5_000),
      });
    } catch (error) {
      // Not fatal: every open connection also rechecks its role once a minute.
      console.warn("Could not tell the sync server about a role change:", (error as Error).message);
    }
  }

  const withSession = async (request: Request, response: Response, userId: string) => {
    response.headers.append("set-cookie", sessionCookie(request, await signToken(userId, authSecret)));
    return response;
  };

  function conflict(error: unknown): Response {
    if (error instanceof ConflictError) return problem(409, error.message);
    throw error;
  }

  return {
    /** For server components: the logged-in user, from the cookie's value. */
    userFromToken,

    connectToken: (userId: string) => signToken(userId, authSecret, CONNECT_TOKEN_LIFETIME),

    async signup(request: Request): Promise<Response> {
      const input = await readBody(request, signupSchema);
      if (input instanceof Response) return input;
      const ip = ipOf(request);
      const refused = await checkLimits(db, [{ key: ip && `signup:ip:${ip}`, limit: limits.signupPerIp }], "Too many sign-ups");
      if (refused) return refused;
      try {
        const passwordHash = await hashPassword(input.password);
        const { userId } = await createAccount(db, { name: input.name, email: input.email, passwordHash });
        const user = { id: userId, name: input.name, email: input.email };
        return withSession(request, Response.json({ user }, { status: 201 }), userId);
      } catch (error) {
        return conflict(error);
      }
    },

    async login(request: Request): Promise<Response> {
      const input = await readBody(request, loginSchema);
      if (input instanceof Response) return input;
      const ip = ipOf(request);
      // Checked before the password, so guessing costs an attempt even when the guess is right.
      const refused = await checkLimits(
        db,
        [
          { key: `login:email:${input.email}`, limit: limits.loginPerEmail },
          { key: ip && `login:ip:${ip}`, limit: limits.loginPerIp },
        ],
        "Too many login attempts",
      );
      if (refused) return refused;
      const user = await findUserByEmail(db, input.email);
      const ok = user?.passwordHash
        ? await verifyPassword(input.password, user.passwordHash)
        : (await wastePasswordCheck(input.password), false);
      // The same answer for an unknown email and a wrong password.
      if (!user || !ok) return problem(401, "Wrong email or password.");
      return withSession(request, Response.json({ user: { id: user.id, name: user.name } }), user.id);
    },

    logout(request: Request): Response {
      return new Response(null, { status: 204, headers: { "set-cookie": clearedSessionCookie(request) } });
    },

    async createWorkspace(request: Request): Promise<Response> {
      const user = await signedIn(request);
      if (user instanceof Response) return user;
      const input = await readBody(request, workspaceInputSchema);
      if (input instanceof Response) return input;
      return Response.json({ workspace_id: await createWorkspace(db, user.userId, input.name) }, { status: 201 });
    },

    async createBoard(request: Request, workspaceId: string): Promise<Response> {
      const member = await inWorkspace(request, workspaceId, "edit");
      if (member instanceof Response) return member;
      const input = await readBody(request, boardInputSchema);
      if (input instanceof Response) return input;
      return Response.json({ board_id: await createBoard(db, workspaceId, input.title) }, { status: 201 });
    },

    async listMembers(request: Request, workspaceId: string): Promise<Response> {
      const member = await inWorkspace(request, workspaceId, "read");
      if (member instanceof Response) return member;
      return Response.json({ members: await listWorkspaceMembers(db, workspaceId) });
    },

    async invite(request: Request, workspaceId: string): Promise<Response> {
      const owner = await inWorkspace(request, workspaceId, "manage");
      if (owner instanceof Response) return owner;
      const input = await readBody(request, inviteSchema);
      if (input instanceof Response) return input;
      const user = await findUserByEmail(db, input.email);
      if (!user) return problem(404, "No account uses this email. Ask them to sign up first.");
      if (!(await addWorkspaceMember(db, workspaceId, user.id, input.role))) {
        return problem(409, "This person is already a member. Change their role instead.");
      }
      await accessChanged(user.id);
      return Response.json({ user_id: user.id }, { status: 201 });
    },

    async changeRole(request: Request, workspaceId: string, userId: string): Promise<Response> {
      const owner = await inWorkspace(request, workspaceId, "manage");
      if (owner instanceof Response) return owner;
      const input = await readBody(request, roleChangeSchema);
      if (input instanceof Response) return input;
      try {
        if (!(await setWorkspaceRole(db, workspaceId, userId, input.role))) return problem(404, "Not a member");
      } catch (error) {
        return conflict(error);
      }
      await accessChanged(userId);
      return Response.json({ role: input.role });
    },

    /** Owners remove anyone; everyone may leave. */
    async removeMember(request: Request, workspaceId: string, userId: string): Promise<Response> {
      const user = await signedIn(request);
      if (user instanceof Response) return user;
      const member = await inWorkspace(request, workspaceId, user.userId === userId ? "read" : "manage");
      if (member instanceof Response) return member;
      try {
        if (!(await removeWorkspaceMember(db, workspaceId, userId))) return problem(404, "Not a member");
      } catch (error) {
        return conflict(error);
      }
      await accessChanged(userId);
      return new Response(null, { status: 204 });
    },

    async listSharing(request: Request, boardId: string): Promise<Response> {
      const access = await onBoard(request, boardId, "manage");
      if (access instanceof Response) return access;
      const [links, members] = await Promise.all([listShareLinks(db, boardId), listBoardMembers(db, boardId)]);
      return Response.json({ links, members });
    },

    async createLink(request: Request, boardId: string): Promise<Response> {
      const access = await onBoard(request, boardId, "manage");
      if (access instanceof Response) return access;
      const input = await readBody(request, shareLinkInputSchema);
      if (input instanceof Response) return input;
      const { token, ...link } = await createShareLink(db, boardId, input.role, access.userId);
      // The only time the secret is shown: it is not stored, so it cannot be shown again.
      return Response.json({ ...link, path: `/join/${token}` }, { status: 201 });
    },

    async revokeLink(request: Request, boardId: string, linkId: string): Promise<Response> {
      const access = await onBoard(request, boardId, "manage");
      if (access instanceof Response) return access;
      if (!(await revokeShareLink(db, boardId, linkId))) return problem(404, "Link not found");
      return new Response(null, { status: 204 });
    },

    async changeBoardMember(request: Request, boardId: string, userId: string): Promise<Response> {
      const access = await onBoard(request, boardId, "manage");
      if (access instanceof Response) return access;
      const input = await readBody(request, linkRoleChangeSchema);
      if (input instanceof Response) return input;
      if (!(await setBoardMemberRole(db, boardId, userId, input.role))) return problem(404, "Not a member");
      await accessChanged(userId);
      return Response.json({ role: input.role });
    },

    async removeBoardMember(request: Request, boardId: string, userId: string): Promise<Response> {
      const access = await onBoard(request, boardId, "manage");
      if (access instanceof Response) return access;
      if (!(await removeBoardMember(db, boardId, userId))) return problem(404, "Not a member");
      await accessChanged(userId);
      return new Response(null, { status: 204 });
    },

    async redeemLink(request: Request): Promise<Response> {
      const user = await signedIn(request);
      if (user instanceof Response) return user;
      const input = await readBody(request, redeemSchema);
      if (input instanceof Response) return input;
      const joined = await redeemShareLink(db, input.token, user.userId);
      if (!joined) return problem(404, "This link does not work any more. Ask for a new one.");
      if (joined.changed) await accessChanged(user.userId);
      return Response.json({ board_id: joined.boardId, role: joined.role });
    },
  };
}

export type AccountsApi = ReturnType<typeof createAccountsApi>;
