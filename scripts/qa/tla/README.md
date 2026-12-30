# Live2D Full-Duplex Control Plane TLA+ Model

- `Live2DDuplexControl.tla` + `Live2DDuplexControl.cfg`: bounded formal safety contract covering:
  1. `OutputLeaseSafety`: single shared `voiceLease` mutual exclusion between MOSS downlink stream (`stream`) and Agent finite clips (`finite`), with synchronous `onCut` preemption.
  2. `PlayoutReceiptSafety`: monotonic sequential `playback.chunk.completed` acknowledgments, bounded barge-in cut, and prohibition of raw client `session.*.append` bypasses.
  3. `TaskRevisionSafety`: single authoritative server `TaskController` isolating `A -> B` task revisions so late settling of `A` never delivers or overwrites `B`.
  4. `PetFocusYieldSafety`: embodied Desktop Pet Co-Gaze requires matching `viewRevision`, `~userBusy` (physical input quiet period), and visible window; speech always suppresses `petAutoExpression`.
- `CompanionMemory.tla` + `CompanionMemory.cfg`: bounded formal safety & step-property contract covering:
  1. `BudgetSafety`: permanent memory and per-slot task notes never exceed their configured unit caps.
  2. `TaskNoteBindingSafety`: notes bind only to live/paused tasks, and occupied slots require explicit clearing before reuse.
  3. `MonotonicRevision` & single-writer fencing: stale `writerEpoch` or `baseRevision` never mutates state; duplicate `updateId` is idempotent.
  4. `ResetPreservesLiveWork` & `DisconnectPreservesActive`: disconnect/timeout auto-pauses active tasks without loss; user reset clears permanent memory and finished tasks while preserving `queued`/`active`/`paused` tasks and their notes.

Run with TLC (`tla2tools.jar`):

```sh
java -XX:+UseParallelGC -cp <path-to-tla2tools.jar> tlc2.TLC -workers 4 -deadlock -cleanup scripts/qa/tla/Live2DDuplexControl.tla
java -XX:+UseParallelGC -cp <path-to-tla2tools.jar> tlc2.TLC -workers 4 -deadlock -cleanup scripts/qa/tla/CompanionMemory.tla
```
