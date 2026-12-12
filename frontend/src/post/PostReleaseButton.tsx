import { useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover';
import { DownloadIcon, ExternalLinkIcon, RefreshCwIcon, XIcon } from 'lucide-react';
import {
  extractReleaseHighlights,
  formatReleaseVersion,
  useReleaseStatus,
} from '../shared/release';

export default function PostReleaseButton() {
  const [footerElement, setFooterElement] = useState<HTMLElement | null>(null);
  const { currentVersion, status, checking, showDot, refresh, dismiss } = useReleaseStatus();
  const currentLabel = formatReleaseVersion(currentVersion);
  const latestLabel = formatReleaseVersion(status?.latestVersion);
  const highlights = extractReleaseHighlights(status?.notes ?? '');
  const triggerLabel = showDot
    ? `发现新版本 ${latestLabel}`
    : currentLabel
      ? `版本与更新（当前 ${currentLabel}）`
      : '版本与更新';

  return (
    <footer ref={setFooterElement} className="sidebar-footer" aria-label="版本信息">
      <span className="sidebar-version">{currentLabel}</span>
      <Popover>
        <PopoverTrigger
          className="release-trigger"
          data-has-update={showDot ? '' : undefined}
          aria-label={triggerLabel}
          title={triggerLabel}
        >
          <DownloadIcon aria-hidden="true" />
          {showDot && <span className="release-dot" aria-hidden="true" />}
        </PopoverTrigger>
        <PopoverContent
          className="release-popover"
          anchor={footerElement ?? undefined}
          side="top"
          align="center"
          sideOffset={8}
        >
          <div className="release-popover-header">
            <PopoverTitle className="release-popover-title">
              {status?.hasUpdate ? '发现新版本' : '版本信息'}
            </PopoverTitle>
            <PopoverClose className="release-popover-close" aria-label="关闭更新提示">
              <XIcon aria-hidden="true" />
            </PopoverClose>
          </div>
          <PopoverDescription className="release-popover-summary">
            {status?.hasUpdate && latestLabel ? (
              <>
                <span>{`当前版本：${currentLabel}`}</span>
                <span>{`最新版本：${latestLabel}`}</span>
              </>
            ) : status?.latestVersion ? (
              <>
                <span>{`当前版本：${currentLabel}`}</span>
                <span>{`线上最新：${latestLabel}`}</span>
              </>
            ) : currentLabel ? (
              <>
                <span>{`当前版本：${currentLabel}`}</span>
                <span>{checking ? '正在检查最新版本……' : '暂未获取到最新版本'}</span>
              </>
            ) : (
              <span>正在检查最新版本……</span>
            )}
          </PopoverDescription>
          {highlights.length > 0 && (
            <ul className="release-highlights">
              {highlights.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
          <div className="release-popover-actions">
            {status?.hasUpdate && status.downloadUrl ? (
              <>
                <a
                  className="release-primary-link"
                  href={status.downloadUrl}
                  target="_blank"
                  rel="noopener"
                >
                  <DownloadIcon aria-hidden="true" />
                  下载更新
                </a>
                <a
                  className="release-secondary-link"
                  href={status.releaseUrl}
                  target="_blank"
                  rel="noopener"
                >
                  <ExternalLinkIcon aria-hidden="true" />
                  详情
                </a>
                {showDot && (
                  <PopoverClose className="release-subtle-button" onClick={dismiss}>
                    忽略
                  </PopoverClose>
                )}
              </>
            ) : (
              <>
                <a
                  className="release-secondary-link"
                  href={status?.releaseUrl || 'https://github.com/findxyz/vb-weibo-plus/releases'}
                  target="_blank"
                  rel="noopener"
                >
                  <ExternalLinkIcon aria-hidden="true" />
                  查看发布页
                </a>
                <Button
                  type="button"
                  className="release-subtle-button"
                  disabled={checking}
                  onClick={refresh}
                >
                  <RefreshCwIcon aria-hidden="true" />
                  {checking ? '检查中…' : '检查更新'}
                </Button>
              </>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </footer>
  );
}
