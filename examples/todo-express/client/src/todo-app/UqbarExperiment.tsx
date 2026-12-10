import type { RuntimeModelCommandResult } from '@ontahi/core/runtime/protocol';
import { useGraphQuery } from '@ontahi/react/graph';
import { useState } from 'react';

import { todoListsQuery } from '../todo-queries.js';

export const useUqbarExperimentState = (contextVariant?: string) => {
  const [listId, setListId] = useState('');
  const [referenceTime, setReferenceTime] = useState<string>();
  const [running, setRunning] = useState<string>();
  return {
    listId,
    setListId,
    contextVariant,
    referenceTime,
    setReferenceTime,
    running,
    setRunning,
  };
};

export type UqbarExperimentState = ReturnType<typeof useUqbarExperimentState>;

export const beginUqbarChatRun = (state?: UqbarExperimentState) => {
  if (!state?.listId) return undefined;
  const { contextVariant } = state;
  const now = state.referenceTime ?? new Date().toISOString();
  state.setRunning(contextVariant ?? 'default');
  return {
    context: {
      uqbarExperiment: {
        listId: state.listId,
        now,
        ...(contextVariant === undefined ? {} : { contextVariant }),
      },
    },
    finish: (result?: RuntimeModelCommandResult) => {
      state.setRunning(undefined);
      if (
        result?.status !== 'executed' ||
        result.request.kind !== 'invoke' ||
        result.request.operationId !== 'TodoList.recommendNextAction'
      )
        return;
      state.setReferenceTime(now);
    },
  };
};

export const UqbarExperiment = ({ state }: { state: UqbarExperimentState }) => {
  const lists = useGraphQuery(todoListsQuery);
  const { listId, setListId, setReferenceTime, running } = state;

  return (
    <section className='uqbar-experiment' aria-label='Experimento Uqbar'>
      <h3>Experimento Uqbar</h3>
      <label>
        Lista para las recomendaciones
        <select
          value={listId}
          disabled={running !== undefined}
          onChange={event => {
            setListId(event.target.value);
            setReferenceTime(undefined);
          }}
        >
          <option value=''>Elegí una lista</option>
          {lists.data?.map(list => (
            <option key={list.id} value={list.id}>
              {list.name}
            </option>
          ))}
        </select>
      </label>
      <p>Fija la misma lista para comparar las variantes de contexto.</p>
    </section>
  );
};
