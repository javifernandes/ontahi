---
id: ontahi.model.agent-run
kind: concept
title: Agent Run
parent: ontahi.model
status: shaping
horizon: now
supports:
  - ontahi.model.durable-operation
  - ontahi.runtime-observability
  - ontahi.model.operation-interaction
typeOf:
  - spec-workstream-atlas.atlas-model.model-item
relatedPlans:
  - ontahi://plans/182-provider-neutral-agent-runs-and-monitoring
  - ontahi://plans/178-assistant-sessions-and-adapters
  - atlas://plans/166-provider-neutral-agent-runtime-poc
---

## Definition

An Agent Run is the candidate provider-neutral projection of one bounded delegation from an Ontahí
application to an external or embedded agent runtime. It correlates canonical execution identity
with opaque runtime sessions and turns, normalized progress, attention requests, resource usage,
artifacts, and terminal evidence.

Agent Run is **shaping**, not yet a separately persisted Entity or public package contract. When the
delegation executes a Durable Operation, its [[ontahi.model.durable-operation|Task Run]] remains the
authoritative lifecycle and observation identity. The first research question is whether Agent Run
should become a reusable View over Task Run plus adapter evidence, a specialized Durable Operation,
or a distinct concept only when a consumer demonstrates semantics that existing runs cannot carry.

## Identity boundaries

A provider session is not an Agent Run. A provider may use sessions, threads, turns, jobs,
checkpoints, processes, or workflows. Those references remain opaque server-side adapter locators.
They may correlate several runtime events to one Ontahí run without entering semantic Operation
inputs or granting authority.

An application workstream or conversation is also not an Agent Run. One workstream may delegate
several runs. A participant-facing Assistant Conversation may contain several turns and Messages.
Applications own those relationships and their domain meaning.

## Observation

Agent monitoring projects the smallest stable lifecycle needed to supervise work: queued or
running progress, typed attention, cancellation, failure, completion, interruption, and bounded
usage or artifact evidence. Runtime-specific preparation and idle states may remain diagnostics.
Full prompts, credentials, private reasoning, token deltas, and unrestricted provider traces do not
become durable application state by default.

A runtime's completed status does not prove that every tool call succeeded or that the
application's acceptance criteria were satisfied. Agent Run therefore keeps runtime terminal
evidence distinct from application acceptance evidence.
