# Security Specification — KhảoThí AI

## 1. Data Invariants
1. Every document in `teachers/{uid}` is strictly private to `request.auth.uid == uid` (PII isolation for teacher email).
2. Every `classes`, `exams`, `omr_templates`, `submissions`, and `audit_logs` document belongs to a verified teacher via `ownerId == request.auth.uid`.
3. Subcollections (`classes/{classId}/students`, `exams/{examId}/questions`, `exams/{examId}/variants`) enforce Master Gate relational ownership via `get()` on the parent document.
4. `audit_logs` are strictly append-only (create only, no update or delete) to preserve grading integrity.
5. `ownerId`, `createdAt`, and document IDs are immutable after creation.
6. All `create` / `update` timestamps must equal `request.time`.
7. All `allow list` rules explicitly enforce `resource.data.ownerId == request.auth.uid` on the server.
8. All document IDs match `^[a-zA-Z0-9_\-]+$` and are bounded `<= 128` characters.
9. `exams.variantCount` is strictly bounded between `1` and `3`.
10. `/test/connection` allows single-document `get` only (no `list`, no `write`) so startup connectivity check works safely before authentication.

## 2. The Dirty Dozen Adversarial Payloads (all must return `PERMISSION_DENIED`)
1. Reading another teacher's PII profile: `GET /teachers/victimUid` as `attackerUid`.
2. Self-assigning elevated role: `CREATE /teachers/attackerUid` with `{ role: "admin" }`.
3. Spoofing `ownerId` on exam creation: `CREATE /exams/ex1` with `{ ownerId: "victimUid" }`.
4. Injecting ghost shadow field: `CREATE /exams/ex1` with `{ ..., isVerified: true }`.
5. Creating more than 3 variants: `CREATE /exams/ex1` with `{ variantCount: 10 }`.
6. Unscoped list scraping: `LIST /submissions` without `where("ownerId", "==", uid)`.
7. Poisoning a document ID with >128 chars or path characters: `CREATE /exams/bad$id...`.
8. Tampering with immutable `createdAt`: `UPDATE /exams/ex1` changing `createdAt`.
9. Client-forged timestamp: `CREATE /exams/ex1` with `createdAt: "2020-01-01"`.
10. Deleting or mutating an audit log: `UPDATE /audit_logs/log1` or `DELETE /audit_logs/log1`.
11. Unverified email write attempt: `CREATE /classes/c1` with `email_verified: false`.
12. Value poisoning on submission update: `UPDATE /submissions/s1` with `{ score: "99999" }` or `{ score: 999 }`.
