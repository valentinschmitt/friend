/**
 * Le strict nécessaire de l'API client de Matrix (https://spec.matrix.org) pour lire les
 * conversations que les passerelles mautrix y reflètent, et pour y envoyer un message.
 * Pas de chiffrement : les passerelles sont réglées pour ne pas chiffrer côté Matrix
 * (le serveur Matrix est le tien).
 */

export interface MatrixEvent {
  type: string;
  event_id?: string;
  sender: string;
  origin_server_ts?: number;
  state_key?: string;
  content: Record<string, unknown>;
  redacts?: string;
  unsigned?: Record<string, unknown>;
}

export interface JoinedRoomSync {
  summary?: { "m.joined_member_count"?: number };
  state?: { events?: MatrixEvent[] };
  timeline?: { events?: MatrixEvent[]; limited?: boolean; prev_batch?: string };
}

export interface SyncResponse {
  next_batch: string;
  rooms?: {
    join?: Record<string, JoinedRoomSync>;
    invite?: Record<string, { invite_state?: { events?: MatrixEvent[] } }>;
  };
}

export interface MessagesPage {
  chunk: MatrixEvent[];
  end?: string;
}

export interface MatrixClient {
  /** Ton identifiant Matrix, par exemple @val:matrix.exemple.fr */
  whoami(): Promise<string>;
  sync(opts: { since?: string; filter: object }): Promise<SyncResponse>;
  /** Messages d'un salon, du plus récent au plus ancien (dir b), à partir de `from` ou de la fin. */
  messages(roomId: string, opts: { from?: string; limit: number; filter?: object }): Promise<MessagesPage>;
  roomState(roomId: string): Promise<MatrixEvent[]>;
  joinRoom(roomId: string): Promise<void>;
  sendText(roomId: string, body: string, txnId: string): Promise<string>;
}

export class MatrixError extends Error {
  constructor(
    readonly status: number,
    readonly errcode: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

export function createMatrixClient(opts: { homeserverUrl: string; accessToken: string; fetch?: typeof fetch }): MatrixClient {
  const base = opts.homeserverUrl.replace(/\/+$/, "");
  const doFetch = opts.fetch ?? fetch;
  let me: string | undefined;

  async function call<T>(method: string, path: string, query: Record<string, string | undefined> = {}, body?: unknown): Promise<T> {
    const params = new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => e[1] !== undefined));
    const url = `${base}/_matrix/client/v3${path}${params.size ? `?${params}` : ""}`;
    const res = await doFetch(url, {
      method,
      headers: { authorization: `Bearer ${opts.accessToken}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60_000),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const errcode = typeof data.errcode === "string" ? data.errcode : undefined;
      const detail = typeof data.error === "string" ? data.error : res.statusText;
      if (res.status === 401) throw new MatrixError(401, errcode, "Jeton Matrix refusé : vérifie MATRIX_ACCESS_TOKEN.");
      throw new MatrixError(res.status, errcode, `Serveur Matrix : ${detail} (${res.status})`);
    }
    return data as T;
  }

  const room = (id: string) => encodeURIComponent(id);

  return {
    async whoami() {
      me ??= (await call<{ user_id: string }>("GET", "/account/whoami")).user_id;
      return me;
    },
    sync: ({ since, filter }) =>
      call<SyncResponse>("GET", "/sync", { since, filter: JSON.stringify(filter), timeout: "0", set_presence: "offline" }),
    messages: (roomId, { from, limit, filter }) =>
      call<MessagesPage>("GET", `/rooms/${room(roomId)}/messages`, {
        dir: "b",
        from,
        limit: String(limit),
        filter: filter ? JSON.stringify(filter) : undefined,
      }),
    roomState: (roomId) => call<MatrixEvent[]>("GET", `/rooms/${room(roomId)}/state`),
    async joinRoom(roomId) {
      await call("POST", `/join/${room(roomId)}`, {}, {});
    },
    async sendText(roomId, body, txnId) {
      const res = await call<{ event_id: string }>(
        "PUT",
        `/rooms/${room(roomId)}/send/m.room.message/${encodeURIComponent(txnId)}`,
        {},
        { msgtype: "m.text", body },
      );
      return res.event_id;
    },
  };
}
