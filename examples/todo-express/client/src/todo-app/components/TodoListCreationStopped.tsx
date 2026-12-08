import './todo-list-approval.css';

export const TodoListCreationStopped = ({
  outcome,
  spanish,
  message,
}: {
  outcome: 'rejected' | 'failed';
  spanish: boolean;
  message?: string;
}) => {
  const rejected = outcome === 'rejected';
  const title = rejected
    ? spanish
      ? 'Propuesta rechazada'
      : 'Proposal declined'
    : spanish
      ? 'Creación fallida'
      : 'List creation failed';

  return (
    <div className='todo-list-created' data-outcome={outcome}>
      <span className='todo-list-created-check' aria-hidden='true'>
        {rejected ? '−' : '!'}
      </span>
      <div>
        <strong>{title}</strong>
        <small>
          {rejected ? (spanish ? 'La lista no se creó.' : 'The list was not created.') : message}
        </small>
      </div>
    </div>
  );
};
