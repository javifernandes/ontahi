import './todo-list-approval.css';

export const TodoListCreated = ({
  name,
  created,
  spanish,
}: {
  name: string;
  created: number;
  spanish: boolean;
}) => (
  <div className='todo-list-created'>
    <span className='todo-list-created-check' aria-hidden='true'>
      ✓
    </span>
    <div>
      <strong>{spanish ? `Se creó «${name}»` : `Created “${name}”`}</strong>
      <small>
        {spanish
          ? created === 1
            ? '1 tarea creada'
            : `${created} tareas creadas`
          : created === 1
            ? '1 task created'
            : `${created} tasks created`}
      </small>
    </div>
  </div>
);
