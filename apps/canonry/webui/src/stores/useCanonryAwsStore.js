/**
 * Zustand store for Canonry AWS/Cognito state
 *
 * Manages: awsConfig, awsTokens, awsStatus, awsBrowseState,
 * credentials, sync progress, upload plan, snapshot status.
 * Persists config/tokens to localStorage via awsConfigStorage.
 */

import { create } from "zustand";
import {
  loadAwsConfig,
  saveAwsConfig,
  loadAwsTokens,
  saveAwsTokens,
  clearAwsTokens,
} from "../aws/awsConfigStorage";
import {
  DEFAULT_COGNITO_CLIENT_ID,
  DEFAULT_COGNITO_DOMAIN,
} from "../aws/cognitoUserAuth";

const DEFAULT_AWS_CONFIG = {
  region: "",
  identityPoolId: "",
  cognitoUserPoolId: "",
  cognitoClientId: DEFAULT_COGNITO_CLIENT_ID,
  cognitoDomain: DEFAULT_COGNITO_DOMAIN,
  imageBucket: "",
  imagePrefix: "",
  useS3Images: false,
};

function loadInitialAwsConfig() {
  const stored = loadAwsConfig();
  if (!stored) return { ...DEFAULT_AWS_CONFIG };
  return {
    ...DEFAULT_AWS_CONFIG,
    ...stored,
    cognitoClientId: stored.cognitoClientId || DEFAULT_COGNITO_CLIENT_ID,
    cognitoDomain: stored.cognitoDomain || DEFAULT_COGNITO_DOMAIN,
  };
}

export const useCanonryAwsStore = create((set, get) => ({
  // Modal state
  modalOpen: false,

  // Config (persisted)
  config: loadInitialAwsConfig(),

  // Auth tokens (persisted)
  tokens: loadAwsTokens(),

  // Status
  status: { state: "idle", detail: "" },

  // Browse state (S3 prefix listing)
  browseState: { loading: false, prefixes: [], error: null },

  // Signed-in user's name, read from the ID token
  userLabel: "",

  // Sync progress
  syncProgress: { phase: "idle", processed: 0, total: 0, uploaded: 0 },

  // Upload plan
  uploadPlan: { loading: false, error: null, summary: null, json: "" },

  // Snapshot status
  snapshotStatus: { state: "idle", detail: "" },

  // Actions
  openModal: () => set({ modalOpen: true }),
  closeModal: () => set({ modalOpen: false }),

  updateConfig: (patch) => {
    const next = { ...get().config, ...patch };
    saveAwsConfig(next);
    set({ config: next });
  },

  setTokens: (tokens) => {
    if (tokens) {
      saveAwsTokens(tokens);
    } else {
      clearAwsTokens();
    }
    set({ tokens });
  },

  setStatus: (status) => set({ status }),
  setBrowseState: (browseState) => set({ browseState }),
  setUserLabel: (userLabel) => set({ userLabel }),
  setSyncProgress: (syncProgress) => set({ syncProgress }),
  setUploadPlan: (uploadPlan) => set({ uploadPlan }),
  setSnapshotStatus: (snapshotStatus) => set({ snapshotStatus }),

  /** Reset all transient state (on modal close or project switch) */
  resetTransient: () =>
    set({
      status: { state: "idle", detail: "" },
      browseState: { loading: false, prefixes: [], error: null },
      syncProgress: { phase: "idle", processed: 0, total: 0, uploaded: 0 },
      uploadPlan: { loading: false, error: null, summary: null, json: "" },
      snapshotStatus: { state: "idle", detail: "" },
    }),
}));
