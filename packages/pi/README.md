# Pi engine for Ontahi Assistant

`createPiEngine` embeds Pi's coding-agent SDK. It takes a working directory,
a dedicated state directory, model selection, instructions, and a list of
enabled native tools. Supply provider credentials through Pi's environment or
a host-owned `ModelRuntime`. Pi requires Node.js 22.19 or newer.

Pi keeps its model history in session files. Assistant uses its own durable
operation and transcript storage. After restart, the adapter can reconstruct
a pending open question when it is the only unresolved call in the last
assistant message. If the answer was already saved, retrying the same durable continuation reuses its tool result. Other interrupted tool executions can be reported as
interrupted by the host. The working directory is a starting location for
Pi's tools. Use OS isolation when the process needs a filesystem boundary.
