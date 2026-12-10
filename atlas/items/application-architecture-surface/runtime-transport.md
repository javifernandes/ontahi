---
id: ontahi.runtime-transport
kind: concept
title: Runtime Transport
parent: ontahi.application-architecture-surface
status: active
horizon: now
supports:
  - ontahi.runtime-protocol
  - ontahi.runtime-capability-model
relatedPlans:
  - ontahi://plans/146-ontahi-runtime-protocol
---

A Runtime Transport connects a caller to a Runtime. It carries requests and, where supported,
observations. Fetch over HTTP and WebSocket can carry the same Runtime Protocol messages. The
chosen transport determines delivery and observation mechanics. The protocol determines their
meaning.
