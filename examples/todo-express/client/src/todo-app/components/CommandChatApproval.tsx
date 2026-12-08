import type { TaskPendingApprovalInteraction } from '@ontahi/core/runtime/contracts';
import { isRecord } from '@ontahi/core/value/object';

import { TodoListApproval, type ApprovalActions } from './TodoListApproval.js';

export const getListCreationApprovalRequest = (interaction: TaskPendingApprovalInteraction) => {
  const [request] = interaction.proposal.requests;
  return interaction.proposal.requests.length === 1 &&
    isRecord(request) &&
    request.kind === 'invoke' &&
    request.operationId === 'TodoList.createWithItems'
    ? request
    : undefined;
};

export const CommandChatApproval = ({
  interaction,
  language,
  disabled,
  onDecision,
}: ApprovalActions & {
  interaction: TaskPendingApprovalInteraction;
  language: string;
}) => {
  const request = getListCreationApprovalRequest(interaction);
  if (request) {
    const input = request.input;
    if (
      isRecord(input) &&
      typeof input.name === 'string' &&
      Array.isArray(input.titles) &&
      input.titles.every(title => typeof title === 'string')
    ) {
      return (
        <TodoListApproval
          name={input.name}
          titles={input.titles}
          scheduleUqbar={input.scheduleUqbar === true}
          spanish={language.toLowerCase().startsWith('es')}
          disabled={disabled}
          onDecision={onDecision}
        />
      );
    }
  }

  return (
    <>
      <span className='command-chat-proposal-summary'>{interaction.proposal.summary}</span>
      <div>
        <button type='button' disabled={disabled} onClick={() => onDecision('reject')}>
          Reject
        </button>
        <button type='button' disabled={disabled} onClick={() => onDecision('approve')}>
          Approve
        </button>
      </div>
    </>
  );
};
