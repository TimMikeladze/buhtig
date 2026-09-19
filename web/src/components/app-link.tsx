import { Link } from "@tanstack/react-router";
import type { ComponentProps } from "react";

type AppLinkProps = Omit<ComponentProps<typeof Link>, "to" | "params" | "search" | "hash"> & {
  /** An in-app path built with encodeURIComponent, e.g. `/acme/hello/issues/3`. */
  href: string;
};

/**
 * Router link (client-side navigation, real href) for paths built at runtime, such as
 * `/:owner/:repo`. The typed `Link` can only name routes registered in the route tree.
 */
export function AppLink({ href, ...props }: AppLinkProps) {
  const hashAt = href.indexOf("#");
  const hash = hashAt === -1 ? undefined : href.slice(hashAt + 1);
  const rest = hashAt === -1 ? href : href.slice(0, hashAt);
  const queryAt = rest.indexOf("?");
  const to = queryAt === -1 ? rest : rest.slice(0, queryAt);
  const search = queryAt === -1 ? undefined : Object.fromEntries(new URLSearchParams(rest.slice(queryAt + 1)));
  const extra = { ...(search && { search: search as never }), ...(hash && { hash }) };
  return <Link {...props} {...extra} to={to as "/"} />;
}

const seg = encodeURIComponent;

export const ownerPath = (owner: string) => `/${seg(owner)}`;
export const repoHref = (owner: string, repo: string) => `/${seg(owner)}/${seg(repo)}`;
