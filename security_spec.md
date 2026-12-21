# DAGBO SIGNAL Firestore Security Specification

## 1. Data Invariants
1. **Default-Deny Safety Net**: All unmatched Firestore paths are denied (`allow read, write: if false`).
2. **Owner-Only PII & Account Isolation**: `/users/{userId}` and every subcollection (`settings`, `journal`, `drawings`, `alerts`, `signalOutcomes`, `conversations`) can only be read, queried, created, updated, or deleted by the verified authenticated user whose `request.auth.uid == userId` and `request.auth.token.email_verified == true`.
3. **Master Gate**: Every subcollection write verifies that the parent `/users/{userId}` profile document exists via `exists(/databases/$(database)/documents/users/$(userId))`.
4. **Immutable Ownership & Timestamps**: `userId`/`uid`, `id`, and `createdAt` cannot be modified after creation. `createdAt == request.time` on create; `updatedAt == request.time` on create and update.
5. **Strict Schemas & No Shadow Fields**: Every `create` checks `hasAll` + `hasOnly`, every `update` calls `isValid[Entity](incoming())` and `incoming().diff(existing()).affectedKeys().hasOnly([...])`.
6. **Path ID & String Size Hardening**: Every single-document ID (`userId`, `settingId`, `entryId`, `drawingId`, `alertId`, `outcomeId`, `convId`) must match `^[a-zA-Z0-9_\-]+$` with length <= 128. Every string and list has explicit `.size()` bounds.
7. **Terminal State Locking**: Triggered `PriceAlert` records (`TRIGGERED`) and finalized `SignalOutcome` records (`TP2_HIT`, `SL_HIT`, `EXPIRED`) cannot be mutated into invalid states.
8. **Enforced Scoped Queries**: Every `allow list` validates `resource.data.userId == request.auth.uid` on the server rules side so client queries must filter by `userId`.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated read/write**: Reading or writing `/users/u1/journal/j1` with `request.auth == null`.
2. **Cross-user spoofing**: Authenticated `u2` writing `/users/u1/journal/j1` with `userId: "u1"`.
3. **UID mismatch in payload**: Authenticated `u1` creating `/users/u1/journal/j1` with `userId: "u2"`.
4. **Unverified email write**: Authenticated `u1` with `email_verified: false` creating `/users/u1/alerts/a1`.
5. **Ghost / Shadow field injection**: Authenticated `u1` creating `/users/u1/settings/preferences` with extra `isAdmin: true`.
6. **ID Poisoning**: Authenticated `u1` creating `/users/u1/alerts/` with a 500-char or `$bad` ID.
7. **1MB String Exhaustion**: Authenticated `u1` setting `notes` > 2000 chars or `dumMemory` > 2000 chars.
8. **Client-forged timestamp**: Creating a document with a backdated `createdAt` instead of `request.time`.
9. **Immutable `createdAt` mutation**: Updating a `JournalEntry` while altering `createdAt` or `userId`.
10. **Terminal state bypass**: Updating a `SignalOutcome` from `SL_HIT` back to `TP2_HIT`.
11. **Unbounded array injection**: Passing > 40 pairs in `UserSettings.pairs` or > 160 messages in `DumConversation.messages`.
12. **Blanket collection list without `userId` filter**: Querying `collection(db, 'users/u1/journal')` without matching `userId == request.auth.uid` or as another user.
