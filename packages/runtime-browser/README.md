# Ontahí browser runtime

This private workspace package runs immediate Effect Domain Operations and Data Graph reads in
the browser. It uses Core's operation declarations, Ref materialization, and UnitOfWork.
The Runtime Protocol transport runs in-process and can be instrumented by Devtools.

The private workspace also exposes `createBrowserApplicationHost` to mount its dispatcher
through connected ports. Pass one end to `serveMessagePort(port, host.dispatch)` and the other to
`connectMessagePort(port)`. The client exposes a unary Runtime Transport. Close both mounts at
teardown. Caller abort and timeout stop waiting for a reply. An admitted Operation may still commit.
See the [gratitude journal](../../examples/gratitude-journal/) for a working composition.

Browser handlers return an Effect. Wrap generator bodies with `Effect.gen`; the runtime
rejects bare generator declarations during application binding. Use `application.read` for
settled state. Live `application.observe` streams can see an in-flight change and receive the
restored snapshot if the invocation rolls back.

## Storage placement

Omit `storage` for a volatile Data Graph. To persist Entity rows, pass
`createLocalStorage({ namespace: 'my-app' })` as the storage capability.
The default writes one versioned snapshot at `my-app:application`. Each collection is keyed
by Entity name. Snapshots contain JSON and the adapter validates rows against their stored fields
before writing or hydrating them.

Use `createIndexedDbStorage({ namespace: 'my-app' })` to store the same rows in IndexedDB.
Application creation awaits hydration and an invocation succeeds only after its save commits.
IndexedDB keeps one record per Entity in a shared object store and writes all registered Entity
collections and many-to-many links in one read-write transaction. Browser snapshots contain
Entity rows and relationship facts. Existing snapshots without facts hydrate with an empty
link set. localStorage stores facts alongside its row partitions. Layout settings below apply
to localStorage.

Storage placement can be declared alongside the Entity or chosen at the storage mount:

```ts
createBrowserApplication({
  entities: [{ definition: Note, storage: { placement: 'entity' } }, { definition: Tag }],
  storage: createLocalStorage({
    namespace: 'my-app',
    layout: 'application',
    entities: { Note: 'application' },
  }),
  bind,
});
```

The host's per-Entity override wins, followed by the Entity registration and then the storage
default. An Entity partition uses `my-app:entity:<encoded Entity name>`. A single snapshot needs
one storage write. Multiple keys do not provide cross-key atomicity or coordination across tabs.
Changing placement after writing data requires a migration. Relation edge persistence
and full server Operation capability parity are outside the current adapter.

Use `connectDedicatedWorker(worker)` on the page and
`serveDedicatedWorker(scope, createDispatch)` inside the Worker. The host initializes its
storage before accepting requests. The client exposes a MessagePort transport and closes
the port and terminates the Worker when disposed.

## SharedWorker ingress and tab ownership

Use `connectSharedWorkerRuntime(sharedWorker.port, { lockName, createWorker })` in each page
when a DedicatedWorker must be owned by a tab. Use a lock name unique to the application
deployment and supply a factory for the DedicatedWorker. Call `close()` when disposing of a
page's client.

In the SharedWorker, create one `createSharedWorkerRuntimeRelay()`, attach each tab's port,
and dispatch Runtime Protocol requests through the relay. For a host that forwards every family,
the port mount is:

```ts
const relay = createSharedWorkerRuntimeRelay();

scope.onconnect = ({ ports: [tab] }) => {
  relay.attach(tab);
  serveMessagePort(tab, relay.dispatch);
};
```

The Web Lock elects one tab. A remaining tab can open a new DedicatedWorker after the owner
closes. The worker factory and the worker's storage setup belong to the application. The
relay reports interrupted dispatches without replaying them. The Gratitude Journal uses this
composition with SQLite OPFS and keeps its Activity reporting in the application.
