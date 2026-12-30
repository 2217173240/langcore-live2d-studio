--------------------------- MODULE Live2DDuplexControl ---------------------------
(***************************************************************************)
(* Formal safety model for LangCore Live2D Studio MOSS Live 1.1 full-duplex *)
(* control plane and embodied Desktop Pet host fences.                      *)
(*                                                                          *)
(* Captures four coupled architectural invariants enforced across           *)
(* server/voiceLease.ts, server/voiceSession.ts, server/mossWire.ts,        *)
(* server/agentDriverCore.ts, src/hooks/renderLoopCore.ts, and              *)
(* electron/pet-main.cjs:                                                   *)
(*   1. Single OutputLease mutual exclusion (stream vs finite audio)        *)
(*   2. Sequential playout receipts & bounded barge-in truncation           *)
(*   3. Single authoritative server task revision isolation (A -> B)        *)
(*   4. Embodied Pet Co-Gaze viewRevision freshness & physical input yield  *)
(***************************************************************************)
EXTENDS Naturals, TLC

CONSTANTS MaxChunks, MaxEpoch
ASSUME MaxChunks >= 1 /\ MaxEpoch >= 1

VARIABLES
  (* 1. Shared OutputLease across agentDriverCore + voiceSession *)
  leaseOwner,         (* "none" | "stream" | "finite" *)
  leaseEpoch,         (* 0..MaxEpoch *)
  streamPlaying,      (* BOOLEAN: MOSS downlink PCM actively playing *)
  finitePlaying,      (* BOOLEAN: Agent finite clip audio actively playing *)

  (* 2. MOSS Playout & Receipt cursor *)
  turnPhase,          (* "idle" | "playing" | "sealed" | "stopped" | "completed" *)
  emittedChunks,      (* 0..MaxChunks *)
  ackedChunks,        (* 0..MaxChunks *)
  rawAppendBypassed,  (* BOOLEAN: raw WS append bypassing server TaskController *)

  (* 3. Single authoritative server TaskController *)
  taskA,              (* "none" | "proposed" | "running" | "cancelling" | "cancelled" | "succeeded" *)
  taskB,              (* "none" | "proposed" | "running" | "succeeded" *)
  deliveredTask,      (* "none" | "A" | "B" *)
  lateResultsIgnored, (* 0..2 *)

  (* 4. Embodied Desktop Pet Co-Gaze & physical input yield fence *)
  petVisible,         (* BOOLEAN *)
  viewRev,            (* 0..MaxEpoch *)
  userBusy,           (* BOOLEAN: physical mouse/keyboard quiet period active *)
  focusActive,        (* BOOLEAN *)
  focusRev,           (* 0..MaxEpoch *)
  autoExprActive      (* BOOLEAN: petAutoExpression idle overlay *)

vars == <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying,
          turnPhase, emittedChunks, ackedChunks, rawAppendBypassed,
          taskA, taskB, deliveredTask, lateResultsIgnored,
          petVisible, viewRev, userBusy, focusActive, focusRev, autoExprActive>>

TypeOK ==
  /\ leaseOwner \in {"none", "stream", "finite"}
  /\ leaseEpoch \in 0..MaxEpoch
  /\ streamPlaying \in BOOLEAN
  /\ finitePlaying \in BOOLEAN
  /\ turnPhase \in {"idle", "playing", "sealed", "stopped", "completed"}
  /\ emittedChunks \in 0..MaxChunks
  /\ ackedChunks \in 0..MaxChunks
  /\ rawAppendBypassed \in BOOLEAN
  /\ taskA \in {"none", "proposed", "running", "cancelling", "cancelled", "succeeded"}
  /\ taskB \in {"none", "proposed", "running", "succeeded"}
  /\ deliveredTask \in {"none", "A", "B"}
  /\ lateResultsIgnored \in 0..2
  /\ petVisible \in BOOLEAN
  /\ viewRev \in 0..MaxEpoch
  /\ userBusy \in BOOLEAN
  /\ focusActive \in BOOLEAN
  /\ focusRev \in 0..MaxEpoch
  /\ autoExprActive \in BOOLEAN

Init ==
  /\ leaseOwner = "none"
  /\ leaseEpoch = 0
  /\ streamPlaying = FALSE
  /\ finitePlaying = FALSE
  /\ turnPhase = "idle"
  /\ emittedChunks = 0
  /\ ackedChunks = 0
  /\ rawAppendBypassed = FALSE
  /\ taskA = "none"
  /\ taskB = "none"
  /\ deliveredTask = "none"
  /\ lateResultsIgnored = 0
  /\ petVisible = TRUE
  /\ viewRev = 0
  /\ userBusy = FALSE
  /\ focusActive = FALSE
  /\ focusRev = 0
  /\ autoExprActive = FALSE

