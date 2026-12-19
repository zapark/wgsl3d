/** A single undoable edit: `undo()` reverts it and `redo()` re-applies it. */
export interface EditorCommand {
  /** Short label describing the edit, e.g. "移动 主塔". */
  label: string;
  undo(): void;
  redo(): void;
  /** Called when the command is dropped from history (limit overflow, redo truncation or clear). */
  dispose?(): void;
}

export interface CommandHistoryOptions {
  /** Maximum number of undo entries kept; older commands are disposed. Defaults to 100. */
  limit?: number;
}

/**
 * Linear undo/redo stack for editor commands. Commands are applied by the
 * caller before `push()`, or can be applied by `execute()`. Pushing a new
 * command clears the redo stack and disposes those commands; overflowing the
 * limit disposes the oldest undo entry.
 */
export class CommandHistory {
  readonly limit: number;
  private readonly undoStack: EditorCommand[] = [];
  private readonly redoStack: EditorCommand[] = [];

  constructor(options: CommandHistoryOptions = {}) {
    const limit = options.limit ?? 100;
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(`[wgsl-engine] CommandHistory limit must be a positive integer, got ${limit}.`);
    }
    this.limit = limit;
  }

  get undoDepth(): number {
    return this.undoStack.length;
  }

  get redoDepth(): number {
    return this.redoStack.length;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoLabel(): string | null {
    return this.undoStack.length > 0 ? this.undoStack[this.undoStack.length - 1].label : null;
  }

  get redoLabel(): string | null {
    return this.redoStack.length > 0 ? this.redoStack[this.redoStack.length - 1].label : null;
  }

  /** Applies `command.redo()` immediately and then records it. */
  execute(command: EditorCommand): void {
    command.redo();
    this.push(command);
  }

  /** Records a command whose redo side has already been applied. */
  push(command: EditorCommand): void {
    this.clearRedo();
    this.undoStack.push(command);
    while (this.undoStack.length > this.limit) {
      const dropped = this.undoStack.shift();
      dropped?.dispose?.();
    }
  }

  /** Reverts the most recent command. Returns false when there is nothing to undo. */
  undo(): boolean {
    const command = this.undoStack.pop();
    if (!command) return false;
    try {
      command.undo();
    } catch (error) {
      this.undoStack.push(command);
      throw error;
    }
    this.redoStack.push(command);
    return true;
  }

  /** Re-applies the most recently undone command. Returns false when nothing is redoable. */
  redo(): boolean {
    const command = this.redoStack.pop();
    if (!command) return false;
    try {
      command.redo();
    } catch (error) {
      this.redoStack.push(command);
      throw error;
    }
    this.undoStack.push(command);
    return true;
  }

  /** Disposes every stored command and empties both stacks. */
  clear(): void {
    for (const command of this.undoStack) command.dispose?.();
    for (const command of this.redoStack) command.dispose?.();
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  private clearRedo(): void {
    for (const command of this.redoStack) command.dispose?.();
    this.redoStack.length = 0;
  }
}
