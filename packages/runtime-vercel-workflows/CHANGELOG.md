# @ontahi/runtime-vercel-workflows

## 1.0.0-alpha.36

### Patch Changes

- Updated dependencies [344eb30]
- Updated dependencies [cc665b8]
- Updated dependencies [344eb30]
- Updated dependencies [61fc32a]
- Updated dependencies [344eb30]
- Updated dependencies [344eb30]
- Updated dependencies [c91f340]
- Updated dependencies [33ea801]
- Updated dependencies [f21fc47]
- Updated dependencies [2673160]
- Updated dependencies [c481cae]
- Updated dependencies [09c53b6]
- Updated dependencies [bfbf1c0]
- Updated dependencies [108a313]
- Updated dependencies [108a313]
- Updated dependencies [108a313]
- Updated dependencies [108a313]
- Updated dependencies [4a076a5]
- Updated dependencies [2042d07]
- Updated dependencies [108a313]
- Updated dependencies [f2e6dcf]
- Updated dependencies [33ea801]
- Updated dependencies [17d91be]
- Updated dependencies [2673160]
- Updated dependencies [612c0a8]
- Updated dependencies [233416a]
- Updated dependencies [c708828]
  - @ontahi/core@1.0.0-alpha.36

## 1.0.0-alpha.35

### Patch Changes

- Updated dependencies [3d5b932]
- Updated dependencies [dd28a5a]
  - @ontahi/core@1.0.0-alpha.35

## 1.0.0-alpha.34

### Patch Changes

- Updated dependencies [b9505a0]
- Updated dependencies [b6acae4]
- Updated dependencies [b6acae4]
- Updated dependencies [8849e39]
  - @ontahi/core@1.0.0-alpha.34

## 1.0.0-alpha.33

### Patch Changes

- Updated dependencies [705ff50]
- Updated dependencies [f5c2221]
- Updated dependencies [93d5840]
- Updated dependencies [29d3272]
  - @ontahi/core@1.0.0-alpha.33

## 1.0.0-alpha.32

### Patch Changes

- 1fbda0e: Generate a sandbox-safe Vercel Workflow for hosts that run a complete task inside one Node step. The generated workflow imports the server runner only inside the step and disables automatic retries of the whole task.
- 87d33e3: Expose read-only Task Runs column checks for PostgreSQL and Supabase hosts.
- Updated dependencies [5c713e3]
- Updated dependencies [1d68aa7]
- Updated dependencies [3257ca3]
- Updated dependencies [f3591d2]
  - @ontahi/core@1.0.0-alpha.32

## 1.0.0-alpha.31

### Patch Changes

- Updated dependencies [f12e263]
  - @ontahi/core@1.0.0-alpha.31

## 1.0.0-alpha.30

### Patch Changes

- @ontahi/core@1.0.0-alpha.30

## 1.0.0-alpha.29

### Minor Changes

- e177728: Journal Vercel Workflow submissions on the PostgreSQL Task and recover unlinked submissions through a host worker. Apply the updated Task schema for the submission discovery index.
- e177728: Add opt-in submission leases and atomic Workflow reference attachment with a compatible Task Storage clock and fenced writes. Hosts with a durable submission journal can reuse the same claim and attachment API for recovery.
- 9db4e3f: Support explicit Task timer transitions and opt-in Event timeout continuation with Workflow sleeps and persisted Task checkpoints. Timer waits require Task Storage with conditional updates and atomic timer claims by identity. Verify that provider-idempotent retry backoff preserves the run, provider key, and attempt budget after a Local World worker restart.

### Patch Changes

- Updated dependencies [51e2178]
- Updated dependencies [2320402]
- Updated dependencies [1c4801c]
- Updated dependencies [5a4c187]
- Updated dependencies [299d0e2]
- Updated dependencies [e177728]
- Updated dependencies [9db4e3f]
  - @ontahi/core@1.0.0-alpha.29

## 1.0.0-alpha.28

### Patch Changes

