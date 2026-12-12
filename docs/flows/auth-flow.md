# Authentication Flow

[< Back to Overview](../UI-FLOW.md)

## Flow Diagram

```mermaid
flowchart TD
  PAGE["Protected page"] -- "Signed out" --> LOGIN["/login"]
  LOGIN -- "Sign in" --> OIDC["Identity provider"]
  OIDC --> CALLBACK["/auth/callback"]
  CALLBACK -- "Retry after failure" --> LOGIN
  CALLBACK -- "Success" --> ACCESS["Check workspace access"]
  PAGE -- "Signed in" --> ACCESS
  ACCESS -- "Active membership" --> APP["Requested page or dashboard"]
  ACCESS -- "First setup or archived workspace" --> SETUP["Workspace onboarding"]
  ACCESS -- "No access" --> DENIED["/auth/access-denied"]
  DENIED -- "Back to login" --> LOGIN
```

## Sign in

A protected page sends signed-out visitors to `/login` with a return path. Choose **Sign in** to continue with the identity provider. The callback exchanges the authorization code and returns you to the requested local page or `/`. If the callback fails, retry from login.

The console checks [workspace access](workspaces-flow.md) and loads your role before showing the page. If either request fails, use **Retry**. On the access denied page, **Back to login** signs out the current account so you can use another one.

## Session handling

The console tries to renew the session silently. If it expires, the console clears local access and cached queries and redirects protected pages to login. In development with authentication disabled, the console skips the identity provider and uses the configured development identity.
