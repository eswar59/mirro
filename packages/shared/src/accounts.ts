import { z } from "zod";
import { LINK_ROLES, ROLES } from "./roles";

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const name = z.string().trim().min(1).max(80);

export const MIN_PASSWORD_LENGTH = 8;

export const signupSchema = z.object({
  name,
  email,
  password: z.string().min(MIN_PASSWORD_LENGTH).max(200),
});

export const loginSchema = z.object({
  email,
  password: z.string().min(1).max(200),
});

export const workspaceInputSchema = z.object({ name });
export const boardInputSchema = z.object({ title: z.string().trim().min(1).max(120) });
export const inviteSchema = z.object({ email, role: z.enum(ROLES) });
export const roleChangeSchema = z.object({ role: z.enum(ROLES) });
export const linkRoleChangeSchema = z.object({ role: z.enum(LINK_ROLES) });
export const shareLinkInputSchema = z.object({ role: z.enum(LINK_ROLES) });
export const redeemSchema = z.object({ token: z.string().min(1).max(200) });