- 1791748: Add a timer transition to explicit Tasks. PostgreSQL persists the deadline and resumes the same run from its saved checkpoint when due. PostgreSQL also supports continuing an Event wait on timeout, with one winner recorded under the worker lease. LangGraph and Vercel Workflow report these timer features as unsupported.

  Compose durable timers with checkpointed retries for provider-idempotent Task effects. The retry preserves the provider key and attempt budget across worker restarts.

- Updated dependencies [3f8b320]
- Updated dependencies [1791748]
  - @ontahi/core@1.0.0-alpha.28

## 1.0.0-alpha.27

### Patch Changes

- bee2bb8: Enforce durable admission when Vercel Workflow uses an atomic Task store. Preserve Ontahí waiting snapshots and prevent duplicate submission after an ambiguous Workflow start.

  Persist explicit execution failures, including ambiguous external-effect checkpoints, so equivalent invocations can report that reconciliation is required.

  Use ordered Task Storage observation for Vercel workflows and fence late checkpoint writes during active-run cancellation. Apply the updated PostgreSQL Task schema to journal Vercel snapshots.

- Updated dependencies [bee2bb8]
- Updated dependencies [b3f3cd2]
- Updated dependencies [1703d64]
- Updated dependencies [3400963]
- Updated dependencies [e413691]
- Updated dependencies [a480842]
  - @ontahi/core@1.0.0-alpha.27

## 1.0.0-alpha.26

### Patch Changes

- Updated dependencies [9759e4c]
- Updated dependencies [2f681d3]
  - @ontahi/core@1.0.0-alpha.26

## 1.0.0-alpha.25

### Patch Changes

- @ontahi/core@1.0.0-alpha.25

## 1.0.0-alpha.24

### Patch Changes

- @ontahi/core@1.0.0-alpha.24

## 1.0.0-alpha.23

### Patch Changes

- @ontahi/core@1.0.0-alpha.23

## 1.0.0-alpha.22

### Patch Changes

- Updated dependencies [43d823c]
- Updated dependencies [93b700e]
- Updated dependencies [74a238e]
- Updated dependencies [97f7a68]
- Updated dependencies [4dcd21f]
  - @ontahi/core@1.0.0-alpha.22

## 1.0.0-alpha.21

### Patch Changes

- Updated dependencies [1cdbb9d]
- Updated dependencies [3935ac7]
- Updated dependencies [07a8020]
- Updated dependencies [8732f87]
- Updated dependencies [9738064]
- Updated dependencies [dd89e5e]
- Updated dependencies [83a145e]
  - @ontahi/core@1.0.0-alpha.21

## 1.0.0-alpha.20

### Patch Changes

- Updated dependencies [4541444]
- Updated dependencies [70cba55]
- Updated dependencies [ce12994]
  - @ontahi/core@1.0.0-alpha.20

## 1.0.0-alpha.19

### Patch Changes

- Updated dependencies [246da5d]
- Updated dependencies [cc8e4e1]
- Updated dependencies [aa538e7]
- Updated dependencies [3029e2d]
  - @ontahi/core@1.0.0-alpha.19

## 1.0.0-alpha.18

### Patch Changes

- Updated dependencies [e91ded6]
- Updated dependencies [084241d]
- Updated dependencies [a3c8aa9]
- Updated dependencies [306641f]
- Updated dependencies [471f2c0]
- Updated dependencies [823e87f]
- Updated dependencies [4fa75fe]
  - @ontahi/core@1.0.0-alpha.18

## 1.0.0-alpha.17

### Patch Changes

- Updated dependencies [0f5b417]
- Updated dependencies [59bb878]
- Updated dependencies [dd8cba4]
- Updated dependencies [0454782]
  - @ontahi/core@1.0.0-alpha.17

## 1.0.0-alpha.16

### Patch Changes

- Updated dependencies [ec78c01]
- Updated dependencies [7eac013]
- Updated dependencies [35f8e2d]
- Updated dependencies [1ad6d42]
  - @ontahi/core@1.0.0-alpha.16

## 1.0.0-alpha.15

### Patch Changes

