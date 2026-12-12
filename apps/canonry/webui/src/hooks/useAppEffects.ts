/**
 * useAppEffects - Lifecycle effects for the Canonry shell.
 *
 * Handles: Ahara sign-in completion and refresh, cross-MFE navigation, hash routing,
 * Illuminator world-data-changed events.
 */

import { useEffect } from "react";
import { useCanonryUiStore } from "../stores/useCanonryUiStore";
import { useCanonryAwsStore } from "../stores/useCanonryAwsStore";
import {
  completeSignInIfCallback,
  refreshTokens,
  usernameFromTokens,
} from "../aws/cognitoUserAuth";
import { isTokenValid } from "../aws/awsConfigStorage";

type AwsTokens = Record<string, unknown>;

interface SignInStore {
  config: Record<string, unknown>;
  setStatus: (status: { state: string; detail: string }) => void;
}

interface UseAppEffectsParams {
  activeTab: string | null;
  handleTabChange: (tab: string) => void;
  awsConfig: Record<string, unknown>;
  awsTokens: unknown;
}

function illuminatorWorldDataEffect(): () => void {
  const asyncHandler = async (e: Event) => {
    const simulationRunId = (e as CustomEvent<{ simulationRunId: string }>).detail?.simulationRunId;
    if (!simulationRunId) return;
    try {
      const [{ getEntitiesForRun }, { getNarrativeEventsForRun }] = await Promise.all([
        import("illuminator/entityRepository") as Promise<{ getEntitiesForRun: (id: string) => Promise<unknown> }>,
        import("illuminator/eventRepository") as Promise<{ getNarrativeEventsForRun: (id: string) => Promise<unknown> }>,
      ]);
      await Promise.all([
        getEntitiesForRun(simulationRunId),
        getNarrativeEventsForRun(simulationRunId),
      ]);
    } catch (err) {
      console.warn("[Canonry] Failed to load Illuminator world data from Dexie:", err);
    }
  };
  const handler = (e: Event) => { asyncHandler(e).catch(console.error); };
  window.addEventListener("illuminator:worlddata-changed", handler);
  return () => window.removeEventListener("illuminator:worlddata-changed", handler);
}

export function useAppEffects({
  activeTab,
  handleTabChange,
  awsConfig,
  awsTokens,
}: UseAppEffectsParams): void {
  const setAwsTokens = useCanonryAwsStore((s) => s.setTokens);
  const setAwsUserLabel = useCanonryAwsStore((s) => s.setUserLabel);

  // Finish an Ahara sign-in redirect on mount
  useEffect(() => {
    const { config, setStatus } = useCanonryAwsStore.getState() as SignInStore;
    completeSignInIfCallback(config)
      .then((tokens: AwsTokens | null) => {
        if (!tokens) return;
        setAwsTokens(tokens);
        setStatus({ state: "idle", detail: "Signed in." });
      })
      .catch((err: Error) => setStatus({ state: "error", detail: err.message }));
  }, [setAwsTokens]);

  // Keep the session: refresh an expired ID token, label the signed-in user
  useEffect(() => {
    let canceled = false;
    if (isTokenValid(awsTokens)) {
      setAwsUserLabel(usernameFromTokens(awsTokens));
      return;
    }
    refreshTokens(awsConfig, awsTokens)
      .then((tokens: AwsTokens | null) => {
        if (!canceled && tokens) setAwsTokens(tokens);
      })
      .catch(() => {
        if (!canceled) setAwsTokens(null);
      });
    return () => {
      canceled = true;
    };
  }, [awsConfig, awsTokens, setAwsTokens, setAwsUserLabel]);

  // Cross-MFE navigation events
  useEffect(() => {
    const navigateTo = useCanonryUiStore.getState().navigateTo;
    const handleCrossNavigation = (e: Event) => {
      const detail = (e as CustomEvent<{ tab: string; pageId: string }>).detail;
      if (detail?.tab) navigateTo(detail.tab, detail.pageId);
    };
    window.addEventListener("canonry:navigate", handleCrossNavigation);
    return () => window.removeEventListener("canonry:navigate", handleCrossNavigation);
  }, []);

  // Illuminator world data mutation events
  useEffect(illuminatorWorldDataEffect, []);

  // Hash-based tab routing (back button across MFEs)
  useEffect(() => {
    const handleHashChange = () => {
      const hash = window.location.hash;
      if (hash.startsWith("#/entity/") || hash === "#/entity") {
        if (activeTab !== "archivist") handleTabChange("archivist");
      } else if (hash.startsWith("#/page/") || hash === "#/page") {
        if (activeTab !== "chronicler") handleTabChange("chronicler");
      }
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, [activeTab, handleTabChange]);
}
