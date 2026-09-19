const RESERVED_NAMES = new Set([
  "api",
  "admin",
  "login",
  "logout",
  "new",
  "orgs",
  "settings",
  "assets",
  "internal",
  "healthz",
  "explore",
  "dashboard",
]);

export function isReservedName(name: string): boolean {
  return RESERVED_NAMES.has(name.toLowerCase());
}
