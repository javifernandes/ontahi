import { useState } from 'react';

import { TodoListApproval } from './TodoListApproval.js';
import { TodoListCreated } from './TodoListCreated.js';
import { TodoListCreationStopped } from './TodoListCreationStopped.js';

const storyLayout = {
  margin: '1rem auto',
  maxWidth: '24rem',
  padding: '0 0.75rem',
  fontFamily: 'system-ui',
};

const ReviewInConversation = () => {
  const [decision, setDecision] = useState<'approve' | 'reject'>();
  return (
    <div style={storyLayout}>
      <p
        style={{
          marginLeft: 'auto',
          width: 'fit-content',
          padding: '0.55rem 0.75rem',
          borderRadius: '1rem 1rem 0.3rem 1rem',
          color: '#fafff7',
          background: '#3a5242',
        }}
      >
        Creame una lista para preparar la charla
      </p>
      <p>¿Crear la lista «Preparar la charla»?</p>
      {decision ? (
        <div role='status'>
          {decision === 'approve' ? (
            <TodoListCreated name='Preparar la charla' created={2} spanish />
          ) : (
            <TodoListCreationStopped outcome='rejected' spanish />
          )}
        </div>
      ) : (
        <TodoListApproval
          name='Preparar la charla'
          titles={['Confirmar el proyector', 'Ensayar la demo']}
          spanish
          onDecision={setDecision}
        />
      )}
    </div>
  );
};

export default { title: 'Interactions/Create list from chat', component: ReviewInConversation };

export const TodoListCreation = {
  parameters: {
    atlas: {
      item: 'ontahi.examples.todo.create-list-from-chat',
      interaction: 'create-list-from-chat',
      activity: 'review-proposal',
    },
  },
};

export const ListCreated = {
  name: 'Lista y tareas creadas',
  render: () => (
    <div style={storyLayout}>
      <TodoListCreated name='Preparar la charla' created={2} spanish />
    </div>
  ),
  parameters: {
    atlas: {
      item: 'ontahi.examples.todo.create-list-from-chat',
      interaction: 'create-list-from-chat',
      activity: 'list-created',
    },
  },
};

export const ProposalRejected = {
  name: 'Propuesta rechazada',
  render: () => (
    <div style={storyLayout}>
      <TodoListCreationStopped outcome='rejected' spanish />
    </div>
  ),
  parameters: {
    atlas: {
      item: 'ontahi.examples.todo.create-list-from-chat',
      interaction: 'create-list-from-chat',
      activity: 'proposal-rejected',
    },
  },
};

export const CreationFailed = {
  name: 'Creación fallida',
  render: () => (
    <div style={storyLayout}>
      <TodoListCreationStopped
        outcome='failed'
        message='La agenda de Uqbar requiere tres tareas.'
        spanish
      />
    </div>
  ),
  parameters: {
    atlas: {
      item: 'ontahi.examples.todo.create-list-from-chat',
      interaction: 'create-list-from-chat',
      activity: 'list-not-created',
    },
  },
};
