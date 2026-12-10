---
id: ontahi.model.intent-resolution.model-resolved-references
kind: item
title: Referencias resueltas por modelos
parent: ontahi.model.intent-resolution
status: idea
horizon: later
supports:
  - ontahi.model.ref
  - ontahi.model.selection
  - ontahi.model.operation-interaction
relatedPlans:
  - plans/done/116-ontahi-selection-model.md
  - plans/done/153-model-backed-todo-command-spike.md
  - plans/done/153c-operation-interactions-and-resumption.md
---

¿Qué pasaría si pudieras escribir en la consola de Devtools una referencia usando una descripción, aunque no supieras el ID? Esta línea de investigación explora qué tendría que representar el lenguaje para que esa referencia componga con las operaciones existentes.

```ts
TodoList.ref(~~la lista del supermercado~~).items.move(
  TodoItem.ref(~~arvejas~~),
  { after: TodoItem.ref(~~tomates~~) }
)
```

El tipo esperado y el schema guían la resolución. El contexto de `items.move` acota los ítems a la lista elegida y exige una referencia por argumento. La incertidumbre aparece al pasar de una descripción lingüística a una identidad concreta. Una vez resuelta, la referencia tiene la misma forma que una [[ontahi.model.ref|Ref]] escrita por ID.

Si hay dos candidatos, la consola podría suspender la operación y preguntar «¿Arvejas secas o en lata?». La respuesta completa el argumento pendiente y permite retomar la ejecución. La analogía con una _continuation_ está en conservar qué hacer cuando la referencia esté disponible. [[ontahi.model.operation-interaction|Operation Interaction]] da un antecedente para estudiar esa pausa.

## Preguntas para explorar

- ¿Cómo expresa el lenguaje el tipo, el alcance y la cardinalidad esperada? ¿Qué pasa si hay cero candidatos o varios?
- ¿Qué estado se conserva al pedir una aclaración? Si la lista cambia durante la espera, ¿qué debe volver a validar el runtime antes de mover el ítem?
- ¿Cuándo conviene resolver sobre los datos actuales, fijar una identidad o usar el compilador para producir una [[ontahi.model.selection|Selection]] reutilizable? Un modelo podría generar reglas inspeccionables y permitir probar variantes sobre los mismos casos.

Un experimento para quien quiera tomar la línea sería prototipar ese `move` en tres casos: coincidencia única, dos candidatas y una lista que cambia durante la aclaración.
