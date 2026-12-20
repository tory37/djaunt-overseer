import * as vscode from "vscode";
import { pairingLink } from "../host/src/phoneProtocol";
import { PairedPhone, PairingOffer } from "../host/src/protocol";
import { HostLifecycle } from "./hostLifecycle";
import { ENABLED_SETTING, MOBILE_UNSUPPORTED_REASON, MobileState, mobileStateOf, mobileStateText, sessionCountText } from "./mobileState";
import { isPairingOver, pairingViewOf, PairingView, phonesViewOf, PhonesView } from "./phonePairing";

const REMOVE_ANSWER = "End Sessions and Remove";

type HostControl = Pick<HostLifecycle, "apply" | "remove" | "status" | "isTurnOffNeeded" | "isTurnedOnElsewhere" | "offerPairing" | "withdrawPairing" | "revokePhone">;

export interface MobileOverview {
  state: MobileState;
  phones: PhonesView | undefined;
  pairing: PairingView | undefined;
}

export class MobileSwitch implements vscode.Disposable {
  private readonly stateChange = new vscode.EventEmitter<void>();
  readonly onDidChangeState = this.stateChange.event;
  private readonly disposables: vscode.Disposable[];
  private failure: string | undefined;
  private isWorking = false;
  private isReconcileQueued = false;
  private isRemoving = false;
  private pairing: { offer: PairingOffer; phonesBefore: PairedPhone[]; view: PairingView } | undefined;

