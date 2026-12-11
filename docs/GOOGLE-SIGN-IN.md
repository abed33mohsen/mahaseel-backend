# Google sign-in status

Google sign-in is intentionally unavailable in this revision. Use email/password registration, email verification, sign-in, and password recovery for the local demonstration.

The reviewed implementation had incompatible flows: the backend callback set HTTP-only token cookies and redirected to `/auth/success`, while the frontend used persisted bearer tokens and expected a one-time code plus `/auth/google/exchange`. That exchange endpoint did not exist. The legacy callback also used Express response helpers while the main application uses Fastify.

Current behavior:
- Login and signup show no Google action or unused alternative-method divider.
- `/success` and historical `/auth/success` links redirect to `/login?google=unavailable`, with an Arabic/English notice. They do not exchange codes, issue tokens, or clear an existing session.
- Backend `/api/v1/auth/google` and `/api/v1/auth/google/callback` return 503 with an unavailable message before any provider authentication or token issuance.
- The Google strategy is not registered. Missing Google credentials no longer prevent production bootstrap through the previous strategy factory. This does not establish that other production dependencies are configured.
- Adding Google environment variables alone does not re-enable the incomplete implementation.

Re-enabling requires a complete reviewed flow: a compatible frontend landing route; a short-lived single-use code exchange consistent with bearer authentication; state/redirect validation; response handling compatible with the server adapter; appropriate account identity/linking rules; provider credentials; and a real provider end-to-end test. Existing dormant Google service/strategy code must not be treated as a verified integration.

Verification: three HTTP tests in `src/modules/auth/google-disabled.spec.ts` cover both blocked routes (including a callback carrying an old code), absence of cookies/redirects/token issuance, and preservation of the email/password controller route. Run `npm test -- --runInBand` or target that test file. Actual email/password browser sign-in and the frontend legacy redirects are checked separately against the running local application. No external Google account was used.