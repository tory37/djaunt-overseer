// A small stand-in for the `vscode` module, enough to run the Office bridge in unit tests (from vscode-office-simulation). Tests reach its state
// through `fake`.

type Listener<T> = (value: T) => void;

export class EventEmitter<T> {
  private listeners: Listener<T>[] = [];
  event = (listener: Listener<T>) => {
    this.listeners.push(listener);
    return new Disposable(() => (this.listeners = this.listeners.filter((other) => other !== listener)));
  };
  fire(value: T): void {
    this.listeners.forEach((listener) => listener(value));
  }
  dispose(): void {
    this.listeners = [];
  }
}

export class Disposable {
  constructor(private readonly onDispose: () => void = () => undefined) {}
  dispose(): void {
    this.onDispose();
  }
}

export class Uri {
  constructor(readonly fsPath: string, readonly query = "") {}
  static joinPath(base: Uri, ...parts: string[]): Uri {
    return new Uri([base.fsPath, ...parts].join("/"));
  }
  static parse(text: string): Uri {
    return new Uri(text);
  }
  static file(path: string): Uri {
    return new Uri(path);
  }
  with(change: { query?: string }): Uri {
    return new Uri(this.fsPath, change.query ?? this.query);
  }
  toString(): string {
    return this.fsPath.includes("://") ? this.fsPath : `file://${this.fsPath}${this.query ? `?${this.query}` : ""}`;
  }
}

export const ConfigurationTarget = { Global: 1 };
export const ProgressLocation = { Window: 10 };
export const StatusBarAlignment = { Left: 1, Right: 2 };

export class ThemeColor {
  constructor(readonly id: string) {}
}

export class ThemeIcon {
  constructor(readonly id: string) {}
}

export class FakeStatusBarItem {
  name = "";
  text = "";
  tooltip: unknown = undefined;
  command: unknown = undefined;
  backgroundColor: ThemeColor | undefined = undefined;
  isShown = false;
  show(): void {
    this.isShown = true;
  }
  hide(): void {
    this.isShown = false;
  }
  dispose(): void {
    this.isShown = false;
  }
}
export const QuickPickItemKind = { Separator: -1 };

const terminalOpen = new EventEmitter<unknown>();
const terminalClose = new EventEmitter<unknown>();

export class FakeTerminal {
  readonly typed: string[] = [];
  readonly processId = Promise.resolve(undefined);
  constructor(readonly creationOptions: unknown) {}
  show(): void {}
  sendText(text: string): void {
    this.typed.push(text);
  }
  dispose(): void {
    window.terminals = window.terminals.filter((terminal) => terminal !== this);
    terminalClose.fire(this);
  }
}

const configChange = new EventEmitter<{ affectsConfiguration: (key: string) => boolean }>();

const activeTerminalChange = new EventEmitter<unknown>();
const windowStateChange = new EventEmitter<{ focused: boolean; active: boolean }>();

const extensionsChange = new EventEmitter<void>();

export const fake = {
  extensions: new Map<string, { isActive: boolean; exports: unknown; activate: () => Promise<unknown> }>(),
  opened: [] as string[],
  shown: [] as string[],
  // Installs (or removes, with undefined) an extension whose activate() returns this API.
  setExtension(id: string, api: unknown): void {
    if (api === undefined) {
      this.extensions.delete(id);
    } else {
      this.extensions.set(id, { isActive: true, exports: api, activate: async () => api });
    }
    extensionsChange.fire();
  },
  settings: new Map<string, unknown>(),
  commands: [] as { command: string; args: unknown[] }[],
  registered: new Map<string, (...args: unknown[]) => unknown>(),
  warned: [] as string[],
  errors: [] as string[],
  warningAnswer: undefined as string | undefined,
  createdTerminals: [] as unknown[],
  statusBarItems: [] as FakeStatusBarItem[],
  setSetting(key: string, value: unknown): void {
    this.settings.set(key, value);
    configChange.fire({ affectsConfiguration: (changed) => key === changed || key.startsWith(`${changed}.`) });
  },
  setActiveTerminal(terminal: unknown): void {
    window.activeTerminal = terminal;
    activeTerminalChange.fire(terminal);
  },
  setWindowState(state: { focused: boolean; active: boolean }): void {
    window.state = state;
    windowStateChange.fire(state);
  },
  reset(): void {
    this.extensions.clear();
    window.activeTerminal = undefined;
    window.state = { focused: true, active: true };
    this.opened = [];
    this.shown = [];
    this.settings.clear();
    this.commands = [];
    this.registered.clear();
    this.warned = [];
    this.errors = [];
    this.warningAnswer = undefined;
    this.createdTerminals = [];
    window.terminals = [];
    this.statusBarItems = [];
  },
};