  constructor(private readonly host: HostControl, private readonly platform: NodeJS.Platform = process.platform) {
    this.disposables = [
      this.stateChange,
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(ENABLED_SETTING)) {
          void this.reconcile(true);
        }
      }),
      vscode.commands.registerCommand("overseer.turnOnMobile", () => this.setEnabled(true)),
      vscode.commands.registerCommand("overseer.turnOffMobile", () => this.setEnabled(false)),
      vscode.commands.registerCommand("overseer.removeMobile", () => this.remove()),
    ];
    void this.reconcile(false);
  }

  get isEnabled(): boolean {
    return vscode.workspace.getConfiguration().get<boolean>(ENABLED_SETTING) === true;
  }

  async readState(): Promise<MobileState> {
    return (await this.readOverview()).state;
  }

  async readOverview(): Promise<MobileOverview> {
    const hostStatus = this.isSupported ? await this.host.status() : undefined;
    const state = mobileStateOf({ isEnabled: this.isEnabled, isWorking: this.isWorking, failure: this.failure, hostStatus });
    const phones = phonesViewOf(hostStatus);
    const isOver = this.pairing !== undefined && isPairingOver(this.pairing.offer, this.pairing.phonesBefore, hostStatus?.phones ?? []);
    if (phones === undefined || isOver) {
      this.pairing = undefined;
    }
    return { state, phones, pairing: this.pairing?.view };
  }

  async pairPhone(): Promise<void> {
    try {
      const phonesBefore = (await this.host.status())?.phones ?? [];
      const offer = await this.host.offerPairing();
      this.pairing = { offer, phonesBefore, view: pairingViewOf(offer) };
    } catch (error) {
      void vscode.window.showErrorMessage(`Overseer Mobile: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.stateChange.fire();
  }

  // For a phone that can't scan. The app takes the whole link in place of the QR code.
  async copyPairingLink(): Promise<void> {
    if (this.pairing !== undefined) {
      await vscode.env.clipboard.writeText(pairingLink(this.pairing.offer));
    }
  }

  async cancelPairing(): Promise<void> {
    if (this.pairing === undefined) {
      return;
    }
    this.pairing = undefined;
    await this.host.withdrawPairing().catch(() => undefined);
    this.stateChange.fire();
  }

  async revokePhone(phoneId: string): Promise<void> {
    try {
      await this.host.revokePhone(phoneId);
    } catch (error) {
      void vscode.window.showErrorMessage(`Overseer Mobile: removing the phone did not finish. ${error instanceof Error ? error.message : String(error)}`);
    }
    this.stateChange.fire();
  }

  async setEnabled(isEnabled: boolean): Promise<void> {
    if (isEnabled && !this.isSupported) {
      void vscode.window.showWarningMessage(MOBILE_UNSUPPORTED_REASON);
      this.stateChange.fire();
    } else if (isEnabled === this.isEnabled) {
      await this.reconcile(true);
    } else {
      await this.saveEnabled(isEnabled);
    }
  }

  async remove(): Promise<void> {
    if (!this.isSupported) {
      void vscode.window.showWarningMessage(MOBILE_UNSUPPORTED_REASON);
      return;
    }
    const sessionCount = (await this.host.status())?.sessionCount ?? 0;
    if (sessionCount > 0) {
      const question = `Removing Overseer Mobile ends ${sessionCountText(sessionCount)} running in its host.`;
      const answer = await vscode.window.showWarningMessage(question, { modal: true }, REMOVE_ANSWER);
      if (answer !== REMOVE_ANSWER) {
        return;
      }
    }
    this.isRemoving = true;
    try {
      await this.saveEnabled(false);
      this.failure = (await this.host.remove()).failure;
    } catch (error) {
      this.failure = error instanceof Error ? error.message : String(error);
    } finally {
      this.isRemoving = false;
    }
    this.stateChange.fire();
    if (this.failure === undefined) {
      void vscode.window.showInformationMessage("Overseer Mobile was removed from this computer.");
    } else {
      void vscode.window.showErrorMessage(`Overseer Mobile was not removed. ${this.failure}`);
    }
  }

  dispose(): void {
    this.disposables.forEach((disposable) => disposable.dispose());
  }

  private get isSupported(): boolean {
    return this.platform === "win32";
  }

  private async saveEnabled(isEnabled: boolean): Promise<void> {
    await vscode.workspace.getConfiguration().update(ENABLED_SETTING, isEnabled || undefined, vscode.ConfigurationTarget.Global);
  }

  private async reconcile(isUserChange: boolean): Promise<void> {
    if (this.isRemoving) {
      return;
    }
    if (this.isWorking) {
      this.isReconcileQueued = true;
      return;
    }
    do {
      this.isReconcileQueued = false;
      await this.applySetting(isUserChange);
    } while (this.isReconcileQueued);
  }

  private async applySetting(isUserChange: boolean): Promise<void> {
    this.failure = undefined;
    if (!this.isSupported) {
      this.failure = this.isEnabled ? MOBILE_UNSUPPORTED_REASON : undefined;
    } else if (this.isEnabled || (this.host.isTurnOffNeeded() && (isUserChange || !this.host.isTurnedOnElsewhere()))) {
      this.isWorking = true;
      this.stateChange.fire();
      try {
        this.failure = (await this.applyWithProgress()).failure;
      } catch (error) {
        this.failure = error instanceof Error ? error.message : String(error);
      } finally {
        this.isWorking = false;
      }
    }
    this.stateChange.fire();
    await this.announce(isUserChange);
  }

  private applyWithProgress(): ReturnType<HostControl["apply"]> {
    const title = this.isEnabled ? "Turning on Overseer Mobile" : "Turning off Overseer Mobile";
    return Promise.resolve(
      vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title }, () => this.host.apply(() => this.isEnabled)),
    );
  }

  // Every open window applies the setting, so only the one in use speaks.
  private async announce(isUserChange: boolean): Promise<void> {
    if (this.isReconcileQueued || !vscode.window.state.focused) {
      return;
    }
    if (this.failure !== undefined) {
      void vscode.window.showErrorMessage(`Overseer Mobile: ${this.failure}`);
    } else if (isUserChange) {
      void vscode.window.showInformationMessage(`Overseer Mobile: ${mobileStateText(await this.readState())}`);
    }
  }
}
