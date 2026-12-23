interface Env {
  AI: Ai;
  MOIRE_URL?: string;
  MoireAgent: DurableObjectNamespace<import("./agent").MoireAgent>;
  PHOTON_PROJECT_ID?: string;
  PHOTON_API_KEY?: string;
  PHOTON_WEBHOOK_SECRET?: string;
  PHOTON_API_URL?: string;
  PHOTON_ALLOWED_USERS?: string;
}
