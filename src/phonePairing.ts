import qrcode from "qrcode-generator";
import { pairingLink } from "../host/src/phoneProtocol";
import { HostStatus, PairedPhone, PairingOffer } from "../host/src/protocol";
import { formatAge } from "./format";

const QR_SIZE_FOR_CONTENT = 0;
const QR_MODULE_PIXELS = 4;
const QR_MARGIN_PIXELS = 16;
const OLDER_HOST_REASON = "The running host is from an older Overseer. It is replaced after its last session ends.";

export interface PhoneRow {
  phoneId: string;
  name: string;
  seenText: string;
}

export interface PhonesView {
  linkText: string;
  phones: PhoneRow[];
  canPair: boolean;
}

export interface PairingView {
  qrImage: string;
  expiresText: string;
}

function linkTextOf(link: NonNullable<HostStatus["phoneLink"]>): string {
  switch (link.kind) {
    case "waiting":
      return link.reason;
    case "ready":
      return "Tailscale is connected. The port opens when you pair a phone.";
    case "open":
      return `Open on Tailscale at ${link.address}:${link.port}`;
  }
}

export function phonesViewOf(hostStatus: HostStatus | undefined, nowMs = Date.now()): PhonesView | undefined {
  if (hostStatus === undefined || hostStatus.isDraining) {
    return undefined;
  }
  const { phoneLink, phones = [] } = hostStatus;
  const rows = phones.map(({ phoneId, name, isConnected, lastSeenMs, pairedAtMs }) => ({
    phoneId,
    name,
    seenText: isConnected ? "Connected" : `Last seen ${formatAge(lastSeenMs ?? pairedAtMs, nowMs)}`,
  }));
  return {
    linkText: phoneLink === undefined ? OLDER_HOST_REASON : linkTextOf(phoneLink),
    phones: rows,
    canPair: phoneLink !== undefined && phoneLink.kind !== "waiting",
  };
}

export function pairingViewOf(offer: PairingOffer): PairingView {
  const qr = qrcode(QR_SIZE_FOR_CONTENT, "M");
  qr.addData(pairingLink(offer));
  qr.make();
  const expiresAt = new Date(offer.expiresAtMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return { qrImage: qr.createDataURL(QR_MODULE_PIXELS, QR_MARGIN_PIXELS), expiresText: `It works once, until ${expiresAt}.` };
}

// The code is used up once a phone that wasn't there before has paired.
export function isPairingOver(offer: PairingOffer, phonesBefore: PairedPhone[], phonesNow: PairedPhone[], nowMs = Date.now()): boolean {
  const earlierIds = phonesBefore.map(({ phoneId }) => phoneId);
  return nowMs >= offer.expiresAtMs || phonesNow.some(({ phoneId }) => !earlierIds.includes(phoneId));
}
