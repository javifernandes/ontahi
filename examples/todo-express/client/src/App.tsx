import { AppHeader } from './todo-app/components/AppHeader.js';
import { CommandChat } from './todo-app/components/CommandChat.js';
import { TodoBoard } from './todo-app/components/TodoBoard.js';
import type { UqbarExperimentState } from './todo-app/UqbarExperiment.js';
import { useTodoApp, type UseTodoAppOptions } from './todo-app/use-todo-app.js';

export type AppProps = UseTodoAppOptions & {
  assistantVisible?: boolean;
  experiment?: UqbarExperimentState;
};

export const App = ({
  authentication,
  setAuthentication,
  assistantVisible = true,
  experiment,
}: AppProps) => {
  const app = useTodoApp({ authentication, setAuthentication });

  return (
    <main className='todo-app'>
      <AppHeader {...app.header} />
      <TodoBoard {...app.dashboard} showSuggestion={assistantVisible} />
      {app.commandChat.enabled && (
        <CommandChat experiment={experiment} hidden={!assistantVisible} />
      )}
    </main>
  );
};