(* ---------------- 1. OutputLease & Audio Playback ---------------- *)

AcquireStreamLease ==
  /\ leaseOwner = "none"
  /\ leaseEpoch < MaxEpoch
  /\ leaseOwner' = "stream"
  /\ leaseEpoch' = leaseEpoch + 1
  /\ UNCHANGED <<streamPlaying, finitePlaying, turnPhase, emittedChunks, ackedChunks,
                 rawAppendBypassed, taskA, taskB, deliveredTask, lateResultsIgnored,
                 petVisible, viewRev, userBusy, focusActive, focusRev, autoExprActive>>

StartStreamTurn ==
  /\ leaseOwner = "stream"
  /\ turnPhase \in {"idle", "stopped", "completed"}
  /\ streamPlaying' = TRUE
  /\ turnPhase' = "playing"
  /\ emittedChunks' = 0
  /\ ackedChunks' = 0
  /\ autoExprActive' = FALSE
  /\ UNCHANGED <<leaseOwner, leaseEpoch, finitePlaying, rawAppendBypassed,
                 taskA, taskB, deliveredTask, lateResultsIgnored,
                 petVisible, viewRev, userBusy, focusActive, focusRev>>

EmitStreamChunk ==
  /\ leaseOwner = "stream"
  /\ streamPlaying
  /\ turnPhase = "playing"
  /\ emittedChunks < MaxChunks
  /\ emittedChunks' = emittedChunks + 1
  /\ UNCHANGED <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying, turnPhase,
                 ackedChunks, rawAppendBypassed, taskA, taskB, deliveredTask,
                 lateResultsIgnored, petVisible, viewRev, userBusy, focusActive,
                 focusRev, autoExprActive>>

SealStreamAudio ==
  /\ leaseOwner = "stream"
  /\ streamPlaying
  /\ turnPhase = "playing"
  /\ emittedChunks > 0
  /\ IF ackedChunks = emittedChunks
     THEN /\ turnPhase' = "completed"
          /\ streamPlaying' = FALSE
     ELSE /\ turnPhase' = "sealed"
          /\ streamPlaying' = streamPlaying
  /\ UNCHANGED <<leaseOwner, leaseEpoch, finitePlaying, emittedChunks, ackedChunks,
                 rawAppendBypassed, taskA, taskB, deliveredTask, lateResultsIgnored,
                 petVisible, viewRev, userBusy, focusActive, focusRev, autoExprActive>>

AckStreamChunk ==
  /\ leaseOwner = "stream"
  /\ streamPlaying
  /\ turnPhase \in {"playing", "sealed"}
  /\ ackedChunks < emittedChunks
  /\ ackedChunks' = ackedChunks + 1
  /\ IF turnPhase = "sealed" /\ ackedChunks + 1 = emittedChunks
     THEN /\ turnPhase' = "completed"
          /\ streamPlaying' = FALSE
     ELSE /\ turnPhase' = turnPhase
          /\ streamPlaying' = streamPlaying
  /\ UNCHANGED <<leaseOwner, leaseEpoch, finitePlaying, emittedChunks,
                 rawAppendBypassed, taskA, taskB, deliveredTask, lateResultsIgnored,
                 petVisible, viewRev, userBusy, focusActive, focusRev, autoExprActive>>

(* Barge-in cuts stream playout immediately while keeping session/tasks alive. *)
BargeInStream ==
  /\ streamPlaying
  /\ turnPhase \in {"playing", "sealed"}
  /\ streamPlaying' = FALSE
  /\ turnPhase' = "stopped"
  /\ UNCHANGED <<leaseOwner, leaseEpoch, finitePlaying, emittedChunks, ackedChunks,
                 rawAppendBypassed, taskA, taskB, deliveredTask, lateResultsIgnored,
                 petVisible, viewRev, userBusy, focusActive, focusRev, autoExprActive>>

(* Finite Agent clip interrupts an active stream lease via onCut first. *)
AcquireFiniteWithPreempt ==
  /\ leaseOwner \in {"none", "stream"}
  /\ leaseEpoch < MaxEpoch
  /\ leaseOwner' = "finite"
  /\ leaseEpoch' = leaseEpoch + 1
  /\ streamPlaying' = FALSE
  /\ finitePlaying' = TRUE
  /\ autoExprActive' = FALSE
  /\ turnPhase' = IF turnPhase \in {"playing", "sealed"} THEN "stopped" ELSE turnPhase
  /\ UNCHANGED <<emittedChunks, ackedChunks, rawAppendBypassed,
                 taskA, taskB, deliveredTask, lateResultsIgnored,
                 petVisible, viewRev, userBusy, focusActive, focusRev>>