export const workspace = {
  getConfiguration: () => ({
    get: <T>(key: string, fallback?: T) => (fake.settings.has(key) ? (fake.settings.get(key) as T) : fallback),
    update: async (key: string, value: unknown) => fake.setSetting(key, value),
    inspect: (key: string) => ({ globalValue: fake.settings.get(key) }),
  }),
  onDidChangeConfiguration: configChange.event,
};

export const commands = {
  executeCommand: async (command: string, ...args: unknown[]) => {
    fake.commands.push({ command, args });
  },
  registerCommand: (command: string, handler: (...args: unknown[]) => unknown) => {
    fake.registered.set(command, handler);
    return new Disposable(() => fake.registered.delete(command));
  },
};

export const extensions = {
  getExtension: (id: string) => fake.extensions.get(id),
  onDidChange: extensionsChange.event,
};

export const env = {
  clipboard: { writeText: async (_text: string): Promise<void> => undefined },
  openExternal: async (uri: Uri) => {
    fake.opened.push(uri.toString());
    return true;
  },
};

export const window = {
  terminals: [] as unknown[],
  showInformationMessage: async (message: string) => {
    fake.shown.push(message);
    return undefined;
  },
  showWarningMessage: async (message: string) => {
    fake.warned.push(message);
    return fake.warningAnswer;
  },
  showErrorMessage: async (message: string) => {
    fake.errors.push(message);
    return undefined;
  },
  state: { focused: true, active: true },
  activeTerminal: undefined as unknown,
  onDidChangeActiveTerminal: activeTerminalChange.event,
  onDidChangeWindowState: windowStateChange.event,
  withProgress: async <T>(_options: unknown, work: () => Promise<T>) => work(),
  activeTextEditor: undefined as unknown,
  tabGroups: { activeTabGroup: { viewColumn: 2 }, all: [] as unknown[] },
  createTerminal: (options: unknown) => {
    const terminal = new FakeTerminal(options);
    fake.createdTerminals.push(options);
    window.terminals.push(terminal);
    return terminal;
  },
  onDidOpenTerminal: terminalOpen.event,
  onDidCloseTerminal: terminalClose.event,
  createStatusBarItem: () => {
    const statusBarItem = new FakeStatusBarItem();
    fake.statusBarItems.push(statusBarItem);
    return statusBarItem;
  },
  showQuickPick: async () => undefined,
  showInputBox: async () => undefined,
  registerWebviewViewProvider: () => new Disposable(),
};

// A webview view whose posted messages the test can read, and that the test can send messages from.
export class FakeWebviewView {
  readonly posted: { type?: string; [key: string]: unknown }[] = [];
  visible = true;
  private readonly received = new EventEmitter<unknown>();
  private readonly disposed = new EventEmitter<void>();
  readonly webview = {
    options: {},
    html: "",
    cspSource: "fake-csp",
    asWebviewUri: (uri: Uri) => uri,
    postMessage: async (message: { type?: string }) => {
      this.posted.push(message);
      return true;
    },
    onDidReceiveMessage: this.received.event,
  };
  private readonly visibilityChanged = new EventEmitter<void>();
  description: string | undefined = undefined;
  onDidDispose = this.disposed.event;
  onDidChangeVisibility = this.visibilityChanged.event;
  send(message: unknown): void {
    this.received.fire(message);
  }
  dispose(): void {
    this.disposed.fire();
  }
  last(type: string): { [key: string]: unknown } | undefined {
    return [...this.posted].reverse().find((message) => message.type === type);
  }
}
