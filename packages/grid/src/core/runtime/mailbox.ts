// The runtime's one queue of inputs: the design's "Run to completion"
// (packages/grid/src/core/sync/DESIGN.md, "The runtime").
//
// Every runtime input is handled one at a time, like an actor's mailbox: a
// command (a user's or the host's intent), a source's publish, and the host
// being told of a write (`saved`, `failed`). A data source's driver keeps its
// own queue and publishes once it is empty, in the task of the write, so a
// write a step makes hands the driver its input there and then, and the
// publish that follows waits here until the step is done: no step runs
// inside another.
//
// What a step tells the host (an event, a subscription's wake-up) is an
// effect: it runs once the step is done, in the order raised. A command made
// while the runtime handles an input, by a host listener or by host code the
// runtime calls, waits for its turn. Inputs go first: they bring the
// runtime's caches up to the sources, which already hold what they publish,
// so a waiting command runs against everything said so far.
//
// A cursor move is two messages. `Move` saves what the move leaves, and
// `ResolveMove` runs behind the inputs that save raised (`behindQueued`), so
// the target resolves against the state after the save.

export type Mailbox = {
  // A command, handled as one step, returning what it returns. Once it is
  // done, its effects run, then every input and waiting command, each with
  // its effects, before the call returns. A command made while the runtime
  // is busy waits its turn and answers `whenWaiting`; what it throws then is
  // reported (`onError`).
  readonly command: <T>(run: () => T, whenWaiting: T) => T;
  // An async command: as `command`, and when it waits, its promise settles
  // with the command's once it runs.
  readonly asyncCommand: <T>(run: () => Promise<T>) => Promise<T>;
  // An input that answers nothing: handled at once when the runtime is idle,
  // with everything it raises after it; otherwise queued.
  readonly post: (input: () => void) => void;
  // A call into host code that tells it of a step: run once the step is
  // done, or at once when the runtime is idle.
  readonly effect: (run: () => void) => void;
  // Runs `run` behind the inputs queued so far: a command handles them first,
  // so `run` sees the state they leave; their effects still run once the
  // command is done. Within a queued input, `run` runs at once: handling
  // other inputs there would run one step inside another.
  readonly behindQueued: <T>(run: () => T) => T;
};

export function createMailbox(onError: (error: unknown) => void): Mailbox {
  const inputs: (() => void)[] = [];
  const waiting: (() => void)[] = [];
  const effects: (() => void)[] = [];
  // What is being handled: nothing, a command, a queued input, or effects.
  let handling: "nothing" | "command" | "input" | "effects" = "nothing";

  function attempt(run: () => void): void {
    try {
      run();
    } catch (error) {
      onError(error);
    }
  }

  function runEffects(): void {
    handling = "effects";
    // An effect raises none, but read the length each time all the same.
    for (let i = 0; i < effects.length; i++) attempt(effects[i]!);
    effects.length = 0;
  }

  function handleInputs(): void {
    for (let next = inputs.shift(); next; next = inputs.shift()) {
      handling = "input";
      attempt(next);
    }
  }

  // Runs what the step raised: its effects, then each input and waiting
  // command, inputs first, each followed by its effects.
  function settle(): void {
    runEffects();
    for (;;) {
      const input = inputs.shift();
      if (input) {
        handling = "input";
        attempt(input);
      } else {
        const command = waiting.shift();
        if (!command) break;
        handling = "command";
        attempt(command);
      }
      runEffects();
    }
    handling = "nothing";
  }

  return {
    command(run, whenWaiting) {
      if (handling !== "nothing") {
        waiting.push(run);
        return whenWaiting;
      }
      handling = "command";
      try {
        return run();
      } finally {
        settle();
      }
    },
    asyncCommand(run) {
      if (handling === "nothing") {
        handling = "command";
        try {
          return run();
        } finally {
          settle();
        }
      }
      return new Promise((resolve, reject) => {
        waiting.push(() => {
          try {
            resolve(run());
          } catch (error) {
            reject(error);
          }
        });
      });
    },
    post(input) {
      inputs.push(input);
      if (handling === "nothing") settle();
    },
    effect(run) {
      if (handling === "nothing") attempt(run);
      else effects.push(run);
    },
    behindQueued(run) {
      if (handling === "command") {
        handleInputs();
        handling = "command";
      }
      return run();
    },
  };
}
