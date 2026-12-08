import { uqbarScheduleNotes } from '../../../../src/uqbar-schedule-notes.js';

import './todo-list-approval.css';

export type ApprovalDecision = 'approve' | 'reject';
export type ApprovalActions = {
  disabled?: boolean;
  onDecision: (decision: ApprovalDecision) => void;
};

export const TodoListApproval = ({
  name,
  titles,
  scheduleUqbar,
  spanish,
  disabled,
  onDecision,
}: ApprovalActions & {
  name: string;
  titles: readonly string[];
  scheduleUqbar?: boolean;
  spanish: boolean;
}) => {
  const notes = scheduleUqbar ? uqbarScheduleNotes(spanish) : [];
  return (
    <section
      className='todo-list-approval'
      aria-label={spanish ? 'Lista propuesta' : 'Proposed list'}
    >
      <strong>{name}</strong>
      <ol>
        {titles.map((title, index) => (
          <li key={index}>
            {title}
            {notes[index] ? <small>{notes[index]}</small> : null}
          </li>
        ))}
      </ol>
      <div className='todo-list-approval-actions'>
        <button type='button' disabled={disabled} onClick={() => onDecision('reject')}>
          {spanish ? 'Rechazar' : 'Reject'}
        </button>
        <button type='button' disabled={disabled} onClick={() => onDecision('approve')}>
          {spanish ? 'Crear lista' : 'Create list'}
        </button>
      </div>
    </section>
  );
};
