---
id: ontahi.examples.todo.create-list-from-chat
kind: interaction
title: Creación inteligente de listas
parent: ontahi.examples.todo
scope:
  entity: TodoList
  binding: proposed-list
status: shaping
horizon: now
typeOf:
  - atlas://atlas/spec-workstream-atlas/atlas-model/interaction
supports:
  - ontahi.model.intent-resolution
  - ontahi.model.operation-interaction
---

## Goal

Convertir un objetivo expresado en lenguaje natural en una lista con tareas útiles que la
persona pueda revisar antes de crearla.

## Activity

```atlas-activity
activity:
  entry: describe-goal
  actors:
    requester:
      label: Persona usuaria
      description: Pide una lista para un objetivo y decide si crear la propuesta.
  nodes:
    describe-goal:
      kind: stimulus
      label: Pedir una lista para un objetivo
      actor: requester
      responsibility: external
    review-proposal:
      kind: decision
      label: Revisar propuesta de lista
      actor: requester
      responsibility: actor
      presents:
        - ref: ontahi.examples.todo.create-with-items
          label: Nombre, tareas y agenda de la propuesta
        - ref: ontahi.model.operation-interaction
          label: Decisión sobre la invocación pendiente
    execute-list-creation:
      kind: operation
      label: Ejecutar la invocación aprobada
      responsibility: system
      ref: ontahi.examples.todo.create-with-items
    list-created:
      kind: outcome
      label: Lista y tareas creadas
    proposal-rejected:
      kind: outcome
      label: Propuesta rechazada
    list-not-created:
      kind: outcome
      label: Creación fallida, sin cambios parciales
  transitions:
    - id: require-approval
      from: describe-goal
      to: review-proposal
      guard: El intérprete propone una invocación válida para crear la lista con tareas.
      result: La invocación queda pendiente y la persona recibe la vista previa.
    - id: approved
      from: review-proposal
      to: execute-list-creation
      affordance: Crear lista
      guard: La decisión aprueba esta misma invocación pendiente.
    - id: rejected
      from: review-proposal
      to: proposal-rejected
      affordance: Rechazar propuesta
      result: La operación de creación no se invoca.
    - id: creation-committed
      from: execute-list-creation
      to: list-created
      result: La lista aparece con sus tareas.
    - id: creation-rolled-back
      from: execute-list-creation
      to: list-not-created
      result: La persona recibe el resultado fallido.
```

## Dónde se declara la aprobación

La transición `require-approval` pertenece a esta Interaction. Cuando el intérprete produce una
propuesta válida de creación, esta ruta exige una decisión explícita antes de ejecutar.
El punto de generalización es la **propuesta de invocación interpretada**, junto con la política de
la Interaction que la recibe. Una respuesta conversacional, una lectura y una invocación por otro
ingreso pueden tener políticas diferentes. Una regla transversal de aprobación, si existe para
una operación, debe cumplirse también fuera de esta Interaction.

El recorrido empieza con el pedido de una lista y muestra lo que la persona puede revisar y
decidir. La interpretación, la validación de argumentos y la preparación de la vista previa
ocurren en la transición hacia la revisión. Si falta información o la persona pidió otra cosa,
el asistente sigue la ruta correspondiente. La ejecución conserva un resultado de falla visible
para la persona y delega la transacción a la operación.

En Todo hoy el callback `todoModelApproval` selecciona `TodoList.createWithItems` y devuelve
`prompt` y `summary` para abrir la pausa. El diseño de este item conserva esa conducta, con una
separación propuesta entre la decisión de pausar y los datos que se presentan.

## Presentación de la revisión

El nodo `review-proposal` presenta datos derivados de la misma invocación pendiente:

```json
{
  "kind": "todo-list-creation",
  "name": "Preparar la charla",
  "items": [{ "title": "Confirmar el proyector" }, { "title": "Ensayar la demo" }]
}
```

La proyección puede incluir ventanas y dependencias cuando la propuesta tiene agenda. React
puede renderizar una tarjeta, una CLI puede imprimir una lista y un IVR puede leerla. La respuesta
referencia la interacción de aprobación y el runtime reanuda la invocación guardada, sin una nueva
interpretación del modelo.

## Evidence

La story `TodoListCreation` muestra el mismo componente React que usa el chat de Todo en
el nodo `review-proposal`.
Su binding identifica este item, la Interaction `create-list-from-chat` y el nodo
`review-proposal`. Ilustra la revisión y las dos decisiones con datos de ejemplo.
El chat obtiene los datos estructurados de los argumentos de la invocación pendiente. El
resumen de texto permite presentar las demás aprobaciones con el renderer genérico.

La story `ListCreated` está vinculada al outcome `list-created`. Reutiliza el componente que el
chat presenta cuando recibe una ejecución exitosa de `TodoList.createWithItems`. El nombre sale
de los argumentos ejecutados y la cantidad de tareas sale del resultado de la operación.

Las stories `ProposalRejected` y `CreationFailed` muestran el renderer del chat para
`proposal-rejected` y `list-not-created`. La primera corresponde al rechazo de una aprobación
pendiente. La segunda requiere una falla de ejecución observada después de aprobar.
Una respuesta perdida sigue el tratamiento general del chat porque el resultado puede ser incierto.
