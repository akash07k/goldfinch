// Messages are spoken over whatever the user is reading, so each stays short. None names a real
// action or says the work is nearly done, which could be mistaken for the agent's actual state.
export type ProgressTheme = {
  messages: readonly string[];
  // "{time}" is replaced with the elapsed time.
  elapsed: readonly [string, string, string];
};
