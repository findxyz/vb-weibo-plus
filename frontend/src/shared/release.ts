import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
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

async function fetchCurrentVersion(signal: AbortSignal): Promise<string> {
  try {
    const response = await fetch('/weibo/release/current', { cache: 'no-store', signal });
    if (!response.ok) return '';
    const body = (await response.json()) as { currentVersion?: unknown };
    return typeof body?.currentVersion === 'string' ? body.currentVersion : '';
  } catch {
    return '';
  }
}

async function fetchLatestRelease(
  refresh: boolean,
  signal?: AbortSignal,
): Promise<ReleaseStatus | null> {
  try {
    const url = refresh ? '/weibo/release/latest?refresh=true' : '/weibo/release/latest';
    const response = await fetch(url, { cache: 'no-store', signal });
    if (!response.ok) return null;
    const body = (await response.json()) as ReleaseStatus;
    return typeof body?.currentVersion === 'string' ? body : null;
  } catch {
    return null;
  }
}

export function useReleaseStatus() {
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const [dismissed, setDismissed] = useState(readDismissed);

  const currentQuery = useQuery({
    queryKey: ['app', 'release', 'current'],
    queryFn: ({ signal }) => fetchCurrentVersion(signal),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });

  const latestQuery = useQuery({
    queryKey: ['app', 'release', 'latest'],
    queryFn: ({ signal }) => fetchLatestRelease(false, signal),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });

  const status = latestQuery.data ?? null;
  const currentVersion = status?.currentVersion || currentQuery.data || '';

  const refresh = useCallback(() => {
    setRefreshing(true);
    void fetchLatestRelease(true)
      .then((next) => {
        if (next) queryClient.setQueryData(['app', 'release', 'latest'], next);
      })
      .finally(() => setRefreshing(false));
  }, [queryClient]);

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
    currentVersion,
    status,
    checking: latestQuery.isFetching || refreshing,
    showDot,
    refresh,
    dismiss,
  };
}
