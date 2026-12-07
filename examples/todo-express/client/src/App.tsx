import { AppHeader } from './todo-app/components/AppHeader.js';
import { CommandChat } from './todo-app/components/CommandChat.js';
import { TodoBoard } from './todo-app/components/TodoBoard.js';
import { useTodoApp, type UseTodoAppOptions } from './todo-app/use-todo-app.js';

export type AppProps = UseTodoAppOptions & { assistantVisible?: boolean };

export const App = ({ authentication, setAuthentication, assistantVisible = true }: AppProps) => {
  const app = useTodoApp({ authentication, setAuthentication });

  return (
    <main className='todo-app'>
      <AppHeader {...app.header} />
      <TodoBoard {...app.dashboard} showSuggestion={assistantVisible} />
      {app.commandChat.enabled && <CommandChat hidden={!assistantVisible} />}
    </main>
  );
};
