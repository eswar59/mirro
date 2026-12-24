import { type Db, getBoardAccess } from "@mirro/db";
import { type Permission, type Role, can } from "@mirro/shared";
import { SignJWT, jwtVerify } from "jose";

/** status is the HTTP status that REST replies with. */
export class AccessError extends Error {
  constructor(
    readonly status: 401 | 403 | 404,
    message: string,
  ) {
    super(message);
  }
}

const ALGORITHM = "HS256";
const key = (secret: string) => new TextEncoder().encode(secret);

/** The token says who you are. Roles are never stored in it, so changes apply at once. */
export function signToken(userId: string, secret: string, expiresIn = "7d"): Promise<string> {
  return new SignJWT()
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(key(secret));
}

export async function verifyToken(token: string | null | undefined, secret: string): Promise<string> {
  if (!token) throw new AccessError(401, "Missing token");
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      algorithms: [ALGORITHM],
      requiredClaims: ["sub", "exp"],
    });
    return payload.sub!;
  } catch {
    throw new AccessError(401, "Invalid or expired token");
  }
}

export function bearerToken(header: string | null | undefined): string | null {
  return /^Bearer\s+(\S+)$/i.exec(header ?? "")?.[1] ?? null;
}

export interface Access {
  userId: string;
  name: string;
  role: Role;
}

/** The one check used by REST and WebSocket. Throws AccessError when refused. */
export async function requireAccess(
  db: Db,
  secret: string,
  token: string | null | undefined,
  boardId: string,
  permission: Permission,
): Promise<Access> {
  const userId = await verifyToken(token, secret);
  const { boardExists, userName, role } = await getBoardAccess(db, boardId, userId);
  if (!boardExists) throw new AccessError(404, "Board not found");
  if (userName === null) throw new AccessError(401, "User no longer exists");
  if (!role) throw new AccessError(403, "You are not a member of this board");
  if (!can(role, permission)) throw new AccessError(403, `A ${role} cannot ${permission} here`);
  return { userId, name: userName, role };
}
export * from "./password";
