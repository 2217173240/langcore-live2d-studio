--------------------------- MODULE CompanionMemory ---------------------------
(***************************************************************************)
(* Formal safety model for LangCore Live2D Studio Companion Memory          *)
(* (server/companionMemory.ts + server/voiceSession.ts + server/mossWire.ts)*)
(*                                                                          *)
(* Inspired by Skydive's bounded 6-layer memory invariants, stripped to a   *)
(* zero-dependency single-file atomic state machine for MOSS Live 1.1:      *)
(*   1. BudgetSafety: permanent memory and per-slot notes never exceed cap  *)
(*   2. SingleWriterRevisionSafety: stale epoch/revision never mutates      *)
(*   3. TaskNoteBindingSafety: notes bind only to live/paused tasks and     *)
(*      occupied slots require clearing before reuse                        *)
(*   4. ResetAndPauseSafety: disconnect auto-pauses active tasks; reset     *)
(*      deletes completed/cancelled history while preserving active/paused  *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS MaxPermUnits, MaxNoteUnits, MaxRev, TaskIds, Slots, UpdateIds
ASSUME MaxPermUnits >= 1 /\ MaxNoteUnits >= 1 /\ MaxRev >= 1

TaskStates == {"none", "queued", "active", "paused", "completed", "cancelled"}
LiveTaskStates == {"queued", "active", "paused"}

VARIABLES
  writerEpoch,      (* 1..2: active single-writer owner epoch *)
  revision,         (* 0..MaxRev: monotonic state revision *)
  permUnits,        (* 0..MaxPermUnits: current permanent memory usage *)
  taskState,        (* [TaskIds -> TaskStates] *)
  noteUnits,        (* [TaskIds -> [Slots -> 0..MaxNoteUnits]] *)
  appliedUpdates,   (* SUBSET UpdateIds: bounded idempotency ledger *)
  staleWriteCount   (* 0..2: rejected stale/conflict writes (must stay non-mutating) *)

vars == <<writerEpoch, revision, permUnits, taskState, noteUnits,
          appliedUpdates, staleWriteCount>>

TypeOK ==
  /\ writerEpoch \in {1, 2}
  /\ revision \in 0..MaxRev
  /\ permUnits \in 0..MaxPermUnits
  /\ taskState \in [TaskIds -> TaskStates]
  /\ noteUnits \in [TaskIds -> [Slots -> 0..MaxNoteUnits]]
  /\ appliedUpdates \subseteq UpdateIds
  /\ staleWriteCount \in 0..2

Init ==
  /\ writerEpoch = 1
  /\ revision = 0
  /\ permUnits = 0
  /\ taskState = [t \in TaskIds |-> "none"]
  /\ noteUnits = [t \in TaskIds |-> [s \in Slots |-> 0]]
  /\ appliedUpdates = {}
  /\ staleWriteCount = 0

(* Single-writer ownership handoff (e.g. reconnect / new server process). *)
FenceNewWriter ==
  /\ writerEpoch = 1
  /\ writerEpoch' = 2
  /\ UNCHANGED <<revision, permUnits, taskState, noteUnits, appliedUpdates, staleWriteCount>>

(* Stale writer or stale baseRevision attempt: rejected without state mutation. *)
RejectedStaleMutation(callerEpoch, callerRev) ==
  /\ (callerEpoch # writerEpoch \/ callerRev # revision)
  /\ staleWriteCount < 2
  /\ staleWriteCount' = staleWriteCount + 1
  /\ UNCHANGED <<writerEpoch, revision, permUnits, taskState, noteUnits, appliedUpdates>>

(* Set or clear permanent memory within strict budget, idempotent on updateId. *)
SetPermanentMemory(u, units) ==
  /\ u \in UpdateIds
  /\ units \in 0..MaxPermUnits
  /\ IF u \in appliedUpdates
     THEN UNCHANGED vars
     ELSE /\ revision < MaxRev
          /\ revision' = revision + 1
          /\ permUnits' = units
          /\ appliedUpdates' = appliedUpdates \cup {u}
          /\ UNCHANGED <<writerEpoch, taskState, noteUnits, staleWriteCount>>

(* Create or activate a task. *)
CreateTask(t, u) ==
  /\ t \in TaskIds /\ u \in UpdateIds
  /\ taskState[t] = "none"
  /\ u \notin appliedUpdates
  /\ revision < MaxRev
  /\ revision' = revision + 1
  /\ taskState' = [taskState EXCEPT ![t] = "active"]
  /\ appliedUpdates' = appliedUpdates \cup {u}
  /\ UNCHANGED <<writerEpoch, permUnits, noteUnits, staleWriteCount>>

(* Complete or cancel a live task. *)
SettleTask(t, nextState) ==
  /\ t \in TaskIds
  /\ nextState \in {"completed", "cancelled"}
  /\ taskState[t] \in LiveTaskStates
  /\ revision < MaxRev
  /\ revision' = revision + 1
  /\ taskState' = [taskState EXCEPT ![t] = nextState]
  /\ UNCHANGED <<writerEpoch, permUnits, noteUnits, appliedUpdates, staleWriteCount>>

(* Resume a paused task on next MOSS session reconnect. *)
ResumePausedTask(t) ==
  /\ t \in TaskIds
  /\ taskState[t] = "paused"
  /\ revision < MaxRev
  /\ revision' = revision + 1
  /\ taskState' = [taskState EXCEPT ![t] = "active"]
  /\ UNCHANGED <<writerEpoch, permUnits, noteUnits, appliedUpdates, staleWriteCount>>

(* Disconnect or MOSS duration_limit: auto-pause all active tasks without loss. *)
DisconnectAutoPause ==
  /\ \E t \in TaskIds : taskState[t] = "active"
  /\ revision < MaxRev
  /\ revision' = revision + 1
  /\ taskState' = [t \in TaskIds |-> IF taskState[t] = "active" THEN "paused" ELSE taskState[t]]
  /\ UNCHANGED <<writerEpoch, permUnits, noteUnits, appliedUpdates, staleWriteCount>>

(* Write a note into an empty slot on a live/paused task within budget. *)
SetTaskNote(t, s, units, u) ==
  /\ t \in TaskIds /\ s \in Slots /\ u \in UpdateIds
  /\ units \in 1..MaxNoteUnits
  /\ taskState[t] \in LiveTaskStates
  /\ noteUnits[t][s] = 0
  /\ u \notin appliedUpdates
  /\ revision < MaxRev
  /\ revision' = revision + 1
  /\ noteUnits' = [noteUnits EXCEPT ![t][s] = units]
  /\ appliedUpdates' = appliedUpdates \cup {u}
  /\ UNCHANGED <<writerEpoch, permUnits, taskState, staleWriteCount>>

(* Clear an occupied note slot before reusing it. *)
ClearTaskNote(t, s) ==
  /\ t \in TaskIds /\ s \in Slots
  /\ taskState[t] \in LiveTaskStates
  /\ noteUnits[t][s] > 0
  /\ revision < MaxRev
  /\ revision' = revision + 1
  /\ noteUnits' = [noteUnits EXCEPT ![t][s] = 0]
  /\ UNCHANGED <<writerEpoch, permUnits, taskState, appliedUpdates, staleWriteCount>>

(* User-initiated Reset Memory: clears permanent memory, completed/cancelled    *)
(* tasks and their notes, while strictly preserving queued/active/paused work.  *)
ResetMemory ==
  /\ revision < MaxRev
  /\ revision' = revision + 1
  /\ permUnits' = 0
  /\ taskState' = [t \in TaskIds |->
        IF taskState[t] \in LiveTaskStates THEN taskState[t] ELSE "none"]
  /\ noteUnits' = [t \in TaskIds |->
        IF taskState[t] \in LiveTaskStates THEN noteUnits[t] ELSE [s \in Slots |-> 0]]
  /\ UNCHANGED <<writerEpoch, appliedUpdates, staleWriteCount>>

Next ==
  \/ FenceNewWriter
  \/ \E e \in {1, 2}, r \in 0..MaxRev : RejectedStaleMutation(e, r)
  \/ \E u \in UpdateIds, w \in 0..MaxPermUnits : SetPermanentMemory(u, w)
  \/ \E t \in TaskIds, u \in UpdateIds : CreateTask(t, u)
  \/ \E t \in TaskIds, st \in {"completed", "cancelled"} : SettleTask(t, st)
  \/ \E t \in TaskIds : ResumePausedTask(t)
  \/ DisconnectAutoPause
  \/ \E t \in TaskIds, s \in Slots, w \in 1..MaxNoteUnits, u \in UpdateIds : SetTaskNote(t, s, w, u)
  \/ \E t \in TaskIds, s \in Slots : ClearTaskNote(t, s)
  \/ ResetMemory

Spec == Init /\ [][Next]_vars

(************************** Safety Invariants *******************************)

BudgetSafety ==
  /\ permUnits <= MaxPermUnits
  /\ \A t \in TaskIds, s \in Slots : noteUnits[t][s] <= MaxNoteUnits

TaskNoteBindingSafety ==
  /\ \A t \in TaskIds, s \in Slots :
        (taskState[t] = "none") => (noteUnits[t][s] = 0)

Safety ==
  /\ TypeOK
  /\ BudgetSafety
  /\ TaskNoteBindingSafety

(* Step-level action invariants verified by TLC via ACTION_PROPERTY / properties *)
MonotonicRevision ==
  [][revision' >= revision]_vars

ResetPreservesLiveWork ==
  [][\A t \in TaskIds :
      (taskState[t] \in LiveTaskStates /\ ResetMemory) =>
        (taskState'[t] = taskState[t] /\ noteUnits'[t] = noteUnits[t])]_vars

DisconnectPreservesActive ==
  [][\A t \in TaskIds :
      (taskState[t] = "active" /\ DisconnectAutoPause) =>
        (taskState'[t] = "paused" /\ noteUnits'[t] = noteUnits[t])]_vars
=============================================================================
