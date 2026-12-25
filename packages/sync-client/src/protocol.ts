import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";

/** First number of every WebSocket message. */
export const Message = {
  /** client -> server, always first: the login token */
  Auth: 0,
  /** server -> client: JSON with your role and name */
  Ready: 1,
  /** both ways: "here is what I have", answered with Update */
  StateVector: 2,
  /** both ways: a Yjs update */
  Update: 3,
  /** both ways: cursors and names */
  Awareness: 4,
  /** server -> client: how many of your Update messages are in the database */
  Saved: 5,
  /** server -> client: an Update was not applied, because you cannot edit this board */
  Refused: 6,
  /** server -> client: comments or notifications changed, so fetch them again */
  Changed: 7,
} as const;

/** What a Changed message is about. */
export type Change = "comments" | "notifications";

/** Close codes that mean "do not retry". */
export const CloseCode = { Unauthorized: 4401, Forbidden: 4403, NotFound: 4404 } as const;

export type Payload = Uint8Array | string | number;

export function encodeMessage(type: number, payload: Payload): Uint8Array<ArrayBuffer> {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, type);
  if (typeof payload === "string") encoding.writeVarString(encoder, payload);
  else if (typeof payload === "number") encoding.writeVarUint(encoder, payload);
  else encoding.writeVarUint8Array(encoder, payload);
  return encoding.toUint8Array(encoder) as Uint8Array<ArrayBuffer>;
}

export interface DecodedMessage {
  type: number;
  bytes: () => Uint8Array;
  text: () => string;
  number: () => number;
}

export function decodeMessage(data: Uint8Array): DecodedMessage {
  const decoder = decoding.createDecoder(data);
  return {
    type: decoding.readVarUint(decoder),
    bytes: () => decoding.readVarUint8Array(decoder),
    text: () => decoding.readVarString(decoder),
    number: () => decoding.readVarUint(decoder),
  };
}
