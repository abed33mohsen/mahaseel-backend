# Socket.IO authentication and privacy

## Connection policy

Both `/notifications` and `/auctions` require a valid access token in `handshake.auth.token`. The namespace middleware verifies HS256 signature, expiry, access-token purpose, subject/JTI shape, token version, blacklist state, and the account's current active/deleted state. Roles and account state are read from authoritative user records rather than accepted from client-supplied room names or stale token roles.

Browser origins must match the configured `FRONTEND_URL` (a comma-separated allowlist is accepted for sockets). Wildcards are not accepted. Native/test clients may omit Origin but still need valid authentication. Origin checks supplement authentication; they do not establish user identity.

Tokens are checked again for incoming packets and before outgoing messages reach each recipient. Open sockets disconnect at token expiry. A suspended account, token-version change, or blacklisted token disconnects on the next packet or attempted delivery and receives no subsequent private payload. This is event-driven revocation, not a continuous polling service. Persistent quiet sockets can remain connected until expiry but cannot receive a new checked payload after revocation.

## Notifications

The notification gateway now receives `SocketSessionService` through constructor injection. Its JWT dependency is supplied through the shared module, replacing the uninitialized gateway field. A socket joins only `user:<verified-subject>`; handshake user IDs, room names, and arbitrary join events do not grant access to another user's room. All notification, order, wallet, and personal auction sends use checked per-recipient delivery. The notification dispatcher awaits the send operation.

The existing frontend notification UI uses its existing notification transport; this change repairs and secures the Socket.IO endpoint without replacing that UI transport.

## Auctions

A signed-in viewer can join a valid auction on an undeleted approved farm owned by an active account. Draft, hidden, deleted, non-auction, missing, malformed, and ineligible-farm subscriptions are refused. One socket watches one auction at a time. Buyer-only bid mutations remain protected HTTP endpoints; joining a viewing room does not grant bidding or merchant permissions.

The join acknowledgment returns `joined`, `productId`, `currentBid`, and `closed`. The frontend marks the stream live only after this acknowledgment and uses its price snapshot on reconnection. It handles authentication failures through the existing HTTP refresh flow with at most one refresh request per effect instance. Visitors can still browse auction details; the current interface starts live subscriptions only for signed-in users.

Shared bid messages contain product ID, amount/current bid, total count where supplied, and timestamp. Bid IDs and account identifiers are not forwarded. Closure messages contain product ID, winning amount, and timestamp, but no winner ID. The winner and seller receive their personal information through authorized order/notification workflows.

## Verification

Run `npm run test:integration` in the backend with local PostgreSQL available. The test database is generated and isolated as documented in DATABASE-AND-TESTS.md. The socket tests start a real Nest HTTP/Socket.IO server on an ephemeral loopback port and connect real Socket.IO clients. JWT verification and user-state checks use real signed tokens and the disposable PostgreSQL database. The blacklist/lock interface and notification side effects are controlled test doubles; the tests do not prove Redis availability or external email delivery.

On 11 December 2026, all 19 integration cases passed, including the previous nine database/trading cases plus:

- Missing, forged, expired, refresh-purpose, wrong-version, and revoked tokens rejected on both namespaces.
- Inactive accounts and unapproved browser origins rejected.
- Private notification isolation despite forged user IDs and join events.
- Open-session revocation by token version, suspension, and blacklist.
- Automatic disconnection at access-token expiry.
- Invalid/non-public auction rooms rejected.
- Real bid-service writes broadcast between two buyer clients; rejoin returns the latest price; closure payload omits winner identity.

These checks do not replace full provider integration, load/latency measurements, or a multi-node Socket.IO adapter deployment test. Revalidating recipients adds database/blacklist reads per broadcast; capacity should be measured before production scale.