ReleaseLease ==
  /\ leaseOwner # "none"
  /\ leaseOwner' = "none"
  /\ streamPlaying' = FALSE
  /\ finitePlaying' = FALSE
  /\ turnPhase' = IF turnPhase \in {"playing", "sealed"} THEN "stopped" ELSE turnPhase
  /\ UNCHANGED <<leaseEpoch, emittedChunks, ackedChunks, rawAppendBypassed,
                 taskA, taskB, deliveredTask, lateResultsIgnored,
                 petVisible, viewRev, userBusy, focusActive, focusRev, autoExprActive>>

(* ---------------- 2. Single Authoritative Server Task Machine ---------------- *)

ProposeTaskA ==
  /\ taskA = "none"
  /\ taskB = "none"
  /\ taskA' = "proposed"
  /\ UNCHANGED <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying,
                 turnPhase, emittedChunks, ackedChunks, rawAppendBypassed,
                 taskB, deliveredTask, lateResultsIgnored,
                 petVisible, viewRev, userBusy, focusActive, focusRev, autoExprActive>>

ApproveTaskA ==
  /\ taskA = "proposed"
  /\ taskB = "none"
  /\ taskA' = "running"
  /\ UNCHANGED <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying,
                 turnPhase, emittedChunks, ackedChunks, rawAppendBypassed,
                 taskB, deliveredTask, lateResultsIgnored,
                 petVisible, viewRev, userBusy, focusActive, focusRev, autoExprActive>>

SettleAndDeliverTaskA ==
  /\ taskA = "running"
  /\ taskB = "none"
  /\ taskA' = "succeeded"
  /\ deliveredTask' = "A"
  /\ UNCHANGED <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying,
                 turnPhase, emittedChunks, ackedChunks, rawAppendBypassed,
                 taskB, lateResultsIgnored,
                 petVisible, viewRev, userBusy, focusActive, focusRev, autoExprActive>>

ReviseTaskAToB ==
  /\ taskA \in {"proposed", "running"}
  /\ taskB = "none"
  /\ taskA' = IF taskA = "running" THEN "cancelling" ELSE "cancelled"
  /\ taskB' = "proposed"
  /\ UNCHANGED <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying,
                 turnPhase, emittedChunks, ackedChunks, rawAppendBypassed,
                 deliveredTask, lateResultsIgnored,
                 petVisible, viewRev, userBusy, focusActive, focusRev, autoExprActive>>

LateResultTaskA ==
  /\ taskA = "cancelling"
  /\ lateResultsIgnored < 2
  /\ taskA' = "cancelled"
  /\ lateResultsIgnored' = lateResultsIgnored + 1
  /\ UNCHANGED <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying,
                 turnPhase, emittedChunks, ackedChunks, rawAppendBypassed,
                 taskB, deliveredTask,
                 petVisible, viewRev, userBusy, focusActive, focusRev, autoExprActive>>

ApproveTaskB ==
  /\ taskB = "proposed"
  /\ taskB' = "running"
  /\ UNCHANGED <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying,
                 turnPhase, emittedChunks, ackedChunks, rawAppendBypassed,
                 taskA, deliveredTask, lateResultsIgnored,
                 petVisible, viewRev, userBusy, focusActive, focusRev, autoExprActive>>

SettleAndDeliverTaskB ==
  /\ taskB = "running"
  /\ taskB' = "succeeded"
  /\ deliveredTask' = "B"
  /\ UNCHANGED <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying,
                 turnPhase, emittedChunks, ackedChunks, rawAppendBypassed,
                 taskA, lateResultsIgnored,
                 petVisible, viewRev, userBusy, focusActive, focusRev, autoExprActive>>

(* ---------------- 3. Embodied Pet Co-Gaze, View Revision & User Yield ---------------- *)

SetPetFocus ==
  /\ petVisible
  /\ ~userBusy
  /\ focusActive' = TRUE
  /\ focusRev' = viewRev
  /\ UNCHANGED <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying,
                 turnPhase, emittedChunks, ackedChunks, rawAppendBypassed,
                 taskA, taskB, deliveredTask, lateResultsIgnored,
                 petVisible, viewRev, userBusy, autoExprActive>>