- Updated dependencies [471e2e4]
- Updated dependencies [d87afb3]
  - @ontahi/core@1.0.0-alpha.15

## 1.0.0-alpha.14

### Patch Changes

- Updated dependencies [d1fab2d]
- Updated dependencies [fa7968e]
  - @ontahi/core@1.0.0-alpha.14

## 1.0.0-alpha.13

### Minor Changes

- cd62b28: Resume explicit Task choice, input, and approval interactions in the same Vercel Workflow run using native durable hooks and atomically claimed Ontahi checkpoints.
- 5f213e4: Add a canonical Event-resume evidence helper for Task Runtime adapters and support retained,
  durably claimed Event waits in Vercel Workflow explicit executions.
- 848b50d: Add experimental typed choice interactions to durable Operation runs and carry inspection and
  responses through the existing Runtime Protocol.

### Patch Changes

- 0802a01: Add typed approval interactions with exact JSON-safe proposals and approve or reject responses to
  durable Operation runs.
- 03c1af6: Add an experimental explicit Task execution machine whose JSON-safe states advance through named
  steps, pending Interactions, and typed completion without suspending the Task function.
  Vercel Workflow tasks now reject this execution mode explicitly until that adapter supports it.
- Updated dependencies [45e3083]
- Updated dependencies [7a9bb92]
- Updated dependencies [69ccf41]
- Updated dependencies [b862f5b]
- Updated dependencies [116f3ea]
- Updated dependencies [5f213e4]
- Updated dependencies [a35b2d0]
- Updated dependencies [8a7eaec]
- Updated dependencies [7eaddca]
- Updated dependencies [31b5311]
- Updated dependencies [0802a01]
- Updated dependencies [03c1af6]
- Updated dependencies [7d002a0]
- Updated dependencies [3fdc296]
- Updated dependencies [c275332]
- Updated dependencies [f335200]
- Updated dependencies [db4b8c9]
- Updated dependencies [399f7f5]
- Updated dependencies [f5e085f]
- Updated dependencies [fb78b34]
- Updated dependencies [9e769f6]
- Updated dependencies [f67fa6f]
- Updated dependencies [2305a9d]
- Updated dependencies [c01cd23]
- Updated dependencies [7c2a6b9]
- Updated dependencies [c275332]
- Updated dependencies [8ab4218]
- Updated dependencies [fb78b34]
- Updated dependencies [c275332]
- Updated dependencies [b807692]
- Updated dependencies [ddec3e7]
- Updated dependencies [3252d6c]
- Updated dependencies [c275332]
- Updated dependencies [c275332]
- Updated dependencies [f552bed]
- Updated dependencies [c275332]
- Updated dependencies [c275332]
- Updated dependencies [5668f96]
- Updated dependencies [5ea8abd]
- Updated dependencies [96d8092]
- Updated dependencies [5b13c9a]
- Updated dependencies [6d3a494]
- Updated dependencies [f552bed]
- Updated dependencies [67fc06a]
- Updated dependencies [eebeeec]
- Updated dependencies [8ff883f]
- Updated dependencies [e114d60]
- Updated dependencies [d1d3f36]
- Updated dependencies [82d155a]
- Updated dependencies [072ad16]
- Updated dependencies [6b3f847]
- Updated dependencies [27d5253]
- Updated dependencies [a2fb2b5]
- Updated dependencies [848b50d]
- Updated dependencies [24d99ef]
- Updated dependencies [9904cff]
  - @ontahi/core@1.0.0-alpha.13

## 1.0.0-alpha.12

### Patch Changes

