---
id: ontahi.runtime-observability
kind: concept
title: Runtime Observability
parent: ontahi.application-architecture-surface
status: active
horizon: now
supports:
  - ontahi.runtime-data-reflection
  - ontahi.model.semantic-subjects-and-runtime-concerns
  - ontahi.model.durable-operation
  - ontahi.model.agent-run
relatedPlans:
  - ontahi://plans/182-provider-neutral-agent-runs-and-monitoring
---

Runtime observability makes execution visible through signals such as operation progress,
timings, failures, and resource usage. DevTools can inspect runtime activity. Telemetry
adapters let the host choose where to export signals.

Agent runtimes add provider sessions, turns, action requests, subagents, artifacts, usage, and
terminal evidence. Ontahí should correlate those facts to canonical Operation and Task Run identity
without copying an unrestricted provider event stream into application state. Monitoring surfaces
project bounded lifecycle and attention while keeping runtime completion distinct from application
acceptance evidence.
