import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { loginUrl, onUnauthorized } from "./api.ts";

/** Sends every API 401 to `/login?next=<current page>` (once mounted under the router). */
export function useUnauthorizedRedirect(): void {
  const router = useRouter();
  useEffect(
    () =>
      onUnauthorized(() => {
        const { pathname, searchStr, hash } = router.state.location;
        if (pathname === "/login") return;
        void router.navigate({ href: loginUrl({ pathname, search: searchStr, hash }), replace: true });
      }),
    [router],
  );
}
