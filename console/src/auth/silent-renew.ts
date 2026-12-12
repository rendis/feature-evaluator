import { UserManager } from 'oidc-client-ts';

import { oidcConfig } from '@/config/oidc';

// Use the same message protocol and origin checks as the parent window.
if (window.parent !== window) {
  await new UserManager(oidcConfig).signinSilentCallback();
}
