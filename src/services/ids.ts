/** Better Auth generates opaque string ids; rows buhtig writes into its tables use the same shape. */
export function newId(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

/** Better Auth's `teamMember.membershipKey`: base64url(sha256(JSON.stringify([teamId, userId]))), unpadded. */
export async function teamMembershipKey(teamId: string, userId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([teamId, userId])));
  return Buffer.from(digest).toString("base64url");
}
