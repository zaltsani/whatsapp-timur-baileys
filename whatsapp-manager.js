const fs = require("fs");
const path = require("path");
const { handleNumber } = require("./utils/utils");
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
} = require("baileys");
const { v4: uuidv4 } = require("uuid");

class WhatsAppClientManager {
  constructor() {
    this.client = null;
    this.readyAt = null;
    this.sessionId = null;
  }

  async initSession(session_id = null) {
    console.log(`Initializing single WhatsApp session`);

    return new Promise(async (resolve, reject) => {
      let settled = false;

      try {
        // Auth folder path
        const sessionId = session_id || uuidv4();
        const sessionPath = path.join(__dirname, "sessions", sessionId);

        const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

        const { version, isLatest } = await fetchLatestBaileysVersion();
        console.log(`Using WA v${version.join(".")}, isLatest: ${isLatest}`);

        const sock = makeWASocket({
          version,
          auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, console),
          },
          printQRInTerminal: false,
          browser: ["Ubuntu", "Chrome", "20.0.04"],
          markOnlineOnConnect: false,
          generateHighQualityLinkPreview: true,
        });

        sock.ev.on("creds.update", saveCreds);

        sock.ev.on("connection.update", async (update) => {
          const { connection, lastDisconnect, qr } = update;

          // Handle QR Code generation
          if (qr && !settled) {
            settled = true;
            this.client = sock;
            this.sessionId = sessionId;
            resolve({ status: "qr", qr, sessionId });
          }

          // Handle Successful Connection
          if (connection === "open") {
            console.log(`WhatsApp connected successfully`);
            this.client = sock;
            this.readyAt = new Date();
            this.sessionId = sessionId;
            this.reconnectAttempts = 0; // Reset counter on success

            if (!settled) {
              settled = true;
              resolve({ status: "authenticated", sessionId: sessionId });
            }
          }

          // Handle Disconnection
          if (connection === "close") {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const isLoggedOut = statusCode === DisconnectReason.loggedOut;

            console.log(
              `Connection closed. Status: ${statusCode}, LoggedOut: ${isLoggedOut}`,
            );

            // Clean up listeners to prevent memory leaks
            sock.ev.removeAllListeners("connection.update");
            sock.ev.removeAllListeners("creds.update");

            if (isLoggedOut) {
              console.log(`Logged out. Deleting session folder...`);
              this.client = null;
              this.readyAt = null;
              this.sessionId = null;
              fs.rmSync(sessionPath, { recursive: true, force: true });

              if (!settled) {
                settled = true;
                reject(new Error("Logged out by user"));
              }
            } else {
              // Handle automatic reconnection with a limit
              if (isReconnect) {
                if (this.reconnectAttempts < this.maxReconnectAttempts) {
                  this.reconnectAttempts++;
                  const delay = 10000 * this.reconnectAttempts;
                  console.log(
                    `Reconnecting in ${delay / 1000}s (Attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts})...`,
                  );

                  setTimeout(() => {
                    this.initSession(sessionId, true).catch((err) => {
                      console.error(
                        "Reconnect failed completely:",
                        err.message,
                      );
                    });
                  }, delay);
                } else {
                  console.error("Max reconnect attempts reached. Stopping.");
                  this.client = null;
                  if (!settled) {
                    settled = true;
                    reject(new Error("Max reconnect attempts reached"));
                  }
                }
              } else {
                this.client = null;
                if (!settled) {
                  settled = true;
                  reject(
                    new Error(
                      `Connection failed during setup. Status: ${statusCode}`,
                    ),
                  );
                }
              }
            }
          }
        });

        this.client = sock;
        this.sessionId = sessionId;
      } catch (err) {
        console.error("Session initialization error:", err);
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    });
  }

  async sendMessage(message, to, fileName, mimeType, base64data) {
    try {
      if (!this.client) throw new Error("WhatsApp client not connected");
      const chatId = handleNumber(to);
      console.log("Chat ID", chatId);

      if (!!base64data) {
        const buffer = Buffer.from(base64data, "base64");
        const sentMessage = await this.client.sendMessage(chatId, {
          image: mimeType?.startsWith("image/") ? buffer : undefined,
          document: mimeType?.startsWith("application/") ? buffer : undefined,
          video: mimeType?.startsWith("video/") ? buffer : undefined,
          mimetype: mimeType || undefined,
          fileName: fileName || `nota.pdf`,
          caption: message,
        });
        return {
          status: "success",
          messageId: sentMessage,
        };
      } else {
        const sentMessage = await this.client.sendMessage(chatId, {
          text: message,
        });
        return {
          status: "success",
          messageId: sentMessage,
        };
      }
    } catch (err) {
      console.error("Sending message error:", err);
      return {
        status: "error",
        error: err.message,
      };
    }
  }

  getClient() {
    return this.client || null;
  }

  checkSessionStatus() {
    console.log({ Client: this.client });
    if (this.client && this.client.info) return "ready";
    if (this.client && this.client.pupPage && !this.client.info)
      return "connecting";
    return "disconnected";
  }
}

module.exports = { WhatsAppClientManager };
