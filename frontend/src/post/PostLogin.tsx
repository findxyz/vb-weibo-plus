import { Button } from '@ui-sdk/react/button';
import { QrCodeIcon } from 'lucide-react';
import { useQrImagePoll } from '../shared/runtime';

export default function PostLogin({
  pending,
  started,
  message,
  onStart,
}: {
  pending: boolean;
  started: boolean;
  message: string;
  onStart: () => void;
}) {
  const { src: image } = useQrImagePoll(pending);
  return (
    <div className="login-expired" role="status">
      {!image && started && (
        <div className="qr-loading">{pending ? '正在获取二维码…' : '暂无二维码'}</div>
      )}
      {image && <img src={image} alt="扫码登录二维码" />}
      <span className="panel-state">{message}</span>
      <Button
        type="button"
        className="login-action"
        aria-label={pending ? '扫码中…' : '扫码登录'}
        disabled={pending}
        onClick={onStart}
      >
        <QrCodeIcon aria-hidden="true" />
        {pending ? '扫码中…' : '扫码登录'}
      </Button>
    </div>
  );
}
