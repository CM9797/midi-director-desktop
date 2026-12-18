# MIDI Director Cloud Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Strict Ownership & PII Isolation**: `/users/{userId}` contains private email and password-lock hashes and may ONLY be read or written by the verified authenticated user whose `request.auth.uid == userId`. No cross-user reads or blanket `list` queries on `/users` are allowed.
2. **Master Gate on Subcollections**: `/users/{userId}/showPresets/{presetId}` and `/users/{userId}/clientPresets/{packageId}` require the parent `/users/{userId}` document to exist (`exists(...)`), require verified ownership (`request.auth.uid == userId`), and require `data.ownerId == request.auth.uid`.
3. **Immutable Identity & Timestamps**: `ownerId` and `createdAt` are immutable after document creation. Every `create` enforces `createdAt == request.time && updatedAt == request.time`; every `update` enforces `updatedAt == request.time`.
4. **Strict Key Allowlists & Bounded Collections**: Every `create` verifies `keys().hasAll(...) && keys().hasOnly(...)`; every `update` uses action-based `affectedKeys().hasOnly(...)` wrapped inside `isValid[Entity](incoming())`. All strings enforce exact `.size()` bounds; all arrays enforce strict `.size() <= MAX` bounds and element type checks.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated read** of `/users/uid1/showPresets/preset1` -> DENIED (`request.auth == null`).
2. **Unverified email write** (`email_verified: false`) to `/users/uid1/showPresets/preset1` -> DENIED.
3. **Cross-user PII read** (`uid2` reading `/users/uid1`) -> DENIED.
4. **Users collection scrape** (`list /users`) -> DENIED (no `allow list` on `/users`).
5. **Identity spoofing on create** (`uid1` writing `ownerId: "uid2"` in `/users/uid1/showPresets/p1`) -> DENIED.
6. **Shadow/ghost field injection** (`isAdmin: true` or `role: "superadmin"` added to `/users/uid1`) -> DENIED (`hasOnly` rejects unknown keys).
7. **Orphaned preset write** (creating `/users/uid1/showPresets/p1` before `/users/uid1` parent exists) -> DENIED (Master Gate `exists(...)`).
8. **ID poisoning attack** (`presetId` containing 300 characters or `$`/`..`/spaces) -> DENIED (`isValidId`).
9. **Immutable field tampering** (updating `ownerId` or `createdAt` on an existing `ShowPreset`) -> DENIED.
10. **Forged client timestamp** (`updatedAt` set to a custom past/future Date instead of `serverTimestamp()`) -> DENIED (`request.time`).
11. **Oversized string / DoW attack** (`commissioningNotes` with 5,000 chars or `ports` array with 100 items) -> DENIED (`.size()` limits).
12. **Type poisoning on update** (updating `appLockEnabled` to `"true"` string or `ports` to `["not-a-map"]`) -> DENIED (`isValid[Entity]`).
