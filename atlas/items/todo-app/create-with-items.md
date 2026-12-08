---
id: ontahi.examples.todo.create-with-items
kind: operation
title: Crear una lista con tareas
parent: ontahi.examples.todo
status: active
horizon: now
supports:
  - ontahi.model.operation-invocation
  - ontahi.model.unit-of-work
realizationRefs:
  - namespace: ontahi
    kind: operation
    target: TodoList.createWithItems
---

## Receiver

El tipo `TodoList`.

## Inputs And Output

Recibe el nombre de la lista, entre uno y diez títulos y una opción de agenda para el ensayo de
Uqbar. Devuelve el identificador de la lista y la cantidad de tareas creadas.

## Transition And Effects

Crea la lista, sus tareas y la agenda solicitada en una sola transacción.

## Review

La operación aporta los argumentos con los que se puede describir el cambio propuesto.
La [[ontahi.examples.todo.create-list-from-chat|interacción del asistente]] es la que exige
revisión antes de ejecutar la invocación. En el diseño propuesto, la operación ofrecería
una proyección de revisión estructurada y reutilizable por distintos canales.
