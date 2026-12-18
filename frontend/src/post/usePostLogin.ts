import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { useAbortController, useLifecycleCleanup } from '../shared/runtime';
import { getJson, isUnauthorized } from './queries';

export function usePostLogin() {
  const client = useQueryClient();
  const [expired, setExpired] = useState(false);
  const [likeSession, setLikeSession] = useState(0);
  const [message, setMessage] = useState('登录已失效');
  const qrTask = useAbortController();
  const pending = useRef(false);
  const version = useRef(0);

  useLifecycleCleanup(() => {
    version.current++;
  });

  const status = useQuery({
    queryKey: ['post', 'login-status'],
    queryFn: async ({ signal }) => {
      const currentVersion = version.current;
      const result = await getJson<{ valid?: unknown }>('/weibo/login/status', signal, 15000, {
        cache: 'no-store',
      });
      if (!signal.aborted && !pending.current && currentVersion === version.current) {
        if (result?.valid !== true) {
          setExpired(true);
        }
      }
      return result;
    },
  });

  const qr = useMutation({
    retry: false,
    mutationFn: async () => {
      const controller = qrTask.start();
      await client.cancelQueries({ queryKey: ['post', 'login-status'] });
      return getJson('/weibo/login/qr', controller.signal, 360000, { method: 'POST' });
    },
    onSuccess: async () => {
      await client.cancelQueries({ queryKey: ['post', 'like'] });
      client.removeQueries({ queryKey: ['post', 'like'] });
      setLikeSession((previous) => previous + 1);
      const recovery = ++version.current;
      setExpired(false);
      setMessage('登录已失效');
      void status.refetch().then((checked) => {
        if (recovery === version.current && checked.isSuccess) {
          setExpired(checked.data?.valid !== true);
        }
      });
      void client.refetchQueries({
        type: 'active',
        predicate: (query) =>
          query.queryKey[0] === 'post' &&
          ['bloggers', 'calendar', 'list'].includes(String(query.queryKey[1])) &&
          isUnauthorized(query.state.error),
      });
    },
    onError: () => setMessage('扫码登录失败，请重新扫码。'),
    onSettled: () => {
      pending.current = false;
    },
  });

  const expire = useCallback(() => {
    version.current++;
    setExpired(true);
    setMessage('登录已失效');
  }, []);

  const start = useCallback(() => {
    if (pending.current) return;
    pending.current = true;
    version.current++;
    setMessage('登录已失效');
    qr.mutate();
  }, [qr]);

  return {
    expired,
    expire,
    message,
    pending: qr.isPending,
    started: !qr.isIdle,
    start,
    likeSession,
    likeEnabled: !expired && !qr.isPending && status.isSuccess && status.data?.valid === true,
  };
}