BumpViewRevision ==
  /\ viewRev < MaxEpoch
  /\ viewRev' = viewRev + 1
  /\ focusActive' = FALSE
  /\ UNCHANGED <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying,
                 turnPhase, emittedChunks, ackedChunks, rawAppendBypassed,
                 taskA, taskB, deliveredTask, lateResultsIgnored,
                 petVisible, userBusy, focusRev, autoExprActive>>

PhysicalUserInput ==
  /\ ~userBusy
  /\ userBusy' = TRUE
  /\ focusActive' = FALSE
  /\ UNCHANGED <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying,
                 turnPhase, emittedChunks, ackedChunks, rawAppendBypassed,
                 taskA, taskB, deliveredTask, lateResultsIgnored,
                 petVisible, viewRev, focusRev, autoExprActive>>

QuietPeriodElapsed ==
  /\ userBusy
  /\ userBusy' = FALSE
  /\ UNCHANGED <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying,
                 turnPhase, emittedChunks, ackedChunks, rawAppendBypassed,
                 taskA, taskB, deliveredTask, lateResultsIgnored,
                 petVisible, viewRev, focusActive, focusRev, autoExprActive>>

HidePet ==
  /\ petVisible
  /\ petVisible' = FALSE
  /\ focusActive' = FALSE
  /\ UNCHANGED <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying,
                 turnPhase, emittedChunks, ackedChunks, rawAppendBypassed,
                 taskA, taskB, deliveredTask, lateResultsIgnored,
                 viewRev, userBusy, focusRev, autoExprActive>>

ShowPet ==
  /\ ~petVisible
  /\ petVisible' = TRUE
  /\ UNCHANGED <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying,
                 turnPhase, emittedChunks, ackedChunks, rawAppendBypassed,
                 taskA, taskB, deliveredTask, lateResultsIgnored,
                 viewRev, userBusy, focusActive, focusRev, autoExprActive>>

ToggleAutoExpression ==
  /\ ~streamPlaying
  /\ ~finitePlaying
  /\ autoExprActive' = ~autoExprActive
  /\ UNCHANGED <<leaseOwner, leaseEpoch, streamPlaying, finitePlaying,
                 turnPhase, emittedChunks, ackedChunks, rawAppendBypassed,
                 taskA, taskB, deliveredTask, lateResultsIgnored,
                 petVisible, viewRev, userBusy, focusActive, focusRev>>

Next ==
  \/ AcquireStreamLease \/ StartStreamTurn \/ EmitStreamChunk
  \/ SealStreamAudio \/ AckStreamChunk \/ BargeInStream
  \/ AcquireFiniteWithPreempt \/ ReleaseLease
  \/ ProposeTaskA \/ ApproveTaskA \/ SettleAndDeliverTaskA
  \/ ReviseTaskAToB \/ LateResultTaskA \/ ApproveTaskB \/ SettleAndDeliverTaskB
  \/ SetPetFocus \/ BumpViewRevision \/ PhysicalUserInput \/ QuietPeriodElapsed
  \/ HidePet \/ ShowPet \/ ToggleAutoExpression

Spec == Init /\ [][Next]_vars

(************************** Safety Invariants *******************************)

OutputLeaseSafety ==
  /\ ~(streamPlaying /\ finitePlaying)
  /\ streamPlaying => (leaseOwner = "stream")
  /\ finitePlaying => (leaseOwner = "finite")
  /\ (leaseOwner = "none") => (~streamPlaying /\ ~finitePlaying)

PlayoutReceiptSafety ==
  /\ ackedChunks <= emittedChunks
  /\ (turnPhase = "completed") => (ackedChunks = emittedChunks /\ emittedChunks > 0)
  /\ (turnPhase \in {"idle", "stopped", "completed"}) => ~streamPlaying
  /\ ~rawAppendBypassed

TaskRevisionSafety ==
  /\ (taskB # "none") => (taskA \in {"cancelling", "cancelled"})
  /\ (taskB # "none") => (deliveredTask # "A")
  /\ (deliveredTask = "A") => (taskA = "succeeded" /\ taskB = "none")
  /\ (deliveredTask = "B") => (taskB = "succeeded")

PetFocusYieldSafety ==
  /\ focusActive => (focusRev = viewRev /\ ~userBusy /\ petVisible)
  /\ (streamPlaying \/ finitePlaying) => ~autoExprActive

Safety ==
  /\ TypeOK
  /\ OutputLeaseSafety
  /\ PlayoutReceiptSafety
  /\ TaskRevisionSafety
  /\ PetFocusYieldSafety
=============================================================================
