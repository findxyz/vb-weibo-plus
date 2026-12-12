import { useCallback, useEffect, useState } from 'react';
import { STORAGE_KEYS } from './storage-keys';

export type ReleaseStatus = {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  releaseUrl: string;
  downloadUrl: string | null;
  assetName: string | null;
  publishedAt: string | null;
  notes: string;
};

export function formatReleaseVersion(version?: string | null) {
  if (!version) return '';
  if (version === 'dev') return '开发版';
  return version.startsWith('weibo-plus-') ? `v${version.slice('weibo-plus-'.length)}` : version;
}

export function extractReleaseHighlights(notes: string) {
  if (!notes) return [];
  const lines = notes
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- '))
    .map((line) =>
      line
        .slice(2)
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .trim(),
    )
    .filter(
      (line) => Boolean(line) && !line.startsWith('Java 解压') && !line.startsWith('Rust 完整解压'),
    );
  return lines.slice(0, 3);
}

function readDismissed() {
  try {
    return localStorage.getItem(STORAGE_KEYS.DISMISSED_RELEASE) ?? '';
  } catch {
    return '';
  }
}

function writeDismissed(version: string) {
  try {
    localStorage.setItem(STORAGE_KEYS.DISMISSED_RELEASE, version);
  } catch {}
}

export function useReleaseStatus() {
  const [currentVersion, setCurrentVersion] = useState('');
  const [status, setStatus] = useState<ReleaseStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [dismissed, setDismissed] = useState(readDismissed);

  const loadLatest = useCallback(async (refresh: boolean, signal?: AbortSignal) => {
    setChecking(true);
    try {
      const url = refresh ? '/weibo/release/latest?refresh=true' : '/weibo/release/latest';
      const response = await fetch(url, { cache: 'no-store', signal });
      if (!response.ok) return;
      const body = (await response.json()) as ReleaseStatus;
      if (typeof body?.currentVersion === 'string') {
        setCurrentVersion(body.currentVersion);
        setStatus(body);
      }
    } catch {
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch('/weibo/release/current', {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok) return;
        const body = (await response.json()) as { currentVersion?: unknown };
        if (typeof body?.currentVersion === 'string') {
          setCurrentVersion(body.currentVersion);
        }
      } catch {}
    })();
    void loadLatest(false, controller.signal);
    return () => controller.abort();
  }, [loadLatest]);

  const refresh = useCallback(() => {
    void loadLatest(true);
  }, [loadLatest]);

  const dismiss = useCallback(() => {
    const target = status?.latestVersion;
    if (!target) return;
    writeDismissed(target);
    setDismissed(target);
  }, [status?.latestVersion]);

  const showDot = Boolean(
    status?.hasUpdate && status.latestVersion && dismissed !== status.latestVersion,
  );

  return {
    currentVersion: status?.currentVersion || currentVersion,
    status,
    checking,
    showDot,
    refresh,
    dismiss,
  };
}