- Updated dependencies [d293ff1]
- Updated dependencies [14026dd]
- Updated dependencies [6770db7]
- Updated dependencies [6770db7]
- Updated dependencies [6770db7]
- Updated dependencies [6770db7]
- Updated dependencies [6770db7]
- Updated dependencies [d293ff1]
- Updated dependencies [a8e1dbc]
- Updated dependencies [cfca984]
- Updated dependencies [740cfd0]
- Updated dependencies [40b6e3c]
- Updated dependencies [40b6e3c]
- Updated dependencies [40b6e3c]
- Updated dependencies [6770db7]
- Updated dependencies [40b6e3c]
- Updated dependencies [b81adfe]
- Updated dependencies [65e6d30]
- Updated dependencies [ced6a65]
- Updated dependencies [cfca984]
- Updated dependencies [cfca984]
- Updated dependencies [740cfd0]
- Updated dependencies [d293ff1]
- Updated dependencies [6770db7]
- Updated dependencies [740cfd0]
- Updated dependencies [5d9f605]
- Updated dependencies [cfca984]
- Updated dependencies [5af84ba]
- Updated dependencies [6770db7]
- Updated dependencies [6770db7]
- Updated dependencies [96629f2]
- Updated dependencies [8e627d2]
  - @ontahi/core@1.0.0-alpha.12

## 1.0.0-alpha.11

### Patch Changes

- @ontahi/core@1.0.0-alpha.11

## 1.0.0-alpha.10

### Patch Changes

- Updated dependencies [a389b29]
- Updated dependencies [36f16e8]
  - @ontahi/core@1.0.0-alpha.10

## 1.0.0-alpha.9

### Patch Changes

- Updated dependencies [82654bc]
- Updated dependencies [0544f8b]
- Updated dependencies [2ed9511]
- Updated dependencies [926919d]
- Updated dependencies [a5d07f1]
- Updated dependencies [71b3d4d]
- Updated dependencies [015893f]
- Updated dependencies [31878c3]
- Updated dependencies [caf7b08]
- Updated dependencies [5a9246f]
- Updated dependencies [8def4c1]
- Updated dependencies [2242b00]
- Updated dependencies [ea87f14]
- Updated dependencies [58fcaae]
- Updated dependencies [3a3119b]
  - @ontahi/core@1.0.0-alpha.9

## 1.0.0-alpha.8

### Patch Changes

- Updated dependencies [aa8659c]
- Updated dependencies [213f4ec]
- Updated dependencies [2d526f3]
- Updated dependencies [0ad7a06]
- Updated dependencies [4dd7be4]
- Updated dependencies [0247a29]
- Updated dependencies [fd725a2]
- Updated dependencies [3165893]
- Updated dependencies [f3f292c]
- Updated dependencies [ca98ccd]
- Updated dependencies [f579e0f]
- Updated dependencies [302e4d3]
  - @ontahi/core@1.0.0-alpha.8

## 0.1.0-alpha.7

### Patch Changes

- Updated dependencies [9f5aff6]
  - @ontahi/core@0.1.0-alpha.7

## 0.1.0-alpha.6

### Patch Changes

- Updated dependencies [221c150]
- Updated dependencies [221c150]
- Updated dependencies [221c150]
- Updated dependencies [5e4217d]
- Updated dependencies [221c150]
- Updated dependencies [221c150]
  - @ontahi/core@0.1.0-alpha.6

## 0.1.0-alpha.5

### Patch Changes

- Updated dependencies [d48cab0]
- Updated dependencies [21a8693]
- Updated dependencies [7b4c9dc]
- Updated dependencies [b8765da]
- Updated dependencies [48278b4]
  - @ontahi/core@0.1.0-alpha.5

## 0.1.0-alpha.4

### Patch Changes

- Updated dependencies [74dac66]
- Updated dependencies [be2af8f]
- Updated dependencies [d46a878]
- Updated dependencies [9cfa0bc]
- Updated dependencies [8321558]
  - @ontahi/core@0.1.0-alpha.4

## 0.1.0-alpha.3

### Patch Changes

- Updated dependencies [04b573a]
  - @ontahi/core@0.1.0-alpha.3

## 0.1.0-alpha.2

### Patch Changes

- Updated dependencies [dfd0ddc]
  - @ontahi/core@0.1.0-alpha.2

## 0.1.0-alpha.1

### Patch Changes

- Updated dependencies [451eda5]
  - @ontahi/core@0.1.0-alpha.1
