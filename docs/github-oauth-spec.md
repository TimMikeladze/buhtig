# buhtig — sign in with GitHub (v0.5)

Adds GitHub as a second way into buhtig, next to username + password. It is
off unless the operator registers a GitHub OAuth app and sets two environment
variables. Nothing about tokens, git over HTTPS or the existing password login
changes.

Not to be confused with **mirror credentials** (`POST /api/v1/remotes` with a
GitHub token), which are buhtig authenticating *to* GitHub. This is the other
direction.

## Why it is more than plumbing

Better Auth ships a `github` social provider, so the OAuth dance is config.
The decisions buhtig has to make are the ones the library cannot:

1. **Sign-up is deliberately disabled.** Nobody registers themselves; admins
   create users. A first GitHub login must therefore be explicitly permitted.
2. **A username is a repo owner and a URL segment** (`/<owner>/<repo>`), so a
   GitHub login cannot be copied in blindly — it has to be validated,
   sanitised, de-reserved and de-duplicated.
3. **Matching a GitHub identity to an existing account** has to happen without
   letting an unrelated GitHub user take over a buhtig account by email.

## Configuration

| Setting | Variable | Default |
| --- | --- | --- |
| OAuth app | `BUHTIG_GITHUB_CLIENT_ID`, `BUHTIG_GITHUB_CLIENT_SECRET` | unset — GitHub sign-in off |
| First-login policy | `BUHTIG_GITHUB_SIGNUP` = `off` \| `invite` \| `open` | `off` |
| Login allowlist | `BUHTIG_GITHUB_LOGINS` (comma-separated GitHub logins) | empty — no restriction |
| Admin logins | `BUHTIG_GITHUB_ADMIN_LOGINS` (comma-separated) | empty |

Both the client id and the secret must be present; one alone is a startup
error, because a half-configured provider that silently does nothing is worse
than a refusal to start.

The callback URL to register with GitHub is
`<your origin>/api/auth/callback/github`. Behind a TLS proxy this needs
`BUHTIG_TRUST_PROXY=1`, otherwise buhtig builds the redirect from the plain
HTTP the proxy forwards and GitHub rejects the mismatch.

### The three policies

- **`off`** (default) — GitHub is a way to *sign in*, never to *sign up*. The
  GitHub identity must already be linked to a buhtig user, or its verified
  primary email must match an existing user's email. Anyone else is bounced
  with `?error=signup_disabled`.
- **`invite`** — as `off`, plus: a GitHub user whose email has a pending org
  invitation gets an account on first login. This reuses the invitation the
  org owner already created, so no second invite mechanism exists.
- **`open`** — anyone who passes the allowlist gets an account. This is the
  right setting for `BUHTIG_GITHUB_LOGINS`-scoped instances, and the wrong one
  for a public instance with no allowlist.

`BUHTIG_GITHUB_LOGINS` is checked on **every** GitHub sign-in, not only the
first, so removing a login from it locks that person out immediately. Logins
in `BUHTIG_GITHUB_ADMIN_LOGINS` are made admins when their account is created.

## Username derivation

GitHub logins and buhtig usernames nearly agree — GitHub allows `a-z0-9-`,
buhtig allows letters, digits, `-` and `_`, 1–39 characters, and forbids
reserved names. So:

1. Lowercase the login, drop characters outside the allowed set.
2. If the result is empty, start from `gh`.
3. If it is reserved or already taken, append `-2`, `-3`, … until it is free.

The GitHub login is stored on the user row as `githubLogin` regardless of the
username it produced, so the two never have to agree afterwards.

## Linking to an existing account

`account.accountLinking.trustedProviders: ["github"]` — a GitHub sign-in whose
**verified** primary email equals an existing user's email is linked to that
user instead of creating a new one. `allowDifferentEmails` stays off, so an
explicit link from the account page also requires the same email.

`requireLocalEmailVerified` is set to `false`: buhtig has no mail, so no local
address is ever verified and the gate would otherwise reject every link. The
takeover this gate exists to stop needs an attacker who can register an
account at a victim's address, and buhtig has no self-registration — only an
admin creates users.

Users can also link and unlink GitHub by hand on **Settings → Account**.
Unlinking is refused when it would leave an account with no way in (a
GitHub-created user has no password).

## Surface

- `GET /api/v1/auth/providers` → `{"password": true, "github": true}`. Public,
  unauthenticated: the login screen has to know whether to draw the button.
- `POST /api/auth/sign-in/social` `{provider: "github"}` and
  `GET /api/auth/callback/github` — Better Auth's, mounted already.
- The login screen shows **Continue with GitHub** when the provider is on, and
  renders the `?error=` the callback redirects back with.
- **Settings → Account** lists linked providers with link / unlink buttons.

Errors arrive as a redirect to `/login?error=<code>`: `signup_disabled` (the
policy said no), `login_not_allowed` (not on the allowlist),
`account_not_linked` (email did not match a user), plus Better Auth's own.

## Out of scope

GitHub Enterprise Server, org/team membership as an access rule, importing
repos on first login, and any second provider. Adding GitLab or Google later
is the same wiring with a different provider id.
